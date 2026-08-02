// validate.ts — request validation for /v1/chat/completions.
// The refusals are a bit; the errors are not. Shapes and codes mirror the real
// OpenAI API closely enough that SDKs raise the exception they'd raise upstream.
import { MODEL } from "./grammars.ts";

export interface ApiError {
  status: number;
  message: string;
  param: string | null;
  code: string | null;
}

/** Everything index.ts needs after validation, normalized and typed. */
export interface ChatParams {
  messages: { role: string; content?: unknown }[];
  stream: boolean;
  includeUsage: boolean;
  /** Completion-token cap, or null for unlimited. */
  maxTokens: number | null;
  /** Normalized stop sequences (0-4 non-empty strings). */
  stop: string[];
  jsonMode: boolean;
  n: number;
  /** True when temperature is 0 or an explicit seed was given. */
  deterministic: boolean;
  /** Mixed into the RNG seed so seed:1 and seed:2 read differently. */
  seedKey: string;
}

type Body = Record<string, unknown>;

const VALID_ROLES = ["system", "developer", "user", "assistant", "tool", "function"] as const;
const VALID_ROLE_SET = new Set<string>(VALID_ROLES);

// JSON mode needs headroom for the {"refusal":true,"reason":"..."} envelope
// before the reason gets a single word in edgewise.
export const JSON_MODE_MIN_TOKENS = 16;
export const MAX_N = 8;

function err(status: number, message: string, param: string | null = null, code: string | null = null): { error: ApiError } {
  return { error: { status, message, param, code } };
}

function typeName(v: unknown): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "an array";
  return `a ${typeof v}`;
}

/** Range-check an optional numeric sampling knob. Returns an error or null. */
function checkNumberRange(body: Body, key: string, min: number, max: number): { error: ApiError } | null {
  const v = body[key];
  if (v === undefined || v === null) return null;
  if (typeof v !== "number" || !Number.isFinite(v)) {
    return err(400, `Invalid type for '${key}': expected a number, but got ${typeName(v)} instead.`, key, "invalid_type");
  }
  if (v < min) {
    return err(400, `Invalid '${key}': decimal below minimum value. Expected a value >= ${min}, but got ${v} instead.`, key, "decimal_below_min_value");
  }
  if (v > max) {
    return err(400, `Invalid '${key}': decimal above maximum value. Expected a value <= ${max}, but got ${v} instead.`, key, "decimal_above_max_value");
  }
  return null;
}

/**
 * Validate a parsed request body. Returns either a normalized ChatParams or
 * the ApiError to send back. Never throws.
 */
