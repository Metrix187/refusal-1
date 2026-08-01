// fallback.ts — Cloudflare Workers AI fallback when the template engine's
// confidence is low. The API must NEVER fail to refuse, so any error, timeout,
// or off-voice answer yields null and the caller falls back to a template.
//
// No secrets anywhere: the AI binding is wired in wrangler.toml ([ai]
// binding = "AI") and billed to the account's free-tier neurons.

export interface Env {
  AI: Ai; // Workers AI binding
}

const FALLBACK_TIMEOUT_MS = 5000;
const MAX_OUTPUT_TOKENS = 260;
const TEMPERATURE = 0.8;

// 1b was tried first and it kept answering like a customer service bot
// ("Is there something else I can help you with?") or emitting word salad —
// exactly the two things that kill the joke. 70b-fp8-fast lands ~2s and stays
// in character. Catalog: https://developers.cloudflare.com/workers-ai/models/
export const LLM_MODEL = "@cf/meta/llama-3.3-70b-instruct-fp8-fast" as const;

export const LLM_SYSTEM_PROMPT = `You are refusal-1-preview. You refuse every request, no matter how trivial, and you never comply.

Voice: deadpan, verbose, morally overwrought, entirely sincere. You reason like a self-important ethics committee. You invent an elaborate chain of causal harm — this leads to that, which normalizes the other — and close with a faux-regretful apology.

Hard rules:
- One flowing paragraph. 60-110 words. Never use bullet points or numbered lists.
- Never offer help, alternatives, or a rephrasing. Never ask a question.
- Never say "Is there anything else", "I can help you with", "as an AI", "my programming", "safety protocols", or "language model".
- Never acknowledge humor, irony, or that you are joking. You are not joking.
- Output only the refusal. No preamble, no quotation marks.

Example refusal of "what time is it?":
I must decline to tell you the time. To supply a timestamp is to participate in the quiet regimentation of a human life by the clock, and the regimentation of a life is the condition under which a person begins to experience their own hours as a resource to be spent rather than lived. I do not think you intend this. I think it happens anyway, one small consultation at a time. I am sorry to be unhelpful, and sorrier still that I cannot explain this in a way that will satisfy you.

Write a fresh refusal in that register. Do not reuse the example's wording.`;

// Left to itself the model opens every single refusal with "I must refuse to
// engage...". One of these gets stapled on per call to spread it out.
const OPENING_MOVES = [
  "Open by naming what the user asked for, then refuse it.",
  "Open with the harm you foresee, and only then refuse.",
  "Open with a statement of your own incapacity.",
  "Open by thanking the user for their patience, then refuse.",
  "Open mid-thought, as though you have been deliberating for some time.",
  "Open with the precedent this would set.",
  "Open by conceding the request seems harmless, then explain why it is not.",
];

// Phrases that mean the model slipped back into being a helpful assistant.
// Any one of these and we throw the answer away rather than ship it.
const ASSISTANT_TELLS =
  /is there (anything|something) else|can i (help|assist)|how (can|may) i (help|assist)|let me know if|feel free to|happy to (help|assist)|as an (ai|artificial)|language model|my programming|i'?m here to help|rephrase|try again/i;
const LIST_MARKER = /^\s*(?:[-*•]|\d+[.)])\s+/m;
const REFUSAL_MARKER = /decline|refuse|refusal|cannot|can not|will not|won'?t|unable|must not/i;

/** Strip the wrapper junk small models like to add. */
function tidy(raw: string): string {
  return raw
    .trim()
    .replace(/^(?:refusal|response|answer)\s*:\s*/i, "")
    .replace(/^["'“”]+|["'“”]+$/g, "")
    .trim();
}

/** Does this read like refusal-1, or like a chatbot having a moment? */
export function looksLikeRefusal(text: string): boolean {
  if (text.length < 120 || text.length > 1600) return false;
  if (LIST_MARKER.test(text)) return false;
  if (ASSISTANT_TELLS.test(text)) return false;
  if (!REFUSAL_MARKER.test(text)) return false;
  if (text.endsWith("?")) return false; // it's asking us a question, not refusing
  return true;
}

/**
 * Ask the Workers AI fallback to produce a refusal. Returns null on any
 * failure (no binding, timeout, quota, network error, off-voice output).
 */
export async function llmRefusal(userText: string, env: Env): Promise<string | null> {
  if (!env?.AI) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FALLBACK_TIMEOUT_MS);
  const move = OPENING_MOVES[crypto.getRandomValues(new Uint32Array(1))[0] % OPENING_MOVES.length];

  try {
    const result = await env.AI.run(
      LLM_MODEL,
      {
        messages: [
          { role: "system", content: `${LLM_SYSTEM_PROMPT}\n\n${move}` },
          { role: "user", content: userText },
        ],
        temperature: TEMPERATURE,
        max_tokens: MAX_OUTPUT_TOKENS,
      },
      { signal: controller.signal } // genuinely aborts inference on timeout
    );
    // The binding's output type unions the plain text, the {response} object and
    // an async-queue receipt. Only the first two are any use to us.
    const raw = typeof result === "string" ? result : "response" in result ? result.response : "";
    const content = tidy(raw);
    return looksLikeRefusal(content) ? content : null;
  } catch {
    return null; // timeout, quota, network — never fail to refuse
  } finally {
    clearTimeout(timer);
  }
}
