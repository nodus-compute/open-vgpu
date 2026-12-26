#!/bin/sh
# Run an SGLang LLM and an SGLang embedding model on one GPU, each in its own VRAM slice.
# Usage: ./run.sh up | verify | down      (see README.md for the one-time CDI setup)
set -eu

GPU="${GPU:-0}"                  # index or UUID as listed by `nvidia-ctk cdi list`
LLM_PORT="${LLM_PORT:-30000}"
EMBED_PORT="${EMBED_PORT:-30001}"
READY_TIMEOUT="${READY_TIMEOUT:-900}"  # seconds; the first start downloads the models

# SGLang 0.5.23, the digest pinned in src/open_vgpu/serving.py.
IMAGE="lmsysorg/sglang@sha256:f7876bef696ccf9cf75a2bf7ccb82970f5fac577f082fb8ca95c9a59d2160eb5"
LLM_MODEL="Qwen/Qwen2.5-1.5B-Instruct"
LLM_REVISION="989aa7980e4cf806f80c7fef2b1adb7bc71aa306"
EMBED_MODEL="Qwen/Qwen3-Embedding-0.6B"
EMBED_REVISION="97b0c614be4d77ee51c0cef4e5f07c00f9eb65b3"

LLM=open-vgpu-sglang-llm
EMBED=open-vgpu-sglang-embeddings

# start <container> <slice> <host port> <SGLang arguments...>
start() {
  name=$1 slice=$2 port=$3
  shift 3
  # nvidia.com/gpu brings the device and driver libraries; open-vgpu.ai/slice adds the VRAM cap.
  docker run --detach --name "$name" --init \
    --device "nvidia.com/gpu=$GPU" --device "open-vgpu.ai/slice=$slice" \
    --read-only --tmpfs /tmp:rw,exec,nosuid,size=8g --shm-size 1g \
    --cap-drop ALL --security-opt no-new-privileges \
    --volume open-vgpu-sglang-models:/models \
    --env HF_HOME=/models --env HOME=/tmp --env XDG_CACHE_HOME=/tmp/cache \
    --publish "127.0.0.1:$port:8000" \
    --entrypoint python3 "$IMAGE" -m sglang.launch_server \
    --host 0.0.0.0 --port 8000 --dtype bfloat16 --disable-cuda-graph "$@"
}

wait_ready() {
  waited=0
  until curl -fsS --max-time 25 -o /dev/null "http://127.0.0.1:$2/health" 2>/dev/null; do
    if [ "$(docker inspect --format '{{.State.Running}}' "$1")" != true ] || [ "$waited" -ge "$READY_TIMEOUT" ]; then
      echo "error: $1 did not become ready; last log lines:" >&2
      docker logs --tail 40 "$1" >&2
      return 1
    fi
    sleep 5
    waited=$((waited + 5))
  done
  echo "$1 is ready on http://127.0.0.1:$2"
}

# The slice must report its cap as the whole GPU, and refuse an allocation larger than the cap.
# `docker exec` does not get the variables CDI added, so take them from the server process.
check_cap() {
  docker exec -i "$1" sh -c \
    'exec env $(tr "\0" "\n" </proc/1/environ | grep -E "^(LD_PRELOAD|VGPU_[A-Z_]+)=") python3 -' <<'PY'
import os, torch
cap = int(os.environ["VGPU_MEM_LIMIT_MB"])
total = torch.cuda.mem_get_info()[1] >> 20
assert total == cap, f"container sees {total} MiB, expected the {cap} MiB cap"
try:
    torch.empty((cap + 1) << 20, dtype=torch.uint8, device="cuda")
except torch.cuda.OutOfMemoryError:
    print(f"{os.environ['VGPU_NAME']}: sees {total} MiB, larger allocation refused")
else:
    raise SystemExit("allocation above the cap succeeded")
PY
}

post() {
  curl -fsS --max-time 120 -H 'Content-Type: application/json' -d "$2" "$1"
}

verify() {
  check_cap "$LLM"
  check_cap "$EMBED"

  out=$(mktemp -d)
  trap 'rm -rf "$out"' EXIT
  # Send both requests at once: the point is that the two models serve side by side.
  post "http://127.0.0.1:$LLM_PORT/v1/chat/completions" \
    '{"model":"llm","messages":[{"role":"user","content":"What is a GPU? One sentence."}],"max_tokens":64}' >"$out/llm" &
  llm_pid=$!
  post "http://127.0.0.1:$EMBED_PORT/v1/embeddings" \
    '{"model":"embeddings","input":"GPUs run many operations in parallel."}' >"$out/embeddings" &
  embed_pid=$!
  wait "$llm_pid"
  wait "$embed_pid"
  grep -q '"content"' "$out/llm" || { echo "error: no completion in the LLM response" >&2; return 1; }
  grep -q '"embedding"' "$out/embeddings" || { echo "error: no vector in the embeddings response" >&2; return 1; }
  echo "both models answered concurrent requests"
}

case "${1:-}" in
  up)
    start "$LLM" llm "$LLM_PORT" --model-path "$LLM_MODEL" --revision "$LLM_REVISION" \
      --served-model-name llm --context-length 4096 --mem-fraction-static 0.75
    start "$EMBED" embeddings "$EMBED_PORT" --model-path "$EMBED_MODEL" --revision "$EMBED_REVISION" \
      --served-model-name embeddings --is-embedding --context-length 4096 --mem-fraction-static 0.6
    wait_ready "$LLM" "$LLM_PORT"
    wait_ready "$EMBED" "$EMBED_PORT"
    ;;
  verify) verify ;;
  down) docker rm --force "$LLM" "$EMBED" ;;
  *) echo "usage: $0 up | verify | down" >&2; exit 2 ;;
esac
