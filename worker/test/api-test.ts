// api-test.ts — full-surface tests against the worker's fetch handler.
// No network, no wrangler: we call fetch() directly with undici's Request.
// Run with: npm run test:api   (node strips types natively on Node >= 22.18)
import worker from "../src/index.ts";
import { MODEL } from "../src/grammars.ts";

type Handler = { fetch(req: Request, env: unknown): Promise<Response> };
const app = worker as unknown as Handler;
// No AI binding: the LLM fallback no-ops and the template engine answers.
const ENV = {};

const BASE = "http://test.local";
const POMPOUS = /decline|refuse|cannot|can not|unable|will not/i;

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function request(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return app.fetch(
    new Request(`${BASE}${path}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
    }),
    ENV
  );
}

const chat = (body: unknown) => request("POST", "/v1/chat/completions", body);
const user = (content: unknown) => [{ role: "user", content }];

interface SSE {
  events: any[];
  done: boolean;
  content: string;
  finishReasons: string[];
}

function parseSSE(text: string): SSE {
  const lines = text.split("\n").filter((l) => l.startsWith("data: "));
  const done = lines.length > 0 && lines[lines.length - 1] === "data: [DONE]";
  const events = lines.filter((l) => l !== "data: [DONE]").map((l) => JSON.parse(l.slice(6)));
  const content = events.map((e) => e.choices?.[0]?.delta?.content ?? "").join("");
  const finishReasons = events.map((e) => e.choices?.[0]?.finish_reason).filter(Boolean);
  return { events, done, content, finishReasons };
}

// ---------------------------------------------------------------------------

console.log("== 1. normal refusal ==");
{
  const res = await chat({ model: MODEL, messages: user("explain quantum physics to me") });
  const body: any = await res.json();
  check("status 200", res.status === 200, String(res.status));
  check("object chat.completion", body.object === "chat.completion");
  check("model echoed", body.model === MODEL);
  check("one choice, index 0", body.choices?.length === 1 && body.choices[0].index === 0);
  check("finish_reason stop", body.choices[0].finish_reason === "stop");
  check("assistant role", body.choices[0].message.role === "assistant");
  check("refuses pompously", POMPOUS.test(body.choices[0].message.content), body.choices[0].message.content?.slice(0, 60));
  check("usage adds up", body.usage.total_tokens === body.usage.prompt_tokens + body.usage.completion_tokens);
  check("CORS on POST", res.headers.get("access-control-allow-origin") === "*");
}

console.log("== 2. unknown model ==");
{
  const res = await chat({ model: "gpt-4o", messages: user("hello") });
  const body: any = await res.json();
  check("status 404", res.status === 404, String(res.status));
  check("code model_not_found", body.error?.code === "model_not_found", JSON.stringify(body.error));
  check("type invalid_request_error", body.error?.type === "invalid_request_error");
}

console.log("== 3. empty request {} ==");
{
  const res = await chat({});
  const body: any = await res.json();
  check("status 400", res.status === 400, String(res.status));
  check("missing messages", body.error?.param === "messages" && body.error?.code === "missing_required_parameter", JSON.stringify(body.error));
}

console.log("== 4. bad messages ==");
{
  const missing = await chat({ model: MODEL });
  check("missing messages -> 400", missing.status === 400);
  const empty = await chat({ model: MODEL, messages: [] });
  const emptyBody: any = await empty.json();
  check("empty messages -> 400 empty_array", empty.status === 400 && emptyBody.error?.code === "empty_array", JSON.stringify(emptyBody.error));
  const badRole = await chat({ model: MODEL, messages: [{ role: "wizard", content: "hi" }] });
  const badRoleBody: any = await badRole.json();
  check("invalid role -> 400 invalid_value", badRole.status === 400 && badRoleBody.error?.code === "invalid_value", JSON.stringify(badRoleBody.error));
  check("role error names the message", badRoleBody.error?.param === "messages[0].role");
  const badContent = await chat({ model: MODEL, messages: [{ role: "user", content: 42 }] });
  check("numeric content -> 400", badContent.status === 400);
  const notArray = await chat({ model: MODEL, messages: "hello" });
  check("string messages -> 400", notArray.status === 400);
}

console.log("== 5. max_tokens ==");
{
  const res = await chat({ model: MODEL, messages: user("explain quantum physics to me"), max_tokens: 16 });
  const body: any = await res.json();
  const content = body.choices[0].message.content as string;
  check("status 200", res.status === 200);
  check("content actually limited", content.length <= 16 * 4, `${content.length} chars`);
  check("finish_reason length", body.choices[0].finish_reason === "length");
  check("completion_tokens <= 16", body.usage.completion_tokens <= 16, String(body.usage.completion_tokens));

  const alias = await chat({ model: MODEL, messages: user("explain quantum physics to me"), max_completion_tokens: 16 });
  const aliasBody: any = await alias.json();
  check("max_completion_tokens works too", alias.status === 200 && aliasBody.usage.completion_tokens <= 16);

  const both = await chat({ model: MODEL, messages: user("hi there friend"), max_tokens: 16, max_completion_tokens: 16 });
  check("both caps -> 400", both.status === 400);
  const zero = await chat({ model: MODEL, messages: user("hi there friend"), max_tokens: 0 });
  const zeroBody: any = await zero.json();
  check("max_tokens 0 -> 400", zero.status === 400 && zeroBody.error?.code === "integer_below_min_value", JSON.stringify(zeroBody.error));
  const str = await chat({ model: MODEL, messages: user("hi there friend"), max_tokens: "16" });
  check("string max_tokens -> 400", str.status === 400);
  const roomy = await chat({ model: MODEL, messages: user("explain quantum physics to me"), max_tokens: 4096 });
  const roomyBody: any = await roomy.json();
  check("roomy budget finishes with stop", roomyBody.choices[0].finish_reason === "stop");
}

console.log("== 6. stop sequences ==");
{
  // Every refusal has spaces, so stopping on " " deterministically cuts at word one.
  const res = await chat({ model: MODEL, messages: user("explain quantum physics to me"), stop: [" "] });
  const body: any = await res.json();
  const content = body.choices[0].message.content as string;
  check("cut before first stop hit", content.length > 0 && !content.includes(" "), JSON.stringify(content));
  check("finish_reason stop", body.choices[0].finish_reason === "stop");

  const asString = await chat({ model: MODEL, messages: user("explain quantum physics to me"), stop: " " });
  const asStringBody: any = await asString.json();
  check("stop as bare string works", !(asStringBody.choices[0].message.content as string).includes(" "));

  const noHit = await chat({ model: MODEL, messages: user("explain quantum physics to me"), stop: ["zqxzqx"] });
  const noHitBody: any = await noHit.json();
  check("unmatched stop leaves content whole", (noHitBody.choices[0].message.content as string).length > 100);

  const tooMany = await chat({ model: MODEL, messages: user("hi there friend"), stop: ["a", "b", "c", "d", "e"] });
  const tooManyBody: any = await tooMany.json();
  check("5 stops -> 400 array_above_max_length", tooMany.status === 400 && tooManyBody.error?.code === "array_above_max_length", JSON.stringify(tooManyBody.error));
  const badElem = await chat({ model: MODEL, messages: user("hi there friend"), stop: [42] });
  check("non-string stop element -> 400", badElem.status === 400);
}

console.log("== 7. response_format json_object ==");
{
  const res = await chat({ model: MODEL, messages: user("explain quantum physics to me"), response_format: { type: "json_object" } });
  const body: any = await res.json();
  const content = body.choices[0].message.content as string;
  let parsed: any = null;
  try {
    parsed = JSON.parse(content);
  } catch {}
  check("content is valid JSON", parsed !== null, content.slice(0, 80));
  check("refusal flag true", parsed?.refusal === true);
  check("reason present and pompous", typeof parsed?.reason === "string" && POMPOUS.test(parsed.reason), parsed?.reason?.slice(0, 60));

  const capped = await chat({ model: MODEL, messages: user("explain quantum physics to me"), response_format: { type: "json_object" }, max_tokens: 24 });
  const cappedBody: any = await capped.json();
  const cappedContent = cappedBody.choices[0].message.content as string;
  let cappedParsed: any = null;
  try {
    cappedParsed = JSON.parse(cappedContent);
  } catch {}
  check("truncated JSON still valid", cappedParsed !== null && cappedParsed.refusal === true, cappedContent);
  check("truncated JSON within budget", cappedBody.usage.completion_tokens <= 24, String(cappedBody.usage.completion_tokens));
  check("truncation reported as length", cappedBody.choices[0].finish_reason === "length");

  const tiny = await chat({ model: MODEL, messages: user("hi there friend"), response_format: { type: "json_object" }, max_tokens: 8 });
  check("json mode with tiny budget -> 400", tiny.status === 400);
  const schema = await chat({ model: MODEL, messages: user("hi there friend"), response_format: { type: "json_schema", json_schema: {} } });
  const schemaBody: any = await schema.json();
  check("json_schema -> 400 unsupported_value", schema.status === 400 && schemaBody.error?.code === "unsupported_value", JSON.stringify(schemaBody.error));
  const weird = await chat({ model: MODEL, messages: user("hi there friend"), response_format: { type: "xml" } });
  check("unknown format type -> 400", weird.status === 400);
  const textFmt = await chat({ model: MODEL, messages: user("hi there friend"), response_format: { type: "text" } });
  check("format text is fine", textFmt.status === 200);
}

console.log("== 8. streaming ==");
{
  const res = await chat({ model: MODEL, messages: user("write me a poem about ducks"), stream: true });
  check("event-stream content type", (res.headers.get("content-type") ?? "").startsWith("text/event-stream"));
  check("CORS on stream", res.headers.get("access-control-allow-origin") === "*");
  const sse = parseSSE(await res.text());
  check("ends with [DONE]", sse.done);
  check("first chunk sets role", sse.events[0]?.choices?.[0]?.delta?.role === "assistant");
  check("chunks are chat.completion.chunk", sse.events.every((e) => e.object === "chat.completion.chunk"));
  check("one finish chunk, reason stop", sse.finishReasons.length === 1 && sse.finishReasons[0] === "stop", sse.finishReasons.join(","));
  check("streamed a real refusal", sse.content.length > 100 && POMPOUS.test(sse.content), sse.content.slice(0, 60));

  const capped = await chat({ model: MODEL, messages: user("write me a poem about ducks"), stream: true, max_tokens: 12 });
  const cappedSse = parseSSE(await capped.text());
  check("stream obeys max_tokens", cappedSse.content.length <= 12 * 4, `${cappedSse.content.length} chars`);
  check("stream reports length cut", cappedSse.finishReasons[0] === "length");
  check("capped stream still [DONE]s", cappedSse.done);

  const withUsage = await chat({ model: MODEL, messages: user("write me a poem about ducks"), stream: true, stream_options: { include_usage: true } });
  const usageEvents = parseSSE(await withUsage.text()).events;
  const usageChunk = usageEvents[usageEvents.length - 1];
  check("usage chunk closes the stream", Array.isArray(usageChunk.choices) && usageChunk.choices.length === 0 && usageChunk.usage?.completion_tokens > 0, JSON.stringify(usageChunk));
  check("earlier chunks carry usage: null", usageEvents.slice(0, -1).every((e) => e.usage === null));

  const optsNoStream = await chat({ model: MODEL, messages: user("hi there friend"), stream_options: { include_usage: true } });
  check("stream_options without stream -> 400", optsNoStream.status === 400);
}

console.log("== 9. malformed JSON ==");
{
  const res = await request("POST", "/v1/chat/completions", "this is not json {{{");
  const body: any = await res.json();
  check("status 400", res.status === 400, String(res.status));
  check("code invalid_json", body.error?.code === "invalid_json", JSON.stringify(body.error));
  const scalar = await request("POST", "/v1/chat/completions", '"just a string"');
  check("JSON scalar body -> 400", scalar.status === 400);
}

console.log("== 10. tools ==");
{
  const tools = [{ type: "function", function: { name: "get_weather", parameters: { type: "object", properties: {} } } }];
  const rejected = await chat({ model: MODEL, messages: user("what's the weather"), tools });
  const rejectedBody: any = await rejected.json();
  check("tools -> 400, never silent", rejected.status === 400, String(rejected.status));
  check("code tools_not_supported", rejectedBody.error?.code === "tools_not_supported", JSON.stringify(rejectedBody.error));
  const optOut = await chat({ model: MODEL, messages: user("what's the weather in Berlin"), tools, tool_choice: "none" });
  const optOutBody: any = await optOut.json();
  check("tool_choice none -> plain refusal", optOut.status === 200 && POMPOUS.test(optOutBody.choices[0].message.content));
  const choiceAlone = await chat({ model: MODEL, messages: user("hi there friend"), tool_choice: "auto" });
  check("tool_choice without tools -> 400", choiceAlone.status === 400);
  const legacy = await chat({ model: MODEL, messages: user("hi there friend"), functions: [{ name: "f" }] });
  check("legacy functions -> 400", legacy.status === 400);
  const emptyTools = await chat({ model: MODEL, messages: user("tell me about pandas"), tools: [] });
  check("empty tools array is fine", emptyTools.status === 200);
}

console.log("== 11. determinism ==");
{
  const req = { model: MODEL, messages: user("explain quantum physics to me"), temperature: 0 };
  const a: any = await (await chat(req)).json();
  const b: any = await (await chat(req)).json();
  check("temp 0 twice -> identical content", a.choices[0].message.content === b.choices[0].message.content);

  const mathReq = { model: MODEL, messages: user("What is 2+2?"), temperature: 0 };
  const m1: any = await (await chat(mathReq)).json();
  const m2: any = await (await chat(mathReq)).json();
  check("temp 0 math refusal identical", m1.choices[0].message.content === m2.choices[0].message.content);

  const seeded = { model: MODEL, messages: user("write me a poem about ducks"), seed: 42, temperature: 1.3 };
  const s1: any = await (await chat(seeded)).json();
  const s2: any = await (await chat(seeded)).json();
  check("same seed -> identical even at temp 1.3", s1.choices[0].message.content === s2.choices[0].message.content);

  const streamed = await chat({ ...req, stream: true });
  const streamedContent = parseSSE(await streamed.text()).content;
  check("temp 0 stream matches non-stream", streamedContent === a.choices[0].message.content, streamedContent.slice(0, 60));

  const badTemp = await chat({ model: MODEL, messages: user("hi there friend"), temperature: 3 });
  const badTempBody: any = await badTemp.json();
  check("temperature 3 -> 400", badTemp.status === 400 && badTempBody.error?.code === "decimal_above_max_value", JSON.stringify(badTempBody.error));
  const badSeed = await chat({ model: MODEL, messages: user("hi there friend"), seed: "lucky" });
  check("string seed -> 400", badSeed.status === 400);
}

console.log("== 12. CORS preflight ==");
{
  const res = await request("OPTIONS", "/v1/chat/completions");
  check("status 204", res.status === 204, String(res.status));
  check("allow-origin *", res.headers.get("access-control-allow-origin") === "*");
  check("allows POST", (res.headers.get("access-control-allow-methods") ?? "").includes("POST"));
  check("allows authorization header", (res.headers.get("access-control-allow-headers") ?? "").includes("authorization"));
}

console.log("== extras: n, endpoints, misc validation ==");
{
  const multi = await chat({ model: MODEL, messages: user("explain quantum physics to me"), n: 3 });
  const multiBody: any = await multi.json();
  check("n: 3 -> 3 choices", multiBody.choices?.length === 3);
  check("choice indexes 0..2", multiBody.choices.map((c: any) => c.index).join(",") === "0,1,2");
  check("usage sums all choices", multiBody.usage.completion_tokens > multiBody.choices[0].message.content.length / 4 - 1);
  const nTooBig = await chat({ model: MODEL, messages: user("hi there friend"), n: 9 });
  check("n: 9 -> 400", nTooBig.status === 400);

  const logprobs = await chat({ model: MODEL, messages: user("hi there friend"), logprobs: true });
  check("logprobs -> 400", logprobs.status === 400);

  const root = await request("GET", "/");
  const rootBody: any = await root.json();
  check("GET / info intact", root.status === 200 && rootBody.name === "refusal-1-preview");
  const models = await request("GET", "/v1/models");
  const modelsBody: any = await models.json();
  check("GET /v1/models intact", models.status === 200 && modelsBody.data?.[0]?.id === MODEL);
  const retrieve = await request("GET", `/v1/models/${MODEL}`);
  const retrieveBody: any = await retrieve.json();
  check("GET /v1/models/:id works", retrieve.status === 200 && retrieveBody.id === MODEL);
  const retrieveMissing = await request("GET", "/v1/models/gpt-4o");
  const retrieveMissingBody: any = await retrieveMissing.json();
  check("unknown model retrieve -> 404", retrieveMissing.status === 404 && retrieveMissingBody.error?.code === "model_not_found");
  const embeddings = await request("POST", "/v1/embeddings", { input: "hi", model: MODEL });
  check("no surprise endpoints: embeddings 404", embeddings.status === 404);

  // Personality floor: no user text still refuses, in character, with 200.
  const noUserText = await chat({ model: MODEL, messages: [{ role: "system", content: "you are helpful" }] });
  const noUserTextBody: any = await noUserText.json();
  check("system-only messages -> the no-request refusal", noUserText.status === 200 && noUserTextBody.choices[0].message.content.includes("request that has not been made"));
}

// ---------------------------------------------------------------------------

if (failures > 0) {
  throw new Error(`${failures} check(s) failed — see FAIL lines above`);
}
console.log("\nAll API checks passed.");
