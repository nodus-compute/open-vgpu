use open_vgpu_rs::ledger::{SliceLedger, SliceRecord, BYTES_PER_MIB};
use open_vgpu_rs::metrics::{
    MetricsServer, MAX_CONCURRENT_CONNS, MAX_REQUEST_BYTES, PROMETHEUS_CONTENT_TYPE,
};
use std::collections::HashMap;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::{Duration, Instant};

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

#[test]
fn rejects_oversized_request_headers_with_431_instead_of_truncating_to_200() {
    let server = MetricsServer::start("127.0.0.1:0", populated_ledger()).unwrap();
    let addr = server.local_addr();

    // Exactly MAX_REQUEST_BYTES (8192) without header terminator must return 431.
    let mut exact_limit = b"GET /metrics HTTP/1.1\r\nX-Pad: ".to_vec();
    exact_limit.resize(MAX_REQUEST_BYTES, b'A');
    let (status_exact, _, _) = send_raw_http(addr, &exact_limit);
    assert_eq!(status_exact, "HTTP/1.1 431 Request Header Fields Too Large");

    // Larger than MAX_REQUEST_BYTES with \r\n\r\n past 8192 must also return 431, never 200 OK.
    let mut huge_req = b"GET /metrics HTTP/1.1\r\nX-Pad: ".to_vec();
    huge_req.resize(MAX_REQUEST_BYTES * 2, b'B');
    huge_req.extend_from_slice(b"\r\n\r\n");
    let (status_huge, _, _) = send_raw_http(addr, &huge_req);
    assert_eq!(status_huge, "HTTP/1.1 431 Request Header Fields Too Large");

    // Normal request well within MAX_REQUEST_BYTES continues to succeed.
    let mut valid_padded = b"GET /metrics HTTP/1.1\r\nHost: localhost\r\nX-Pad: ".to_vec();
    valid_padded.resize(2048, b'C');
    valid_padded.extend_from_slice(b"\r\n\r\n");
    let (status_ok, _, body_ok) = send_raw_http(addr, &valid_padded);
    assert_eq!(status_ok, "HTTP/1.1 200 OK");
    assert!(body_ok.contains("open_vgpu_oom_denied_total 1\n"));

    server.shutdown();
}

#[test]
fn enforces_total_wall_clock_deadline_against_slowloris_trickle() {
    let server = MetricsServer::start_with_timeout(
        "127.0.0.1:0",
        populated_ledger(),
        Duration::from_millis(200),
    )
    .unwrap();
    let addr = server.local_addr();

    let mut slow = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).unwrap();
    slow.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
    let started = Instant::now();

    // Trickle bytes every 60ms (< 200ms per-read gap) past the 200ms total wall-clock deadline.
    for &byte in b"GET /metrics HTTP/1.1\r\nX-" {
        if slow.write_all(&[byte]).is_err() {
            break;
        }
        let _ = slow.flush();
        if started.elapsed() > Duration::from_millis(320) {
            break;
        }
        thread::sleep(Duration::from_millis(60));
    }
    let _ = slow.write_all(b" Late: 1\r\n\r\n");
    let _ = slow.flush();

    let mut resp = Vec::new();
    let _ = slow.read_to_end(&mut resp);
    let resp_text = String::from_utf8_lossy(&resp);
    assert!(
        !resp_text.contains("200 OK"),
        "slowloris trickle past deadline must not receive 200 OK: {resp_text:?}"
    );
    assert!(started.elapsed() < Duration::from_secs(2));

    // Server remains healthy for normal fast clients.
    let (ok_status, _, ok_body) =
        send_raw_http(addr, b"GET /healthz HTTP/1.1\r\nHost: localhost\r\n\r\n");
    assert_eq!(ok_status, "HTTP/1.1 200 OK");
    assert_eq!(ok_body, "ok\n");

    server.shutdown();
}

#[test]
fn caps_concurrent_connections_with_503_and_recovers_when_released() {
    let server = MetricsServer::start("127.0.0.1:0", populated_ledger()).unwrap();
    let addr = server.local_addr();

    let mut held_streams = Vec::with_capacity(MAX_CONCURRENT_CONNS);
    for _ in 0..MAX_CONCURRENT_CONNS {
        let mut s = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).unwrap();
        s.write_all(b"GET /metrics HTTP/1.1\r\nX-Hold: open")
            .unwrap();
        s.flush().unwrap();
        held_streams.push(s);
    }

    // Give accept_loop a brief moment to accept all 32 held connections.
    thread::sleep(Duration::from_millis(60));

    let (over_status, over_headers, over_body) =
        send_raw_http(addr, b"GET /metrics HTTP/1.1\r\nHost: localhost\r\n\r\n");
    assert_eq!(over_status, "HTTP/1.1 503 Service Unavailable");
    assert_eq!(
        over_headers.get("content-length").map(String::as_str),
        Some("0")
    );
    assert!(over_body.is_empty());

    // Release all held connections and verify RAII permit guard restores availability.
    drop(held_streams);
    thread::sleep(Duration::from_millis(60));

    let (recovered_status, _, recovered_body) =
        send_raw_http(addr, b"GET /metrics HTTP/1.1\r\nHost: localhost\r\n\r\n");
    assert_eq!(recovered_status, "HTTP/1.1 200 OK");
    assert!(recovered_body.contains("open_vgpu_oom_denied_total 1\n"));

    server.shutdown();
}
