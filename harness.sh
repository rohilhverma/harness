#!/usr/bin/env bash
# Starts the harness in its own folder, ~/harness-play, creating it if needed; the harness starts the
# C++ sidecar itself. Usage: harness.sh [--resume <conversation-id>]
# HARNESS_FOLDER, SIDECAR_EXECUTABLE and LLAMA_MODEL_PATH, when set, override the defaults below.
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
folder="${HARNESS_FOLDER:-$HOME/harness-play}"
export SIDECAR_EXECUTABLE="${SIDECAR_EXECUTABLE:-$repo/notes/c/build-release/harness-sidecar}"
export LLAMA_MODEL_PATH="${LLAMA_MODEL_PATH:-$HOME/models/qwen2.5-coder-7b/Qwen2.5-Coder-7B-Instruct-Q4_K_M.gguf}"

mkdir -p "$folder"
cd "$folder"
exec node "$repo/ts/src/dependencies/node_modules/tsx/dist/cli.mjs" \
  --tsconfig "$repo/ts/tsconfig.json" "$repo/ts/main.ts" "$@"
