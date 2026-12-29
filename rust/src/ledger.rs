//! Atomic VRAM slice ledger for open-vgpu-rs (zero external crates, pure std).
//!
//! Enforces strict physical GPU VRAM accounting across concurrent slices with headroom
//! reservation and fail-closed validation against oversubscription or path traversal.

use std::collections::BTreeMap;
use std::fmt::Write as _;

pub const BYTES_PER_MIB: u64 = 1024 * 1024;
pub const MAX_OOM_SLICE_KEYS: usize = 1024;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SliceRecord {
    pub name: String,
    pub gpu_index: u32,
    pub mem_limit_mb: u64,
    pub compute_pct: Option<u8>,
}

#[derive(Debug, Default)]
pub struct SliceLedger {
    gpu_total_mb: BTreeMap<u32, u64>,
    reserve_mb: u64,
    slices: BTreeMap<String, SliceRecord>,
    slice_mem_used_bytes: BTreeMap<String, u64>,
    gpu_util_pct: BTreeMap<u32, u8>,
    oom_denied_total: u64,
    slice_oom_denied: BTreeMap<String, u64>,
}

impl SliceLedger {
    pub fn new(reserve_mb: u64) -> Self {
        Self {
            gpu_total_mb: BTreeMap::new(),
            reserve_mb,
            slices: BTreeMap::new(),
            slice_mem_used_bytes: BTreeMap::new(),
            gpu_util_pct: BTreeMap::new(),
            oom_denied_total: 0,
            slice_oom_denied: BTreeMap::new(),
        }
    }

    pub fn register_gpu(&mut self, gpu_index: u32, total_mb: u64) {
        self.gpu_total_mb.insert(gpu_index, total_mb);
    }

    pub fn allocatable_mb(&self, gpu_index: u32) -> Result<u64, String> {
        let total = *self
            .gpu_total_mb
            .get(&gpu_index)
            .ok_or_else(|| format!("unknown GPU index {gpu_index}"))?;
        if total <= self.reserve_mb {
            return Err(format!(
                "GPU {gpu_index} total VRAM ({total} MiB) <= reserve ({} MiB)",
                self.reserve_mb
            ));
        }
        Ok(total - self.reserve_mb)
    }

    pub fn allocated_mb(&self, gpu_index: u32) -> u64 {
        self.slices
            .values()
            .filter(|s| s.gpu_index == gpu_index)
            .map(|s| s.mem_limit_mb)
            .fold(0u64, u64::saturating_add)
    }

    pub fn create(&mut self, rec: SliceRecord) -> Result<SliceRecord, String> {
        validate_slice_name(&rec.name)?;
        if rec.mem_limit_mb < 128 {
            return Err(format!(
                "mem_limit_mb must be >= 128 MiB, got {}",
                rec.mem_limit_mb
            ));
        }
        if let Some(pct) = rec.compute_pct {
            if pct == 0 || pct > 100 {
                return Err(format!("compute_pct must be in [1, 100], got {pct}"));
            }
        }
        if self.slices.contains_key(&rec.name) {
            return Err(format!("slice {:?} already exists", rec.name));
        }
        let cap = self.allocatable_mb(rec.gpu_index)?;
        let used = self.allocated_mb(rec.gpu_index);
        if used
            .checked_add(rec.mem_limit_mb)
            .is_none_or(|next| next > cap)
        {
            self.record_oom_denial(Some(&rec.name));
            return Err(format!(
                "VRAM oversubscribed on GPU {}: requested {} MiB, only {} MiB free",
                rec.gpu_index,
                rec.mem_limit_mb,
                cap.saturating_sub(used)
            ));
        }
        self.slice_mem_used_bytes.insert(rec.name.clone(), 0);
        self.slices.insert(rec.name.clone(), rec.clone());
        Ok(rec)
    }

    pub fn remove(&mut self, name: &str) -> Result<SliceRecord, String> {
        let removed = self
            .slices
            .remove(name)
            .ok_or_else(|| format!("slice {name:?} not found"))?;
        self.slice_mem_used_bytes.remove(name);
        self.slice_oom_denied.remove(name);
        Ok(removed)
    }

    pub fn list(&self) -> Vec<&SliceRecord> {
        self.slices.values().collect()
    }

    /// Update current VRAM usage in bytes for an active slice.
    pub fn set_slice_usage_bytes(&mut self, name: &str, used_bytes: u64) -> Result<(), String> {
        if !self.slices.contains_key(name) {
            return Err(format!("slice {name:?} not found"));
        }
        self.slice_mem_used_bytes
            .insert(name.to_string(), used_bytes);
        Ok(())
    }

