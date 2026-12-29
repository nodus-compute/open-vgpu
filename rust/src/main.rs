use open_vgpu_rs::ledger::{
    create_exclusive_shm_file, normalize_strict_abs_path, validate_host_mount_safe,
    validate_shim_path, validate_slice_name, SliceLedger, SliceRecord,
};
use open_vgpu_rs::metrics::{serve_forever, DEFAULT_LISTEN_ADDR};
use std::env;
use std::fmt::Write as _;
use std::io::Read as _;
use std::path::Path;
use std::process::{self, Command};
use std::sync::{Arc, RwLock};

const DEFAULT_SHIM: &str = "/opt/open-vgpu/lib/libopenvgpu.so";

const SCRUB_ENV_KEYS: &[&str] = &[
    "LD_AUDIT",
    "CUDA_INJECTION64_PATH",
    "CUDA_INJECTION32_PATH",
    "NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE",
    "CUDA_DEVICE_MEMORY_LIMIT",
    "CUDA_DEVICE_MEMORY_SHARED_CACHE",
    "VGPU_MEM_LIMIT",
    "VGPU_RESERVE",
    "CUDA_MPS_PIPE_DIRECTORY",
    "CUDA_MPS_LOG_DIRECTORY",
    "CUDA_MPS_ACTIVE_THREAD_PERCENTAGE",
    "CUDA_MPS_PINNED_DEVICE_MEM_LIMIT",
];

fn usage() {
    eprintln!(
        "open-vgpu-rs {} — instant native GPU virtualization CLI (zero Python runtime)\n\n\
         USAGE:\n  \
           open-vgpu-rs exec    --mem <MB> [--gpu <IDX>] [--name <SLICE>] [--shim <PATH>] -- <CMD...>\n  \
           open-vgpu-rs cdi     --gpu <IDX> --total-mb <MB> --slices <N> [--shim <PATH>]\n  \
           open-vgpu-rs metrics [--listen <ADDR>] [--gpu <IDX>] [--total-mb <MB>] [--slices <N>]\n  \
           open-vgpu-rs version",
        env!("CARGO_PKG_VERSION")
    );
}

fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    if args.is_empty() {
        usage();
        process::exit(2);
    }
    match args[0].as_str() {
        "version" | "--version" => println!("open-vgpu-rs {}", env!("CARGO_PKG_VERSION")),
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
                gpu = num("--gpu", &args[i + 1]);
                i += 2;
            }
            "--total-mb" if i + 1 < args.len() => {
                total_mb = num("--total-mb", &args[i + 1]);
                i += 2;
            }
            "--slices" if i + 1 < args.len() => {
                slices = num("--slices", &args[i + 1]);
                i += 2;
            }
            other => die(&format!("unknown or incomplete argument {other:?}")),
        }
    }
    if slices > 64 {
        die("--slices must be in [0, 64]");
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
                gpu = num("--gpu", &args[i + 1]);
                i += 2;
            }
            "--total-mb" if i + 1 < args.len() => {
                total_mb = num("--total-mb", &args[i + 1]);
                i += 2;
            }
            "--slices" if i + 1 < args.len() => {
                slices = num("--slices", &args[i + 1]);
                i += 2;
            }
            "--shim" if i + 1 < args.len() => {
                shim = args[i + 1].clone();
                i += 2;
            }
            other => die(&format!("unknown or incomplete argument {other:?}")),
        }
    }
    if !(1..=16).contains(&slices) {
        die("--slices must be in [1, 16]");
    }
    validate_shim_path(&shim).unwrap_or_else(|e| die(&e));

    let mut l = SliceLedger::new(1024);
    l.register_gpu(gpu, total_mb);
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
    let cdi = l.try_render_cdi_json(&shim).unwrap_or_else(|e| die(&e));
    print!("{cdi}");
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
                mem_mb = num("--mem", &args[i + 1]);
                i += 2;
            }
            "--gpu" if i + 1 < args.len() => {
                gpu = num("--gpu", &args[i + 1]);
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
            other => die(&format!("unknown or incomplete argument {other:?}")),
        }
    }

    let idx = match cmd_start {
        Some(i) => i,
        None => {
            eprintln!("error: missing `-- <command...>`");
            process::exit(2);
        }
    };
    if idx >= args.len() || mem_mb < 128 {
        eprintln!("error: specify --mem >= 128 and a command after `--`");
        process::exit(2);
    }
    if let Err(e) = validate_slice_name(&name) {
        eprintln!("error: {e}");
        process::exit(2);
    }

    let normalized_shim = normalize_strict_abs_path(&shim).unwrap_or_else(|e| die(&e));
    validate_host_mount_safe(&normalized_shim).unwrap_or_else(|e| die(&e));

    let raw_meta = std::fs::metadata(&normalized_shim)
        .unwrap_or_else(|_| die(&format!("shim not found: {normalized_shim}")));
    if !raw_meta.file_type().is_file() {
        die(&format!("shim is not a regular file: {normalized_shim}"));
    }

    let canon_buf = std::fs::canonicalize(&normalized_shim).unwrap_or_else(|e| {
        die(&format!(
            "failed to canonicalize shim {normalized_shim:?}: {e}"
        ))
    });
    let canon_meta = std::fs::metadata(&canon_buf)
        .unwrap_or_else(|_| die(&format!("shim not found: {normalized_shim}")));
    if !canon_meta.file_type().is_file() {
        die(&format!("shim is not a regular file: {normalized_shim}"));
    }
    let canon_shim = canon_buf
        .to_str()
        .unwrap_or_else(|| die("canonical shim path is not valid UTF-8"));
    validate_host_mount_safe(canon_shim).unwrap_or_else(|e| die(&e));

    // One cap for this run's processes, private to it with 128 bits of /dev/urandom entropy.
    let rand_hex = random_hex_128().unwrap_or_else(|e| die(&e));
    let shared = format!("/dev/shm/open-vgpu-{name}-{rand_hex}.shm");
    match std::fs::symlink_metadata("/dev/shm") {
        Ok(shm_meta) => {
            if shm_meta.file_type().is_symlink() || !shm_meta.file_type().is_dir() {
                die("/dev/shm must be a directory and not a symlink");
            }
            let file = create_exclusive_shm_file(Path::new(&shared))
                .unwrap_or_else(|e| die(&format!("failed to create shared cap {shared}: {e}")));
            drop(file);
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => die(&format!("failed to inspect /dev/shm: {e}")),
    }

    let mut cmd = Command::new(&args[idx]);
    cmd.args(&args[idx + 1..]);
    scrub_child_env(&mut cmd);
    cmd.env("LD_PRELOAD", canon_shim)
        .env("VGPU_MEM_LIMIT_MB", mem_mb.to_string())
        .env("VGPU_NAME", &name)
        // One cap per slice, not per process: every process of this slice shares one counter.
        .env("VGPU_SHARED", &shared)
        .env("CUDA_VISIBLE_DEVICES", gpu.to_string());

    let status = match cmd.status() {
        Ok(s) => s,
        Err(e) => {
            let _ = std::fs::remove_file(&shared);
            eprintln!("error launching {:?}: {e}", args[idx]);
            process::exit(127);
        }
    };
    let _ = std::fs::remove_file(&shared);
    process::exit(status.code().unwrap_or(1));
}

