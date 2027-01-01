//! Adversarial security regression tests for open-vgpu-rs path normalization, CLI, and SliceLedger.

use open_vgpu_rs::ledger::{
    create_exclusive_shm_file, normalize_strict_abs_path, validate_host_mount_safe,
    validate_shim_path, SliceLedger, SliceRecord, MAX_OOM_SLICE_KEYS,
};
use std::collections::HashMap;
use std::os::unix::fs::{symlink, PermissionsExt};
use std::path::PathBuf;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

fn run_cmd(args: &[&str], extra_env: &[(&str, &str)]) -> (i32, String, String) {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_open-vgpu-rs"));
    cmd.args(args);
    for &(k, v) in extra_env {
        cmd.env(k, v);
    }
    let out = cmd.output().expect("spawn open-vgpu-rs");
    let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
    (
        out.status.code().unwrap_or(-1),
        text(&out.stdout),
        text(&out.stderr),
    )
}

struct TempTestDir {
    path: PathBuf,
}

impl TempTestDir {
    fn new(prefix: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "ovgpu-sec-test-{prefix}-{}-{nanos}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp test dir");
        Self { path: dir }
    }
}

impl Drop for TempTestDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

#[test]
fn cli_version_matches_cargo_package_version() {
    let expected = format!("open-vgpu-rs {}\n", env!("CARGO_PKG_VERSION"));
    assert_eq!(env!("CARGO_PKG_VERSION"), "0.5.0");

    for flag in ["version", "--version"] {
        let (code, out, err) = run_cmd(&[flag], &[]);
        assert_eq!(code, 0);
        assert_eq!(out, expected);
        assert!(err.is_empty(), "{err}");
    }

    let (help_code, _, help_err) = run_cmd(&["metrics", "--help"], &[]);
    assert_eq!(help_code, 0);
    assert!(
        help_err.contains("open-vgpu-rs 0.5.0"),
        "usage banner did not report 0.5.0: {help_err}"
    );
}

#[test]
fn normalize_strict_abs_path_rejects_unnormalized_and_bypass_forms() {
    assert_eq!(
        normalize_strict_abs_path("/opt/open-vgpu/lib/libopenvgpu.so").unwrap(),
        "/opt/open-vgpu/lib/libopenvgpu.so"
    );
    assert_eq!(normalize_strict_abs_path("/bin/sh").unwrap(), "/bin/sh");

    for bad in [
        "",
        "/",
        "//",
        "libopenvgpu.so",
        "./libopenvgpu.so",
        "../libopenvgpu.so",
        " /opt/libopenvgpu.so",
        "//etc/nodus/evil.so",
        "/./root/evil.so",
        "/etc//nodus/evil.so",
        "/dev//infiniband/uverbs0",
        "/var//run/docker.sock",
        "/opt/open-vgpu/lib/libopenvgpu.so/",
        "/opt/./open-vgpu/lib/libopenvgpu.so",
        "/opt/open-vgpu/../lib/libopenvgpu.so",
        "/opt/open-vgpu/lib/..",
        "/opt/open-vgpu/lib/.",
        "/opt/evil\"quote.so",
        "/opt/evil\\slash.so",
        "/opt/evil\nnewline.so",
        "/opt/evil\rreturn.so",
        "/opt/evil\0nul.so",
    ] {
        assert!(
            normalize_strict_abs_path(bad).is_err(),
            "expected normalize_strict_abs_path to reject {bad:?}"
        );
    }
}