    /// Update current VRAM usage in MiB for an active slice.
    pub fn set_slice_usage_mb(&mut self, name: &str, used_mb: u64) -> Result<(), String> {
        self.set_slice_usage_bytes(name, used_mb.saturating_mul(BYTES_PER_MIB))
    }

    /// Return tracked VRAM usage in bytes for a slice (defaults to 0).
    pub fn slice_usage_bytes(&self, name: &str) -> u64 {
        self.slice_mem_used_bytes.get(name).copied().unwrap_or(0)
    }

    /// Set utilization percentage [0, 100] for a registered GPU.
    pub fn set_gpu_util_pct(&mut self, gpu_index: u32, util_pct: u8) -> Result<(), String> {
        if util_pct > 100 {
            return Err(format!("util_pct must be in [0, 100], got {util_pct}"));
        }
        if !self.gpu_total_mb.contains_key(&gpu_index) {
            return Err(format!("unknown GPU index {gpu_index}"));
        }
        self.gpu_util_pct.insert(gpu_index, util_pct);
        Ok(())
    }

    /// Return tracked utilization percentage for a GPU (defaults to 0).
    pub fn gpu_util_pct(&self, gpu_index: u32) -> u8 {
        self.gpu_util_pct.get(&gpu_index).copied().unwrap_or(0)
    }

    /// Record an OOM or oversubscription denial, optionally attributed to a slice name.
    pub fn record_oom_denial(&mut self, slice: Option<&str>) {
        self.oom_denied_total = self.oom_denied_total.saturating_add(1);
        if let Some(name) = slice {
            if let Some(entry) = self.slice_oom_denied.get_mut(name) {
                *entry = entry.saturating_add(1);
                return;
            }
            if self.slice_oom_denied.len() >= MAX_OOM_SLICE_KEYS {
                self.slice_oom_denied.retain(|_, count| *count > 0);
            }
            if self.slice_oom_denied.len() < MAX_OOM_SLICE_KEYS {
                self.slice_oom_denied.insert(name.to_string(), 1);
            }
        }
    }

    /// Return total recorded OOM or oversubscription denials across the ledger.
    pub fn oom_denied_total(&self) -> u64 {
        self.oom_denied_total
    }

    /// Return recorded OOM denials attributed to a specific slice name.
    pub fn slice_oom_denials(&self, name: &str) -> u64 {
        self.slice_oom_denied.get(name).copied().unwrap_or(0)
    }

    /// Return the number of distinct slice keys tracked in `slice_oom_denied`.
    pub fn slice_oom_denied_key_count(&self) -> usize {
        self.slice_oom_denied.len()
    }

    /// Render ledger telemetry in Prometheus text exposition format 0.0.4.
    pub fn render_prometheus_metrics(&self) -> String {
        let mut out = String::new();

        out.push_str("# HELP open_vgpu_slice_mem_used_bytes Virtual VRAM currently used by a slice in bytes.\n");
        out.push_str("# TYPE open_vgpu_slice_mem_used_bytes gauge\n");
        for s in self.slices.values() {
            let slice_label = escape_prometheus_label(&s.name);
            let used = self.slice_usage_bytes(&s.name);
            let _ = writeln!(
                out,
                "open_vgpu_slice_mem_used_bytes{{slice=\"{slice_label}\",gpu=\"{}\"}} {used}",
                s.gpu_index
            );
        }

        out.push_str("# HELP open_vgpu_slice_mem_limit_bytes Configured VRAM limit for a slice in bytes.\n");
        out.push_str("# TYPE open_vgpu_slice_mem_limit_bytes gauge\n");
        for s in self.slices.values() {
            let slice_label = escape_prometheus_label(&s.name);
            let limit = s.mem_limit_mb.saturating_mul(BYTES_PER_MIB);
            let _ = writeln!(
                out,
                "open_vgpu_slice_mem_limit_bytes{{slice=\"{slice_label}\",gpu=\"{}\"}} {limit}",
                s.gpu_index
            );
        }

        out.push_str("# HELP open_vgpu_gpu_util_pct Physical GPU utilization percentage.\n");
        out.push_str("# TYPE open_vgpu_gpu_util_pct gauge\n");
        for &gpu in self.gpu_total_mb.keys() {
            let util = self.gpu_util_pct(gpu);
            let _ = writeln!(out, "open_vgpu_gpu_util_pct{{gpu=\"{gpu}\"}} {util}");
        }

        out.push_str("# HELP open_vgpu_active_slices Number of active virtual GPU slices per physical GPU.\n");
        out.push_str("# TYPE open_vgpu_active_slices gauge\n");
        for &gpu in self.gpu_total_mb.keys() {
            let count = self.slices.values().filter(|s| s.gpu_index == gpu).count();
            let _ = writeln!(out, "open_vgpu_active_slices{{gpu=\"{gpu}\"}} {count}");
        }

        out.push_str("# HELP open_vgpu_oom_denied_total Total number of contained OOM or oversubscription denials.\n");
        out.push_str("# TYPE open_vgpu_oom_denied_total counter\n");
        let _ = writeln!(out, "open_vgpu_oom_denied_total {}", self.oom_denied_total);

        out.push_str("# HELP open_vgpu_slice_info Metadata gauge for active virtual GPU slices.\n");
        out.push_str("# TYPE open_vgpu_slice_info gauge\n");
        for s in self.slices.values() {
            let slice_label = escape_prometheus_label(&s.name);
            let compute_pct = s.compute_pct.unwrap_or(100);
            let _ = writeln!(
                out,
                "open_vgpu_slice_info{{slice=\"{slice_label}\",gpu=\"{}\",mem_limit_mb=\"{}\",compute_pct=\"{compute_pct}\"}} 1",
                s.gpu_index,
                s.mem_limit_mb
            );
        }

        out
    }

