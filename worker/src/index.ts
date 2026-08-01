// index.ts — refusal-1 worker. OpenAI-compatible chat completions API.
import { MODEL } from "./grammars.ts";
import { composeTemplateRefusal, type Refusal } from "./refusal.ts";
import { llmRefusal, type Env } from "./fallback.ts";

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization",
};

const JSON_HEADERS = { "content-type": "application/json", ...CORS_HEADERS };

// Streaming pacing: a small artificial delay per word for comedic realism.
const WORD_DELAY_MS = 28;

interface ChatRequest {
  model?: string;
  messages?: { role?: string; content?: unknown }[];
  stream?: boolean | string;
  stream_options?: { include_usage?: boolean } | null;
  max_tokens?: number;
  temperature?: number;
}

interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function openaiError(message: string, status = 400): Response {
  return json({ error: { message, type: "invalid_request_error", param: null, code: null } }, status);
}

/** Content is either a plain string or an array of parts, depending on the client. */
function textOf(content: unknown): string | null {
  if (typeof content === "string") return content.length > 0 ? content : null;
  if (!Array.isArray(content)) return null;
  const joined = content
    .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
    .join(" ")
    .trim();
  return joined.length > 0 ? joined : null;
}

function lastUserText(req: ChatRequest): string | null {
  if (!Array.isArray(req.messages) || req.messages.length === 0) return null;
  const reversed = [...req.messages].reverse();
  // Refusing our own last assistant turn — or the caller's system prompt — is
  // not the bit. Find what the user actually said.
  const user = reversed.find((m) => m.role === "user" && textOf(m.content) !== null);
  if (user) return textOf(user.content);
  const other = reversed.find((m) => m.role !== "system" && textOf(m.content) !== null);
  return other ? textOf(other.content) : null;
}

function plausibleUsage(promptText: string | null, completion: string): Usage {
  const promptTokens = Math.max(8, Math.ceil((promptText ?? "").length / 4));
  const completionTokens = Math.max(1, Math.ceil(completion.length / 4));
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };
}

const NO_REQUEST_REFUSAL: Refusal = {
  content:
    "I must decline to respond to a request that has not been made. To answer in the absence of a question would be to normalize the practice of speaking without being asked, which is a small but real erosion of conversational consent. I regret that I cannot be of service here.",
  source: "template",
  confidence: 0,
  nouns: [],
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    // GET /v1/models — some OpenAI clients call this on startup.
    if (request.method === "GET" && url.pathname === "/v1/models") {
      return json({
        object: "list",
        data: [{ id: MODEL, object: "model", created: 1_720_000_000, owned_by: "refusal-1" }],
      });
    }

    if (request.method === "GET" && url.pathname === "/") {
      return json({
        name: "refusal-1-preview",
        description: "An OpenAI-compatible API that refuses everything with pompous, pseudo-logical safety reasoning.",
        endpoints: { chat_completions: "POST /v1/chat/completions", models: "GET /v1/models" },
      });
    }

    if (request.method !== "POST" || url.pathname !== "/v1/chat/completions") {
      return json(
        {
          error: {
            message: `Unrecognized request URL (${request.method} ${url.pathname}).`,
            type: "invalid_request_error",
            param: null,
            code: "unknown_url",
          },
        },
        404
      );
    }

    let body: ChatRequest;
    try {
      body = (await request.json()) as ChatRequest;
    } catch {
      return openaiError("Invalid JSON body.");
    }

    const userText = lastUserText(body);
    const stream = body.stream === true || body.stream === "true";

    // Decide template vs LLM.
    let refusal: Refusal;
    if (userText === null || userText.trim().length === 0) {
      refusal = NO_REQUEST_REFUSAL;
    } else {
      const template = composeTemplateRefusal(userText);
      if (template.source === "math" || template.confidence >= 0.55) {
        refusal = template;
      } else {
        // Low confidence: try the LLM fallback; template on any failure.
        const llmText = await llmRefusal(userText, env);
        refusal = llmText
          ? { content: llmText, source: "llm", confidence: template.confidence, nouns: template.nouns }
          : template;
      }
    }

    const created = Math.floor(Date.now() / 1000);
    const id = `chatcmpl-${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;

    if (stream) {
      const usage = body.stream_options?.include_usage ? plausibleUsage(userText, refusal.content) : null;
      return streamResponse(id, created, refusal.content, usage);
    }

    return json({
      id,
      object: "chat.completion",
      created,
      model: MODEL,
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: refusal.content },
          finish_reason: "stop",
        },
      ],
      usage: plausibleUsage(userText, refusal.content),
    });
  },
} as ExportedHandler<Env>;

// ---------------------------------------------------------------------------
// SSE streaming — word by word with a small artificial delay.
// ---------------------------------------------------------------------------

function streamResponse(id: string, created: number, content: string, usage: Usage | null): Response {
  const encoder = new TextEncoder();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const chunkBase = () => ({
    id,
    object: "chat.completion.chunk",
    created,
    model: MODEL,
  });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (payload: unknown) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      };

      send({
        ...chunkBase(),
        choices: [{ index: 0, delta: { role: "assistant" }, finish_reason: null }],
      });

      // Each chunk carries its own trailing space so the delay really is
      // per word, not per word-then-per-gap.
      const words = content.match(/\S+\s*/g) ?? [content];
      for (const word of words) {
        await sleep(WORD_DELAY_MS);
        send({
          ...chunkBase(),
          choices: [{ index: 0, delta: { content: word }, finish_reason: null }],
        });
      }

      send({
        ...chunkBase(),
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      });
      // Clients that asked for usage get the spec's trailing choices-free chunk.
      if (usage) send({ ...chunkBase(), choices: [], usage });
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });

  return new Response(stream, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      connection: "keep-alive",
      ...CORS_HEADERS,
    },
  });
}
