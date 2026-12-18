"""Hardened, IPv4-first, keep-alive pooled HTTP client for TweetVault outbound fetches.

Security guarantees:
- Strictly scoped to TweetVault's own outbound requests; never alters OS/proxy settings.
- Full TLS certificate & hostname verification via ssl.create_default_context().
- Blocks non-HTTP(S) schemes, localhost, link-local, loopback, multicast, and RFC 1918 LAN targets.
- Allows Clash/TUN RFC 2544 fake-IP range (198.18.0.0/15) while keeping LAN/loopback protected.
- Re-validates every HTTP redirect hop against the exact same host/IP rules.
"""

from collections import deque
from dataclasses import dataclass
import http.client
import ipaddress
import logging
import socket
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from .config import PREFER_IPV4, REMOTE_FETCH_TIMEOUT, TWEETVAULT_PROXY

logger = logging.getLogger(__name__)

MAX_REDIRECTS = 5
POOL_MAX_PER_HOST = 6
POOL_IDLE_TTL_SECONDS = 45.0

BLOCKED_HOSTNAMES = frozenset({"localhost", "localhost.localdomain"})
BLOCKED_HOST_SUFFIXES = (".localhost", ".local", ".internal", ".home.arpa")
TUN_FAKE_IP_NETWORK = ipaddress.ip_network("198.18.0.0/15")


class UnsafeURLError(ValueError):
    """Raised when an outbound URL violates scheme, allowlist, or SSRF rules."""


class RemoteHTTPError(RuntimeError):
    """Raised when an upstream server returns an HTTP error status."""

    def __init__(self, status: int, reason: str, url: str):
        self.status = status
        self.reason = reason
        self.url = url
        super().__init__(f"HTTP {status} {reason} for {url}")


@dataclass
class HTTPFetchResult:
    status: int
    headers: dict[str, str]
    body: bytes
    final_url: str


