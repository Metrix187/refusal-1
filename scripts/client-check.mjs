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

console.log("\nclient-check OK ✓");
