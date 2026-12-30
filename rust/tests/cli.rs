//! The CLI must refuse input it cannot honour instead of silently doing something else.
use std::process::Command;

fn run(args: &[&str]) -> (i32, String, String) {
    let out = Command::new(env!("CARGO_BIN_EXE_open-vgpu-rs")).args(args).output().unwrap();
    let text = |b: &[u8]| String::from_utf8_lossy(b).into_owned();
    (out.status.code().unwrap_or(-1), text(&out.stdout), text(&out.stderr))
}

fn refused(args: &[&str], why: &str) {
    let (code, out, err) = run(args);
    assert_eq!((code, out.as_str()), (2, ""), "{args:?}");
    assert!(err.contains(why), "{args:?}: {err}");
}

#[test]
fn malformed_or_unknown_arguments_are_refused() {
    refused(&["exec", "--mem", "4096", "--gpu", "abc", "--shim", "/bin/sh", "--", "true"], "invalid value for --gpu");
    refused(&["exec", "--mem", "4096", "--gpu=1", "--shim", "/bin/sh", "--", "true"], "unknown or incomplete argument");
    refused(&["cdi", "--gpu", "abc", "--total-mb", "24576"], "invalid value for --gpu");
    refused(&["cdi", "--gpu", "1", "--total-mb", "80g"], "invalid value for --total-mb");
    refused(&["cdi", "--gpu", "1", "--total-mb", "24576", "--slices", "0"], "--slices must be in [1, 16]");
    refused(&["cdi", "--gpu", "1", "--total-mb", "24576", "--slices"], "unknown or incomplete argument");
}

#[test]
fn exec_refuses_a_missing_shim_instead_of_running_uncapped() {
    refused(&["exec", "--mem", "4096", "--shim", "/does/not/exist.so", "--", "echo", "ran"], "shim not found");
}

#[test]
fn cdi_refuses_shim_paths_it_cannot_write_or_must_not_mount() {
    for shim in ["/opt/a\"b/lib.so", "C:\\x\\lib.so", "lib.so", "/opt/x/../../root/x", "/var/run/docker.sock"] {
        let (code, out, _) = run(&["cdi", "--gpu", "0", "--total-mb", "8192", "--slices", "1", "--shim", shim]);
        assert_eq!((code, out.as_str()), (2, ""), "{shim}");
    }
}

#[test]
fn valid_commands_still_work_and_each_exec_gets_its_own_cap() {
    let (code, out, _) = run(&["cdi", "--gpu", "1", "--total-mb", "24576", "--slices", "2", "--shim", "/opt/open-vgpu/lib/libopenvgpu.so"]);
    assert_eq!(code, 0);
    assert!(out.contains("VGPU_MEM_LIMIT_MB=11776") && out.contains("/dev/nvidia1"), "{out}");
    // /bin/sh stands in for the shim: ld.so ignores it, and the child just prints its environment.
    let exec = || {
        run(&[
            "exec",
            "--mem",
            "4096",
            "--gpu",
            "1",
            "--shim",
            "/bin/sh",
            "--",
            "/bin/sh",
            "-c",
            "printf '%s\\n%s\\n%s\\n' \"$VGPU_MEM_LIMIT_MB\" \"$CUDA_VISIBLE_DEVICES\" \"$VGPU_SHARED\"",
        ])
    };
    let ((code, first, _), (_, second, _)) = (exec(), exec());
    assert_eq!(code, 0);
    assert!(first.starts_with("4096\n1\n/dev/shm/open-vgpu-slice-0-"), "{first}");
    assert_ne!(first, second, "two runs must not share one cap");
}

#[test]
fn run_subcommand_supports_short_flags_gib_units_and_sm_limit() {
    let out = Command::new(env!("CARGO_BIN_EXE_open-vgpu-rs"))
        .env("CUDA_DEVICE_SM_LIMIT", "99")
        .env("VGPU_SM_LIMIT", "99")
        .args([
            "run",
            "-m",
            "4g",
            "-g",
            "2",
            "--sm",
            "45%",
            "--shim",
            "/bin/sh",
            "--",
            "/bin/sh",
            "-c",
            "printf '%s:%s:%s:%s' \"$VGPU_MEM_LIMIT_MB\" \"$CUDA_VISIBLE_DEVICES\" \"$VGPU_SM_LIMIT\" \"$CUDA_DEVICE_SM_LIMIT\"",
        ])
        .output()
        .unwrap();
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(String::from_utf8_lossy(&out.stdout), "4096:2:45:45");

    let (help_code, _, help_err) = run(&["--help"]);
    assert_eq!(help_code, 0);
    assert!(help_err.contains("open-vgpu-rs run"), "{help_err}");
}
