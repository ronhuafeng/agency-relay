from __future__ import annotations

import json
import pathlib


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
