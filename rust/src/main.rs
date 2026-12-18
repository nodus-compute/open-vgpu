use open_vgpu_rs::ledger::{validate_slice_name, SliceLedger, SliceRecord};
use open_vgpu_rs::metrics::{serve_forever, DEFAULT_LISTEN_ADDR};
use std::env;
use std::process::{self, Command};
use std::sync::{Arc, RwLock};

const DEFAULT_SHIM: &str = "/opt/open-vgpu/lib/libopenvgpu.so";

fn usage() {
    eprintln!(
        "open-vgpu-rs 0.2.0 — instant native GPU virtualization CLI (zero Python runtime)\n\n\
         USAGE:\n  \
           open-vgpu-rs exec    --mem <MB> [--gpu <IDX>] [--name <SLICE>] [--shim <PATH>] -- <CMD...>\n  \
           open-vgpu-rs cdi     --gpu <IDX> --total-mb <MB> --slices <N> [--shim <PATH>]\n  \
           open-vgpu-rs metrics [--listen <ADDR>] [--gpu <IDX>] [--total-mb <MB>] [--slices <N>]\n  \
           open-vgpu-rs version"
    );
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        usage();
        process::exit(2);
    }
    match args[0].as_str() {
        "version" | "--version" => println!("open-vgpu-rs 0.2.0"),
        "cdi" => run_cdi(&args[1..]),
        "exec" => run_exec(&args[1..]),
        "metrics" => run_metrics(&args[1..]),
        _ => {
            usage();
            process::exit(2);
        }
    }
}

fn run_metrics(args: &[String]) {
    let mut listen = DEFAULT_LISTEN_ADDR.to_string();
    let mut gpu: u32 = 0;
    let mut total_mb: u64 = 24576;
    let mut slices: u32 = 0;
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--help" | "-h" => {
                usage();
                process::exit(0);
            }
            "--listen" if i + 1 < args.len() => {
                listen = args[i + 1].clone();
                i += 2;
            }
            "--gpu" if i + 1 < args.len() => {
                gpu = args[i + 1].parse().unwrap_or(0);
                i += 2;
            }
            "--total-mb" if i + 1 < args.len() => {
                total_mb = args[i + 1].parse().unwrap_or(24576);
                i += 2;
            }
            "--slices" if i + 1 < args.len() => {
                slices = args[i + 1].parse().unwrap_or(0);
                i += 2;
            }
            _ => i += 1,
        }
    }

    let mut l = SliceLedger::new(1024);
    l.register_gpu(gpu, total_mb);
    if slices > 0 {
        let per = l.allocatable_mb(gpu).unwrap_or_else(|e| {
            eprintln!("error: {e}");
            process::exit(1);
        }) / u64::from(slices);
        for s in 0..slices {
            if let Err(e) = l.create(SliceRecord {
                name: format!("gpu{gpu}-slice{s}-{per}m"),
                gpu_index: gpu,
                mem_limit_mb: per,
                compute_pct: None,
            }) {
                eprintln!("error: {e}");
                process::exit(1);
            }
        }
    }

    if let Err(e) = serve_forever(&listen, Arc::new(RwLock::new(l))) {
        eprintln!("error: failed to bind {listen}: {e}");
        process::exit(1);
    }
}

fn run_cdi(args: &[String]) {
    let mut gpu: u32 = 0;
    let mut total_mb: u64 = 24576;
    let mut slices: u32 = 4;
    let mut shim = DEFAULT_SHIM.to_string();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--gpu" if i + 1 < args.len() => {
                gpu = args[i + 1].parse().unwrap_or(0);
                i += 2;
            }
            "--total-mb" if i + 1 < args.len() => {
                total_mb = args[i + 1].parse().unwrap_or(24576);
                i += 2;
            }
            "--slices" if i + 1 < args.len() => {
                slices = args[i + 1].parse().unwrap_or(4);
                i += 2;
            }
            "--shim" if i + 1 < args.len() => {
                shim = args[i + 1].clone();
                i += 2;
            }
            _ => i += 1,
        }
    }
    let mut l = SliceLedger::new(1024);
    l.register_gpu(gpu, total_mb);
    let per = l.allocatable_mb(gpu).unwrap_or_else(|e| {
        eprintln!("error: {e}");
        process::exit(1);
    }) / u64::from(slices.max(1));
    for s in 0..slices.max(1) {
        if let Err(e) = l.create(SliceRecord {
            name: format!("gpu{gpu}-slice{s}-{per}m"),
            gpu_index: gpu,
            mem_limit_mb: per,
            compute_pct: None,
        }) {
            eprintln!("error: {e}");
            process::exit(1);
        }
    }
    print!("{}", l.render_cdi_json(&shim));
}

fn run_exec(args: &[String]) {
    let mut mem_mb: u64 = 0;
    let mut gpu: u32 = 0;
    let mut name = "slice-0".to_string();
    let mut shim = DEFAULT_SHIM.to_string();
    let mut cmd_start: Option<usize> = None;

    let mut i = 0;
    while i < args.len() {
        if args[i] == "--" {
            cmd_start = Some(i + 1);
            break;
        }
        match args[i].as_str() {
            "--mem" if i + 1 < args.len() => {
                mem_mb = args[i + 1].parse().unwrap_or(0);
                i += 2;
            }
            "--gpu" if i + 1 < args.len() => {
                gpu = args[i + 1].parse().unwrap_or(0);
                i += 2;
            }
            "--name" if i + 1 < args.len() => {
                name = args[i + 1].clone();
                i += 2;
            }
            "--shim" if i + 1 < args.len() => {
                shim = args[i + 1].clone();
                i += 2;
            }
            _ => i += 1,
        }
    }

    let Some(idx) = cmd_start else {
        eprintln!("error: missing `-- <command...>`");
        process::exit(2);
    };
    if idx >= args.len() || mem_mb < 128 {
        eprintln!("error: specify --mem >= 128 and a command after `--`");
        process::exit(2);
    }
    if let Err(e) = validate_slice_name(&name) {
        eprintln!("error: {e}");
        process::exit(2);
    }

    let status = Command::new(&args[idx])
        .args(&args[idx + 1..])
        .env_remove("LD_AUDIT")
        .env_remove("CUDA_INJECTION64_PATH")
        .env("LD_PRELOAD", &shim)
        .env("VGPU_MEM_LIMIT_MB", mem_mb.to_string())
        .env("VGPU_NAME", &name)
        .env("CUDA_VISIBLE_DEVICES", gpu.to_string())
        .status()
        .unwrap_or_else(|e| {
            eprintln!("error launching {:?}: {e}", args[idx]);
            process::exit(127);
        });
    process::exit(status.code().unwrap_or(1));
}
