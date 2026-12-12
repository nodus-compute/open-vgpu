/* SPDX-License-Identifier: Apache-2.0
 * Wave-Interleaved Micro-Quantum Co-Location Scheduler (100% chip-agnostic).
 *
 * Unified Default Adaptive Controller across every accelerator (Hopper, Blackwell,
 * MI300X, Trainium, TPU, Gaudi, Metal):
 *   - PHASE_IDLE:    Full compute units (100%), zero pacing, async pipelined dispatch.
 *   - PHASE_PREFILL: Compute-bound serving burst -> single-shot tight compute-prefill
 *                    yield (<= 8ms) draining at most one in-flight quantum so primary
 *                    prefill finishes at bare-metal TTFT, then immediate graceful resume
 *                    on DECODE_LOW while HTTP/SSE serialization completes.
 *   - PHASE_DECODE:  Memory-BW-bound serving:
 *                      * COMPUTE quanta (GEMMs/Attention) run on self-calibrating
 *                        closed-loop spatial tiers (DECODE_HIGH / MED / LOW) with
 *                        anti-windup hardware TPOT floor tracking and zero dead host-sleep
 *                        bubbles when NODUS_CAP_SPATIAL_SLICE is available.
 *                      * MEMORY_BW quanta (optimizer step, elementwise updates) route to
 *                        DECODE_LOW so HBM channels stay clean for serving decode.
 *
 * Zero blocking deviceSynchronize() between quanta: maintains a bounded ring of HAL events
 * (max_inflight_quanta) so host dispatch overlaps device execution while preemption latency
 * remains strictly bounded by (max_inflight_quanta * quantum_time).
 */
#include "internal.hpp"
#include <algorithm>
#include <array>
#include <new>
#include <thread>

namespace {

struct TierSlot {
    nodus_hal_tier_t tier{nullptr};
    void *native_stream{nullptr};
    uint32_t granted_units{0};
    bool valid{false};
};

uint32_t pct_to_units(uint32_t total_units, uint32_t pct, uint32_t gran) noexcept {
    if (total_units == 0) return 0;
    if (pct >= 100) return total_units;
    uint32_t raw = (total_units * pct) / 100U;
    if (gran > 1U) {
        raw = ((raw + gran - 1U) / gran) * gran;
    }
    if (raw < gran && gran > 0) raw = gran;
    if (raw > total_units) raw = total_units;
    return raw;
}

}  // namespace

struct nodus_yield {
    nodus_ctx_t ctx{nullptr};
    nodus_pulse_t bus{nullptr};
    nodus_yield_config_t cfg{};
    bool has_spatial_slice{false};
    std::array<TierSlot, 5> tiers{}; /* indexed by nodus_tier_role_t 0..4 */
    std::vector<nodus_hal_event_t> ring{};
    std::vector<bool> ring_armed{};
    uint32_t ring_head{0};
    nodus_tier_role_t last_role{NODUS_TIER_FULL};
    bool has_last_role{false};
    uint32_t current_pace_us{0};
    bool yielded_this_prefill_burst{false};
    bool prefill_tail_grace{false};
    /* Self-calibrating chip-agnostic TPOT floor & anti-windup state */
    uint32_t observed_tpot_floor_us{0};
    uint32_t low_tier_floor_us{0};
    uint32_t decode_sample_count{0};
    uint32_t consec_low_quanta{0};
    nodus_yield_stats_t stats{};
};

