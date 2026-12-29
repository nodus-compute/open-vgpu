"""Unified hardened outbound HTTPS client and URL/namespace/Host validators.

Enforces across all outbound HTTP clients in open-vgpu:
  - `https://` required for all non-loopback endpoints (`http://` permitted strictly for
    `127.0.0.1`, `localhost`, or `::1` when `allow_loopback_http=True`).
  - `ssl.TLSVersion.TLSv1_2` minimum with `CERT_REQUIRED` and `check_hostname = True`.
  - `_DenyAllRedirects` blocking all `301/302/303/307/308` redirects so bearer credentials
    can never leak across scheme downgrades or cross-origin redirects.
  - `ProxyHandler({})` by default so ambient `HTTP_PROXY` / `HTTPS_PROXY` variables cannot
    hijack local or control-plane traffic unless explicitly opted in.
  - RFC 1123 DNS-label validation for Kubernetes/platform namespaces (`validate_namespace`).
  - Loopback `Host` header validation (`is_loopback_host_header`) and URL fragment redaction.
"""
from __future__ import annotations

import re
import ssl
import urllib.parse
import urllib.request

from .errors import Error

LOOPBACK_HOSTS: frozenset[str] = frozenset({"127.0.0.1", "localhost", "::1"})
_NS_RE = re.compile(r"^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$")
_CONTROL_CHARS_RE = re.compile(r"[\x00-\x20\x7f]")


def is_loopback_host(hostname: str | None) -> bool:
    """Return True strictly for `127.0.0.1`, `localhost`, or `::1`."""
    if not hostname:
        return False
    clean = hostname.strip().lower()
    if clean.startswith("[") and clean.endswith("]"):
        clean = clean[1:-1]
    return clean in LOOPBACK_HOSTS


def is_loopback_host_header(host_header: str | None) -> bool:
    """Validate an HTTP `Host` header against loopback (`127.0.0.1`, `localhost`, `[::1]`)."""
    if not host_header or not isinstance(host_header, str):
        return False
    raw = host_header.strip().lower()
    if not raw or _CONTROL_CHARS_RE.search(raw) or any(c in raw for c in ("/", "\\", "@", "?")):
        return False
    host_part = ""
    port_part = ""
    if raw.startswith("["):
        end_bracket = raw.find("]")
        if end_bracket == -1:
            return False
        host_part = raw[1:end_bracket]
        rest = raw[end_bracket + 1 :]
        if rest:
            if not rest.startswith(":"):
                return False
            port_part = rest[1:]
    elif raw == "::1":
        host_part = "::1"
    else:
        if raw.count(":") > 1:
            return False
        if ":" in raw:
            host_part, port_part = raw.split(":", 1)
        else:
            host_part = raw

    if port_part:
        if not port_part.isdigit():
            return False
        port_num = int(port_part)
        if not (1 <= port_num <= 65535):
            return False
    return host_part in LOOPBACK_HOSTS


def validate_namespace(namespace: str) -> str:
    """Validate a Kubernetes/Nodus namespace as a strict RFC 1123 DNS label."""
    if not isinstance(namespace, str):
        raise Error("invalid_namespace", "namespace must be a string", 400)
    clean = namespace.strip()
    if not _NS_RE.match(clean):
        raise Error(
            "invalid_namespace",
            f"invalid namespace {namespace!r} (must match lowercase RFC 1123 DNS label)",
            400,
        )
    return clean


def validate_endpoint_url(
    raw_url: str,
    *,
    allow_loopback_http: bool = False,
    cleartext_error_code: str = "cleartext_http_rejected",
    invalid_error_code: str = "invalid_url",
) -> str:
    """Validate an outbound endpoint URL, enforcing `https://` for all non-loopback targets."""
    if not isinstance(raw_url, str):
        raise Error(invalid_error_code, "endpoint URL must be a string", 400)
    clean = raw_url.strip()
    if not clean or _CONTROL_CHARS_RE.search(clean):
        raise Error(invalid_error_code, "endpoint URL contains invalid whitespace or control characters", 400)
    parsed = urllib.parse.urlparse(clean)
    host = (parsed.hostname or "").lower()
    if not host or not parsed.netloc or parsed.username or parsed.password:
        raise Error(
            invalid_error_code,
            "endpoint URL must include a valid host without embedded credentials",
            400,
        )
    if parsed.scheme == "https":
        return clean.rstrip("/")
    if parsed.scheme == "http":
        if allow_loopback_http and is_loopback_host(host):
            return clean.rstrip("/")
        raise Error(
            cleartext_error_code,
            f"refusing cleartext http:// endpoint for host {host!r} (use https://)",
            400,
        )
    raise Error(invalid_error_code, f"unsupported URL scheme {parsed.scheme!r} (expected https://)", 400)