    /// Render a standard CDI v0.6.0 JSON document after validating `host_shim_path`.
    pub fn try_render_cdi_json(&self, host_shim_path: &str) -> Result<String, String> {
        validate_shim_path(host_shim_path)?;
        let escaped_shim = escape_json_string(host_shim_path);
        let mut dev_entries = Vec::new();
        for s in self.slices.values() {
            let escaped_name = escape_json_string(&s.name);
            let mut env = vec![
                "\"LD_PRELOAD=/opt/open-vgpu/lib/libopenvgpu.so\"".to_string(),
                format!("\"VGPU_MEM_LIMIT_MB={}\"", s.mem_limit_mb),
                format!("\"VGPU_NAME={escaped_name}\""),
                format!("\"VGPU_SHARED=/dev/shm/open-vgpu-{escaped_name}.shm\""),
                format!("\"CUDA_VISIBLE_DEVICES={}\"", s.gpu_index),
                format!("\"NVIDIA_VISIBLE_DEVICES={}\"", s.gpu_index),
            ];
            if let Some(pct) = s.compute_pct {
                if pct < 100 {
                    env.push(format!("\"VGPU_COMPUTE_PCT={pct}\""));
                    env.push("\"VGPU_COMPUTE_ENFORCE=1\"".to_string());
                }
            }
            dev_entries.push(format!(
                "    {{\n      \"name\": \"{escaped_name}\",\n      \"containerEdits\": {{\n        \"env\": [{}],\n        \"deviceNodes\": [\n          {{\"path\": \"/dev/nvidia{}\", \"type\": \"c\", \"permissions\": \"rw\"}},\n          {{\"path\": \"/dev/nvidiactl\", \"type\": \"c\", \"permissions\": \"rw\"}},\n          {{\"path\": \"/dev/nvidia-uvm\", \"type\": \"c\", \"permissions\": \"rw\"}}\n        ],\n        \"mounts\": [{{\"hostPath\": \"{escaped_shim}\", \"containerPath\": \"/opt/open-vgpu/lib/libopenvgpu.so\", \"options\": [\"ro\", \"nosuid\", \"nodev\", \"bind\"]}}]\n      }}\n    }}",
                env.join(", "),
                s.gpu_index,
            ));
        }
        Ok(format!(
            "{{\n  \"cdiVersion\": \"0.6.0\",\n  \"kind\": \"open-vgpu.ai/gpu\",\n  \"devices\": [\n{}\n  ]\n}}\n",
            dev_entries.join(",\n")
        ))
    }

    /// Render a standard CDI v0.6.0 JSON document for Docker, Podman, and containerd.
    pub fn render_cdi_json(&self, host_shim_path: &str) -> String {
        self.try_render_cdi_json(host_shim_path)
            .unwrap_or_else(|e| panic!("invalid host_shim_path for CDI generation: {e}"))
    }
}

/// Escape a JSON string value per RFC 8259.
pub fn escape_json_string(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\x08' => out.push_str("\\b"),
            '\x0c' => out.push_str("\\f"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if c.is_control() => {
                let _ = write!(out, "\\u{:04x}", c as u32);
            }
            c => out.push(c),
        }
    }
    out
}