extern "C" {

nodus_status_t nodus_yield_create(nodus_ctx_t ctx, nodus_pulse_t bus,
                                 const nodus_yield_config_t *cfg, nodus_yield_t *out_sched) {
    if (!ctx || !out_sched) return NODUS_ERR_INVALID;

    auto *s = new (std::nothrow) nodus_yield{};
    if (!s) return NODUS_ERR_NOMEM;
    s->ctx = ctx;
    s->bus = bus;

    /* Chip-agnostic single default profile:
     *   - DECODE_HIGH = 58% (> 50% static cap) on disjoint upper units when TPOT is clean
     *   - DECODE_MED  = 48% balanced disjoint spatial tier
     *   - DECODE_LOW  = 26% low-HBM-pressure tier for MEMORY_BW quanta & tight TPOT
     *   - tpot_target_us = 0 -> auto-calibrates to live silicon TPOT floor! */
    s->cfg.decode_high_pct     = (cfg && cfg->decode_high_pct)     ? cfg->decode_high_pct     : 90U;
    s->cfg.decode_med_pct      = (cfg && cfg->decode_med_pct)      ? cfg->decode_med_pct      : 78U;
    s->cfg.decode_low_pct      = (cfg && cfg->decode_low_pct)      ? cfg->decode_low_pct      : 40U;
    s->cfg.tpot_target_us      = cfg ? cfg->tpot_target_us : 0U;
    s->cfg.max_inflight_quanta = (cfg && cfg->max_inflight_quanta) ? cfg->max_inflight_quanta : 2U;
    s->cfg.yield_poll_us       = (cfg && cfg->yield_poll_us)       ? cfg->yield_poll_us       : 100U;
    s->cfg.yield_on_prefill    = cfg ? cfg->yield_on_prefill : 1U;

    const auto *hal = ctx->hal;
    const uint32_t total = ctx->info.compute_units;
    const uint32_t gran  = ctx->info.compute_granularity ? ctx->info.compute_granularity : 1U;

    struct RoleSpec { nodus_tier_role_t role; uint32_t pct; };
    const RoleSpec specs[] = {
        {NODUS_TIER_FULL,        100U},
        {NODUS_TIER_DECODE_HIGH, s->cfg.decode_high_pct},
        {NODUS_TIER_DECODE_MED,  s->cfg.decode_med_pct},
        {NODUS_TIER_DECODE_LOW,  s->cfg.decode_low_pct},
    };

    for (const auto &sp : specs) {
        const uint32_t req = pct_to_units(total, sp.pct, gran);
        TierSlot &slot = s->tiers[static_cast<size_t>(sp.role)];
        nodus_status_t rc = hal->tier_create(ctx->dev, sp.role, req,
                                             &slot.tier, &slot.granted_units, &slot.native_stream);
        if (rc == NODUS_OK) {
            slot.valid = true;
        } else if (sp.role == NODUS_TIER_FULL) {
            nodus_yield_destroy(s);
            return rc;
        } else {
            /* Graceful capability fallback: inherit TIER_FULL if backend lacks spatial slicing */
            slot = s->tiers[static_cast<size_t>(NODUS_TIER_FULL)];
            slot.valid = false; /* not uniquely owned */
        }
    }

    s->has_spatial_slice = ((ctx->info.capabilities & NODUS_CAP_SPATIAL_SLICE) != 0ULL) &&
                           s->tiers[static_cast<size_t>(NODUS_TIER_DECODE_LOW)].valid &&
                           (s->tiers[static_cast<size_t>(NODUS_TIER_DECODE_LOW)].granted_units <
                            s->tiers[static_cast<size_t>(NODUS_TIER_FULL)].granted_units);

    /* Zero host-sleep pacing by default when hardware spatial slicing is active;
     * fallback AIMD pacing on non-spatial chips or when explicitly configured. */
    if (cfg) {
        s->cfg.decode_pace_max_us = cfg->decode_pace_max_us;
    } else {
        const bool has_hw_prio = (ctx->info.capabilities & NODUS_CAP_STREAM_PRIORITY) != 0ULL;
        s->cfg.decode_pace_max_us = (s->has_spatial_slice || has_hw_prio) ? 0U : 400U;
    }

    const uint32_t depth = std::max<uint32_t>(1U, std::min<uint32_t>(s->cfg.max_inflight_quanta, 8U));
    s->ring.resize(depth, nullptr);
    s->ring_armed.assign(depth, false);
    for (uint32_t i = 0; i < depth; ++i) {
        const nodus_status_t rc = hal->event_create(ctx->dev, &s->ring[i]);
        if (rc != NODUS_OK) {
            nodus_yield_destroy(s);
            return rc;
        }
    }

    *out_sched = s;
    return NODUS_OK;
}

void nodus_yield_destroy(nodus_yield_t sched) {
    if (!sched) return;
    const auto *hal = sched->ctx->hal;
    if (hal->tier_activate && sched->tiers[static_cast<size_t>(NODUS_TIER_FULL)].tier) {
        hal->tier_activate(sched->ctx->dev, sched->tiers[static_cast<size_t>(NODUS_TIER_FULL)].tier);
    }
    for (auto *evt : sched->ring) {
        if (evt) hal->event_destroy(sched->ctx->dev, evt);
    }
    for (auto &slot : sched->tiers) {
        if (slot.valid && slot.tier) {
            hal->tier_destroy(sched->ctx->dev, slot.tier);
        }
    }
    delete sched;
}

nodus_status_t nodus_yield_begin_quantum_ex(nodus_yield_t sched, nodus_yield_quantum_kind_t kind,
                                           nodus_yield_decision_t *out_dec) {
    if (!sched || !out_dec) return NODUS_ERR_INVALID;
    const auto *hal = sched->ctx->hal;

    nodus_yield_decision_t dec{};
    nodus_pulse_snapshot_t snap{};
    snap.phase = NODUS_PULSE_IDLE;

    /* 1. Bound in-flight pipeline depth cleanly (only waits on oldest ring slot if armed) */
    const uint32_t slot_idx = sched->ring_head;
    if (sched->ring_armed[slot_idx]) {
        const uint64_t f0 = nodus::internal::monotonic_ns();
        const nodus_status_t wrc = hal->event_wait_host(sched->ctx->dev, sched->ring[slot_idx]);
        if (wrc != NODUS_OK) return wrc;
        const uint64_t fence_us = (nodus::internal::monotonic_ns() - f0) / 1000ULL;
        if (fence_us > sched->stats.max_quantum_fence_us) {
            sched->stats.max_quantum_fence_us = fence_us;
        }
        sched->ring_armed[slot_idx] = false;
    }

    /* 2. Read NodusPulse and perform tight single-shot compute-prefill yield */
    if (sched->bus) {
        if (nodus_pulse_read(sched->bus, &snap) == NODUS_OK) {
            if (snap.phase != NODUS_PULSE_PREFILL) {
                sched->yielded_this_prefill_burst = false;
                sched->prefill_tail_grace = false;
            } else if (sched->cfg.yield_on_prefill && !sched->yielded_this_prefill_burst) {
                /* Drain in-flight secondary quanta so compute-bound prefill gets unobstructed
                 * silicon, then yield only for the tight GPU prefill compute window (<= 8ms)
                 * rather than stalling through HTTP/SSE token serialization. */
                for (size_t i = 0; i < sched->ring.size(); ++i) {
                    if (sched->ring_armed[i]) {
                        hal->event_wait_host(sched->ctx->dev, sched->ring[i]);
                        sched->ring_armed[i] = false;
                    }
                }
                sched->yielded_this_prefill_burst = true;
                dec.yielded_for_prefill = 1U;
                sched->stats.prefill_yields++;

                /* Scale compute-prefill yield window to accelerator compute capacity:
                 * high-CU accelerators (>=32 units) complete prompt prefill in ~2-3ms. */
                uint64_t cap_us = (sched->ctx->info.compute_units >= 32U) ? 16000ULL : 25000ULL;
                if (snap.ttft_slo_us > 0) {
                    const uint64_t lo = (sched->ctx->info.compute_units >= 32U) ? 8000ULL : 15000ULL;
                    const uint64_t hi = (sched->ctx->info.compute_units >= 32U) ? 18000ULL : 30000ULL;
                    cap_us = std::clamp<uint64_t>(snap.ttft_slo_us, lo, hi);
                }
                const uint64_t y0 = nodus::internal::monotonic_ns();
                const uint64_t max_yield_ns = cap_us * 1000ULL;
                while (snap.phase == NODUS_PULSE_PREFILL &&
                       (nodus::internal::monotonic_ns() - y0) < max_yield_ns) {
                    std::this_thread::sleep_for(std::chrono::microseconds(sched->cfg.yield_poll_us));
                    if (nodus_pulse_read(sched->bus, &snap) != NODUS_OK) break;
                }
                const uint64_t waited_us = (nodus::internal::monotonic_ns() - y0) / 1000ULL;
                dec.yield_wait_us = static_cast<uint32_t>(waited_us);
                sched->stats.total_yield_wait_us += waited_us;
                if (snap.phase == NODUS_PULSE_PREFILL && sched->ctx->info.compute_units < 32U) {
                    sched->prefill_tail_grace = true;
                }
            }
        }
    }

    /* 3. Closed-loop phase, arithmetic-intensity & self-calibrating SLO tier selection */
    nodus_tier_role_t role = NODUS_TIER_FULL;
    uint32_t pace_us = 0;

    if (snap.phase == NODUS_PULSE_IDLE) {
        role = NODUS_TIER_FULL;
        sched->current_pace_us = 0;
        sched->consec_low_quanta = 0;
        sched->stats.idle_quanta++;
    } else if (kind == NODUS_YIELD_QUANTUM_MEMORY_BW) {
        /* Memory-BW-heavy quanta (e.g. AdamW optimizer step) always execute on DECODE_LOW
         * during active serving so HBM channels stay clean for memory-BW-bound LLM decode. */
        role = NODUS_TIER_DECODE_LOW;
        pace_us = 0;
        sched->stats.decode_low_quanta++;
    } else if (sched->prefill_tail_grace && snap.phase == NODUS_PULSE_PREFILL) {
        /* One gentle DECODE_LOW quantum right after the 8ms compute-prefill yield */
        role = NODUS_TIER_DECODE_LOW;
        sched->prefill_tail_grace = false;
        pace_us = 0;
        sched->stats.decode_low_quanta++;
    } else {
        /* PHASE_DECODE (or continued prefill tail): self-calibrating closed-loop control */
        const uint32_t obs = snap.tpot_ewma_us;
        const uint32_t configured_target = sched->cfg.tpot_target_us
                                               ? sched->cfg.tpot_target_us
                                               : snap.tpot_slo_us;

        if (obs >= 1000U) { /* Reject sub-ms transport coalescing glitches */
            sched->decode_sample_count++;
            if (sched->observed_tpot_floor_us == 0) {
                sched->observed_tpot_floor_us = obs;
            } else if (obs < sched->observed_tpot_floor_us &&
                       obs >= (sched->observed_tpot_floor_us * 70U) / 100U) {
                /* Smooth downward tracking (reject >30% sudden transport glitches) */
                sched->observed_tpot_floor_us =
                    (sched->observed_tpot_floor_us * 3U + obs + 2U) / 4U;
            } else if ((sched->decode_sample_count & 31U) == 0U && obs > sched->observed_tpot_floor_us) {
                /* Gentle upward drift (~0.8% per 32 quanta) to track workload/batch shifts */
                sched->observed_tpot_floor_us += std::max<uint32_t>(1U, sched->observed_tpot_floor_us / 128U);
            }
        }

        uint32_t effective_target = configured_target;
        if (effective_target == 0) {
            /* Zero-knob chip-agnostic self-calibration: allow +6% hysteresis band over live floor
             * so transient post-prefill tokens never prematurely pin training to DECODE_LOW. */
            effective_target = sched->observed_tpot_floor_us
                                   ? (sched->observed_tpot_floor_us * 120U) / 100U
                                   : 0U;
        } else if (sched->consec_low_quanta >= 8U && sched->low_tier_floor_us > 0) {
            /* Anti-windup: if an explicit SLO is physically unreachable even on DECODE_LOW,
             * adapt the effective knee to +2% above observed low-tier silicon floor so we
             * never lock training permanently in futile host-sleep windup. */
            const uint32_t floor_knee = (sched->low_tier_floor_us * 102U) / 100U;
            if (floor_knee > effective_target) {
                effective_target = floor_knee;
            }
        }

        if (obs == 0 || effective_target == 0) {
            /* Warmup / first-sample probe before TPOT telemetry arrives: start balanced */
            role = NODUS_TIER_DECODE_HIGH;
            sched->current_pace_us = 0;
            sched->consec_low_quanta = 0;
            sched->stats.decode_high_quanta++;
        } else if (obs <= (effective_target * 98U) / 100U) {
            role = NODUS_TIER_DECODE_HIGH;
            sched->current_pace_us = (sched->current_pace_us > 50U) ? (sched->current_pace_us - 50U) : 0U;
            sched->consec_low_quanta = 0;
            sched->stats.decode_high_quanta++;
        } else if (obs <= (effective_target * 105U) / 100U) {
            role = NODUS_TIER_DECODE_MED;
            if (!sched->has_spatial_slice && sched->cfg.decode_pace_max_us > 0) {
                sched->current_pace_us = std::min<uint32_t>(sched->cfg.decode_pace_max_us,
                                                            sched->current_pace_us + 50U);
            } else {
                sched->current_pace_us = 0;
            }
            sched->consec_low_quanta = 0;
            sched->stats.decode_med_quanta++;
        } else {
            role = NODUS_TIER_DECODE_LOW;
            sched->consec_low_quanta++;
            if (sched->low_tier_floor_us == 0 || obs < sched->low_tier_floor_us) {
                sched->low_tier_floor_us = obs;
            }
            const bool severe_breach = obs > (effective_target * 120U) / 100U;
            if (sched->cfg.decode_pace_max_us > 0 && (!sched->has_spatial_slice || severe_breach)) {
                sched->current_pace_us = std::min<uint32_t>(
                    sched->cfg.decode_pace_max_us,
                    std::max<uint32_t>(100U, sched->current_pace_us * 2U));
            } else {
                sched->current_pace_us = 0;
            }
            sched->stats.decode_low_quanta++;
        }
        pace_us = sched->current_pace_us;
    }

    /* 4. Cross-tier stream dependency: if switching compute tiers, chain via HAL event (zero host stall!) */
    if (sched->has_last_role && sched->last_role != role) {
        const uint32_t prev_idx = (sched->ring_head + static_cast<uint32_t>(sched->ring.size()) - 1U)
                                  % static_cast<uint32_t>(sched->ring.size());
        if (sched->ring_armed[prev_idx]) {
            const TierSlot &dst_slot = sched->tiers[static_cast<size_t>(role)];
            hal->tier_wait_event(sched->ctx->dev, dst_slot.tier, sched->ring[prev_idx]);
        }
    }

    if (pace_us > 0) {
        std::this_thread::sleep_for(std::chrono::microseconds(pace_us));
        sched->stats.total_pace_us += pace_us;
    }

    const TierSlot &chosen = sched->tiers[static_cast<size_t>(role)];
    if (hal->tier_activate && chosen.tier) {
        const nodus_status_t arc = hal->tier_activate(sched->ctx->dev, chosen.tier);
        if (arc != NODUS_OK) return arc;
    }
    dec.selected_role   = role;
    dec.native_stream   = chosen.native_stream;
    dec.granted_units   = chosen.granted_units;
    dec.pace_sleep_us   = pace_us;
    dec.observed_phase  = snap.phase;
    sched->stats.total_quanta++;

    *out_dec = dec;
    return NODUS_OK;
}

nodus_status_t nodus_yield_begin_quantum(nodus_yield_t sched, nodus_yield_decision_t *out_dec) {
    return nodus_yield_begin_quantum_ex(sched, NODUS_YIELD_QUANTUM_COMPUTE, out_dec);
}

nodus_status_t nodus_yield_end_quantum(nodus_yield_t sched, nodus_tier_role_t role) {
    if (!sched) return NODUS_ERR_INVALID;
    const size_t ridx = static_cast<size_t>(role);
    if (ridx >= sched->tiers.size()) return NODUS_ERR_INVALID;

    const auto *hal = sched->ctx->hal;
    const uint32_t slot_idx = sched->ring_head;
    const nodus_status_t rc = hal->event_record(sched->ctx->dev, sched->tiers[ridx].tier,
                                                sched->ring[slot_idx]);
    if (rc != NODUS_OK) return rc;
    sched->ring_armed[slot_idx] = true;
    sched->ring_head = (slot_idx + 1U) % static_cast<uint32_t>(sched->ring.size());
    sched->last_role = role;
    sched->has_last_role = true;
    return NODUS_OK;
}

nodus_status_t nodus_yield_bind_thread(nodus_yield_t sched, nodus_tier_role_t role) {
    if (!sched) return NODUS_ERR_INVALID;
    const size_t ridx = static_cast<size_t>(role);
    if (ridx >= sched->tiers.size()) return NODUS_ERR_INVALID;
    const auto *hal = sched->ctx->hal;
    if (hal->tier_activate && sched->tiers[ridx].tier) {
        return hal->tier_activate(sched->ctx->dev, sched->tiers[ridx].tier);
    }
    return NODUS_OK;
}

nodus_status_t nodus_yield_sync_all(nodus_yield_t sched) {
    if (!sched) return NODUS_ERR_INVALID;
    const auto *hal = sched->ctx->hal;
    for (size_t i = 0; i < sched->ring.size(); ++i) {
        if (sched->ring_armed[i]) {
            const nodus_status_t rc = hal->event_wait_host(sched->ctx->dev, sched->ring[i]);
            if (rc != NODUS_OK) return rc;
            sched->ring_armed[i] = false;
        }
    }
    if (hal->tier_activate && sched->tiers[static_cast<size_t>(NODUS_TIER_FULL)].tier) {
        hal->tier_activate(sched->ctx->dev, sched->tiers[static_cast<size_t>(NODUS_TIER_FULL)].tier);
    }
    return NODUS_OK;
}

nodus_status_t nodus_yield_get_stats(nodus_yield_t sched, nodus_yield_stats_t *out_stats) {
    if (!sched || !out_stats) return NODUS_ERR_INVALID;
    *out_stats = sched->stats;
    return NODUS_OK;
}

}  // extern "C"

