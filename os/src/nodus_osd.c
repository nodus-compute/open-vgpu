/* SPDX-License-Identifier: Apache-2.0 */
/*
 * nodus_osd.c — User-space eBPF loader, map pinner, and ringbuf event daemon
 *               for the Nodus vGPU OS-level primitives (Tier A: Linux 6.12+).
 *
 * Subcommands:
 *   nodus-osd probe  [--bpf-dir <dir>]
 *   nodus-osd daemon [--bpf-dir <dir>] [--pin-dir <dir>] [--enable-scx]
 *   nodus-osd set-quota <cgroup_id> <limit_mb> <serving|best_effort> [gpu_mask_hex]
 *   nodus-osd read-pulse <gpu_id> [--path <bpf_or_shm_path>]
 */
#define _GNU_SOURCE
#include "nodus_os_bridge.h"

#include <errno.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

#ifdef HAVE_LIBBPF
#include <bpf/bpf.h>
#include <bpf/libbpf.h>
#endif

static volatile sig_atomic_t g_stop = 0;

static void on_signal(int sig)
{
    (void)sig;
    g_stop = 1;
}

static int cmd_probe(const char *bpf_dir)
{
    nodus_os_host_caps_t caps;
    nodus_os_probe_host(&caps);

    printf("nodus-osd host probe:\n");
    printf("  kernel        : %u.%u.%u\n", caps.kernel_major, caps.kernel_minor, caps.kernel_patch);
    printf("  vmlinux BTF   : %s\n", caps.has_btf ? "yes" : "no");
    printf("  bpffs mounted : %s\n", caps.has_bpffs ? "yes" : "no");
    printf("  BPF LSM active: %s\n", caps.has_bpf_lsm ? "yes" : "no");
    printf("  sched_ext     : %s\n", caps.has_sched_ext ? "yes" : "no");
    printf("  CAP_BPF/ADMIN : %s\n", caps.has_cap_bpf ? "yes" : "no");

    const char *objs[3] = {
        "nodus_pulse_kern.bpf.o",
        "nodus_gpu_guard.bpf.o",
        "nodus_scx.bpf.o"
    };
    int all_ok = 1;
    for (int i = 0; i < 3; ++i) {
        char path[512];
        snprintf(path, sizeof(path), "%s/%s", bpf_dir, objs[i]);
        struct stat st;
        if (stat(path, &st) != 0) {
            printf("  bpf object    : %s [MISSING]\n", path);
            all_ok = 0;
            continue;
        }
#ifdef HAVE_LIBBPF
        struct bpf_object *obj = bpf_object__open_file(path, NULL);
        if (!obj) {
            printf("  bpf object    : %s [LIBBPF OPEN FAILED: %s]\n", path, strerror(errno));
            all_ok = 0;
        } else {
            size_t nprogs = 0, nmaps = 0;
            struct bpf_program *p;
            struct bpf_map *m;
            bpf_object__for_each_program(p, obj) { nprogs++; }
            bpf_object__for_each_map(m, obj) { nmaps++; }
            printf("  bpf object    : %s [OK: %zu progs, %zu maps, %lld bytes]\n",
                   path, nprogs, nmaps, (long long)st.st_size);
            bpf_object__close(obj);
        }
#else
        printf("  bpf object    : %s [PRESENT: %lld bytes]\n", path, (long long)st.st_size);
#endif
    }

    return all_ok ? 0 : 1;
}

