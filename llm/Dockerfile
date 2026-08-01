# refusal-1 LLM fallback — llama.cpp server on CPU, Gemma 3 270M Q4_K_M.
# ~250 MB model, ~300-400 MB RSS. Build args override model/release (no secrets in code).

FROM ubuntu:22.04

ARG LLAMA_RELEASE=b10221
ARG MODEL_URL=https://huggingface.co/bartowski/google_gemma-3-270m-it-GGUF/resolve/main/google_gemma-3-270m-it-Q4_K_M.gguf

ENV DEBIAN_FRONTEND=noninteractive

# Minimal runtime deps for the prebuilt binary.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Prebuilt llama.cpp server (no compile step -> fast builds, tiny image).
RUN curl -fsSL -o /tmp/llama.tar.gz \
      "https://github.com/ggml-org/llama.cpp/releases/download/${LLAMA_RELEASE}/llama-${LLAMA_RELEASE}-bin-ubuntu-x64.tar.gz" \
    && tar xzf /tmp/llama.tar.gz -C /app && rm /tmp/llama.tar.gz

# Model baked in at build time.
RUN curl -fsSL -o /app/model.gguf "${MODEL_URL}"

COPY entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh

ENV PORT=8080
EXPOSE 8080

ENTRYPOINT ["/app/entrypoint.sh"]
