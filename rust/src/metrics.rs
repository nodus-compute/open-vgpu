//! Lightweight zero-dependency Prometheus HTTP `/metrics` exporter for open-vgpu-rs.

use crate::ledger::SliceLedger;
use std::io::{self, ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::{Duration, Instant};

pub const DEFAULT_LISTEN_ADDR: &str = "127.0.0.1:9400";
pub const PROMETHEUS_CONTENT_TYPE: &str = "text/plain; version=0.0.4; charset=utf-8";
pub const MAX_CONCURRENT_CONNS: usize = 32;
pub const MAX_REQUEST_BYTES: usize = 8192;

const TEXT_CONTENT_TYPE: &str = "text/plain; charset=utf-8";
const IO_TIMEOUT: Duration = Duration::from_secs(5);

struct ConnPermit {
    active: Arc<AtomicUsize>,
}

impl ConnPermit {
    fn try_acquire(active: &Arc<AtomicUsize>) -> Option<Self> {
        let mut cur = active.load(Ordering::Acquire);
        loop {
            if cur >= MAX_CONCURRENT_CONNS {
                return None;
            }
            match active.compare_exchange_weak(
                cur,
                cur + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => {
                    return Some(Self {
                        active: Arc::clone(active),
                    });
                }
                Err(actual) => cur = actual,
            }
        }
    }
}

impl Drop for ConnPermit {
    fn drop(&mut self) {
        self.active.fetch_sub(1, Ordering::AcqRel);
    }
}

/// Background HTTP server exposing Prometheus `/metrics` and `/healthz`.
pub struct MetricsServer {
    addr: SocketAddr,
    shutdown: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl MetricsServer {
    /// Bind `addr` (e.g. `"127.0.0.1:0"`) and start serving requests in a background thread.
    pub fn start(addr: &str, ledger: Arc<RwLock<SliceLedger>>) -> io::Result<Self> {
        Self::start_with_timeout(addr, ledger, IO_TIMEOUT)
    }

    /// Bind `addr` with a custom per-connection wall-clock deadline.
    pub fn start_with_timeout(
        addr: &str,
        ledger: Arc<RwLock<SliceLedger>>,
        io_timeout: Duration,
    ) -> io::Result<Self> {
        let listener = TcpListener::bind(addr)?;
        let local_addr = listener.local_addr()?;
        let shutdown = Arc::new(AtomicBool::new(false));
        let shutdown_flag = Arc::clone(&shutdown);

        let handle = thread::Builder::new()
            .name("ovgpu-metrics-accept".into())
            .spawn(move || {
                accept_loop(listener, ledger, &shutdown_flag, io_timeout);
            })?;

        Ok(Self {
            addr: local_addr,
            shutdown,
            handle: Some(handle),
        })
    }

    /// Return the bound socket address.
    pub fn local_addr(&self) -> SocketAddr {
        self.addr
    }

    /// Stop accepting new connections and wait for the listener thread to exit.
    pub fn shutdown(mut self) {
        self.stop();
    }

    fn stop(&mut self) {
        self.shutdown.store(true, Ordering::SeqCst);
        let wake_addr = match self.addr.ip() {
            IpAddr::V4(ip) if ip.is_unspecified() => {
                SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), self.addr.port())
            }
            IpAddr::V6(ip) if ip.is_unspecified() => {
                SocketAddr::new(IpAddr::V6(Ipv6Addr::LOCALHOST), self.addr.port())
            }
            _ => self.addr,
        };
        let _ = TcpStream::connect_timeout(&wake_addr, Duration::from_millis(200));
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for MetricsServer {
    fn drop(&mut self) {
        self.stop();
    }
}

/// Bind `addr` and serve Prometheus `/metrics` until the process exits.
pub fn serve_forever(addr: &str, ledger: Arc<RwLock<SliceLedger>>) -> io::Result<()> {
    let listener = TcpListener::bind(addr)?;
    let local_addr = listener.local_addr()?;
    eprintln!("open-vgpu-rs metrics listening on http://{local_addr}/metrics");
    let shutdown = AtomicBool::new(false);
    accept_loop(listener, ledger, &shutdown, IO_TIMEOUT);
    Ok(())
}

fn accept_loop(
    listener: TcpListener,
    ledger: Arc<RwLock<SliceLedger>>,
    shutdown: &AtomicBool,
    io_timeout: Duration,
) {
    let active_conns = Arc::new(AtomicUsize::new(0));
    loop {
        match listener.accept() {
            Ok((mut stream, _)) => {
                if shutdown.load(Ordering::SeqCst) {
                    break;
                }
                let permit = match ConnPermit::try_acquire(&active_conns) {
                    Some(p) => p,
                    None => {
                        let _ = stream.set_write_timeout(Some(Duration::from_millis(200)));
                        let _ = stream.write_all(
                            b"HTTP/1.1 503 Service Unavailable\r\n\
                              Content-Type: text/plain; charset=utf-8\r\n\
                              Content-Length: 0\r\n\
                              X-Content-Type-Options: nosniff\r\n\
                              Cache-Control: no-store\r\n\
                              Connection: close\r\n\
                              \r\n",
                        );
                        let _ = stream.flush();
                        let _ = stream.shutdown(Shutdown::Write);
                        let _ = stream.set_read_timeout(Some(Duration::from_millis(15)));
                        let mut discard = [0u8; 4096];
                        let _ = stream.read(&mut discard);
                        continue;
                    }
                };
                let ledger_ref = Arc::clone(&ledger);
                let _ = thread::Builder::new()
                    .name("ovgpu-metrics".into())
                    .spawn(move || {
                        let _permit = permit;
                        handle_connection(stream, &ledger_ref, io_timeout);
                    });
            }
            Err(err) if err.kind() == ErrorKind::Interrupted => {
                if shutdown.load(Ordering::SeqCst) {
                    break;
                }
            }
            Err(_) => {
                if shutdown.load(Ordering::SeqCst) {
                    break;
                }
                thread::sleep(Duration::from_millis(10));
            }
        }
    }
}

enum RequestRead {
    Complete(Vec<u8>),
    HeaderTooLarge,
    Incomplete,
    EmptyOrTimedOut,
}

fn find_header_end(buf: &[u8]) -> Option<usize> {
    let mut i = 0;
    while i < buf.len() {
        if i + 3 < buf.len() && &buf[i..i + 4] == b"\r\n\r\n" {
            return Some(i + 4);
        }
        if i + 1 < buf.len() && &buf[i..i + 2] == b"\n\n" {
            return Some(i + 2);
        }
        i += 1;
    }
    None
}

fn read_request_headers(stream: &mut TcpStream, deadline: Instant) -> RequestRead {
    let mut buf = Vec::with_capacity(1024);
    let mut chunk = [0u8; 1024];

    loop {
        let now = Instant::now();
        let remaining = match deadline.checked_duration_since(now) {
            Some(rem) if !rem.is_zero() => rem,
            _ => return RequestRead::EmptyOrTimedOut,
        };
        if stream.set_read_timeout(Some(remaining)).is_err() {
            return RequestRead::EmptyOrTimedOut;
        }

        let max_read = (MAX_REQUEST_BYTES - buf.len()).min(chunk.len());
        match stream.read(&mut chunk[..max_read]) {
            Ok(0) => {
                return if buf.is_empty() {
                    RequestRead::EmptyOrTimedOut
                } else {
                    RequestRead::Incomplete
                };
            }
            Ok(n) => {
                buf.extend_from_slice(&chunk[..n]);
                if let Some(end_idx) = find_header_end(&buf) {
                    buf.truncate(end_idx);
                    return RequestRead::Complete(buf);
                }
                if buf.len() >= MAX_REQUEST_BYTES {
                    return RequestRead::HeaderTooLarge;
                }
            }
            Err(err) if err.kind() == ErrorKind::Interrupted => continue,
            Err(_) => return RequestRead::EmptyOrTimedOut,
        }
    }
}

fn drain_briefly_after_error(stream: &mut TcpStream) {
    let _ = stream.shutdown(Shutdown::Write);
    let drain_deadline = Instant::now() + Duration::from_millis(50);
    let mut drained = 0usize;
    let mut discard = [0u8; 4096];
    while drained < 64 * 1024 {
        let rem = match drain_deadline.checked_duration_since(Instant::now()) {
            Some(r) if !r.is_zero() => r,
            _ => break,
        };
        if stream.set_read_timeout(Some(rem)).is_err() {
            break;
        }
        match stream.read(&mut discard) {
            Ok(0) | Err(_) => break,
            Ok(n) => drained += n,
        }
    }
}

fn handle_connection(mut stream: TcpStream, ledger: &RwLock<SliceLedger>, io_timeout: Duration) {
    let deadline = Instant::now() + io_timeout;
    let _ = stream.set_write_timeout(Some(io_timeout));

    let header_bytes = match read_request_headers(&mut stream, deadline) {
        RequestRead::Complete(bytes) => bytes,
        RequestRead::HeaderTooLarge => {
            write_response(
                &mut stream,
                "431 Request Header Fields Too Large",
                TEXT_CONTENT_TYPE,
                None,
                b"request header fields too large\n",
                true,
            );
            drain_briefly_after_error(&mut stream);
            return;
        }
        RequestRead::Incomplete => {
            write_response(
                &mut stream,
                "400 Bad Request",
                TEXT_CONTENT_TYPE,
                None,
                b"bad request\n",
                true,
            );
            return;
        }
        RequestRead::EmptyOrTimedOut => return,
    };

    let write_rem = deadline
        .checked_duration_since(Instant::now())
        .unwrap_or_else(|| Duration::from_millis(200))
        .max(Duration::from_millis(200));
    let _ = stream.set_write_timeout(Some(write_rem));

    let first_nl = header_bytes
        .iter()
        .position(|&b| b == b'\n')
        .unwrap_or(header_bytes.len());
    let first_line = &header_bytes[..first_nl];

    let request_line = match std::str::from_utf8(first_line) {
        Ok(line) => line.trim_end_matches(['\r', '\n']),
        Err(_) => {
            write_response(
                &mut stream,
                "400 Bad Request",
                TEXT_CONTENT_TYPE,
                None,
                b"bad request\n",
                true,
            );
            return;
        }
    };

    if request_line.is_empty() {
        write_response(
            &mut stream,
            "400 Bad Request",
            TEXT_CONTENT_TYPE,
            None,
            b"bad request\n",
            true,
        );
        return;
    }

    let mut parts = request_line.split_ascii_whitespace();
    let (method, target, version) = match (parts.next(), parts.next(), parts.next(), parts.next()) {
        (Some(m), Some(t), Some(v), None) if v.starts_with("HTTP/") => (m, t, v),
        _ => {
            write_response(
                &mut stream,
                "400 Bad Request",
                TEXT_CONTENT_TYPE,
                None,
                b"bad request\n",
                true,
            );
            return;
        }
    };
    let _ = version;

    let path = target.split('?').next().unwrap_or(target);

    match path {
        "/metrics" => match method {
            "GET" | "HEAD" => {
                let body = {
                    let guard = ledger.read().unwrap_or_else(|e| e.into_inner());
                    guard.render_prometheus_metrics()
                };
                write_response(
                    &mut stream,
                    "200 OK",
                    PROMETHEUS_CONTENT_TYPE,
                    None,
                    body.as_bytes(),
                    method != "HEAD",
                );
            }
            _ => {
                write_response(
                    &mut stream,
                    "405 Method Not Allowed",
                    TEXT_CONTENT_TYPE,
                    Some("Allow: GET, HEAD\r\n"),
                    b"method not allowed\n",
                    true,
                );
            }
        },
        "/healthz" => match method {
            "GET" | "HEAD" => {
                write_response(
                    &mut stream,
                    "200 OK",
                    TEXT_CONTENT_TYPE,
                    None,
                    b"ok\n",
                    method != "HEAD",
                );
            }
            _ => {
                write_response(
                    &mut stream,
                    "405 Method Not Allowed",
                    TEXT_CONTENT_TYPE,
                    Some("Allow: GET, HEAD\r\n"),
                    b"method not allowed\n",
                    true,
                );
            }
        },
        _ => {
            write_response(
                &mut stream,
                "404 Not Found",
                TEXT_CONTENT_TYPE,
                None,
                b"not found\n",
                method != "HEAD",
            );
        }
    }
}

fn write_response(
    stream: &mut TcpStream,
    status: &str,
    content_type: &str,
    extra_headers: Option<&str>,
    body: &[u8],
    send_body: bool,
) {
    let extra = extra_headers.unwrap_or("");
    let header = format!(
        "HTTP/1.1 {status}\r\n\
         Content-Type: {content_type}\r\n\
         Content-Length: {}\r\n\
         X-Content-Type-Options: nosniff\r\n\
         Cache-Control: no-store\r\n\
         {extra}\
         Connection: close\r\n\
         \r\n",
        body.len()
    );
    if stream.write_all(header.as_bytes()).is_err() {
        return;
    }
    if send_body && !body.is_empty() && stream.write_all(body).is_err() {
        return;
    }
    let _ = stream.flush();
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn metrics_responses_include_security_headers() {
        let ledger = Arc::new(RwLock::new(SliceLedger::new(1024)));
        let server = MetricsServer::start("127.0.0.1:0", ledger).unwrap();
        let addr = server.local_addr();

        let mut stream = TcpStream::connect_timeout(&addr, Duration::from_secs(5)).unwrap();
        stream
            .write_all(b"GET /metrics HTTP/1.1\r\nHost: localhost\r\n\r\n")
            .unwrap();
        let mut raw = String::new();
        stream.read_to_string(&mut raw).unwrap();
        assert!(raw.contains("X-Content-Type-Options: nosniff\r\n"));
        assert!(raw.contains("Cache-Control: no-store\r\n"));

        server.shutdown();
    }
}
