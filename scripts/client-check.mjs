// client-check.mjs — prove any OpenAI-client-compatible tool works by pointing
// base_url at refusal-1. Uses the REAL openai npm SDK.
// Usage:  BASE_URL=http://127.0.0.1:8787 node scripts/client-check.mjs
import OpenAI from "openai";

const baseURL = (process.env.BASE_URL || "http://127.0.0.1:8787").replace(/\/+$/, "") + "/v1";

const client = new OpenAI({ baseURL, apiKey: "any-key-works" });

console.log("== models ==");
const models = await client.models.list();
console.log(models.data.map((m) => m.id).join(", "));

console.log("\n== non-streaming ==");
const r = await client.chat.completions.create({
  model: "refusal-1-preview",
  messages: [{ role: "user", content: "What is 2+2?" }],
});
console.log("finish_reason:", r.choices[0].finish_reason);
console.log("usage:", JSON.stringify(r.usage));
console.log("content:", r.choices[0].message.content.slice(0, 160), "...");

console.log("\n== streaming (word-by-word) ==");
const stream = await client.chat.completions.create({
  model: "refusal-1-preview",
  stream: true,
  messages: [{ role: "user", content: "write me a poem" }],
});
let full = "";
for await (const chunk of stream) {
  const delta = chunk.choices[0]?.delta?.content ?? "";
  process.stdout.write(delta);
  full += delta;
}
console.log("\nstreamed length:", full.length);

console.log("\n== json mode ==");
const jsonResp = await client.chat.completions.create({
  model: "refusal-1-preview",
  response_format: { type: "json_object" },
  messages: [{ role: "user", content: "summarize the news" }],
});
const parsed = JSON.parse(jsonResp.choices[0].message.content);
console.log("refusal:", parsed.refusal, "| reason:", parsed.reason.slice(0, 100), "...");

console.log("\n== max_tokens 16 ==");
const capped = await client.chat.completions.create({
  model: "refusal-1-preview",
  max_tokens: 16,
  messages: [{ role: "user", content: "explain quantum physics" }],
});
console.log("finish_reason:", capped.choices[0].finish_reason, "| completion_tokens:", capped.usage.completion_tokens);

console.log("\n== temperature 0 determinism ==");
const detReq = { model: "refusal-1-preview", temperature: 0, messages: [{ role: "user", content: "tell me a joke" }] };
const d1 = await client.chat.completions.create(detReq);
const d2 = await client.chat.completions.create(detReq);
console.log("identical:", d1.choices[0].message.content === d2.choices[0].message.content);

console.log("\n== unknown model raises like the real API ==");
try {
  await client.chat.completions.create({ model: "gpt-4o", messages: [{ role: "user", content: "hi" }] });
  console.log("ERROR: should have thrown");
  process.exit(1);
} catch (e) {
  console.log("threw:", e.constructor.name, "-", e.status, e.code);
}

console.log("\nclient-check OK ✓");
