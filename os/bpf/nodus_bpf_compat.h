/* SPDX-License-Identifier: GPL-2.0 OR Apache-2.0 */
/*
 * nodus_bpf_compat.h — Self-contained CO-RE kernel type definitions for
 * Nodus vGPU eBPF programs (Tier A: Stock Linux 6.12+).
 *
 * Uses __attribute__((preserve_access_index)) so clang emits CO-RE relocations
 * (.BTF + .BTF.ext) that libbpf resolves against the running kernel's BTF at
 * load time, without requiring a host-specific vmlinux.h at compile time.
 */
#ifndef NODUS_BPF_COMPAT_H
#define NODUS_BPF_COMPAT_H

#ifdef __BPF__

/* Tell bpf_tracing.h to use kernel BTF pt_regs field names (di, si, ax, ...) */
#ifndef __VMLINUX_H__
#define __VMLINUX_H__
#endif

typedef unsigned char __u8;
typedef short __s16;
typedef unsigned short __u16;
typedef int __s32;
typedef unsigned int __u32;
typedef long long __s64;
typedef unsigned long long __u64;

typedef __u8 uint8_t;
typedef __u16 uint16_t;
typedef __u32 uint32_t;
typedef __u64 uint64_t;
typedef __s32 int32_t;
typedef __s64 int64_t;
typedef __u64 size_t;

typedef __u8 u8;
typedef __u16 u16;
typedef __u32 u32;
typedef __u64 u64;
typedef __s32 s32;
typedef __s64 s64;
typedef _Bool bool;
#define true 1
#define false 0

typedef __u16 __be16;
typedef __u32 __be32;
typedef __u32 __wsum;

#ifndef NULL
#define NULL ((void *)0)
#endif

/* Standard Linux errnos used in LSM/BPF hooks */
#define EPERM   1
#define ENOENT  2
#define ENOMEM  12
#define EACCES  13
#define EINVAL  22

/* BPF map types & flags (upstream linux/bpf.h) */
enum bpf_map_type {
    BPF_MAP_TYPE_UNSPEC         = 0,
    BPF_MAP_TYPE_HASH           = 1,
    BPF_MAP_TYPE_ARRAY          = 2,
    BPF_MAP_TYPE_PERCPU_ARRAY   = 6,
    BPF_MAP_TYPE_RINGBUF        = 27,
    BPF_MAP_TYPE_TASK_STORAGE   = 29,
    BPF_MAP_TYPE_CGRP_STORAGE   = 32,
};

#define BPF_ANY                     0
#define BPF_NOEXIST                 1
#define BPF_EXIST                   2
#define BPF_F_MMAPABLE              (1U << 10)
#define BPF_F_NO_PREALLOC           (1U << 0)

/* Minimal CO-RE kernel structs with preserve_access_index */
#pragma clang attribute push (__attribute__((preserve_access_index)), apply_to = record)

struct pt_regs {
    unsigned long r15;
    unsigned long r14;
    unsigned long r13;
    unsigned long r12;
    unsigned long bp;
    unsigned long bx;
    unsigned long r11;
    unsigned long r10;
    unsigned long r9;
    unsigned long r8;
    unsigned long ax;
    unsigned long cx;
    unsigned long dx;
    unsigned long si;
    unsigned long di;
    unsigned long orig_ax;
    unsigned long ip;
    unsigned long cs;
    unsigned long flags;
    unsigned long sp;
    unsigned long ss;
};

struct inode {
    u32 i_rdev;
};

struct file {
    struct inode *f_inode;
    unsigned int f_flags;
};

struct task_struct {
    int pid;
    int tgid;
    unsigned int flags;
    int prio;
    struct {
        u64 slice;
        u64 dsq_vtime;
    } scx;
};

/* Tracepoint payload for tp/dma_fence/dma_fence_init & dma_fence_signaled */
struct trace_entry {
    unsigned short type;
    unsigned char flags;
    unsigned char preempt_count;
    int pid;
};

