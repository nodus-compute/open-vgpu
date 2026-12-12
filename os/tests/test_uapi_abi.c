/* SPDX-License-Identifier: Apache-2.0 */
/*
 * test_uapi_abi.c — Strict C11 & C++20 (-pedantic -Werror) ABI parity test.
 * Verifies byte-exact wire compatibility with open-vgpu's 128-byte nodus_pulse_line_t.
 */
#include "nodus_os_uapi.h"
#include "nodus_os_bridge.h"

#include <stddef.h>
#include <stdio.h>
#include <stdlib.h>

#define CHECK_EQ(expr, expected) do {                                        \
    size_t _got = (size_t)(expr);                                            \
    size_t _exp = (size_t)(expected);                                        \
    if (_got != _exp) {                                                      \
        fprintf(stderr, "FAIL: %s == %zu (expected %zu)\n",                  \
                #expr, _got, _exp);                                          \
        return 1;                                                            \
    }                                                                        \
} while (0)

int main(void)
{
    /* Exact 128-byte layout matching runtime/include/nodus_open_vgpu.h */
    CHECK_EQ(sizeof(nodus_pulse_line_t), 128);
    CHECK_EQ(offsetof(nodus_pulse_line_t, seq), 0);
    CHECK_EQ(offsetof(nodus_pulse_line_t, magic), 8);
    CHECK_EQ(offsetof(nodus_pulse_line_t, version), 12);
    CHECK_EQ(offsetof(nodus_pulse_line_t, prefill_active), 16);
    CHECK_EQ(offsetof(nodus_pulse_line_t, decode_active), 20);
    CHECK_EQ(offsetof(nodus_pulse_line_t, ttft_ewma_us), 24);
    CHECK_EQ(offsetof(nodus_pulse_line_t, tpot_ewma_us), 28);
    CHECK_EQ(offsetof(nodus_pulse_line_t, ttft_slo_us), 32);
    CHECK_EQ(offsetof(nodus_pulse_line_t, tpot_slo_us), 36);
    CHECK_EQ(offsetof(nodus_pulse_line_t, last_update_ns), 40);
    CHECK_EQ(offsetof(nodus_pulse_line_t, lock_word), 48);
    CHECK_EQ(offsetof(nodus_pulse_line_t, lock_reserved), 56);
    CHECK_EQ(offsetof(nodus_pulse_line_t, reserved), 64);

    /* Quota, task, event, SCX ABI sizes */
    CHECK_EQ(sizeof(nodus_cgroup_quota_t), 48);
    CHECK_EQ(sizeof(nodus_pid_vram_t), 32);
    CHECK_EQ(sizeof(nodus_gpu_task_state_t), 32);
    CHECK_EQ(sizeof(nodus_os_event_t), 48);
    CHECK_EQ(sizeof(nodus_scx_config_t), 56);
    CHECK_EQ(sizeof(nodus_scx_stats_t), 48);
    CHECK_EQ(sizeof(nodus_gpu_numa_info_t), 24);

#ifdef __cplusplus
    printf("PASS: test_uapi_abi (C++20 -pedantic -Werror)\n");
#else
    printf("PASS: test_uapi_abi (C11 -pedantic -Werror)\n");
#endif
    return 0;
}
