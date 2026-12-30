#!/bin/sh
# Fast 1-command local verification runner for open-vgpu contributors.
# Runs on macOS and Linux without requiring an NVIDIA GPU or external pip packages.
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ROOT=$(cd "$HERE/.." && pwd)
cd "$ROOT"

FULL_MODE=0
BASE_REF=""

while [ $# -gt 0 ]; do
  case "$1" in
    --full)
      FULL_MODE=1
      shift
      ;;
    --base)
      if [ $# -lt 2 ]; then
        echo "error: --base requires a git ref argument" >&2
        exit 2
      fi
      BASE_REF="$2"
      shift 2
      ;;
    -h|--help)
      cat <<'EOF'
Usage: ./tools/check.sh [--full] [--base <git-ref>]

Options:
  --full         Run full Python unittest discovery plus available C11, Rust, Go, and Node suites
  --base <ref>   Git base ref for affected-test selection (default: origin/main or main)
  -h, --help     Show this help message
EOF
      exit 0
      ;;
    *)
      echo "error: unknown argument '$1' (try ./tools/check.sh --help)" >&2
      exit 2
      ;;
  esac
done

if [ -x "$ROOT/.venv/bin/python" ]; then
  PYTHON="$ROOT/.venv/bin/python"
else
  PYTHON="python3"
fi

echo "==> [1/6] Open-Core Model A boundary check ($PYTHON)"
"$PYTHON" tools/check_opencore_boundary.py

echo "==> [2/6] Python test suite"
if [ "$FULL_MODE" -eq 1 ]; then
  PYTHONPATH=src "$PYTHON" -m unittest discover -s tests -v
else
  if [ -z "$BASE_REF" ]; then
    if git rev-parse --verify origin/main >/dev/null 2>&1; then
      BASE_REF="origin/main"
    elif git rev-parse --verify main >/dev/null 2>&1; then
      BASE_REF="main"
    else
      BASE_REF="HEAD"
    fi
  fi

  PLAN_JSON=$("$PYTHON" tools/affected_tests.py --base "$BASE_REF")
  PLAN_SUMMARY=$(printf '%s' "$PLAN_JSON" | "$PYTHON" -c '
import json, sys
plan = json.load(sys.stdin)
mode = plan.get("mode", "full")
run_tests = bool(plan.get("run_tests", True))
tests = plan.get("tests", [])
if not run_tests:
    print("none")
elif mode == "full":
    print("full")
else:
    print(" ".join(tests))
')

  if [ "$PLAN_SUMMARY" = "none" ] || [ -z "$PLAN_SUMMARY" ]; then
    echo "[skip] No affected Python tests detected against $BASE_REF"
  elif [ "$PLAN_SUMMARY" = "full" ]; then
    if [ -f tools/parallel_unittest.py ]; then
      "$PYTHON" tools/parallel_unittest.py discover
    else
      PYTHONPATH=src "$PYTHON" -m unittest discover -s tests
    fi
  else
    if [ -f tools/parallel_unittest.py ]; then
      # shellcheck disable=SC2086
      "$PYTHON" tools/parallel_unittest.py $PLAN_SUMMARY
    else
      # shellcheck disable=SC2086
      PYTHONPATH=src "$PYTHON" -m unittest $PLAN_SUMMARY
    fi
  fi
fi

echo "==> [3/6] C11 shim build & env-limit tests"
CC_BIN=""
if [ -n "${CC:-}" ] && command -v "$CC" >/dev/null 2>&1; then
  CC_BIN="$CC"
elif [ "$(uname -s)" = "Darwin" ] && command -v clang >/dev/null 2>&1; then
  CC_BIN="clang"
elif command -v gcc >/dev/null 2>&1; then
  CC_BIN="gcc"
elif command -v clang >/dev/null 2>&1; then
  CC_BIN="clang"
elif command -v cc >/dev/null 2>&1; then
  CC_BIN="cc"
fi

if [ -n "$CC_BIN" ]; then
  CC="$CC_BIN" sh shim/build.sh shim/build
  "$CC_BIN" -std=gnu11 -O2 -Wall -Wextra \
    -o shim/build/test_env_limits shim/test_env_limits.c -ldl -lpthread
  ./shim/build/test_env_limits shim/build/libopenvgpu.so
else
  echo "[skip] C11 shim checks (no C compiler cc/gcc/clang found on PATH)"
fi

echo "==> [4/6] Rust native CLI & slice ledger tests"
if command -v cargo >/dev/null 2>&1; then
  (cd rust && cargo test)
else
  echo "[skip] Rust tests (cargo not found on PATH)"
fi

echo "==> [5/6] Go Kubernetes Device Plugin & DRA tests"
if command -v go >/dev/null 2>&1; then
  (cd integrations/k8s-device-plugin && go test -race ./...)
else
  echo "[skip] Go Kubernetes plugin tests (go not found on PATH)"
fi

echo "==> [6/6] Web portal Worker tests"
if command -v node >/dev/null 2>&1; then
  node --test web/vgpu-site/tests/worker.test.mjs
else
  echo "[skip] Web portal Worker tests (node not found on PATH)"
fi

echo "ALL_CHECKS_OK"
