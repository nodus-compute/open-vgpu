use open_vgpu_rs::ledger::{SliceLedger, SliceRecord, BYTES_PER_MIB};
use open_vgpu_rs::metrics::{MetricsServer, PROMETHEUS_CONTENT_TYPE};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::Duration;

fn send_raw_http(addr: SocketAddr, request: &[u8]) -> (String, HashMap<String, String>, String) {
    let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(5))
        .expect("connect to metrics server");
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .expect("set read timeout");
    stream.write_all(request).expect("write request");
    stream.flush().expect("flush request");

    let mut raw = Vec::new();
    stream.read_to_end(&mut raw).expect("read response");
    let text = String::from_utf8(raw).expect("valid utf8 response");

    let (head, body) = text
        .split_once("\r\n\r\n")
        .expect("HTTP response header/body separator");
    let mut lines = head.split("\r\n");
    let status_line = lines.next().expect("status line").to_string();
    let mut headers = HashMap::new();
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            headers.insert(k.trim().to_ascii_lowercase(), v.trim().to_string());
        }
    }
    (status_line, headers, body.to_string())
}

fn populated_ledger() -> Arc<RwLock<SliceLedger>> {
    let mut l = SliceLedger::new(1024);
    l.register_gpu(0, 81920);
    l.create(SliceRecord {
        name: "inference-a".into(),
        gpu_index: 0,
        mem_limit_mb: 16384,
        compute_pct: Some(60),
    })
    .unwrap();
    l.set_slice_usage_mb("inference-a", 4096).unwrap();
    l.set_gpu_util_pct(0, 42).unwrap();
    l.record_oom_denial(Some("inference-a"));
    Arc::new(RwLock::new(l))
}

#[test]
fn get_and_head_metrics_and_dynamic_updates() {
    let ledger = populated_ledger();
    let server = MetricsServer::start("127.0.0.1:0", Arc::clone(&ledger)).unwrap();
    let addr = server.local_addr();

    let (status, headers, body) = send_raw_http(
        addr,
        b"GET /metrics HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n",
    );
    assert_eq!(status, "HTTP/1.1 200 OK");
    assert_eq!(
        headers.get("content-type").map(String::as_str),
        Some(PROMETHEUS_CONTENT_TYPE)
    );
    assert_eq!(
        headers.get("content-length").map(String::as_str),
        Some(body.len().to_string().as_str())
    );
    let expected_used = 4096 * BYTES_PER_MIB;
    let expected_limit = 16384 * BYTES_PER_MIB;
    assert!(body.contains(&format!(
        "open_vgpu_slice_mem_used_bytes{{slice=\"inference-a\",gpu=\"0\"}} {expected_used}\n"
    )));
    assert!(body.contains(&format!(
        "open_vgpu_slice_mem_limit_bytes{{slice=\"inference-a\",gpu=\"0\"}} {expected_limit}\n"
    )));
    assert!(body.contains("open_vgpu_gpu_util_pct{gpu=\"0\"} 42\n"));
    assert!(body.contains("open_vgpu_active_slices{gpu=\"0\"} 1\n"));
    assert!(body.contains("open_vgpu_oom_denied_total 1\n"));
    assert!(body.contains(
        "open_vgpu_slice_info{slice=\"inference-a\",gpu=\"0\",mem_limit_mb=\"16384\",compute_pct=\"60\"} 1\n"
    ));

    // HEAD /metrics must return identical Content-Length and empty body
    let (head_status, head_headers, head_body) = send_raw_http(
        addr,
        b"HEAD /metrics HTTP/1.1\r\nHost: localhost\r\n\r\n",
    );
    assert_eq!(head_status, "HTTP/1.1 200 OK");
    assert_eq!(
        head_headers.get("content-length"),
        headers.get("content-length")
    );
    assert!(head_body.is_empty());

    // Query string on /metrics should still serve metrics
    let (qs_status, _, qs_body) = send_raw_http(
        addr,
        b"GET /metrics?format=prometheus HTTP/1.1\r\nHost: localhost\r\n\r\n",
    );
    assert_eq!(qs_status, "HTTP/1.1 200 OK");
    assert_eq!(qs_body, body);

    // Mutate shared ledger and verify subsequent scrapes observe the update
    {
        let mut guard = ledger.write().unwrap();
        guard.set_slice_usage_mb("inference-a", 8192).unwrap();
        guard.record_oom_denial(None);
    }
    let (updated_status, _, updated_body) = send_raw_http(
        addr,
        b"GET /metrics HTTP/1.1\r\nHost: localhost\r\n\r\n",
    );
    assert_eq!(updated_status, "HTTP/1.1 200 OK");
    let expected_updated = 8192 * BYTES_PER_MIB;
    assert!(updated_body.contains(&format!(
        "open_vgpu_slice_mem_used_bytes{{slice=\"inference-a\",gpu=\"0\"}} {expected_updated}\n"
    )));
    assert!(updated_body.contains("open_vgpu_oom_denied_total 2\n"));

    server.shutdown();
}

