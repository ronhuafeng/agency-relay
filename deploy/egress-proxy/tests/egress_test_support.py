from __future__ import annotations

import http.server
import json
import os
import pathlib
import socket
import subprocess
import tempfile
import time
import urllib.request
from typing import IO


PROXY_DIR = pathlib.Path(__file__).parents[1]
# Independent oracle: the Worker-to-proxy control header names and the proxy's error codes and
# outcome fields, written as literals rather than read from the proxy's own files.
MANIFEST_HEADER = "x-egress-manifest"
SECRET_HEADER = "x-egress-secret"
ORIGIN_HEADER = "x-egress-origin"
TRACE_HEADER = "x-egress-trace-id"
# The Worker sends exactly one v4 UUID trace with every request.
TRACE_ID = "00000000-0000-4000-8000-000000000000"
OUTCOME_FIELDS = {
    "event", "schema_version", "transport_trace_id", "method", "origin", "status", "transport_outcome",
    "transport_stage", "duration_ms", "first_request_upload_byte_ms", "request_upload_complete_ms",
    "request_upload_bytes", "request_upload_chunks", "request_upload_complete", "upstream_headers_ms",
    "first_upstream_byte_ms", "first_downstream_submit_ms", "upstream_read_bytes", "upstream_read_chunks",
    "downstream_submit_bytes", "downstream_submit_chunks",
}


def manifest_value(names: list[str]) -> str:
    normalized = sorted({name.lower() for name in names})
    return json.dumps(normalized, separators=(",", ":"))


def loopback_origin(port: int) -> str:
    """A test upstream; the proxy admits it only with EGRESS_PROXY_ALLOW_LOOPBACK_UPSTREAM=1."""
    return f"http://127.0.0.1:{port}"


def target_headers(upstream_port: int, trace_id: str = TRACE_ID) -> dict[str, str]:
    """The upstream origin and transport trace the Worker names on every request."""
    return {ORIGIN_HEADER: loopback_origin(upstream_port), TRACE_HEADER: trace_id}


def target_lines(upstream_port: int, trace_id: str = TRACE_ID) -> str:
    """The same control headers as raw request lines."""
    return "".join(f"{name}: {value}\r\n" for name, value in target_headers(upstream_port, trace_id).items())


def protected_headers(
    secret: str,
    intended: dict[str, str],
    transport_added: dict[str, str] | None = None,
    *,
    upstream_port: int,
    trace_id: str = TRACE_ID,
) -> dict[str, str]:
    return {
        **intended,
        **(transport_added or {}),
        **target_headers(upstream_port, trace_id),
        SECRET_HEADER: secret,
        MANIFEST_HEADER: manifest_value(list(intended)),
    }


def unused_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def wait_until_healthy(port: int) -> None:
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        try:
            with urllib.request.urlopen(f"http://127.0.0.1:{port}/healthz", timeout=0.2) as response:
                if response.status == 200:
                    return
        except Exception:
            time.sleep(0.02)
    raise AssertionError("egress proxy did not become healthy")


def open_log(prefix: str) -> tuple[pathlib.Path, IO[str]]:
    """A temporary file for the proxy's stderr, and a writer the test flushes before reading it."""
    handle, name = tempfile.mkstemp(prefix=prefix, suffix=".log")
    os.close(handle)
    path = pathlib.Path(name)
    return path, path.open("w")


def start_proxy(
    secret: str,
    *,
    stderr: int | IO[str] = subprocess.DEVNULL,
    allow_loopback_upstream: bool = True,
    drain_timeout_ms: int | None = None,
) -> tuple[subprocess.Popen[str], int]:
    """Run the real egress node on a free loopback port and wait until it reports healthy."""
    port = unused_port()
    environment = {
        **os.environ,
        "BIND_HOST": "127.0.0.1",
        "PORT": str(port),
        "EGRESS_PROXY_SECRET": secret,
    }
    environment.pop("EGRESS_PROXY_ALLOW_LOOPBACK_UPSTREAM", None)
    if allow_loopback_upstream:
        environment["EGRESS_PROXY_ALLOW_LOOPBACK_UPSTREAM"] = "1"
    if drain_timeout_ms is not None:
        environment["EGRESS_PROXY_DRAIN_TIMEOUT_MS"] = str(drain_timeout_ms)
    proxy = subprocess.Popen(
        ["node", str(PROXY_DIR / "server.mjs")],
        env=environment,
        stdout=subprocess.DEVNULL,
        stderr=stderr,
        text=True,
    )
    try:
        wait_until_healthy(port)
    except BaseException:
        proxy.kill()
        proxy.wait(timeout=5)
        raise
    return proxy, port


def stop_proxy(proxy: subprocess.Popen[str]) -> None:
    proxy.terminate()
    proxy.wait(timeout=5)


def read_request_body(handler: http.server.BaseHTTPRequestHandler) -> bytes:
    if handler.headers.get("Transfer-Encoding", "").lower() == "chunked":
        received = bytearray()
        while True:
            size_line = handler.rfile.readline()
            if not size_line:
                break
            chunk_size = int(size_line.strip().split(b";", 1)[0], 16)
            if chunk_size == 0:
                handler.rfile.readline()
                break
            received.extend(handler.rfile.read(chunk_size))
            handler.rfile.read(2)
        return bytes(received)
    body_size = int(handler.headers.get("Content-Length", "0"))
    return handler.rfile.read(body_size)