struct trace_event_raw_dma_fence {
    struct trace_entry ent;
    u32 __data_loc_driver;
    u32 __data_loc_timeline;
    unsigned int context;
    unsigned int seqno;
};

/* Tracepoint payload for tp/sched/sched_process_exit */
struct trace_event_raw_sched_process_template {
    struct trace_entry ent;
    char comm[16];
    int pid;
    int prio;
};

/* Linux 6.12+ sched_ext (SCX) structs & constants */
enum scx_public_consts {
    SCX_OPS_NAME_LEN    = 128,
    SCX_SLICE_DFL       = 20 * 1000000, /* 20 ms */
    SCX_SLICE_INF       = 0xFFFFFFFFFFFFFFFFULL,
};

enum scx_dsq_id_flags {
    SCX_DSQ_FLAG_BUILTIN = (1ULL << 63),
    SCX_DSQ_LOCAL        = SCX_DSQ_FLAG_BUILTIN | 0,
    SCX_DSQ_GLOBAL       = SCX_DSQ_FLAG_BUILTIN | 1,
    SCX_DSQ_LOCAL_ON     = (1ULL << 62) | SCX_DSQ_FLAG_BUILTIN,
};

enum scx_kick_flags {
    SCX_KICK_IDLE    = (1ULL << 0),
    SCX_KICK_PREEMPT = (1ULL << 1),
    SCX_KICK_WAIT    = (1ULL << 2),
};

struct scx_exit_info {
    int kind;
    s64 exit_code;
    const char *reason;
};

struct sched_ext_ops {
    s32 (*select_cpu)(struct task_struct *p, s32 prev_cpu, u64 wake_flags);
    void (*enqueue)(struct task_struct *p, u64 enq_flags);
    void (*dispatch)(s32 cpu, struct task_struct *prev);
    void (*running)(struct task_struct *p);
    void (*stopping)(struct task_struct *p, bool runnable);
    s32 (*init)(void);
    void (*exit)(struct scx_exit_info *ei);
    u64 flags;
    char name[SCX_OPS_NAME_LEN];
};

#pragma clang attribute pop

/* Linux 6.12+ sched_ext BPF kfuncs (resolved by kernel BTF at load time) */
#ifndef __ksym
#define __ksym __attribute__((section(".ksyms")))
#endif

extern s32 scx_bpf_create_dsq(u64 dsq_id, s32 node) __ksym;
extern s32 scx_bpf_select_cpu_dfl(struct task_struct *p, s32 prev_cpu,
                                  u64 wake_flags, bool *is_idle) __ksym;
extern void scx_bpf_dispatch(struct task_struct *p, u64 dsq_id, u64 slice,
                             u64 enq_flags) __ksym;
extern void scx_bpf_dispatch_vtime(struct task_struct *p, u64 dsq_id, u64 slice,
                                   u64 vtime, u64 enq_flags) __ksym;
extern bool scx_bpf_consume(u64 dsq_id) __ksym;
extern void scx_bpf_kick_cpu(s32 cpu, u64 flags) __ksym;

/* Helper to decode Linux dev_t major/minor (20-bit minor, 12-bit major) */
static __inline u32 nodus_dev_major(u32 dev) {
    return (dev >> 20);
}

static __inline u32 nodus_dev_minor(u32 dev) {
    return (dev & ((1U << 20) - 1U));
}

/* Decode _IOC_TYPE and _IOC_NR and _IOC_SIZE (x86-64/ARM64 standard Linux ioctl) */
static __inline u32 nodus_ioc_type(u32 cmd) {
    return (cmd >> 8) & 0xFFU;
}

static __inline u32 nodus_ioc_nr(u32 cmd) {
    return cmd & 0xFFU;
}

static __inline u32 nodus_ioc_size(u32 cmd) {
    return (cmd >> 16) & 0x3FFFU;
}

#endif /* __BPF__ */
#endif /* NODUS_BPF_COMPAT_H */