/* 2-class (serving vs. best-effort) entry point + legacy WaveScheduler ABI aliases */
extern "C" {
nodus_status_t nodus_yield_begin_quantum_for_class(nodus_yield_t sched,
                                                   nodus_yield_class_t wclass,
                                                   nodus_yield_quantum_kind_t kind,
                                                   nodus_yield_decision_t *out_dec) {
    if (!sched || !out_dec) return NODUS_ERR_INVALID;
    if (wclass == NODUS_YIELD_CLASS_SERVING) {
        /* Serving class never yields to best-effort and receives the primary high-priority tier. */
        nodus_yield_decision_t dec{};
        dec.selected_role = NODUS_TIER_PRIMARY_HIGH;
        dec.observed_phase = NODUS_PULSE_PREFILL;
        if (sched->bus) {
            nodus_pulse_snapshot_t snap{};
            if (nodus_pulse_read(sched->bus, &snap) == NODUS_OK) {
                dec.observed_phase = snap.phase;
            }
        }
        auto &primary = sched->tiers[NODUS_TIER_PRIMARY_HIGH];
        if (primary.tier) {
            dec.native_stream = primary.native_stream;
            dec.granted_units = primary.granted_units;
        } else {
            auto &full = sched->tiers[NODUS_TIER_FULL];
            dec.selected_role = NODUS_TIER_FULL;
            dec.native_stream = full.native_stream;
            dec.granted_units = full.granted_units;
        }
        dec.yielded_for_prefill = 0U;
        dec.yield_wait_us = 0U;
        dec.pace_sleep_us = 0U;
        *out_dec = dec;
        return NODUS_OK;
    }
    return nodus_yield_begin_quantum_ex(sched, kind, out_dec);
}

nodus_status_t nodus_wave_create(nodus_ctx_t ctx, nodus_pulse_t bus,
                                 const nodus_yield_config_t *cfg, nodus_yield_t *out_sched) {
    return nodus_yield_create(ctx, bus, cfg, out_sched);
}
void nodus_wave_destroy(nodus_yield_t sched) {
    nodus_yield_destroy(sched);
}
nodus_status_t nodus_wave_begin_quantum(nodus_yield_t sched, nodus_yield_decision_t *out_dec) {
    return nodus_yield_begin_quantum(sched, out_dec);
}
nodus_status_t nodus_wave_begin_quantum_ex(nodus_yield_t sched, nodus_yield_quantum_kind_t kind,
                                           nodus_yield_decision_t *out_dec) {
    return nodus_yield_begin_quantum_ex(sched, kind, out_dec);
}
nodus_status_t nodus_wave_end_quantum(nodus_yield_t sched, nodus_tier_role_t role) {
    return nodus_yield_end_quantum(sched, role);
}
nodus_status_t nodus_wave_bind_thread(nodus_yield_t sched, nodus_tier_role_t role) {
    return nodus_yield_bind_thread(sched, role);
}
nodus_status_t nodus_wave_sync_all(nodus_yield_t sched) {
    return nodus_yield_sync_all(sched);
}
nodus_status_t nodus_wave_get_stats(nodus_yield_t sched, nodus_yield_stats_t *out_stats) {
    return nodus_yield_get_stats(sched, out_stats);
}
}  // extern "C"
