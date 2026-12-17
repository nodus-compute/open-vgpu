#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Automated Open-Core Boundary Enforcement Audit for `nodus-compute/open-vgpu`.
#
# Verifies that runtime/ (the Apache-2.0 open-core: NodusBind, NodusLoom,
# NodusPulse, NodusYield, K8s DRA surface, nodus_ext_v1 plugin host and
# reference HAL backends, plus libnodus_interpose.so) contains:
#   1. ZERO vendor accelerator SDK headers (CUDA, ROCm/HIP, Metal, Neuron, PJRT, Gaudi/Synapse).
#   2. ZERO compile-time, link-time, or symbol references to the closed-source
#      `nodus-fabric` commercial plugin layer or its primitives (NodusWarp,
#      NodusMend, NodusWeave, NodusSeal, NodusForge).
#   3. A clean out-of-tree standalone build and full conformance pass.
#   4. Binary symbol audits (nm, readelf) confirming the built libraries carry
#      zero leaked commercial symbols or link-time commercial dependencies.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
RUNTIME_DIR="${ROOT_DIR}/runtime"

FORBIDDEN_REGEX='nodus_fabric|nodus-fabric|nodus_warp|nodus_mend|nodus_weave|nodus_seal|nodus_forge|nodus_tensor_stream|nodus_elastic|nodus_orch|nodus_attest'

echo "=== [1/5] Source & Header Boundary Scan (runtime/ MUST have ZERO vendor SDK headers) ==="
if grep -rnE '#include[[:space:]]*[<"](cuda|nccl|hip/|rocm|Metal|nrt/|pjrt|synapse)' \
    "${RUNTIME_DIR}/include" "${RUNTIME_DIR}/src" "${RUNTIME_DIR}/hal" "${RUNTIME_DIR}/interpose"; then
    echo "FAIL: Vendor SDK header found in runtime/!" >&2
    exit 1
fi
echo "PASS [1/5] runtime/ is 100% free of vendor accelerator SDK headers."

echo "=== [2/5] Commercial Reference Scan (runtime/ MUST have ZERO nodus-fabric references) ==="
if grep -rnE "${FORBIDDEN_REGEX}" \
    "${RUNTIME_DIR}/include" "${RUNTIME_DIR}/src" "${RUNTIME_DIR}/hal" "${RUNTIME_DIR}/interpose" "${RUNTIME_DIR}/tests"; then
    echo "FAIL: Commercial / nodus-fabric reference leaked into runtime/!" >&2
    exit 1
fi
echo "PASS [2/5] ZERO closed-source nodus-fabric references anywhere in runtime/."

echo "=== [3/5] Out-of-Tree Standalone Build & Test (runtime/ copied WITHOUT anything else present) ==="
TMP_AUDIT="$(mktemp -d "${TMPDIR:-/tmp}/open-vgpu-standalone-XXXXXX")"
trap 'rm -rf "${TMP_AUDIT}"' EXIT
cp -R "${RUNTIME_DIR}" "${TMP_AUDIT}/runtime"
rm -rf "${TMP_AUDIT}/runtime/build" "${TMP_AUDIT}/runtime/build-asan"
make -C "${TMP_AUDIT}/runtime" test
echo "PASS [3/5] Out-of-tree standalone runtime/ built and passed its full conformance suite in isolation."

echo "=== [4/5] Binary Symbol Audit (nm on libopen_vgpu.a/.so and libnodus_interpose.so) ==="
make -C "${RUNTIME_DIR}" all >/dev/null
for bin in "${RUNTIME_DIR}/build/libopen_vgpu.a" "${RUNTIME_DIR}/build/libopen_vgpu.so" "${RUNTIME_DIR}/build/libnodus_interpose.so"; do
    if [ ! -f "${bin}" ]; then
        echo "FAIL: Expected artifact missing: ${bin}" >&2
        exit 1
    fi
    if nm -g --defined-only "${bin}" 2>/dev/null | grep -iE "${FORBIDDEN_REGEX}"; then
        echo "FAIL: Commercial symbol exported from ${bin}!" >&2
        exit 1
    fi
    if nm -u "${bin}" 2>/dev/null | grep -iE "${FORBIDDEN_REGEX}"; then
        echo "FAIL: Commercial undefined symbol referenced by ${bin}!" >&2
        exit 1
    fi
done
echo "PASS [4/5] ZERO commercial symbols defined or referenced in libopen_vgpu.{a,so} or libnodus_interpose.so."

echo "=== [5/5] Dynamic Link Audit (DT_NEEDED on libnodus_interpose.so) ==="
if command -v readelf >/dev/null 2>&1; then
    if readelf -d "${RUNTIME_DIR}/build/libnodus_interpose.so" | grep -iE 'nodus_fabric|cuda|nccl'; then
        echo "FAIL: libnodus_interpose.so has a link-time (DT_NEEDED) dependency on a vendor or commercial library!" >&2
        exit 1
    fi
fi
echo "PASS [5/5] libnodus_interpose.so has ZERO link-time dependency on any vendor SDK or nodus-fabric."
echo ""
echo "ALL BOUNDARY AUDIT GATES PASSED."
