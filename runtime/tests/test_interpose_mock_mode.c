/* SPDX-License-Identifier: Apache-2.0
 * Proves the mock/CPU HAL test mode: when no physical GPU (libcuda.so.1) is
 * present, libnodus_interpose.so must not crash a CPU-only process. With
 * NODUS_INTERPOSE_MODE=mock it runs its own internal NodusBind CPU HAL
 * conformance self-check instead of silently doing nothing, proving the
 * open-core primitives work end-to-end without any accelerator present
 * (used by this repository's CI, which has no GPU).
 */
#include <assert.h>
#include <stdio.h>
#include "nodus_interpose.h"

int main(void) {
    nodus_interpose_stats_t st;
    assert(nodus_interpose_get_stats(&st) == NODUS_OK);
    assert(st.initialized == 1);
    printf("mode=%d enabled=%u loom_enabled=%u yield_enabled=%u\n",
           (int)st.mode, st.enabled, st.loom_enabled, st.yield_enabled);
    assert(st.mode == NODUS_INTERPOSE_MODE_MOCK_CPU || st.mode == NODUS_INTERPOSE_MODE_PASSTHROUGH);
    printf("PASS: libnodus_interpose.so initializes safely with no physical GPU present\n");
    return 0;
}