/// Strictly validate and normalize an already-clean absolute POSIX path without empty, dot, or traversal segments.
pub fn normalize_strict_abs_path(path: &str) -> Result<String, String> {
    if !path.starts_with('/') {
        return Err(format!("path must start with '/': {path:?}"));
    }
    if path.chars().any(char::is_control) || path.contains(['"', '\\']) {
        return Err(format!(
            "path contains control, quote, or backslash characters: {path:?}"
        ));
    }
    if path == "/" {
        return Err("path must not be root '/'".to_string());
    }
    let mut segments = Vec::new();
    for seg in path[1..].split('/') {
        match seg {
            "" => {
                return Err(format!(
                    "path must not contain empty '//' or trailing '/' segments: {path:?}"
                ));
            }
            "." => {
                return Err(format!("path must not contain '.' segments: {path:?}"));
            }
            ".." => {
                return Err(format!(
                    "path must not contain '..' traversal segments: {path:?}"
                ));
            }
            _ => segments.push(seg),
        }
    }
    Ok(format!("/{}", segments.join("/")))
}

/// Validate a host shared library path before embedding it into a CDI mount specification.
pub fn validate_shim_path(path: &str) -> Result<(), String> {
    let normalized = normalize_strict_abs_path(path)?;
    let file_name = normalized.rsplit('/').next().unwrap_or("");
    if !normalized.ends_with(".so") || file_name.len() <= 3 {
        return Err(format!(
            "shim path must end in a valid .so filename: {path:?}"
        ));
    }
    validate_host_mount_safe(&normalized)?;
    Ok(())
}

/// Escape a Prometheus label value per the text exposition format 0.0.4 spec.
pub fn escape_prometheus_label(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            _ => out.push(ch),
        }
    }
    out
}

pub fn validate_slice_name(name: &str) -> Result<(), String> {
    if name.is_empty() || name.len() > 64 {
        return Err(format!("slice name length out of bounds: {name:?}"));
    }
    let bytes = name.as_bytes();
    if !bytes[0].is_ascii_alphanumeric() {
        return Err(format!("slice name must start with ASCII alphanumeric: {name:?}"));
    }
    if !bytes
        .iter()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
    {
        return Err(format!("slice name contains invalid characters: {name:?}"));
    }
    Ok(())
}

fn check_forbidden_mount_target(candidate: &str) -> Result<(), String> {
    const FORBIDDEN: &[&str] = &[
        "/dev/infiniband",
        "/dev/rdma",
        "/dev/rdma_cm",
        "/dev/mem",
        "/dev/kmem",
        "/dev/kvm",
        "/dev/vhost",
        "/dev/vhost-net",
        "/dev/vhost-vsock",
        "/dev/fuse",
        "/var/run/docker.sock",
        "/run/docker.sock",
        "/run/containerd",
        "/var/run/containerd",
        "/run/systemd",
        "/etc/nodus",
        "/var/lib/nodus",
        "/root",
        "/home",
        "/proc",
        "/sys",
        "/etc/shadow",
        "/etc/kubernetes",
        "/var/lib/kubelet",
    ];
    let mut forms = [candidate, candidate.trim(), "", ""];
    let mut count = 2usize;
    if candidate == "/private/etc"
        || candidate.starts_with("/private/etc/")
        || candidate == "/private/var"
        || candidate.starts_with("/private/var/")
    {
        forms[count] = &candidate["/private".len()..];
        count += 1;
    }
    if candidate == "/System/Volumes/Data/home"
        || candidate.starts_with("/System/Volumes/Data/home/")
    {
        forms[count] = &candidate["/System/Volumes/Data".len()..];
        count += 1;
    }
    for p in &forms[..count] {
        for bad in FORBIDDEN {
            if *p == *bad || p.starts_with(&format!("{bad}/")) {
                return Err(format!("forbidden host mount {candidate:?} rejected"));
            }
        }
    }
    Ok(())
}

fn collapse_lexical_path(base: Option<&std::path::Path>, target: &std::path::Path) -> String {
    let joined = match (target.is_absolute(), base) {
        (true, _) => target.to_path_buf(),
        (false, Some(parent)) => parent.join(target),
        (false, None) => target.to_path_buf(),
    };
    let mut stack: Vec<String> = Vec::new();
    for comp in joined.components() {
        match comp {
            std::path::Component::RootDir | std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                let _ = stack.pop();
            }
            std::path::Component::Normal(os) => {
                stack.push(os.to_string_lossy().into_owned());
            }
            std::path::Component::Prefix(p) => {
                stack.push(p.as_os_str().to_string_lossy().into_owned());
            }
        }
    }
    format!("/{}", stack.join("/"))
}

