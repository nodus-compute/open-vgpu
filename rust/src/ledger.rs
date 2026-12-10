//! Atomic VRAM slice ledger for open-vgpu-rs (zero external crates, pure std).
//!
//! Enforces strict physical GPU VRAM accounting across concurrent slices with headroom
//! reservation and fail-closed validation against oversubscription or path traversal.

use std::collections::BTreeMap;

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
}

impl SliceLedger {
    pub fn new(reserve_mb: u64) -> Self {
        Self {
            gpu_total_mb: BTreeMap::new(),
            reserve_mb,
            slices: BTreeMap::new(),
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
            .sum()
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
        if used + rec.mem_limit_mb > cap {
            return Err(format!(
                "VRAM oversubscribed on GPU {}: requested {} MiB, only {} MiB free",
                rec.gpu_index,
                rec.mem_limit_mb,
                cap.saturating_sub(used)
            ));
        }
        self.slices.insert(rec.name.clone(), rec.clone());
        Ok(rec)
    }

    pub fn remove(&mut self, name: &str) -> Result<SliceRecord, String> {
        self.slices
            .remove(name)
            .ok_or_else(|| format!("slice {name:?} not found"))
    }

    pub fn list(&self) -> Vec<&SliceRecord> {
        self.slices.values().collect()
    }

    /// Render a standard CDI v0.6.0 JSON document for Docker, Podman, and containerd.
    pub fn render_cdi_json(&self, host_shim_path: &str) -> String {
        let mut dev_entries = Vec::new();
        for s in self.slices.values() {
            let mut env = vec![
                "\"LD_PRELOAD=/opt/open-vgpu/lib/libopenvgpu.so\"".to_string(),
                format!("\"VGPU_MEM_LIMIT_MB={}\"", s.mem_limit_mb),
                format!("\"VGPU_NAME={}\"", s.name),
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
                "    {{\n      \"name\": \"{}\",\n      \"containerEdits\": {{\n        \"env\": [{}],\n        \"deviceNodes\": [\n          {{\"path\": \"/dev/nvidia{}\", \"type\": \"c\", \"permissions\": \"rw\"}},\n          {{\"path\": \"/dev/nvidiactl\", \"type\": \"c\", \"permissions\": \"rw\"}},\n          {{\"path\": \"/dev/nvidia-uvm\", \"type\": \"c\", \"permissions\": \"rw\"}}\n        ],\n        \"mounts\": [{{\"hostPath\": \"{}\", \"containerPath\": \"/opt/open-vgpu/lib/libopenvgpu.so\", \"options\": [\"ro\", \"nosuid\", \"nodev\", \"bind\"]}}]\n      }}\n    }}",
                s.name,
                env.join(", "),
                s.gpu_index,
                host_shim_path
            ));
        }
        format!(
            "{{\n  \"cdiVersion\": \"0.6.0\",\n  \"kind\": \"open-vgpu.ai/gpu\",\n  \"devices\": [\n{}\n  ]\n}}\n",
            dev_entries.join(",\n")
        )
    }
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

/// Reject dangerous host mount paths (InfiniBand/RDMA, container sockets, raw host devices, secrets).
pub fn validate_host_mount_safe(path: &str) -> Result<(), String> {
    const FORBIDDEN: &[&str] = &[
        "/dev/infiniband",
        "/dev/rdma",
        "/dev/mem",
        "/dev/kmem",
        "/dev/kvm",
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
    ];
    let p = path.trim();
    for bad in FORBIDDEN {
        if p == *bad || p.starts_with(&format!("{bad}/")) {
            return Err(format!("forbidden host mount {p:?} rejected"));
        }
    }
    Ok(())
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
}