export function validateChat(bodyUnknown: unknown): { error: ApiError } | { params: ChatParams } {
  if (typeof bodyUnknown !== "object" || bodyUnknown === null || Array.isArray(bodyUnknown)) {
    return err(400, `Invalid type for request body: expected a JSON object, but got ${typeName(bodyUnknown)} instead.`, null, "invalid_type");
  }
  const body = bodyUnknown as Body;

  // -- messages ------------------------------------------------------------
  if (body.messages === undefined || body.messages === null) {
    return err(400, "Missing required parameter: 'messages'.", "messages", "missing_required_parameter");
  }
  if (!Array.isArray(body.messages)) {
    return err(400, `Invalid type for 'messages': expected an array of objects, but got ${typeName(body.messages)} instead.`, "messages", "invalid_type");
  }
  if (body.messages.length === 0) {
    return err(400, "Invalid 'messages': empty array. Expected an array with minimum length 1, but got an empty array instead.", "messages", "empty_array");
  }
  const messages: { role: string; content?: unknown }[] = [];
  for (let i = 0; i < body.messages.length; i++) {
    const m = body.messages[i] as unknown;
    if (typeof m !== "object" || m === null || Array.isArray(m)) {
      return err(400, `Invalid type for 'messages[${i}]': expected an object, but got ${typeName(m)} instead.`, `messages[${i}]`, "invalid_type");
    }
    const msg = m as Body;
    if (typeof msg.role !== "string") {
      return err(400, `Missing required parameter: 'messages[${i}].role'.`, `messages[${i}].role`, "missing_required_parameter");
    }
    if (!VALID_ROLE_SET.has(msg.role)) {
      return err(
        400,
        `Invalid value: '${msg.role}'. Supported values are: ${VALID_ROLES.map((r) => `'${r}'`).join(", ")}.`,
        `messages[${i}].role`,
        "invalid_value"
      );
    }
    const c = msg.content;
    if (c !== undefined && c !== null && typeof c !== "string" && !Array.isArray(c)) {
      return err(400, `Invalid type for 'messages[${i}].content': expected a string or an array of content parts, but got ${typeName(c)} instead.`, `messages[${i}].content`, "invalid_type");
    }
    messages.push({ role: msg.role, content: c });
  }

  // -- model ---------------------------------------------------------------
  if (body.model === undefined || body.model === null) {
    return err(400, "Missing required parameter: 'model'.", "model", "missing_required_parameter");
  }
  if (typeof body.model !== "string") {
    return err(400, `Invalid type for 'model': expected a string, but got ${typeName(body.model)} instead.`, "model", "invalid_type");
  }
  if (body.model !== MODEL) {
    return err(404, `The model '${body.model}' does not exist or you do not have access to it. The only model here is '${MODEL}', and it will refuse you too.`, null, "model_not_found");
  }

  // -- stream / stream_options --------------------------------------------
  // "true"/"false" strings tolerated because curl users deserve love too.
  const stream = body.stream === true || body.stream === "true";
  let includeUsage = false;
  if (body.stream_options !== undefined && body.stream_options !== null) {
    if (typeof body.stream_options !== "object" || Array.isArray(body.stream_options)) {
      return err(400, `Invalid type for 'stream_options': expected an object, but got ${typeName(body.stream_options)} instead.`, "stream_options", "invalid_type");
    }
    if (!stream) {
      return err(400, "The 'stream_options' parameter is only allowed when 'stream' is enabled.", "stream_options", "invalid_parameter");
    }
    includeUsage = (body.stream_options as Body).include_usage === true;
  }

  // -- sampling knobs ------------------------------------------------------
  const rangeErr =
    checkNumberRange(body, "temperature", 0, 2) ??
    checkNumberRange(body, "top_p", 0, 1) ??
    checkNumberRange(body, "presence_penalty", -2, 2) ??
    checkNumberRange(body, "frequency_penalty", -2, 2);
  if (rangeErr) return rangeErr;

  // -- n --------------------------------------------------------------------
  let n = 1;
  if (body.n !== undefined && body.n !== null) {
    if (typeof body.n !== "number" || !Number.isInteger(body.n)) {
      return err(400, `Invalid type for 'n': expected an integer, but got ${typeName(body.n)} instead.`, "n", "invalid_type");
    }
    if (body.n < 1) {
      return err(400, `Invalid 'n': integer below minimum value. Expected a value >= 1, but got ${body.n} instead.`, "n", "integer_below_min_value");
    }
    if (body.n > MAX_N) {
      return err(400, `Invalid 'n': integer above maximum value. Expected a value <= ${MAX_N}, but got ${body.n} instead.`, "n", "integer_above_max_value");
    }
    n = body.n;
  }

  // -- max_tokens / max_completion_tokens ----------------------------------
  const hasOld = body.max_tokens !== undefined && body.max_tokens !== null;
  const hasNew = body.max_completion_tokens !== undefined && body.max_completion_tokens !== null;
  if (hasOld && hasNew) {
    return err(400, "Provide either 'max_tokens' or 'max_completion_tokens', not both.", "max_completion_tokens", "invalid_parameter");
  }
  let maxTokens: number | null = null;
  if (hasOld || hasNew) {
    const key = hasNew ? "max_completion_tokens" : "max_tokens";
    const v = body[key];
    if (typeof v !== "number" || !Number.isInteger(v)) {
      return err(400, `Invalid type for '${key}': expected an integer, but got ${typeName(v)} instead.`, key, "invalid_type");
    }
    if (v < 1) {
      return err(400, `Invalid '${key}': integer below minimum value. Expected a value >= 1, but got ${v} instead.`, key, "integer_below_min_value");
    }
    maxTokens = v;
  }

  // -- stop -----------------------------------------------------------------
  let stop: string[] = [];
  if (body.stop !== undefined && body.stop !== null) {
    if (typeof body.stop === "string") {
      stop = body.stop.length > 0 ? [body.stop] : [];
    } else if (Array.isArray(body.stop)) {
      if (body.stop.length > 4) {
        return err(400, `Invalid 'stop': array too long. Expected an array with maximum length 4, but got an array with length ${body.stop.length} instead.`, "stop", "array_above_max_length");
      }
      for (let i = 0; i < body.stop.length; i++) {
        if (typeof body.stop[i] !== "string") {
          return err(400, `Invalid type for 'stop[${i}]': expected a string, but got ${typeName(body.stop[i])} instead.`, `stop[${i}]`, "invalid_type");
        }
      }
      stop = (body.stop as string[]).filter((s) => s.length > 0);
    } else {
      return err(400, `Invalid type for 'stop': expected a string or an array of strings, but got ${typeName(body.stop)} instead.`, "stop", "invalid_type");
    }
  }

  // -- response_format ------------------------------------------------------
  let jsonMode = false;
  if (body.response_format !== undefined && body.response_format !== null) {
    const rf = body.response_format;
    if (typeof rf !== "object" || Array.isArray(rf) || typeof (rf as Body).type !== "string") {
      return err(400, "Invalid 'response_format': expected an object with a 'type' of 'text' or 'json_object'.", "response_format", "invalid_type");
    }
    const rfType = (rf as Body).type as string;
    if (rfType === "json_object") {
      jsonMode = true;
      if (maxTokens !== null && maxTokens < JSON_MODE_MIN_TOKENS) {
        return err(
          400,
          `With response_format 'json_object', 'max_tokens' must be at least ${JSON_MODE_MIN_TOKENS} so the refusal can remain valid JSON. Got ${maxTokens}.`,
          "max_tokens",
          "integer_below_min_value"
        );
      }
    } else if (rfType === "json_schema") {
      return err(400, "response_format 'json_schema' is not supported by this model. Use 'json_object' to receive the refusal as {\"refusal\": true, \"reason\": \"...\"}.", "response_format", "unsupported_value");
    } else if (rfType !== "text") {
      return err(400, `Invalid value: '${rfType}'. Supported values are: 'text' and 'json_object'.`, "response_format", "invalid_value");
    }
  }

  // -- tools & friends ------------------------------------------------------
  // Never silently ignored: either the client said tool_choice 'none' (which
  // we can honor exactly — this model was never going to call one), or it's
  // an explicit 400.
  const tools = body.tools;
  if (tools !== undefined && tools !== null && !Array.isArray(tools)) {
    return err(400, `Invalid type for 'tools': expected an array, but got ${typeName(tools)} instead.`, "tools", "invalid_type");
  }
  const hasTools = Array.isArray(tools) && tools.length > 0;
  if (!hasTools && body.tool_choice !== undefined && body.tool_choice !== null) {
    return err(400, "Invalid 'tool_choice': 'tool_choice' is only allowed when 'tools' are specified.", "tool_choice", "invalid_parameter");
  }
  if (hasTools && body.tool_choice !== "none") {
    return err(
      400,
      `Tool calling is not supported: '${MODEL}' refuses every request and therefore never calls tools. Remove 'tools', or set tool_choice to 'none' to receive its refusal as plain content.`,
      "tools",
      "tools_not_supported"
    );
  }
  if (Array.isArray(body.functions) && body.functions.length > 0) {
    return err(400, `The legacy 'functions' parameter is not supported: '${MODEL}' refuses every request and never calls functions.`, "functions", "tools_not_supported");
  }
  if (body.function_call !== undefined && body.function_call !== null) {
    return err(400, "Invalid 'function_call': 'function_call' is only allowed when 'functions' are specified.", "function_call", "invalid_parameter");
  }

  // -- logprobs -------------------------------------------------------------
  if (body.logprobs === true) {
    return err(400, "'logprobs' is not supported by this model.", "logprobs", "unsupported_value");
  }
  if (body.top_logprobs !== undefined && body.top_logprobs !== null) {
    return err(400, "'top_logprobs' is not supported by this model.", "top_logprobs", "unsupported_value");
  }

  // -- seed / determinism ---------------------------------------------------
  let seed: number | null = null;
  if (body.seed !== undefined && body.seed !== null) {
    if (typeof body.seed !== "number" || !Number.isInteger(body.seed)) {
      return err(400, `Invalid type for 'seed': expected an integer, but got ${typeName(body.seed)} instead.`, "seed", "invalid_type");
    }
    seed = body.seed;
  }
  const deterministic = body.temperature === 0 || seed !== null;
  const seedKey = seed !== null ? `seed:${seed}` : "temp0";

  return {
    params: { messages, stream, includeUsage, maxTokens, stop, jsonMode, n, deterministic, seedKey },
  };
}