/// Reject dangerous host mount paths (InfiniBand/RDMA, container sockets, raw host devices, kernel filesystems, secrets).
pub fn validate_host_mount_safe(path: &str) -> Result<(), String> {
    let normalized = normalize_strict_abs_path(path)?;
    check_forbidden_mount_target(&normalized)?;

    let norm_path = std::path::Path::new(&normalized);
    if let Ok(canon) = std::fs::canonicalize(norm_path) {
        let canon_str = canon
            .to_str()
            .ok_or_else(|| format!("canonical path is not valid UTF-8: {path:?}"))?;
        check_forbidden_mount_target(canon_str)?;
    } else {
        for anc in norm_path.ancestors() {
            if anc == std::path::Path::new("/") {
                break;
            }
            let suffix = norm_path.strip_prefix(anc).ok();
            if let Ok(link_target) = std::fs::read_link(anc) {
                let mut resolved = collapse_lexical_path(anc.parent(), &link_target);
                if let Some(rem) = suffix {
                    if !rem.as_os_str().is_empty() {
                        resolved = format!("{resolved}/{}", rem.to_string_lossy());
                    }
                }
                check_forbidden_mount_target(&resolved)?;
            }
            if let Ok(canon_anc) = std::fs::canonicalize(anc) {
                let mut resolved = canon_anc.to_string_lossy().into_owned();
                if let Some(rem) = suffix {
                    if !rem.as_os_str().is_empty() {
                        resolved = format!("{resolved}/{}", rem.to_string_lossy());
                    }
                }
                check_forbidden_mount_target(&resolved)?;
                break;
            }
        }
    }
    Ok(())
}