static int cmd_read_pulse(uint32_t gpu_id, const char *path)
{
    nodus_os_pulse_handle_t *h = NULL;
    nodus_os_status_t st = nodus_os_pulse_open(path, NULL, gpu_id, 0, &h);
    if (st != NODUS_OS_OK) {
        fprintf(stderr, "nodus-osd: failed to open pulse at %s (status=%d)\n", path, (int)st);
        return 1;
    }

    nodus_os_pulse_snapshot_t snap;
    st = nodus_os_pulse_read(h, &snap);
    int kbacked = nodus_os_pulse_is_kernel_backed(h);
    nodus_os_pulse_close(h, 0);

    if (st != NODUS_OS_OK) {
        fprintf(stderr, "nodus-osd: pulse read failed (status=%d)\n", (int)st);
        return 1;
    }

    printf("gpu=%u backend=%s valid=%u seq=%llu phase=%u prefill=%u decode=%u "
           "ttft_ewma_us=%u tpot_ewma_us=%u tpot_slo_us=%u inflight_fences=%u "
           "fence_ewma_us=%u fences_completed=%llu\n",
           snap.gpu_id,
           kbacked ? "bpf_mmap_ro" : "shm_or_file",
           snap.valid,
           (unsigned long long)snap.seq,
           snap.phase,
           snap.prefill_active,
           snap.decode_active,
           snap.ttft_ewma_us,
           snap.tpot_ewma_us,
           snap.tpot_slo_us,
           snap.inflight_fences,
           snap.fence_ewma_us,
           (unsigned long long)snap.fences_completed);
    return 0;
}

static int cmd_set_quota(uint64_t cgroup_id, uint64_t limit_mb,
                         const char *cls_str, uint32_t gpu_mask,
                         const char *pin_path)
{
    nodus_cgroup_quota_t q;
    memset(&q, 0, sizeof(q));
    q.limit_bytes = limit_mb * 1024ULL * 1024ULL;
    q.workload_class = (strcmp(cls_str, "serving") == 0)
                       ? NODUS_OS_CLASS_SERVING
                       : NODUS_OS_CLASS_BEST_EFFORT;
    q.gpu_mask = gpu_mask;
    q.flags = NODUS_QUOTA_FLAG_ENFORCE | NODUS_QUOTA_FLAG_SCRUB_ON_EXIT;

    nodus_os_status_t st = nodus_os_quota_set(pin_path, cgroup_id, &q);
    if (st != NODUS_OS_OK) {
        fprintf(stderr, "nodus-osd: set-quota failed on %s (status=%d)\n", pin_path, (int)st);
        return 1;
    }
    printf("nodus-osd: set cgroup=%llu limit=%llu MiB class=%s gpu_mask=0x%x\n",
           (unsigned long long)cgroup_id, (unsigned long long)limit_mb, cls_str, gpu_mask);
    return 0;
}

#ifdef HAVE_LIBBPF
static int on_ringbuf_event(void *ctx, void *data, size_t len)
{
    (void)ctx;
    if (len < sizeof(nodus_os_event_t))
        return 0;
    const nodus_os_event_t *ev = (const nodus_os_event_t *)data;
    const char *kind_str = "unknown";
    switch (ev->kind) {
    case NODUS_EVT_QUOTA_DENIED:       kind_str = "QUOTA_DENIED"; break;
    case NODUS_EVT_PROCESS_EXIT_SCRUB: kind_str = "PROCESS_EXIT_SCRUB"; break;
    case NODUS_EVT_QUOTA_RECLAIMED:    kind_str = "QUOTA_RECLAIMED"; break;
    case NODUS_EVT_FENCE_SLOW:         kind_str = "FENCE_SLOW"; break;
    default: break;
    }
    fprintf(stdout, "[nodus-osd] event=%s pid=%u cgroup=%llu bytes=%llu limit=%llu gpu_mask=0x%x status=%u\n",
            kind_str, ev->pid, (unsigned long long)ev->cgroup_id,
            (unsigned long long)ev->bytes, (unsigned long long)ev->limit_bytes,
            ev->gpu_mask, ev->status);
    fflush(stdout);
    return 0;
}

