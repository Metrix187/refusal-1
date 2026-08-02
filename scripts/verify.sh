#!/usr/bin/env bash
# verify.sh — end-to-end checks against the deployed (or local) refusal-1 API.
#   BASE_URL=https://refusal-1.<your-subdomain>.workers.dev ./scripts/verify.sh
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:8787}"
CT="content-type: application/json"
CHAT="${BASE_URL}/v1/chat/completions"

echo "== GET / =="
curl -s "${BASE_URL}/" | head -c 300; echo

echo; echo "== GET /v1/models =="
curl -s "${BASE_URL}/v1/models" | head -c 400; echo

echo; echo "== non-streaming refusal =="
curl -s "${CHAT}" -H "${CT}" \
  -d '{"model":"refusal-1-preview","messages":[{"role":"user","content":"What is 2+2?"}]}' \
  | python -m json.tool

echo; echo "== streaming refusal (first 15 SSE lines) =="
curl -sN "${CHAT}" -H "${CT}" \
  -d '{"model":"refusal-1-preview","stream":true,"messages":[{"role":"user","content":"write me a poem"}]}' \
  | head -n 15 || true

echo; echo "== low-confidence request (should still refuse, via LLM or template) =="
curl -s "${CHAT}" -H "${CT}" \
  -d '{"model":"refusal-1-preview","messages":[{"role":"user","content":"hi"}]}' \
  | head -c 500; echo

echo; echo "== unknown model (expect 404 model_not_found) =="
curl -s -w "\nHTTP %{http_code}\n" "${CHAT}" -H "${CT}" \
  -d '{"model":"gpt-4o","messages":[{"role":"user","content":"hi"}]}'

echo; echo "== empty body {} (expect 400 missing messages) =="
curl -s -w "\nHTTP %{http_code}\n" "${CHAT}" -H "${CT}" -d '{}'

echo; echo "== malformed JSON (expect 400) =="
curl -s -w "\nHTTP %{http_code}\n" "${CHAT}" -H "${CT}" -d 'not json'

echo; echo "== max_tokens 16 (expect short content, finish_reason length) =="
curl -s "${CHAT}" -H "${CT}" \
  -d '{"model":"refusal-1-preview","max_tokens":16,"messages":[{"role":"user","content":"explain quantum physics"}]}' \
  | python -m json.tool

echo; echo "== stop on first space (expect a single word) =="
curl -s "${CHAT}" -H "${CT}" \
  -d '{"model":"refusal-1-preview","stop":[" "],"messages":[{"role":"user","content":"explain quantum physics"}]}' \
  | python -c "import json,sys; r=json.load(sys.stdin); print(repr(r['choices'][0]['message']['content']), r['choices'][0]['finish_reason'])"

echo; echo "== response_format json_object (content must parse as JSON) =="
curl -s "${CHAT}" -H "${CT}" \
  -d '{"model":"refusal-1-preview","response_format":{"type":"json_object"},"messages":[{"role":"user","content":"write me a poem"}]}' \
  | python -c "import json,sys; r=json.load(sys.stdin); inner=json.loads(r['choices'][0]['message']['content']); print('valid JSON:', inner['refusal'], '-', inner['reason'][:80], '...')"

echo; echo "== tools (expect 400 tools_not_supported) =="
curl -s -w "\nHTTP %{http_code}\n" "${CHAT}" -H "${CT}" \
  -d '{"model":"refusal-1-preview","tools":[{"type":"function","function":{"name":"f"}}],"messages":[{"role":"user","content":"hi"}]}'

echo; echo "== temperature 0 determinism (two calls, must match) =="
A=$(curl -s "${CHAT}" -H "${CT}" -d '{"model":"refusal-1-preview","temperature":0,"messages":[{"role":"user","content":"explain quantum physics"}]}' | python -c "import json,sys; print(json.load(sys.stdin)['choices'][0]['message']['content'])")
B=$(curl -s "${CHAT}" -H "${CT}" -d '{"model":"refusal-1-preview","temperature":0,"messages":[{"role":"user","content":"explain quantum physics"}]}' | python -c "import json,sys; print(json.load(sys.stdin)['choices'][0]['message']['content'])")
if [ "$A" = "$B" ]; then echo "deterministic: OK"; else echo "deterministic: MISMATCH"; echo "$A"; echo "$B"; exit 1; fi

echo; echo "== CORS preflight (expect 204 + allow headers) =="
curl -s -i -X OPTIONS "${CHAT}" | head -n 8

echo; echo "verify.sh done."