/// Exclusively pre-create a private shared-memory cap file (`0o600`, `O_CREAT | O_EXCL | O_NOFOLLOW`).
#[cfg(unix)]
pub fn create_exclusive_shm_file(path: &std::path::Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;

    #[cfg(any(
        target_os = "macos",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd"
    ))]
    const O_NOFOLLOW: i32 = 0x0100;

    #[cfg(all(
        target_os = "linux",
        any(target_arch = "aarch64", target_arch = "arm", target_arch = "powerpc64")
    ))]
    const O_NOFOLLOW: i32 = 0o100000;

    #[cfg(all(
        target_os = "linux",
        not(any(target_arch = "aarch64", target_arch = "arm", target_arch = "powerpc64"))
    ))]
    const O_NOFOLLOW: i32 = 0o400000;

    #[cfg(not(any(
        target_os = "macos",
        target_os = "freebsd",
        target_os = "openbsd",
        target_os = "netbsd",
        target_os = "linux"
    )))]
    const O_NOFOLLOW: i32 = 0;

    std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .create_new(true)
        .mode(0o600)
        .custom_flags(O_NOFOLLOW)
        .open(path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ledger_enforces_vram_caps_and_renders_cdi() {
        let mut l = SliceLedger::new(1024);
        l.register_gpu(0, 81920);
        l.create(SliceRecord {
            name: "vllm-chat".into(),
            gpu_index: 0,
            mem_limit_mb: 24576,
            compute_pct: None,
        })
        .unwrap();
        l.create(SliceRecord {
            name: "bg-train".into(),
            gpu_index: 0,
            mem_limit_mb: 16384,
            compute_pct: Some(35),
        })
        .unwrap();
        assert_eq!(l.allocated_mb(0), 40960);

        // Oversubscription must fail closed
        assert!(l
            .create(SliceRecord {
                name: "too-big".into(),
                gpu_index: 0,
                mem_limit_mb: 50000,
                compute_pct: None,
            })
            .is_err());

        let cdi = l.render_cdi_json("/opt/open-vgpu/lib/libopenvgpu.so");
        assert!(cdi.contains("\"cdiVersion\": \"0.6.0\""));
        assert!(cdi.contains("VGPU_MEM_LIMIT_MB=24576"));
        assert!(cdi.contains("VGPU_COMPUTE_PCT=35"));
        assert!(!cdi.contains("infiniband"));
    }

    #[test]
    fn security_rejects_traversal_and_rdma_mounts() {
        assert!(validate_slice_name("../evil").is_err());
        assert!(validate_host_mount_safe("/dev/infiniband/uverbs0").is_err());
        assert!(validate_host_mount_safe("/var/run/docker.sock").is_err());
        assert!(validate_host_mount_safe("/etc/nodus/bootstrap-token").is_err());
        assert!(validate_host_mount_safe("/mnt/models/qwen3").is_ok());
    }

    #[test]
    fn prometheus_empty_ledger_renders_headers_and_zero_counter() {
        let l = SliceLedger::new(1024);
        let rendered = l.render_prometheus_metrics();
        assert!(rendered.ends_with('\n'));
        for metric in [
            "open_vgpu_slice_mem_used_bytes",
            "open_vgpu_slice_mem_limit_bytes",
            "open_vgpu_gpu_util_pct",
            "open_vgpu_active_slices",
            "open_vgpu_oom_denied_total",
            "open_vgpu_slice_info",
        ] {
            assert!(
                rendered.contains(&format!("# HELP {metric} ")),
                "missing HELP header for {metric}"
            );
            assert!(
                rendered.contains(&format!("# TYPE {metric} ")),
                "missing TYPE header for {metric}"
            );
        }
        assert!(rendered.contains("# TYPE open_vgpu_oom_denied_total counter\nopen_vgpu_oom_denied_total 0\n"));
        assert!(!rendered.contains("open_vgpu_slice_mem_used_bytes{"));
        assert!(!rendered.contains("open_vgpu_slice_mem_limit_bytes{"));
        assert!(!rendered.contains("open_vgpu_gpu_util_pct{"));
        assert!(!rendered.contains("open_vgpu_active_slices{"));
        assert!(!rendered.contains("open_vgpu_slice_info{"));
    }

    #[test]
    fn prometheus_renders_grafana_dashboard_metrics_and_conversions() {
        let mut l = SliceLedger::new(1024);
        l.register_gpu(0, 81920);
        l.create(SliceRecord {
            name: "alpha".into(),
            gpu_index: 0,
            mem_limit_mb: 2048,
            compute_pct: None,
        })
        .unwrap();
        l.create(SliceRecord {
            name: "beta".into(),
            gpu_index: 0,
            mem_limit_mb: 4096,
            compute_pct: Some(50),
        })
        .unwrap();
        l.set_slice_usage_mb("alpha", 512).unwrap();
        l.set_slice_usage_bytes("beta", 123_456_789).unwrap();
        l.set_gpu_util_pct(0, 72).unwrap();

        let rendered = l.render_prometheus_metrics();
        assert!(rendered.contains("# TYPE open_vgpu_slice_mem_used_bytes gauge\n"));
        assert!(rendered.contains("# TYPE open_vgpu_slice_mem_limit_bytes gauge\n"));
        assert!(rendered.contains("# TYPE open_vgpu_gpu_util_pct gauge\n"));
        assert!(rendered.contains("# TYPE open_vgpu_active_slices gauge\n"));
        assert!(rendered.contains("# TYPE open_vgpu_oom_denied_total counter\n"));
        assert!(rendered.contains("# TYPE open_vgpu_slice_info gauge\n"));

        let expected_alpha_used = 512 * BYTES_PER_MIB;
        let expected_alpha_limit = 2048 * BYTES_PER_MIB;
        let expected_beta_limit = 4096 * BYTES_PER_MIB;
        assert!(rendered.contains(&format!(
            "open_vgpu_slice_mem_used_bytes{{slice=\"alpha\",gpu=\"0\"}} {expected_alpha_used}\n"
        )));
        assert!(rendered.contains(
            "open_vgpu_slice_mem_used_bytes{slice=\"beta\",gpu=\"0\"} 123456789\n"
        ));
        assert!(rendered.contains(&format!(
            "open_vgpu_slice_mem_limit_bytes{{slice=\"alpha\",gpu=\"0\"}} {expected_alpha_limit}\n"
        )));
        assert!(rendered.contains(&format!(
            "open_vgpu_slice_mem_limit_bytes{{slice=\"beta\",gpu=\"0\"}} {expected_beta_limit}\n"
        )));
        assert!(rendered.contains("open_vgpu_gpu_util_pct{gpu=\"0\"} 72\n"));
        assert!(rendered.contains("open_vgpu_active_slices{gpu=\"0\"} 2\n"));
        assert!(rendered.contains("open_vgpu_oom_denied_total 0\n"));
        assert!(rendered.contains(
            "open_vgpu_slice_info{slice=\"alpha\",gpu=\"0\",mem_limit_mb=\"2048\",compute_pct=\"100\"} 1\n"
        ));
        assert!(rendered.contains(
            "open_vgpu_slice_info{slice=\"beta\",gpu=\"0\",mem_limit_mb=\"4096\",compute_pct=\"50\"} 1\n"
        ));
    }

    #[test]
    fn prometheus_multi_gpu_and_slice_removal() {
        let mut l = SliceLedger::new(1024);
        l.register_gpu(0, 24576);
        l.register_gpu(1, 24576);
        l.create(SliceRecord {
            name: "s-gpu1".into(),
            gpu_index: 1,
            mem_limit_mb: 1024,
            compute_pct: Some(40),
        })
        .unwrap();
        l.create(SliceRecord {
            name: "s-gpu0-a".into(),
            gpu_index: 0,
            mem_limit_mb: 1024,
            compute_pct: None,
        })
        .unwrap();
        l.create(SliceRecord {
            name: "s-gpu0-b".into(),
            gpu_index: 0,
            mem_limit_mb: 2048,
            compute_pct: None,
        })
        .unwrap();
        l.set_slice_usage_mb("s-gpu0-a", 256).unwrap();
        l.set_gpu_util_pct(1, 88).unwrap();

        let rendered = l.render_prometheus_metrics();
        assert!(rendered.contains("open_vgpu_gpu_util_pct{gpu=\"0\"} 0\n"));
        assert!(rendered.contains("open_vgpu_gpu_util_pct{gpu=\"1\"} 88\n"));
        assert!(rendered.contains("open_vgpu_active_slices{gpu=\"0\"} 2\n"));
        assert!(rendered.contains("open_vgpu_active_slices{gpu=\"1\"} 1\n"));

        // Deterministic BTreeMap ordering: s-gpu0-a before s-gpu0-b before s-gpu1
        let pos_a = rendered.find("slice=\"s-gpu0-a\"").unwrap();
        let pos_b = rendered.find("slice=\"s-gpu0-b\"").unwrap();
        let pos_1 = rendered.find("slice=\"s-gpu1\"").unwrap();
        assert!(pos_a < pos_b && pos_b < pos_1);

        // Oversubscribe once to verify counter survives slice removal
        assert!(l
            .create(SliceRecord {
                name: "too-big".into(),
                gpu_index: 1,
                mem_limit_mb: 30000,
                compute_pct: None,
            })
            .is_err());
        assert_eq!(l.oom_denied_total(), 1);

        l.remove("s-gpu0-a").unwrap();
        assert_eq!(l.slice_usage_bytes("s-gpu0-a"), 0);

        let after_remove = l.render_prometheus_metrics();
        assert!(!after_remove.contains("s-gpu0-a"));
        assert!(after_remove.contains("open_vgpu_active_slices{gpu=\"0\"} 1\n"));
        assert!(after_remove.contains("open_vgpu_oom_denied_total 1\n"));

        // Recreating a removed slice starts usage at 0
        l.create(SliceRecord {
            name: "s-gpu0-a".into(),
            gpu_index: 0,
            mem_limit_mb: 1024,
            compute_pct: None,
        })
        .unwrap();
        assert_eq!(l.slice_usage_bytes("s-gpu0-a"), 0);
    }

    #[test]
    fn oom_denial_counters_track_oversubscription_and_explicit_denials() {
        let mut l = SliceLedger::new(1024);
        l.register_gpu(0, 8192); // allocatable = 7168 MiB
        assert_eq!(l.oom_denied_total(), 0);

        // Non-OOM validation errors must NOT increment OOM counters
        assert!(l
            .create(SliceRecord {
                name: "../bad".into(),
                gpu_index: 0,
                mem_limit_mb: 1024,
                compute_pct: None,
            })
            .is_err());
        assert!(l
            .create(SliceRecord {
                name: "too-small".into(),
                gpu_index: 0,
                mem_limit_mb: 64,
                compute_pct: None,
            })
            .is_err());
        assert!(l
            .create(SliceRecord {
                name: "bad-pct".into(),
                gpu_index: 0,
                mem_limit_mb: 1024,
                compute_pct: Some(101),
            })
            .is_err());
        assert!(l
            .create(SliceRecord {
                name: "missing-gpu".into(),
                gpu_index: 9,
                mem_limit_mb: 1024,
                compute_pct: None,
            })
            .is_err());
        assert_eq!(l.oom_denied_total(), 0);

        l.create(SliceRecord {
            name: "worker".into(),
            gpu_index: 0,
            mem_limit_mb: 4096,
            compute_pct: None,
        })
        .unwrap();
        // Duplicate name is not an OOM denial
        assert!(l
            .create(SliceRecord {
                name: "worker".into(),
                gpu_index: 0,
                mem_limit_mb: 1024,
                compute_pct: None,
            })
            .is_err());
        assert_eq!(l.oom_denied_total(), 0);

        // Oversubscription increments both global and per-slice denial counters
        assert!(l
            .create(SliceRecord {
                name: "overflow".into(),
                gpu_index: 0,
                mem_limit_mb: 4096,
                compute_pct: None,
            })
            .is_err());
        assert_eq!(l.oom_denied_total(), 1);
        assert_eq!(l.slice_oom_denials("overflow"), 1);

        // Explicit denial recording
        l.record_oom_denial(Some("worker"));
        l.record_oom_denial(Some("worker"));
        l.record_oom_denial(None);
        assert_eq!(l.oom_denied_total(), 4);
        assert_eq!(l.slice_oom_denials("worker"), 2);
        assert_eq!(l.slice_oom_denials("unknown"), 0);

        let rendered = l.render_prometheus_metrics();
        assert!(rendered.contains("open_vgpu_oom_denied_total 4\n"));
    }

    #[test]
    fn usage_and_util_validation_rejects_invalid_inputs() {
        let mut l = SliceLedger::new(1024);
        l.register_gpu(0, 16384);
        assert!(l.set_slice_usage_bytes("missing", 100).is_err());
        assert!(l.set_slice_usage_mb("missing", 10).is_err());
        assert!(l.set_gpu_util_pct(0, 101).is_err());
        assert!(l.set_gpu_util_pct(7, 50).is_err());
        assert!(l.set_gpu_util_pct(0, 100).is_ok());
        assert_eq!(l.gpu_util_pct(0), 100);
        assert_eq!(l.gpu_util_pct(7), 0);
    }

    #[test]
    fn prometheus_label_escaping_handles_special_chars() {
        assert_eq!(
            escape_prometheus_label("a\\b\"c\nd"),
            "a\\\\b\\\"c\\nd"
        );

        let mut l = SliceLedger::new(1024);
        l.register_gpu(0, 16384);
        let raw_name = "pod\"1\\ns\\2\nline".to_string();
        l.slices.insert(
            raw_name.clone(),
            SliceRecord {
                name: raw_name,
                gpu_index: 0,
                mem_limit_mb: 512,
                compute_pct: Some(25),
            },
        );
        let rendered = l.render_prometheus_metrics();
        assert!(rendered.contains("slice=\"pod\\\"1\\\\ns\\\\2\\nline\""));
    }

    #[test]
    fn validate_shim_path_and_cdi_json_reject_traversal_and_injection() {
        assert!(validate_shim_path("/opt/open-vgpu/lib/libopenvgpu.so").is_ok());
        assert!(validate_shim_path("/usr/local/lib/libopenvgpu.so").is_ok());

        for bad in [
            "",
            "libopenvgpu.so",
            "relative/libopenvgpu.so",
            "/opt/open-vgpu/../../root/evil.so",
            "/opt/../etc/libopenvgpu.so",
            "/opt/open-vgpu/lib/libopenvgpu",
            "/opt/open-vgpu/lib/.so",
            "/opt/open-vgpu/lib/evil\"inject.so",
            "/opt/open-vgpu/lib/evil\\inject.so",
            "/opt/open-vgpu/lib/evil\ninject.so",
            "/opt/open-vgpu/lib/evil\0inject.so",
            "/var/run/docker.sock",
            "/dev/infiniband/evil.so",
            "/root/libopenvgpu.so",
            "/etc/nodus/libopenvgpu.so",
            "/run/containerd/libopenvgpu.so",
        ] {
            assert!(
                validate_shim_path(bad).is_err(),
                "expected validate_shim_path to reject {bad:?}"
            );
        }

        assert_eq!(
            escape_json_string("a\"b\\c\nd\te\x07"),
            "a\\\"b\\\\c\\nd\\te\\u0007"
        );

        let mut l = SliceLedger::new(1024);
        l.register_gpu(0, 16384);
        l.slices.insert(
            "raw".into(),
            SliceRecord {
                name: "pod\"inj\\test\n1".into(),
                gpu_index: 0,
                mem_limit_mb: 1024,
                compute_pct: None,
            },
        );
        assert!(l.try_render_cdi_json("/opt/../root/evil.so").is_err());
        let cdi = l.try_render_cdi_json("/opt/open-vgpu/lib/libopenvgpu.so").unwrap();
        assert!(cdi.contains("\"name\": \"pod\\\"inj\\\\test\\n1\""));
        assert!(cdi.contains("\"VGPU_NAME=pod\\\"inj\\\\test\\n1\""));
    }

    #[test]
    #[should_panic(expected = "invalid host_shim_path")]
    fn render_cdi_json_panics_fail_closed_on_traversal_shim_path() {
        let l = SliceLedger::new(1024);
        let _ = l.render_cdi_json("/opt/open-vgpu/../../root/evil.so");
    }

    #[test]
    fn allocated_mb_saturates_without_overflow_panic() {
        let mut l = SliceLedger::new(0);
        l.register_gpu(0, u64::MAX);
        l.slices.insert(
            "s1".into(),
            SliceRecord {
                name: "s1".into(),
                gpu_index: 0,
                mem_limit_mb: u64::MAX - 10,
                compute_pct: None,
            },
        );
        l.slices.insert(
            "s2".into(),
            SliceRecord {
                name: "s2".into(),
                gpu_index: 0,
                mem_limit_mb: 100,
                compute_pct: None,
            },
        );
        assert_eq!(l.allocated_mb(0), u64::MAX);
    }
}
