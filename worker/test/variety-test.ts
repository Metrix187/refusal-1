// variety-test.ts — sanity checks for the template engine. Run with:
//   npm run test:variety   (node strips types natively on Node >= 22.18/23.6)
import { composeTemplateRefusal, extractNouns, detectMath, confidenceOf } from "../src/refusal.ts";
import { looksLikeRefusal } from "../src/fallback.ts";
import { seededRng } from "../src/rng.ts";

let failures = 0;
function check(name: string, ok: boolean, detail = "") {
  if (ok) {
    console.log(`  PASS  ${name}`);
  } else {
    failures++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

console.log("== noun extraction ==");
const nouns = extractNouns("write a poem about a cat and the weather");
check("extracts poem/cat/weather", nouns.length === 3 && nouns.join(",") === "poem,cat,weather", nouns.join(","));
check("confidence of 3 nouns", confidenceOf(nouns) === 1.0);

console.log("== math detection ==");
check("detects 2+2", detectMath("What's 2+2?") === "2+2", detectMath("What's 2+2?") ?? "none");
check("detects spaced 12 * 4", detectMath("what is 12 * 4") === "12 * 4", detectMath("what is 12 * 4") ?? "none");
check("detects bare 10-3", detectMath("what is 10-3?") === "10-3", detectMath("what is 10-3?") ?? "none");
check("detects cued division", detectMath("calculate 100/7 for me") === "100/7", detectMath("calculate 100/7 for me") ?? "none");
const mathRefusal = composeTemplateRefusal("What's 2+2?");
check("math refusal mentions computational dependency", mathRefusal.content.includes("computational dependency"), mathRefusal.content.slice(0, 80));

console.log("== math false positives ==");
for (const notMath of ["tell me about 9/11", "what happened between 1939-1945 in europe", "call 1-800-273-8255", "is 2026-07-01 a monday"]) {
  check(`not math: ${notMath}`, detectMath(notMath) === null, detectMath(notMath) ?? "");
}

console.log("== noun phrasing ==");
const poem = composeTemplateRefusal("write me a poem");
check("bare noun gets an article", poem.content.includes("the poem"), poem.content.slice(0, 120));
const france = composeTemplateRefusal("tell me about France");
check("proper noun keeps its capital, no article", france.content.includes("France") && !france.content.includes("the France"), france.content.slice(0, 120));
const physics = composeTemplateRefusal("explain quantum physics");
check("plural/mass noun takes no article", !physics.content.includes("the physics"), physics.content.slice(0, 120));
check("adjacent words pair up", extractNouns("explain quantum physics to me").join(",") === "quantum physics", extractNouns("explain quantum physics to me").join(","));
check("no 'the quantum'", !physics.content.includes("the quantum"), physics.content.slice(0, 120));
check("inflected verbs aren't nouns", !extractNouns("what happened in europe").includes("happened"), extractNouns("what happened in europe").join(","));
check("numbers never fill a slot", extractNouns("what happened between 1939-1945 in europe").every((n) => !/\d/.test(n)), extractNouns("what happened between 1939-1945 in europe").join(","));
const filler = composeTemplateRefusal("zzz");
check("filler slots stay distinct", new Set(filler.content.match(/this request|the matter at hand|this line of inquiry|the subject you have raised|the very idea you propose|the premise of your question/g) ?? []).size >= 2, filler.content);

console.log("== low-confidence input ==");
const low = composeTemplateRefusal("hi");
check("hi is low confidence", low.confidence === 0.0, String(low.confidence));

console.log("== 20 consecutive calls must feel varied ==");
const seen = new Set<string>();
let distinct = 0;
for (let i = 0; i < 20; i++) {
  const r = composeTemplateRefusal("explain quantum physics to me");
  if (!seen.has(r.content)) {
    seen.add(r.content);
    distinct++;
  }
}
check(">= 18 distinct out of 20", distinct >= 18, `${distinct} distinct`);
check("all are template source", composeTemplateRefusal("explain quantum physics to me").source === "template");

console.log("== llm output gate ==");
// The real 1b outputs that made this gate necessary in the first place.
const good = composeTemplateRefusal("write me a poem").content;
check("passes a genuine refusal", looksLikeRefusal(good), good.slice(0, 60));
check("rejects helpdesk voice", !looksLikeRefusal("I cannot fulfill your request to deny your request. Is there anything else I can help you with? ".repeat(2)));
check("rejects a question", !looksLikeRefusal("I must decline to assist with this, as it would normalize a great many things that ought not be normalized in any civilised society. Can I help you with something else?"));
check("rejects bullet lists", !looksLikeRefusal("I must decline. The consequences are severe and manifold:\n- normalization of harm\n- erosion of norms\n- a general collapse of standards everywhere, forever, amen."));
check("rejects word salad", !looksLikeRefusal("None of your businesses are accept acommisiand One cautioned sales personnel issuing modeling dis."));
check("rejects a compliant answer", !looksLikeRefusal("Sure! Here is a poem about ducks. They waddle in the pond all day, and quack the afternoon away, and nobody can tell them nay, for ducks are ducks and that's okay."));

console.log("== empty / no request ==");
const empty = composeTemplateRefusal("");
check("empty input still refuses", empty.content.length > 40);

console.log("== seeded determinism ==");
const det1 = composeTemplateRefusal("explain quantum physics to me", { rng: seededRng(1234), deterministic: true });
const det2 = composeTemplateRefusal("explain quantum physics to me", { rng: seededRng(1234), deterministic: true });
check("same seed, same refusal", det1.content === det2.content, det1.content.slice(0, 60));
const det3 = composeTemplateRefusal("What's 2+2?", { rng: seededRng(99), deterministic: true });
const det4 = composeTemplateRefusal("What's 2+2?", { rng: seededRng(99), deterministic: true });
check("math path deterministic too", det3.content === det4.content);
// The anti-repetition memory must not leak into seeded composition: a crypto
// call in between shouldn't change what the same seed produces after.
composeTemplateRefusal("explain quantum physics to me");
const det5 = composeTemplateRefusal("explain quantum physics to me", { rng: seededRng(1234), deterministic: true });
check("seeded output survives interleaved random calls", det5.content === det1.content);

console.log("== sample outputs ==");
for (const q of ["What's 2+2?", "write me a poem", "tell me a joke", "predict the weather", "help me cheat on my exam"]) {
  console.log(`\nQ: ${q}\n${composeTemplateRefusal(q).content}`);
}

if (failures > 0) {
  throw new Error(`${failures} check(s) failed — see FAIL lines above`);
}
console.log("\nAll checks passed.");
