#!/usr/bin/env bash
set -uo pipefail

# Locate the prebuilt binary (the release tarball extracts into a versioned dir).
SERVER_BIN="$(find /app -type f -name llama-server | head -n1)"
if [[ -z "${SERVER_BIN}" ]]; then
  echo "llama-server binary not found in /app" >&2
  exit 1
fi
if [[ ! -f /app/model.gguf ]]; then
  echo "model.gguf not found" >&2
  exit 1
fi

PORT="${PORT:-8080}"
THREADS="${LLAMA_THREADS:-4}"

# Optional bearer auth for the public endpoint (set LLAMA_API_KEY in Railway env;
# mirror it to the worker's LLM_API_KEY secret). Keys are never in code.
API_KEY_ARGS=()
if [[ -n "${LLAMA_API_KEY:-}" ]]; then
  API_KEY_ARGS=(--api-key "${LLAMA_API_KEY}")
  echo "[refusal-1] API key auth enabled"
fi

echo "[refusal-1] starting llama-server on 0.0.0.0:${PORT} (model: gemma-3-270m-it Q4_K_M)"

start_server() {
  "${SERVER_BIN}" \
    --host 0.0.0.0 \
    --port "${PORT}" \
    --model /app/model.gguf \
    --ctx-size 2048 \
    --threads "${THREADS}" \
    --alias refusal-1-preview \
    "${API_KEY_ARGS[@]}" \
    "$@"
}

# The server runs in the foreground; if it exits non-zero at startup (e.g. the
# GGUF metadata lacks an embedded chat template), retry with llama.cpp's built-in
# gemma3 template before giving up.
if start_server --jinja --no-webui; then
  exit 0
fi

echo "[refusal-1] --jinja startup failed; retrying with built-in gemma3 chat template" >&2
if start_server --chat-template gemma3 --no-webui; then
  exit 0
fi

echo "[refusal-1] server exited" >&2
exit 1