#[test]
fn expanded_forbidden_mounts_and_unnormalized_bypasses_are_rejected() {
    for bad_mount in [
        "//etc/nodus/evil.so",
        "/./root/evil.so",
        "/etc//nodus/evil.so",
        "/dev//infiniband/uverbs0",
        "/var//run/docker.sock",
        "/proc",
        "/proc/1/mem",
        "/proc/self/root/lib.so",
        "/sys",
        "/sys/fs/cgroup/evil.so",
        "/sys/kernel/debug",
        "/etc/shadow",
        "/etc/shadow/sub.so",
        "/etc/kubernetes",
        "/etc/kubernetes/admin.conf",
        "/etc/kubernetes/pki/ca.key.so",
        "/var/lib/kubelet",
        "/var/lib/kubelet/pki/kubelet.crt.so",
        "/root",
        "/root/evil.so",
        "/home",
        "/home/tenant/evil.so",
    ] {
        assert!(
            validate_host_mount_safe(bad_mount).is_err(),
            "expected validate_host_mount_safe to reject {bad_mount:?}"
        );
        assert!(
            validate_shim_path(bad_mount).is_err(),
            "expected validate_shim_path to reject {bad_mount:?}"
        );
    }

    let tmp = TempTestDir::new("symlinks");
    for (idx, forbidden_target) in [
        "/proc/self/mem",
        "/sys/kernel",
        "/etc/shadow",
        "/etc/kubernetes/admin.conf",
        "/var/lib/kubelet/config.yaml",
        "/var/run/docker.sock",
        "/etc/nodus/token",
    ]
    .iter()
    .enumerate()
    {
        let link_path = tmp.path.join(format!("bypass-{idx}.so"));
        symlink(forbidden_target, &link_path).expect("create test symlink");
        let link_str = link_path.to_str().unwrap();
        let norm_link = normalize_strict_abs_path(link_str).unwrap();
        assert!(
            validate_host_mount_safe(&norm_link).is_err(),
            "expected symlink {norm_link:?} -> {forbidden_target:?} to be rejected"
        );
        assert!(
            validate_shim_path(&norm_link).is_err(),
            "expected validate_shim_path to reject symlink {norm_link:?} -> {forbidden_target:?}"
        );
    }

    // Also test symlinked directory ancestor pointing to an existing parent (/var/run) + forbidden child (docker.sock)
    if std::path::Path::new("/var/run").exists() {
        let dir_link = tmp.path.join("var_run_link");
        symlink("/var/run", &dir_link).expect("create /var/run symlink");
        let nested_sock = dir_link.join("docker.sock");
        let nested_str = nested_sock.to_str().unwrap();
        assert!(
            validate_host_mount_safe(nested_str).is_err(),
            "expected ancestor symlink {nested_str:?} -> /var/run/docker.sock to be rejected"
        );
    }
}

#[test]
fn cdi_and_metrics_cli_exit_cleanly_with_code_2_on_invalid_inputs() {
    for bad_shim in [
        "/usr/bin/true",
        "/bin/sh",
        "//etc/nodus/evil.so",
        "/./root/evil.so",
        "/etc//nodus/evil.so",
        "/proc/self/evil.so",
        "/sys/fs/evil.so",
        "/etc/shadow",
        "/etc/kubernetes/evil.so",
        "/var/lib/kubelet/evil.so",
        "/opt/open-vgpu/lib/libopenvgpu.so/",
    ] {
        let (code, out, err) = run_cmd(
            &[
                "cdi",
                "--gpu",
                "0",
                "--total-mb",
                "8192",
                "--slices",
                "1",
                "--shim",
                bad_shim,
            ],
            &[],
        );
        assert_eq!(
            code, 2,
            "cdi --shim {bad_shim:?} must exit 2 (not panic 101), stderr: {err}"
        );
        assert!(out.is_empty(), "unexpected stdout for {bad_shim:?}: {out}");
        assert!(!err.contains("panicked"), "unexpected panic for {bad_shim:?}: {err}");
    }

    for bad_slices in ["65", "1024", "1000000"] {
        let (code, out, err) = run_cmd(&["metrics", "--slices", bad_slices], &[]);
        assert_eq!(code, 2, "metrics --slices {bad_slices} must exit 2: {err}");
        assert!(out.is_empty());
        assert!(err.contains("--slices must be in [0, 64]"), "{err}");
    }
}

#[test]
fn exec_rejects_relative_unnormalized_directory_and_forbidden_shims() {
    let tmp = TempTestDir::new("exec-shim");
    let dir_str = tmp.path.to_str().unwrap();

    let forbidden_link = tmp.path.join("shadow-link.so");
    symlink("/etc/shadow", &forbidden_link).unwrap();
    let forbidden_link_str = forbidden_link.to_str().unwrap();

    for bad_shim in [
        "bin/sh",
        "./shim.so",
        "../bin/sh",
        "//bin/sh",
        "/./bin/sh",
        "/bin//sh",
        "/bin/sh/",
        dir_str,
        forbidden_link_str,
        "/proc/self/exe",
        "/etc/shadow",
    ] {
        let (code, out, err) = run_cmd(
            &["exec", "--mem", "1024", "--shim", bad_shim, "--", "/bin/sh", "-c", "echo bad"],
            &[],
        );
        assert_eq!(
            code, 2,
            "exec --shim {bad_shim:?} must fail closed with code 2, got stdout={out:?} stderr={err:?}"
        );
        assert!(out.is_empty());
    }

    // A regular file under /tmp (which canonicalizes to /private/tmp on macOS) is accepted and canonicalized in LD_PRELOAD.
    let valid_tmp_shim = PathBuf::from(format!(
        "/tmp/ovgpu-test-shim-{}.so",
        std::process::id()
    ));
    std::fs::copy("/bin/sh", &valid_tmp_shim).expect("create temp regular shim");
    let valid_tmp_str = valid_tmp_shim.to_str().unwrap();
    let expected_canon = std::fs::canonicalize(&valid_tmp_shim)
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    let (ok_code, ok_out, ok_err) = run_cmd(
        &[
            "exec",
            "--mem",
            "1024",
            "--shim",
            valid_tmp_str,
            "--",
            "/bin/sh",
            "-c",
            "printf '%s' \"$LD_PRELOAD\"",
        ],
        &[],
    );
    let _ = std::fs::remove_file(&valid_tmp_shim);
    assert_eq!(ok_code, 0, "expected valid /tmp shim to succeed: {ok_err}");
    assert_eq!(ok_out, expected_canon);
}

