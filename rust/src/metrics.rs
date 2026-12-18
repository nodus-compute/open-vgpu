//! Lightweight zero-dependency Prometheus HTTP `/metrics` exporter for open-vgpu-rs.

use crate::ledger::SliceLedger;
use std::io::{self, BufRead, BufReader, ErrorKind, Read, Write};
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::thread;
use std::time::Duration;

pub const DEFAULT_LISTEN_ADDR: &str = "127.0.0.1:9400";
pub const PROMETHEUS_CONTENT_TYPE: &str = "text/plain; version=0.0.4; charset=utf-8";

const TEXT_CONTENT_TYPE: &str = "text/plain; charset=utf-8";
const MAX_REQUEST_BYTES: u64 = 8192;
const IO_TIMEOUT: Duration = Duration::from_secs(5);

/// Background HTTP server exposing Prometheus `/metrics` and `/healthz`.
pub struct MetricsServer {
    addr: SocketAddr,
    shutdown: Arc<AtomicBool>,
    handle: Option<thread::JoinHandle<()>>,
}

impl MetricsServer {
    /// Bind `addr` (e.g. `"127.0.0.1:0"`) and start serving requests in a background thread.
    pub fn start(addr: &str, ledger: Arc<RwLock<SliceLedger>>) -> io::Result<Self> {
        let listener = TcpListener::bind(addr)?;
        let local_addr = listener.local_addr()?;
        let shutdown = Arc::new(AtomicBool::new(false));
        let shutdown_flag = Arc::clone(&shutdown);

        let handle = thread::spawn(move || {
            accept_loop(listener, ledger, &shutdown_flag);
        });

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
    accept_loop(listener, ledger, &shutdown);
    Ok(())
}

fn accept_loop(listener: TcpListener, ledger: Arc<RwLock<SliceLedger>>, shutdown: &AtomicBool) {
    loop {
        match listener.accept() {
            Ok((stream, _)) => {
                if shutdown.load(Ordering::SeqCst) {
                    break;
                }
                let ledger_ref = Arc::clone(&ledger);
                thread::spawn(move || {
                    handle_connection(stream, &ledger_ref);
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

fn handle_connection(mut stream: TcpStream, ledger: &RwLock<SliceLedger>) {
    let _ = stream.set_read_timeout(Some(IO_TIMEOUT));
    let _ = stream.set_write_timeout(Some(IO_TIMEOUT));

    let mut first_line = Vec::new();
    {
        let limited = (&stream).take(MAX_REQUEST_BYTES);
        let mut reader = BufReader::new(limited);
        match reader.read_until(b'\n', &mut first_line) {
            Ok(0) | Err(_) => return,
            Ok(_) => {}
        }

        // Drain headers up to the blank line so the client sees a clean response.
        let mut header_line = Vec::new();
        loop {
            header_line.clear();
            match reader.read_until(b'\n', &mut header_line) {
                Ok(0) | Err(_) => break,
                Ok(_) if header_line == b"\r\n" || header_line == b"\n" => break,
                Ok(_) => {}
            }
        }
    }

    let request_line = match std::str::from_utf8(&first_line) {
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