#[test]
fn healthz_404_and_405_responses() {
    let server = MetricsServer::start("127.0.0.1:0", populated_ledger()).unwrap();
    let addr = server.local_addr();

    let (status, headers, body) =
        send_raw_http(addr, b"GET /healthz HTTP/1.1\r\nHost: localhost\r\n\r\n");
    assert_eq!(status, "HTTP/1.1 200 OK");
    assert_eq!(body, "ok\n");
    assert_eq!(headers.get("content-length").map(String::as_str), Some("3"));

    let (head_status, head_headers, head_body) =
        send_raw_http(addr, b"HEAD /healthz HTTP/1.1\r\nHost: localhost\r\n\r\n");
    assert_eq!(head_status, "HTTP/1.1 200 OK");
    assert_eq!(
        head_headers.get("content-length").map(String::as_str),
        Some("3")
    );
    assert!(head_body.is_empty());

    let (not_found_status, _, _) =
        send_raw_http(addr, b"GET /unknown HTTP/1.1\r\nHost: localhost\r\n\r\n");
    assert_eq!(not_found_status, "HTTP/1.1 404 Not Found");

    let (post_status, post_headers, _) =
        send_raw_http(addr, b"POST /metrics HTTP/1.1\r\nHost: localhost\r\n\r\n");
    assert_eq!(post_status, "HTTP/1.1 405 Method Not Allowed");
    assert_eq!(
        post_headers.get("allow").map(String::as_str),
        Some("GET, HEAD")
    );

    let (del_status, del_headers, _) =
        send_raw_http(addr, b"DELETE /healthz HTTP/1.1\r\nHost: localhost\r\n\r\n");
    assert_eq!(del_status, "HTTP/1.1 405 Method Not Allowed");
    assert_eq!(
        del_headers.get("allow").map(String::as_str),
        Some("GET, HEAD")
    );

    server.shutdown();
}

#[test]
fn handles_empty_malformed_and_invalid_utf8_connections() {
    let server = MetricsServer::start("127.0.0.1:0", populated_ledger()).unwrap();
    let addr = server.local_addr();

    // Immediately closed empty connection
    {
        let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(5)).unwrap();
        drop(stream);
    }

    // Malformed request line
    let (bad_status, _, _) = send_raw_http(addr, b"GARBAGE\r\n\r\n");
    assert_eq!(bad_status, "HTTP/1.1 400 Bad Request");

    // Invalid UTF-8 bytes
    let (utf8_status, _, _) = send_raw_http(addr, b"\xff\xfe\r\n\r\n");
    assert_eq!(utf8_status, "HTTP/1.1 400 Bad Request");

    // Server remains healthy afterwards
    let (ok_status, _, ok_body) =
        send_raw_http(addr, b"GET /healthz HTTP/1.1\r\nHost: localhost\r\n\r\n");
    assert_eq!(ok_status, "HTTP/1.1 200 OK");
    assert_eq!(ok_body, "ok\n");

    server.shutdown();
}

#[test]
fn concurrent_scrapes_and_clean_shutdown() {
    let server = MetricsServer::start("127.0.0.1:0", populated_ledger()).unwrap();
    let addr = server.local_addr();

    let handles: Vec<_> = (0..12)
        .map(|_| {
            thread::spawn(move || {
                let (status, headers, body) = send_raw_http(
                    addr,
                    b"GET /metrics HTTP/1.1\r\nHost: localhost\r\n\r\n",
                );
                assert_eq!(status, "HTTP/1.1 200 OK");
                assert_eq!(
                    headers.get("content-length").map(String::as_str),
                    Some(body.len().to_string().as_str())
                );
                assert!(body.contains("open_vgpu_slice_mem_limit_bytes"));
                assert!(body.contains("open_vgpu_oom_denied_total 1\n"));
            })
        })
        .collect();

    for handle in handles {
        handle.join().expect("scraper thread succeeded");
    }

    server.shutdown();

    // After shutdown, new connections should be refused
    assert!(TcpStream::connect_timeout(&addr, Duration::from_millis(500)).is_err());
}