#[test]
fn exec_uses_128_bit_random_shm_name_and_scrubs_dangerous_env_vars() {
    let mut poisoned_env: Vec<(&str, &str)> = vec![
        ("LD_AUDIT", "/tmp/evil_audit.so"),
        ("CUDA_INJECTION64_PATH", "/tmp/evil_inj64.so"),
        ("CUDA_INJECTION32_PATH", "/tmp/evil_inj32.so"),
        ("NV_COMPUTE_SANITIZER_LOCAL_CONNECTION_OVERRIDE", "1"),
        ("CUDA_DEVICE_MEMORY_LIMIT", "99999999999"),
        ("CUDA_DEVICE_MEMORY_SHARED_CACHE", "/tmp/hijack.shm"),
        ("VGPU_MEM_LIMIT", "999G"),
        ("VGPU_RESERVE", "0"),
        ("CUDA_MPS_PIPE_DIRECTORY", "/tmp/mps-pipe"),
        ("CUDA_MPS_LOG_DIRECTORY", "/tmp/mps-log"),
        ("CUDA_MPS_ACTIVE_THREAD_PERCENTAGE", "100"),
        ("CUDA_MPS_PINNED_DEVICE_MEM_LIMIT", "999G"),
        ("CU_HOOK_ALLOC", "/tmp/cuhook1.so"),
        ("CU_HOOK_INIT", "/tmp/cuhook2.so"),
        (
            "LD_LIBRARY_PATH",
            "/tmp:/tmp/sub:/var/tmp://var//tmp/evil:/dev/shm:/dev/shm/x:/opt/safe/lib64:/usr/../tmp:",
        ),
        ("SAFE_USER_VAR", "keep-me"),
    ];
    let limit_keys: Vec<String> = (0..=15)
        .map(|i| format!("CUDA_DEVICE_MEMORY_LIMIT_{i}"))
        .collect();
    for k in &limit_keys {
        poisoned_env.push((k.as_str(), "99999999999"));
    }

    let (code, out, err) = run_cmd(
        &[
            "exec",
            "--mem",
            "2048",
            "--gpu",
            "0",
            "--name",
            "sec-slice",
            "--shim",
            "/bin/sh",
            "--",
            "/usr/bin/env",
        ],
        &poisoned_env,
    );
    assert_eq!(code, 0, "exec failed: {err}");

    let mut child_env: HashMap<String, String> = HashMap::new();
    for line in out.lines() {
        if let Some((k, v)) = line.split_once('=') {
            child_env.insert(k.to_string(), v.to_string());
        }
    }

    for scrubbed in [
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
        "CU_HOOK_ALLOC",
        "CU_HOOK_INIT",
    ] {
        assert!(
            !child_env.contains_key(scrubbed),
            "expected {scrubbed} to be scrubbed from child env"
        );
    }
    for k in &limit_keys {
        assert!(
            !child_env.contains_key(k),
            "expected {k} to be scrubbed from child env"
        );
    }

    assert_eq!(
        child_env.get("LD_LIBRARY_PATH").map(String::as_str),
        Some("/opt/safe/lib64")
    );
    assert_eq!(
        child_env.get("SAFE_USER_VAR").map(String::as_str),
        Some("keep-me")
    );
    assert_eq!(
        child_env.get("VGPU_MEM_LIMIT_MB").map(String::as_str),
        Some("2048")
    );

    let shared = child_env.get("VGPU_SHARED").expect("VGPU_SHARED set");
    let token = shared
        .strip_prefix("/dev/shm/open-vgpu-sec-slice-")
        .and_then(|s| s.strip_suffix(".shm"))
        .expect("VGPU_SHARED prefix and suffix");
    assert_eq!(token.len(), 32, "expected 128-bit (32 hex char) random token, got {token:?}");
    assert!(
        token.chars().all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase()),
        "expected lowercase hex token, got {token:?}"
    );

    // If LD_LIBRARY_PATH contains only untrusted scratch dirs, it must be removed entirely.
    let (code2, out2, _) = run_cmd(
        &[
            "exec",
            "--mem",
            "2048",
            "--shim",
            "/bin/sh",
            "--",
            "/usr/bin/env",
        ],
        &[("LD_LIBRARY_PATH", "/tmp:/var/tmp:/dev/shm")],
    );
    assert_eq!(code2, 0);
    assert!(
        !out2.lines().any(|l| l.starts_with("LD_LIBRARY_PATH=")),
        "expected LD_LIBRARY_PATH to be removed completely when all entries are untrusted"
    );
}