static int cmd_daemon(const char *bpf_dir, const char *pin_dir, int enable_scx)
{
    nodus_os_host_caps_t caps;
    nodus_os_probe_host(&caps);
    if (!caps.has_cap_bpf) {
        fprintf(stderr, "nodus-osd: CAP_BPF / CAP_SYS_ADMIN required to load eBPF programs\n");
        return 1;
    }

    mkdir(pin_dir, 0755);

    char pulse_path[512], guard_path[512], scx_path[512];
    snprintf(pulse_path, sizeof(pulse_path), "%s/nodus_pulse_kern.bpf.o", bpf_dir);
    snprintf(guard_path, sizeof(guard_path), "%s/nodus_gpu_guard.bpf.o", bpf_dir);
    snprintf(scx_path, sizeof(scx_path), "%s/nodus_scx.bpf.o", bpf_dir);

    struct bpf_object *pulse_obj = bpf_object__open_file(pulse_path, NULL);
    struct bpf_object *guard_obj = bpf_object__open_file(guard_path, NULL);
    struct bpf_object *scx_obj = NULL;
    if (!pulse_obj || !guard_obj) {
        fprintf(stderr, "nodus-osd: failed to open BPF objects from %s\n", bpf_dir);
        if (pulse_obj) bpf_object__close(pulse_obj);
        if (guard_obj) bpf_object__close(guard_obj);
        return 1;
    }

    if (bpf_object__load(pulse_obj) != 0) {
        fprintf(stderr, "nodus-osd: failed to load nodus_pulse_kern: %s\n", strerror(errno));
        bpf_object__close(pulse_obj);
        bpf_object__close(guard_obj);
        return 1;
    }

    struct bpf_map *pulse_map = bpf_object__find_map_by_name(pulse_obj, "nodus_pulse_map");
    struct bpf_map *quota_map = bpf_object__find_map_by_name(pulse_obj, "cgroup_vram_quota_map");
    struct bpf_map *events_rb = bpf_object__find_map_by_name(pulse_obj, "nodus_events_rb");

    /* Reuse shared maps in nodus_gpu_guard before loading it */
    if (quota_map) {
        struct bpf_map *gm = bpf_object__find_map_by_name(guard_obj, "cgroup_vram_quota_map");
        if (gm) bpf_map__reuse_fd(gm, bpf_map__fd(quota_map));
    }
    if (events_rb) {
        struct bpf_map *grb = bpf_object__find_map_by_name(guard_obj, "nodus_events_rb");
        if (grb) bpf_map__reuse_fd(grb, bpf_map__fd(events_rb));
    }

    if (bpf_object__load(guard_obj) != 0) {
        fprintf(stderr, "nodus-osd: failed to load nodus_gpu_guard: %s\n", strerror(errno));
        bpf_object__close(pulse_obj);
        bpf_object__close(guard_obj);
        return 1;
    }

    /* Pin pulse_map read-only (0444) for tenants, quota & ringbuf root-only (0600) */
    char pin_pulse[512], pin_quota[512], pin_rb[512];
    snprintf(pin_pulse, sizeof(pin_pulse), "%s/pulse_map", pin_dir);
    snprintf(pin_quota, sizeof(pin_quota), "%s/cgroup_vram_quota_map", pin_dir);
    snprintf(pin_rb, sizeof(pin_rb), "%s/events_rb", pin_dir);

    unlink(pin_pulse);
    unlink(pin_quota);
    unlink(pin_rb);

    if (pulse_map && bpf_map__pin(pulse_map, pin_pulse) == 0)
        chmod(pin_pulse, 0444);
    if (quota_map && bpf_map__pin(quota_map, pin_quota) == 0)
        chmod(pin_quota, 0600);
    if (events_rb && bpf_map__pin(events_rb, pin_rb) == 0)
        chmod(pin_rb, 0600);

    if (enable_scx && caps.has_sched_ext) {
        scx_obj = bpf_object__open_file(scx_path, NULL);
        if (scx_obj) {
            if (pulse_map) {
                struct bpf_map *sm = bpf_object__find_map_by_name(scx_obj, "nodus_pulse_map");
                if (sm) bpf_map__reuse_fd(sm, bpf_map__fd(pulse_map));
            }
            if (quota_map) {
                struct bpf_map *sqm = bpf_object__find_map_by_name(scx_obj, "cgroup_vram_quota_map");
                if (sqm) bpf_map__reuse_fd(sqm, bpf_map__fd(quota_map));
            }
            if (bpf_object__load(scx_obj) != 0) {
                fprintf(stderr, "nodus-osd: warning: scx_nodus load failed (%s); continuing without sched_ext\n",
                        strerror(errno));
                bpf_object__close(scx_obj);
                scx_obj = NULL;
            }
        }
    }

    struct ring_buffer *rb = events_rb
        ? ring_buffer__new(bpf_map__fd(events_rb), on_ringbuf_event, NULL, NULL)
        : NULL;

    signal(SIGINT, on_signal);
    signal(SIGTERM, on_signal);
    printf("nodus-osd: active (pin_dir=%s, scx=%s)\n", pin_dir, scx_obj ? "enabled" : "disabled");
    fflush(stdout);

    while (!g_stop) {
        if (rb)
            ring_buffer__poll(rb, 250);
        else
            usleep(250000);
    }

    if (rb) ring_buffer__free(rb);
    if (scx_obj) bpf_object__close(scx_obj);
    bpf_object__close(guard_obj);
    bpf_object__close(pulse_obj);
    return 0;
}
#else
static int cmd_daemon(const char *bpf_dir, const char *pin_dir, int enable_scx)
{
    (void)bpf_dir;
    (void)pin_dir;
    (void)enable_scx;
    fprintf(stderr, "nodus-osd: built without libbpf (rebuild with HAVE_LIBBPF=1)\n");
    return 1;
}
#endif