def validate_dashboard_url(raw_url: str, *, allow_loopback_http: bool = True) -> str:
    """Validate a dashboard link URL (`https://` or loopback `http://`) to block `javascript:` XSS."""
    if not isinstance(raw_url, str):
        raise Error("invalid_dashboard_url", "dashboard_url must be a string", 400)
    clean = raw_url.strip()
    if not clean:
        return ""
    if _CONTROL_CHARS_RE.search(clean):
        raise Error("invalid_dashboard_url", "dashboard_url contains control characters", 400)
    parsed = urllib.parse.urlparse(clean)
    host = (parsed.hostname or "").lower()
    if not host or not parsed.netloc or parsed.username or parsed.password:
        raise Error("invalid_dashboard_url", "dashboard_url must have a valid host without embedded credentials", 400)
    if parsed.scheme == "https":
        return clean
    if parsed.scheme == "http" and allow_loopback_http and is_loopback_host(host):
        return clean
    raise Error(
        "invalid_dashboard_url",
        f"refusing unsafe dashboard_url scheme {parsed.scheme!r} for host {host!r}",
        400,
    )


def redact_url_fragment(raw_url: str) -> str:
    """Strip any `#...` capability secret fragment from a URL before disk or local HTTP exposure."""
    if not raw_url or not isinstance(raw_url, str):
        return ""
    parts = urllib.parse.urlsplit(raw_url.strip())
    return urllib.parse.urlunsplit((parts.scheme, parts.netloc, parts.path, parts.query, ""))


class _DenyAllRedirects(urllib.request.HTTPRedirectHandler):
    """Fail-closed redirect handler rejecting all 301/302/303/307/308 redirects."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise Error(
            "redirect_blocked",
            f"refusing HTTP {code} redirect to prevent credential or SSRF leakage",
            502,
        )

    def http_error_301(self, req, fp, code, msg, headers):
        raise Error("redirect_blocked", f"refusing HTTP {code} redirect to prevent credential or SSRF leakage", 502)

    def http_error_302(self, req, fp, code, msg, headers):
        raise Error("redirect_blocked", f"refusing HTTP {code} redirect to prevent credential or SSRF leakage", 502)

    def http_error_303(self, req, fp, code, msg, headers):
        raise Error("redirect_blocked", f"refusing HTTP {code} redirect to prevent credential or SSRF leakage", 502)

    def http_error_307(self, req, fp, code, msg, headers):
        raise Error("redirect_blocked", f"refusing HTTP {code} redirect to prevent credential or SSRF leakage", 502)

    def http_error_308(self, req, fp, code, msg, headers):
        raise Error("redirect_blocked", f"refusing HTTP {code} redirect to prevent credential or SSRF leakage", 502)


def build_hardened_ssl_context() -> ssl.SSLContext:
    """Create a certificate-verifying TLS 1.2+ SSLContext."""
    ctx = ssl.create_default_context()
    ctx.minimum_version = ssl.TLSVersion.TLSv1_2
    ctx.check_hostname = True
    ctx.verify_mode = ssl.CERT_REQUIRED
    return ctx


def build_hardened_opener(
    *,
    allow_env_proxy: bool = False,
    ssl_context: ssl.SSLContext | None = None,
) -> urllib.request.OpenerDirector:
    """Build a hardened `urllib.request.OpenerDirector` with TLS 1.2+, no redirects, and no ambient proxy."""
    ctx = ssl_context if ssl_context is not None else build_hardened_ssl_context()
    handlers: list[urllib.request.BaseHandler] = [
        _DenyAllRedirects(),
        urllib.request.HTTPSHandler(context=ctx),
    ]
    if not allow_env_proxy:
        handlers.insert(0, urllib.request.ProxyHandler({}))
    return urllib.request.build_opener(*handlers)
