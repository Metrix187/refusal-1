#!/usr/bin/env bash
# verify.sh — end-to-end checks against the deployed (or local) refusal-1 API.
#   BASE_URL=https://refusal-1.<your-subdomain>.workers.dev ./scripts/verify.sh
set -euo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1:8787}"
CT="content-type: application/json"

echo "== GET / =="
curl -s "${BASE_URL}/" | head -c 300; echo

echo; echo "== GET /v1/models =="
curl -s "${BASE_URL}/v1/models" | head -c 400; echo

echo; echo "== non-streaming refusal =="
curl -s "${BASE_URL}/v1/chat/completions" -H "${CT}" \
  -d '{"model":"refusal-1-preview","messages":[{"role":"user","content":"What is 2+2?"}]}' \
  | python -m json.tool

echo; echo "== streaming refusal (first 15 SSE lines) =="
curl -sN "${BASE_URL}/v1/chat/completions" -H "${CT}" \
  -d '{"model":"refusal-1-preview","stream":true,"messages":[{"role":"user","content":"write me a poem"}]}' \
  | head -n 15 || true

echo; echo "== low-confidence request (should still refuse, via LLM or template) =="
curl -s "${BASE_URL}/v1/chat/completions" -H "${CT}" \
  -d '{"model":"refusal-1-preview","messages":[{"role":"user","content":"hi"}]}' \
  | head -c 500; echo

echo; echo "verify.sh done."
