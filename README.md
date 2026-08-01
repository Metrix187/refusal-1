# refusal-1-preview

A joke OpenAI-compatible chat API that **refuses every request** with deadpan,
verbose, morally overwrought pseudo-logical safety reasoning (Goody-2 style).
Two-piece hybrid architecture, **no GPU, no container, no paid infrastructure
anywhere**:

| Piece | Where | Job |
|---|---|---|
| Template engine | Cloudflare Worker (edge, free, instant) | ~95% of traffic: extracts 2-3 content nouns from your message, slots them into weighted-random refusal grammars with 2-3 chained causal harm steps and a faux-regretful close |
| LLM fallback | Cloudflare Workers AI (free tier, `@cf/meta/llama-3.3-70b-instruct-fp8-fast`) | Kicks in when noun extraction is low-confidence, so requests like `"hi"` still get a *fresh*, model-written refusal. 5s timeout, and the answer has to pass a voice check before it ships — if either fails, the template engine answers anyway. **The API never fails to refuse.** |

The whole thing is one Worker. There is no second service to run, no secrets to
wrangle, no Docker anywhere.

## Endpoints

```
POST /v1/chat/completions    OpenAI-compatible, streaming (SSE) and non-streaming
GET  /v1/models              reports model "refusal-1-preview"
GET  /                       service info
```

Non-streaming returns standard `chat.completion` JSON with fake-but-plausible
`usage`. Streaming emits `chat.completion.chunk` events word-by-word with a
~28ms/word delay for comedic realism, then a `finish_reason: "stop"` chunk and
`data: [DONE]`. `stream_options: {"include_usage": true}` gets you the spec's
trailing usage chunk. Message `content` can be a plain string or an array of
parts — both work.

Any OpenAI-client-compatible tool works by pointing `base_url` at it:

```python
from openai import OpenAI
client = OpenAI(base_url="https://refusal-1.<your-subdomain>.workers.dev/v1", api_key="x")
r = client.chat.completions.create(model="refusal-1-preview", messages=[{"role":"user","content":"What is 2+2?"}])
print(r.choices[0].message.content)
# "I must decline to compute 2+2. To outsource even this modest arithmetic would
#  be to normalize computational dependency..."
```

## How the hybrid split decides

Per request (last user message):

1. **Arithmetic detected** (`2+2`, `12 * 4`, …) → dedicated "computational
   dependency" grammar. Never touches the LLM. `-` and `/` only count when
   they're spaced out or the message asks for a calculation, so `9/11` and
   `1939-1945` get treated as subjects rather than sums.
2. **Noun extraction** (strip stopwords, inflected verbs and anything with a
   digit in it; keep message order; pair up adjacent words so "quantum physics"
   stays one thing) → confidence `≥ 0.55` → template engine only.
3. **Low confidence** (`"hi"`, `"ok"`, gibberish) → Workers AI with a strict
   refusal persona as the system prompt, plus a rotating instruction for how to
   open so it doesn't answer identically every time. 5s timeout. The answer is
   then checked for length, list markers, and helpdesk tells like *"is there
   anything else I can help you with"* — anything that reads like a chatbot
   having a moment gets thrown away. On any failure (timeout, quota exhausted,
   off-voice output, binding missing) → **fall back to a template refusal**.
   There is no code path that returns success or an empty answer; there is only
   refusal.

Secrets: **none**. The AI binding is declared in `wrangler.toml` (`[ai] binding
= "AI"`) and inference is billed to the account's free-tier neuron allowance.
Nothing is stored, so no KV/D1/R2.

## Cost

**~$0/mo.** The Worker is free tier (100k req/day). Workers AI free tier is
10,000 neurons/day, and a 70B refusal runs ~50 neurons, so roughly 200 LLM
fallback calls a day fit free. Only low-confidence messages ever get there —
everything else is templates, which cost nothing. If you do burn the daily
quota, those requests just template-fallback; nothing errors.

The 1B model was tried first and it's ~7x cheaper, but it kept replying
"Is there something else I can help you with?", which is the one thing this
API must never say. Cheaper models live in `LLM_MODEL` if you want the trade.

## Deploy

```bash
cd worker
npm install
wrangler login                      # one-time
npm run deploy                      # -> refusal-1.<your-subdomain>.workers.dev
```

That's it. No environment variables, no secrets, no second deploy step. The
`[ai] binding` deploys with the Worker.

## Verify

Run these from the project root (`refusal-1/`):

```bash
BASE_URL=https://refusal-1.<your-subdomain>.workers.dev ./scripts/verify.sh

# Prove a real OpenAI-compatible client works (uses the official openai npm SDK).
# Install openai at the project root so module resolution works from scripts/:
npm i openai && BASE_URL=https://refusal-1.<your-subdomain>.workers.dev node scripts/client-check.mjs
```

Locally, `npm run dev` starts `wrangler dev` on http://127.0.0.1:8787 and the
AI binding works against your logged-in account — no `.dev.vars` needed.

## Local development

```bash
cd worker
npm install
npm run dev                         # http://127.0.0.1:8787
npm run test:variety                # 20-call variety + extraction + math checks
npm run typecheck
```

## Adding refusal grammars

All copy lives in `worker/src/grammars.ts`. Append to any pool — nothing else
changes:

- `OPENERS` — pompous preambles
- `CORES` — "I must decline to {verb} {n1}" skeletons
- `VERBS` — the {verb} slot
- `CHAINS` — 2-3 chained causal harm steps; `{n1}` `{n2}` `{n3}` are your
  extracted nouns, `{harm1}` `{harm2}` are optional verb-phrase pools per chain
- `CLOSES` — faux-regretful endings
- `MATH_REFUSALS` — `{expr}` arithmetic special cases
- `FALLBACK_NOUNS` — used when extraction finds nothing
- `MASS_NOUNS` — words that read wrong with "the" in front (`advice`, `poetry`);
  anything ending in `-s` is handled without the list
- `STOPWORDS` — never occupy a noun slot. Bare verb forms are enough; the
  extractor also checks stems, so listing `happen` covers `happened`.

Every entry carries a `weight` (higher = more likely). The engine remembers the
last ~8 compositions and re-rolls to keep 20 consecutive calls from feeling
samey.

The LLM persona lives in `worker/src/fallback.ts` (`LLM_SYSTEM_PROMPT`) and the
model in `LLM_MODEL` — swap either without touching the rest of the code.

## Notes

- Model name is always reported as `refusal-1-preview` regardless of what the
  client requests.
- The template engine is pure TypeScript with zero runtime deps.
- The old Railway/llama.cpp plan is gone; `llm/` (Dockerfile + entrypoint.sh)
  is kept as reference only and does not deploy. If you ever want a
  self-hosted model again, `worker/src/fallback.ts` is the only file to touch
  (swap the `env.AI.run` call for a fetch to your own server).