fn scrub_child_env(cmd: &mut Command) {
    for key in SCRUB_ENV_KEYS {
        cmd.env_remove(key);
    }
    for idx in 0..=15 {
        cmd.env_remove(format!("CUDA_DEVICE_MEMORY_LIMIT_{idx}"));
    }
    for (key, _) in env::vars_os() {
        if key.to_string_lossy().starts_with("CU_HOOK_") {
            cmd.env_remove(&key);
        }
    }
    if let Some(raw_ld) = env::var_os("LD_LIBRARY_PATH") {
        match raw_ld.to_str() {
            Some(ld_str) => {
                let kept: Vec<&str> = ld_str
                    .split(':')
                    .filter(|entry| !is_untrusted_ld_library_entry(entry))
                    .collect();
                if kept.is_empty() {
                    cmd.env_remove("LD_LIBRARY_PATH");
                } else {
                    cmd.env("LD_LIBRARY_PATH", kept.join(":"));
                }
            }
            None => {
                cmd.env_remove("LD_LIBRARY_PATH");
            }
        }
    }
}

fn is_untrusted_ld_library_entry(entry: &str) -> bool {
    let trimmed = entry.trim();
    if trimmed.is_empty() {
        return true;
    }
    let matches_scratch_dir = |p: &str| -> bool {
        const UNTRUSTED_DIRS: &[&str] = &[
            "/tmp",
            "/var/tmp",
            "/dev/shm",
            "/private/tmp",
            "/private/var/tmp",
        ];
        UNTRUSTED_DIRS
            .iter()
            .any(|bad| p == *bad || p.starts_with(&format!("{bad}/")))
    };
    if matches_scratch_dir(trimmed) {
        return true;
    }
    if trimmed.starts_with('/') {
        let mut stack: Vec<&str> = Vec::new();
        for seg in trimmed.split('/') {
            match seg {
                "" | "." => {}
                ".." => {
                    let _ = stack.pop();
                }
                _ => stack.push(seg),
            }
        }
        let collapsed = format!("/{}", stack.join("/"));
        if matches_scratch_dir(&collapsed) {
            return true;
        }
    }
    if let Ok(canon) = std::fs::canonicalize(trimmed) {
        if let Some(canon_str) = canon.to_str() {
            if matches_scratch_dir(canon_str) {
                return true;
            }
        }
    }
    false
}

fn random_hex_128() -> Result<String, String> {
    let mut bytes = [0u8; 16];
    let mut urandom = std::fs::File::open("/dev/urandom")
        .map_err(|e| format!("failed to open /dev/urandom: {e}"))?;
    urandom
        .read_exact(&mut bytes)
        .map_err(|e| format!("failed to read /dev/urandom: {e}"))?;
    let mut out = String::with_capacity(32);
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    Ok(out)
}

fn die(msg: &str) -> ! {
    eprintln!("error: {msg}");
    process::exit(2);
}

fn num<T: std::str::FromStr>(flag: &str, v: &str) -> T {
    v.parse()
        .unwrap_or_else(|_| die(&format!("invalid value for {flag}: {v:?}")))
}
