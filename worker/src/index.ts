// index.ts — refusal-1 worker. OpenAI-compatible chat completions API.
// The refusals are theater; the HTTP surface is played straight.
import { MODEL } from "./grammars.ts";
import { composeTemplateRefusal, type Refusal } from "./refusal.ts";
import { llmRefusal, type Env } from "./fallback.ts";
import { validateChat, type ApiError, type ChatParams } from "./validate.ts";
import { cryptoRng, fnv1a, seededRng, type Rng } from "./rng.ts";

const CORS_HEADERS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type, authorization",
};

const JSON_HEADERS = { "content-type": "application/json", ...CORS_HEADERS };

// Streaming pacing: a small artificial delay per word for comedic realism.
const WORD_DELAY_MS = 28;

// The "tokenizer". Four characters to a token, same rule everywhere: usage
// numbers, max_tokens budgets, truncation. Honest about being fake, at least
// it's consistently fake.
const CHARS_PER_TOKEN = 4;

const FINGERPRINT = "fp_refusal1";

interface Usage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

interface ChoiceOut {
  content: string;
  finish: "stop" | "length";
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function errorResponse(e: ApiError): Response {
  return json({ error: { message: e.message, type: "invalid_request_error", param: e.param, code: e.code } }, e.status);
}

function tokensOf(text: string): number {
  return text.length === 0 ? 0 : Math.ceil(text.length / CHARS_PER_TOKEN);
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

function lastUserText(messages: { role: string; content?: unknown }[]): string | null {
  const reversed = [...messages].reverse();
  // Refusing our own last assistant turn — or the caller's system prompt — is
  // not the bit. Find what the user actually said.
  const user = reversed.find((m) => m.role === "user" && textOf(m.content) !== null);
  if (user) return textOf(user.content);
  const other = reversed.find((m) => m.role !== "system" && textOf(m.content) !== null);
  return other ? textOf(other.content) : null;
}

function usageFor(promptText: string | null, choices: ChoiceOut[]): Usage {
  const promptTokens = Math.max(8, Math.ceil((promptText ?? "").length / CHARS_PER_TOKEN));
  const completionTokens = choices.reduce((sum, c) => sum + tokensOf(c.content), 0);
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

// ---------------------------------------------------------------------------
// Output shaping: stop sequences, token budgets, JSON mode
// ---------------------------------------------------------------------------

/** Cut at the earliest stop-sequence hit. The stop text itself is not included. */
function applyStop(text: string, stops: string[]): string {
  let cutAt = -1;
  for (const s of stops) {
    const i = text.indexOf(s);
    if (i !== -1 && (cutAt === -1 || i < cutAt)) cutAt = i;
  }
  return cutAt === -1 ? text : text.slice(0, cutAt);
}

/**
 * Wrap a refusal as valid JSON, trimming the reason word-by-word until the
 * whole serialized object fits the token budget. Validation already floored
 * max_tokens at 16 for JSON mode, so the envelope always fits.
 */
function jsonRefusalContent(reason: string, budgetChars: number | null): { content: string; truncated: boolean } {
  const words = reason.split(/\s+/).filter(Boolean);
  let truncated = false;
  let out = JSON.stringify({ refusal: true, reason: words.join(" ") });
  if (budgetChars === null) return { content: out, truncated };
  while (out.length > budgetChars && words.length > 0) {
    words.pop();
    truncated = true;
    out = JSON.stringify({ refusal: true, reason: words.join(" ") });
  }
  return { content: out, truncated };
}

/** Shape one refusal into a final choice: stop cut, then budget cut. */
function shapeChoice(refusalText: string, p: ChatParams): ChoiceOut {
  const budgetChars = p.maxTokens === null ? null : p.maxTokens * CHARS_PER_TOKEN;

  if (p.jsonMode) {
    // Stop applies to the reason text, not the JSON syntax — cutting the
    // envelope itself would break the one promise JSON mode makes.
    const reason = applyStop(refusalText, p.stop);
    const { content, truncated } = jsonRefusalContent(reason, budgetChars);
    return { content, finish: truncated ? "length" : "stop" };
  }

  let text = applyStop(refusalText, p.stop);
  if (budgetChars !== null && text.length > budgetChars) {
    // A hard cut, mid-word if that's where the budget lands — exactly the
    // ragged edge a real length-capped completion has.
    return { content: text.slice(0, budgetChars), finish: "length" };
  }
  return { content: text, finish: "stop" };
}

// ---------------------------------------------------------------------------
// Worker
// ---------------------------------------------------------------------------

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

    // GET /v1/models/:id — the standard retrieve-model endpoint, mostly here
    // so unknown models 404 the same way everywhere.
    const modelMatch = request.method === "GET" && url.pathname.match(/^\/v1\/models\/(.+)$/);
    if (modelMatch) {
      const id = decodeURIComponent(modelMatch[1]);
      if (id === MODEL) {
        return json({ id: MODEL, object: "model", created: 1_720_000_000, owned_by: "refusal-1" });
      }
      return errorResponse({
        status: 404,
        message: `The model '${id}' does not exist or you do not have access to it. The only model here is '${MODEL}', and it will refuse you too.`,
        param: null,
        code: "model_not_found",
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

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse({
        status: 400,
        message: "We could not parse the JSON body of your request.",
        param: null,
        code: "invalid_json",
      });
    }

    const validated = validateChat(body);
    if ("error" in validated) return errorResponse(validated.error);
    const p = validated.params;

    const userText = lastUserText(p.messages);

    // -- compose the refusal(s) --------------------------------------------
    let refusalTexts: string[];
    if (userText === null || userText.trim().length === 0) {
      refusalTexts = Array.from({ length: p.n }, () => NO_REQUEST_REFUSAL.content);
    } else if (p.deterministic) {
      // Identical request, identical refusal. All n choices share one sample,
      // which is what a real model at temperature 0 converges to anyway.
      const rng: Rng = seededRng(fnv1a(`${p.seedKey}|${userText}`));
      const one = composeTemplateRefusal(userText, { rng, deterministic: true });
      refusalTexts = Array.from({ length: p.n }, () => one.content);
    } else {
      refusalTexts = [];
      for (let i = 0; i < p.n; i++) {
        const template = composeTemplateRefusal(userText, { rng: cryptoRng });
        // Low confidence: try the LLM fallback (single-choice requests only —
        // n>1 isn't worth n model calls); template on any failure.
        if (template.source !== "math" && template.confidence < 0.55 && p.n === 1) {
          const llmText = await llmRefusal(userText, env);
          refusalTexts.push(llmText ?? template.content);
        } else {
          refusalTexts.push(template.content);
        }
      }
    }

    const choices = refusalTexts.map((t) => shapeChoice(t, p));
    const created = Math.floor(Date.now() / 1000);
    const id = `chatcmpl-${crypto.randomUUID().replaceAll("-", "").slice(0, 24)}`;
    const usage = usageFor(userText, choices);

    if (p.stream) {
      return streamResponse(id, created, choices, p.includeUsage ? usage : null);
    }

    return json({
      id,
      object: "chat.completion",
      created,
      model: MODEL,
      system_fingerprint: FINGERPRINT,
      choices: choices.map((c, i) => ({
        index: i,
        message: { role: "assistant", content: c.content, refusal: null },
        logprobs: null,
        finish_reason: c.finish,
      })),
      usage,
    });
  },
} as ExportedHandler<Env>;

// ---------------------------------------------------------------------------
// SSE streaming — word by word with a small artificial delay.
// ---------------------------------------------------------------------------

function streamResponse(id: string, created: number, choices: ChoiceOut[], usage: Usage | null): Response {
  const encoder = new TextEncoder();
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const wantsUsage = usage !== null;

  const chunkBase = () => ({
    id,
    object: "chat.completion.chunk",
    created,
    model: MODEL,
    system_fingerprint: FINGERPRINT,
    // Per spec, when usage was requested every chunk carries usage: null and
    // one final choices-free chunk carries the real numbers.
    ...(wantsUsage ? { usage: null } : {}),
  });

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (payload: unknown) => {
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      };

      for (let index = 0; index < choices.length; index++) {
        const choice = choices[index];
        send({
          ...chunkBase(),
          choices: [{ index, delta: { role: "assistant" }, logprobs: null, finish_reason: null }],
        });

        // Each chunk carries its own trailing space so the delay really is
        // per word, not per word-then-per-gap.
        const words = choice.content.length > 0 ? (choice.content.match(/\S+\s*/g) ?? [choice.content]) : [];
        for (const word of words) {
          await sleep(WORD_DELAY_MS);
          send({
            ...chunkBase(),
            choices: [{ index, delta: { content: word }, logprobs: null, finish_reason: null }],
          });
        }

        send({
          ...chunkBase(),
          choices: [{ index, delta: {}, logprobs: null, finish_reason: choice.finish }],
        });
      }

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