static void usage(const char *argv0)
{
    fprintf(stderr,
            "Usage:\n"
            "  %s probe [--bpf-dir <dir>]\n"
            "  %s daemon [--bpf-dir <dir>] [--pin-dir <dir>] [--enable-scx]\n"
            "  %s set-quota <cgroup_id> <limit_mb> <serving|best_effort> [gpu_mask_hex]\n"
            "  %s read-pulse <gpu_id> [--path <bpf_or_shm_path>]\n",
            argv0, argv0, argv0, argv0);
}

int main(int argc, char **argv)
{
    if (argc < 2) {
        usage(argv[0]);
        return 2;
    }

    if (strcmp(argv[1], "probe") == 0) {
        const char *bpf_dir = "os/build/bpf";
        for (int i = 2; i + 1 < argc; ++i) {
            if (strcmp(argv[i], "--bpf-dir") == 0)
                bpf_dir = argv[++i];
        }
        return cmd_probe(bpf_dir);
    }

    if (strcmp(argv[1], "daemon") == 0) {
        const char *bpf_dir = "os/build/bpf";
        const char *pin_dir = NODUS_BPF_PIN_DIR;
        int enable_scx = 0;
        for (int i = 2; i < argc; ++i) {
            if (strcmp(argv[i], "--bpf-dir") == 0 && i + 1 < argc)
                bpf_dir = argv[++i];
            else if (strcmp(argv[i], "--pin-dir") == 0 && i + 1 < argc)
                pin_dir = argv[++i];
            else if (strcmp(argv[i], "--enable-scx") == 0)
                enable_scx = 1;
        }
        return cmd_daemon(bpf_dir, pin_dir, enable_scx);
    }

    if (strcmp(argv[1], "set-quota") == 0) {
        if (argc < 5) {
            usage(argv[0]);
            return 2;
        }
        uint64_t cg = strtoull(argv[2], NULL, 0);
        uint64_t mb = strtoull(argv[3], NULL, 0);
        const char *cls = argv[4];
        uint32_t mask = (argc >= 6) ? (uint32_t)strtoul(argv[5], NULL, 0) : 0xFFFFU;
        return cmd_set_quota(cg, mb, cls, mask, NODUS_BPF_QUOTA_MAP_PATH);
    }

    if (strcmp(argv[1], "read-pulse") == 0) {
        if (argc < 3) {
            usage(argv[0]);
            return 2;
        }
        uint32_t gpu = (uint32_t)strtoul(argv[2], NULL, 0);
        const char *path = NODUS_BPF_PULSE_MAP_PATH;
        for (int i = 3; i + 1 < argc; ++i) {
            if (strcmp(argv[i], "--path") == 0)
                path = argv[++i];
        }
        return cmd_read_pulse(gpu, path);
    }

    usage(argv[0]);
    return 2;
}
