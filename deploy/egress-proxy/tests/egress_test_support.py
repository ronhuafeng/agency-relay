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
PROTOCOL = json.loads((PROXY_DIR / "egress-protocol.json").read_text())
MANIFEST_HEADER = PROTOCOL["manifestHeader"]
SECRET_HEADER = PROTOCOL["secretHeader"]
ORIGIN_HEADER = PROTOCOL["originHeader"]
TRACE_HEADER = PROTOCOL["transportTrace"]["header"]


def manifest_value(names: list[str]) -> str:
    normalized = sorted({name.lower() for name in names})
    return json.dumps(normalized, separators=(",", ":"))


def loopback_origin(port: int) -> str:
    """A test upstream; the proxy admits it only with EGRESS_PROXY_ALLOW_LOOPBACK_UPSTREAM=1."""
    return f"http://127.0.0.1:{port}"


def target_headers(upstream_port: int) -> dict[str, str]:
    return {ORIGIN_HEADER: loopback_origin(upstream_port)}


def target_lines(upstream_port: int) -> str:
    """The same control headers as raw request lines."""
    return "".join(f"{name}: {value}\r\n" for name, value in target_headers(upstream_port).items())


def protected_headers(
    secret: str,
    intended: dict[str, str],
    transport_added: dict[str, str] | None = None,
    *,
    upstream_port: int,
) -> dict[str, str]:
    return {
        **intended,
        **(transport_added or {}),
        **target_headers(upstream_port),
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