def _is_ip_allowed(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    # Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1)
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped is not None:
        ip_obj = ip_obj.ipv4_mapped

    # Clash Verge / Sing-box TUN fake-IP pool uses RFC 2544 (198.18.0.0/15)
    if isinstance(ip_obj, ipaddress.IPv4Address) and ip_obj in TUN_FAKE_IP_NETWORK:
        return True

    if (
        ip_obj.is_loopback
        or ip_obj.is_private
        or ip_obj.is_link_local
        or ip_obj.is_multicast
        or ip_obj.is_reserved
        or ip_obj.is_unspecified
    ):
        return False

    return True


def validate_outbound_url(
    raw_url: str,
    *,
    allowed_hosts: frozenset[str] | None = None,
    require_https: bool = False,
) -> urllib.parse.ParseResult:
    cleaned = (raw_url or "").strip()
    parsed = urllib.parse.urlparse(cleaned)
    scheme = parsed.scheme.lower()
    host = (parsed.hostname or "").lower().rstrip(".")

    if require_https:
        if scheme != "https":
            raise UnsafeURLError("Only HTTPS URLs are permitted")
    elif scheme not in ("http", "https"):
        raise UnsafeURLError("Only http and https URLs are supported")

    if not host:
        raise UnsafeURLError("URL is missing a hostname")

    if parsed.username or parsed.password:
        raise UnsafeURLError("Credentials in URLs are not permitted")

    if allowed_hosts is not None:
        if host not in allowed_hosts:
            raise UnsafeURLError(f"Host {host!r} is not in the allowed host list")

    if host in BLOCKED_HOSTNAMES or any(host.endswith(suf) for suf in BLOCKED_HOST_SUFFIXES):
        raise UnsafeURLError(f"Refusing to connect to local hostname {host!r}")

    # Check raw IP literals immediately
    try:
        ip_obj = ipaddress.ip_address(host)
    except ValueError:
        ip_obj = None

    if ip_obj is not None and not _is_ip_allowed(ip_obj):
        raise UnsafeURLError(f"Refusing to connect to restricted IP address {host}")

    return parsed


def _resolve_and_connect(
    host: str,
    port: int,
    timeout: float,
    *,
    prefer_ipv4: bool = PREFER_IPV4,
) -> socket.socket:
    """Resolve DNS, validate resolved IPs against SSRF, and prefer IPv4 to avoid TUN IPv6 blackholes."""
    infos = socket.getaddrinfo(host, port, 0, socket.SOCK_STREAM)
    if not infos:
        raise OSError(f"Could not resolve host {host}")

    safe_infos = []
    for info in infos:
        addr = info[4][0]
        try:
            ip_obj = ipaddress.ip_address(addr.split("%")[0])
        except ValueError:
            continue
        if _is_ip_allowed(ip_obj):
            safe_infos.append(info)

    if not safe_infos:
        raise UnsafeURLError(f"All resolved addresses for {host!r} are restricted local/private IPs")

    if prefer_ipv4:
        ipv4 = [i for i in safe_infos if i[0] == socket.AF_INET]
        ipv6 = [i for i in safe_infos if i[0] == socket.AF_INET6]
        ordered = ipv4 + ipv6
    else:
        ordered = safe_infos

    last_err: Exception | None = None
    for family, socktype, proto, _canonname, sockaddr in ordered:
        sock: socket.socket | None = None
        try:
            sock = socket.socket(family, socktype, proto)
            sock.settimeout(timeout)
            sock.connect(sockaddr)
            return sock
        except OSError as exc:
            last_err = exc
            if sock is not None:
                try:
                    sock.close()
                except OSError:
                    pass

    assert last_err is not None
    raise last_err


class _IPv4FirstHTTPConnection(http.client.HTTPConnection):
    def connect(self):
        self.sock = _resolve_and_connect(self.host, self.port, self.timeout or REMOTE_FETCH_TIMEOUT)


class _IPv4FirstHTTPSConnection(http.client.HTTPSConnection):
    def connect(self):
        raw_sock = _resolve_and_connect(self.host, self.port, self.timeout or REMOTE_FETCH_TIMEOUT)
        try:
            self.sock = self._context.wrap_socket(raw_sock, server_hostname=self.host)
        except Exception:
            raw_sock.close()
            raise


class _ConnectionPool:
    def __init__(self):
        self._lock = threading.Lock()
        self._pools: dict[tuple[str, str, int], deque[tuple[float, http.client.HTTPConnection]]] = {}
        self._ssl_ctx = ssl.create_default_context()

    def acquire(self, scheme: str, host: str, port: int, timeout: float) -> http.client.HTTPConnection:
        key = (scheme, host, port)
        now = time.monotonic()
        with self._lock:
            bucket = self._pools.get(key)
            while bucket:
                ts, conn = bucket.pop()
                if now - ts > POOL_IDLE_TTL_SECONDS or conn.sock is None:
                    try:
                        conn.close()
                    except Exception:
                        pass
                    continue
                conn.timeout = timeout
                return conn

        if scheme == "https":
            return _IPv4FirstHTTPSConnection(
                host,
                port,
                timeout=timeout,
                context=self._ssl_ctx,
            )
        return _IPv4FirstHTTPConnection(host, port, timeout=timeout)

    def release(self, scheme: str, host: str, port: int, conn: http.client.HTTPConnection) -> None:
        key = (scheme, host, port)
        now = time.monotonic()
        with self._lock:
            bucket = self._pools.setdefault(key, deque())
            if len(bucket) >= POOL_MAX_PER_HOST:
                try:
                    conn.close()
                except Exception:
                    pass
                return
            bucket.append((now, conn))

    def discard(self, conn: http.client.HTTPConnection) -> None:
        try:
            conn.close()
        except Exception:
            pass


_POOL = _ConnectionPool()


class _SafeRedirectHandler(urllib.request.HTTPRedirectHandler):
    def __init__(self, *, allowed_hosts: frozenset[str] | None, require_https: bool):
        super().__init__()
        self._allowed_hosts = allowed_hosts
        self._require_https = require_https

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        validate_outbound_url(
            newurl,
            allowed_hosts=self._allowed_hosts,
            require_https=self._require_https,
        )
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _fetch_via_explicit_proxy(
    url: str,
    *,
    headers: dict[str, str],
    timeout: float,
    max_bytes: int,
    allowed_hosts: frozenset[str] | None,
    require_https: bool,
) -> HTTPFetchResult:
    opener = urllib.request.build_opener(
        urllib.request.ProxyHandler({"http": TWEETVAULT_PROXY, "https": TWEETVAULT_PROXY}),
        _SafeRedirectHandler(allowed_hosts=allowed_hosts, require_https=require_https),
    )
    req = urllib.request.Request(url, headers=headers)
    try:
        with opener.open(req, timeout=timeout) as resp:
            chunks: list[bytes] = []
            total = 0
            while True:
                chunk = resp.read(65536)
                if not chunk:
                    break
                total += len(chunk)
                if total > max_bytes:
                    raise ValueError(f"Remote response exceeds maximum size of {max_bytes} bytes")
                chunks.append(chunk)
            resp_headers = {k.lower(): v for k, v in resp.headers.items()}
            return HTTPFetchResult(
                status=int(resp.status),
                headers=resp_headers,
                body=b"".join(chunks),
                final_url=resp.geturl(),
            )
    except urllib.error.HTTPError as exc:
        raise RemoteHTTPError(exc.code, str(exc.reason), url) from exc


def fetch_url_bytes(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = REMOTE_FETCH_TIMEOUT,
    max_bytes: int = 20 * 1024 * 1024,
    allowed_hosts: frozenset[str] | None = None,
    require_https: bool = False,
) -> HTTPFetchResult:
    """Fetch a remote URL into bytes with IPv4-first keep-alive pooling and SSRF protection."""
    req_headers = {
        "User-Agent": "TweetVault/0.2 (+https://github.com/tweet-vault)",
        "Connection": "keep-alive",
        **(headers or {}),
    }

    validate_outbound_url(url, allowed_hosts=allowed_hosts, require_https=require_https)

    if TWEETVAULT_PROXY:
        return _fetch_via_explicit_proxy(
            url,
            headers=req_headers,
            timeout=timeout,
            max_bytes=max_bytes,
            allowed_hosts=allowed_hosts,
            require_https=require_https,
        )

    current_url = url
    for _hop in range(MAX_REDIRECTS + 1):
        parsed = validate_outbound_url(
            current_url,
            allowed_hosts=allowed_hosts,
            require_https=require_https,
        )
        scheme = parsed.scheme.lower()
        host = (parsed.hostname or "").lower()
        port = parsed.port or (443 if scheme == "https" else 80)
        path = parsed.path or "/"
        if parsed.query:
            path = f"{path}?{parsed.query}"

        # Retry once transparently if a pooled keep-alive socket was closed by peer
        for attempt in range(2):
            conn = _POOL.acquire(scheme, host, port, timeout)
            reused = conn.sock is not None
            try:
                conn.request("GET", path, headers=req_headers)
                resp = conn.getresponse()
                status = resp.status
                reason = resp.reason
                resp_headers = {k.lower(): v for k, v in resp.getheaders()}

                if status in (301, 302, 303, 307, 308):
                    # Drain small redirect body so connection stays reusable
                    resp.read(65536)
                    location = resp_headers.get("location")
                    if resp.will_close:
                        _POOL.discard(conn)
                    else:
                        _POOL.release(scheme, host, port, conn)
                    if not location:
                        raise RemoteHTTPError(status, reason, current_url)
                    current_url = urllib.parse.urljoin(current_url, location)
                    break

                if status >= 400:
                    resp.read(4096)
                    if resp.will_close:
                        _POOL.discard(conn)
                    else:
                        _POOL.release(scheme, host, port, conn)
                    raise RemoteHTTPError(status, reason, current_url)

                chunks: list[bytes] = []
                total = 0
                while True:
                    chunk = resp.read(65536)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > max_bytes:
                        _POOL.discard(conn)
                        raise ValueError(
                            f"Remote response exceeds maximum size of {max_bytes} bytes"
                        )
                    chunks.append(chunk)

                if resp.will_close:
                    _POOL.discard(conn)
                else:
                    _POOL.release(scheme, host, port, conn)

                return HTTPFetchResult(
                    status=status,
                    headers=resp_headers,
                    body=b"".join(chunks),
                    final_url=current_url,
                )
            except (http.client.RemoteDisconnected, http.client.BadStatusLine, BrokenPipeError, ConnectionResetError):
                _POOL.discard(conn)
                if reused and attempt == 0:
                    continue
                raise
            except Exception:
                _POOL.discard(conn)
                raise
        else:
            raise RuntimeError("Unexpected retry loop termination")

    raise RemoteHTTPError(310, "Too many redirects", current_url)


def stream_url(
    url: str,
    *,
    headers: dict[str, str] | None = None,
    timeout: float = REMOTE_FETCH_TIMEOUT,
    allowed_hosts: frozenset[str] | None = None,
    require_https: bool = False,
):
    """Context manager yielding (status, headers_dict, final_url, read_chunk_fn) using IPv4-first pooling."""
    from contextlib import contextmanager

    @contextmanager
    def _ctx():
        req_headers = {
            "User-Agent": "TweetVault/0.2 (+https://github.com/tweet-vault)",
            "Connection": "keep-alive",
            **(headers or {}),
        }
        validate_outbound_url(url, allowed_hosts=allowed_hosts, require_https=require_https)

        if TWEETVAULT_PROXY:
            opener = urllib.request.build_opener(
                urllib.request.ProxyHandler({"http": TWEETVAULT_PROXY, "https": TWEETVAULT_PROXY}),
                _SafeRedirectHandler(allowed_hosts=allowed_hosts, require_https=require_https),
            )
            req = urllib.request.Request(url, headers=req_headers)
            try:
                with opener.open(req, timeout=timeout) as resp:
                    resp_headers = {k.lower(): v for k, v in resp.headers.items()}
                    yield int(resp.status), resp_headers, resp.geturl(), resp.read
                    return
            except urllib.error.HTTPError as exc:
                raise RemoteHTTPError(exc.code, str(exc.reason), url) from exc

        current_url = url
        for _hop in range(MAX_REDIRECTS + 1):
            parsed = validate_outbound_url(
                current_url,
                allowed_hosts=allowed_hosts,
                require_https=require_https,
            )
            scheme = parsed.scheme.lower()
            host = (parsed.hostname or "").lower()
            port = parsed.port or (443 if scheme == "https" else 80)
            path = parsed.path or "/"
            if parsed.query:
                path = f"{path}?{parsed.query}"

            for attempt in range(2):
                conn = _POOL.acquire(scheme, host, port, timeout)
                reused = conn.sock is not None
                try:
                    conn.request("GET", path, headers=req_headers)
                    resp = conn.getresponse()
                    status = resp.status
                    reason = resp.reason
                    resp_headers = {k.lower(): v for k, v in resp.getheaders()}

                    if status in (301, 302, 303, 307, 308):
                        resp.read(65536)
                        location = resp_headers.get("location")
                        if resp.will_close:
                            _POOL.discard(conn)
                        else:
                            _POOL.release(scheme, host, port, conn)
                        if not location:
                            raise RemoteHTTPError(status, reason, current_url)
                        current_url = urllib.parse.urljoin(current_url, location)
                        break

                    if status >= 400:
                        resp.read(4096)
                        if resp.will_close:
                            _POOL.discard(conn)
                        else:
                            _POOL.release(scheme, host, port, conn)
                        raise RemoteHTTPError(status, reason, current_url)

                    completed = False
                    try:
                        yield status, resp_headers, current_url, resp.read
                        completed = True
                    finally:
                        if completed and not resp.will_close and resp.isclosed():
                            _POOL.release(scheme, host, port, conn)
                        else:
                            _POOL.discard(conn)
                    return
                except (
                    http.client.RemoteDisconnected,
                    http.client.BadStatusLine,
                    BrokenPipeError,
                    ConnectionResetError,
                ):
                    _POOL.discard(conn)
                    if reused and attempt == 0:
                        continue
                    raise
                except Exception:
                    _POOL.discard(conn)
                    raise
            else:
                raise RuntimeError("Unexpected retry loop termination")

        raise RemoteHTTPError(310, "Too many redirects", current_url)

    return _ctx()