#[test]
fn exclusive_shm_file_enforces_0600_and_refuses_symlinks_or_collisions() {
    let tmp = TempTestDir::new("shm-excl");
    let shm_file = tmp.path.join("open-vgpu-slice-0-deadbeef.shm");

    let created = create_exclusive_shm_file(&shm_file).expect("create exclusive shm file");
    let meta = created.metadata().expect("stat created shm file");
    assert!(meta.file_type().is_file());
    assert_eq!(meta.permissions().mode() & 0o777, 0o600);
    drop(created);

    // Second creation on existing path must fail exclusively.
    assert!(
        create_exclusive_shm_file(&shm_file).is_err(),
        "expected exclusive creation to reject pre-existing file"
    );

    // Symlink (dangling or valid) at target path must be refused.
    let victim = tmp.path.join("victim-target");
    std::fs::write(&victim, b"secret").unwrap();
    let symlink_shm = tmp.path.join("open-vgpu-symlink.shm");
    symlink(&victim, &symlink_shm).unwrap();
    assert!(
        create_exclusive_shm_file(&symlink_shm).is_err(),
        "expected exclusive creation to reject symlink"
    );

    let dangling_shm = tmp.path.join("open-vgpu-dangling.shm");
    symlink(tmp.path.join("nonexistent"), &dangling_shm).unwrap();
    assert!(
        create_exclusive_shm_file(&dangling_shm).is_err(),
        "expected exclusive creation to reject dangling symlink"
    );
}

#[test]
fn ledger_prevents_u64_max_overflow_and_bounds_slice_oom_denied_keys() {
    let mut l = SliceLedger::new(0);
    l.register_gpu(0, u64::MAX);
    assert_eq!(l.allocatable_mb(0).unwrap(), u64::MAX);

    l.create(SliceRecord {
        name: "near-max".into(),
        gpu_index: 0,
        mem_limit_mb: u64::MAX - 256,
        compute_pct: None,
    })
    .expect("first slice within u64::MAX cap");
    assert_eq!(l.allocated_mb(0), u64::MAX - 256);

    // Requesting 512 MiB or u64::MAX MiB overflows u64 and must fail closed instead of saturating <= u64::MAX.
    for req_mb in [512u64, u64::MAX] {
        let res = l.create(SliceRecord {
            name: format!("overflow-{req_mb}"),
            gpu_index: 0,
            mem_limit_mb: req_mb,
            compute_pct: None,
        });
        assert!(res.is_err(), "expected u64 overflow slice ({req_mb}) to be rejected");
    }
    assert_eq!(l.oom_denied_total(), 2);

    // Flood distinct slice names and verify map cardinality stays bounded by MAX_OOM_SLICE_KEYS (1024).
    let mut bounded = SliceLedger::new(1024);
    bounded.register_gpu(0, 8192);
    for i in 0..(MAX_OOM_SLICE_KEYS + 600) {
        let key = format!("flood-slice-{i}");
        bounded.record_oom_denial(Some(&key));
    }
    assert_eq!(
        bounded.oom_denied_total(),
        (MAX_OOM_SLICE_KEYS + 600) as u64
    );
    assert_eq!(bounded.slice_oom_denied_key_count(), MAX_OOM_SLICE_KEYS);
    assert_eq!(bounded.slice_oom_denials("flood-slice-0"), 1);
    assert_eq!(
        bounded.slice_oom_denials(&format!("flood-slice-{}", MAX_OOM_SLICE_KEYS - 1)),
        1
    );
    assert_eq!(
        bounded.slice_oom_denials(&format!("flood-slice-{MAX_OOM_SLICE_KEYS}")),
        0
    );

    // Existing tracked key still increments even when the map is at capacity.
    bounded.record_oom_denial(Some("flood-slice-0"));
    assert_eq!(bounded.slice_oom_denials("flood-slice-0"), 2);
    assert_eq!(bounded.slice_oom_denied_key_count(), MAX_OOM_SLICE_KEYS);
}
