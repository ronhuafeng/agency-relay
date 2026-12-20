from __future__ import annotations

import json
import pathlib


SHIM_DIR = pathlib.Path(__file__).parents[1]
PROTOCOL = json.loads((SHIM_DIR / "egress-protocol.json").read_text())
MANIFEST_HEADER = PROTOCOL["manifestHeader"]
SECRET_HEADER = PROTOCOL["secretHeader"]
ORIGIN_HEADER = PROTOCOL["originHeader"]
ROUTE_HEADER = PROTOCOL["routeHeader"]
TRACE_HEADER = PROTOCOL["transportTrace"]["header"]
FIXTURE_ROUTE = "/fixture/{id}"


def manifest_value(names: list[str]) -> str:
    normalized = sorted({name.lower() for name in names})
    return json.dumps(normalized, separators=(",", ":"))


def loopback_origin(port: int) -> str:
    """A test upstream; the shim admits it only with CODEX_ALLOW_INSECURE_LOCAL_UPSTREAM=1."""
    return f"http://127.0.0.1:{port}"


def target_headers(upstream_port: int, route: str = FIXTURE_ROUTE) -> dict[str, str]:
    return {ORIGIN_HEADER: loopback_origin(upstream_port), ROUTE_HEADER: route}


def target_lines(upstream_port: int, route: str = FIXTURE_ROUTE) -> str:
    """The same control headers as raw request lines."""
    return "".join(f"{name}: {value}\r\n" for name, value in target_headers(upstream_port, route).items())


def protected_headers(
    secret: str,
    intended: dict[str, str],
    transport_added: dict[str, str] | None = None,
    *,
    upstream_port: int,
    route: str = FIXTURE_ROUTE,
) -> dict[str, str]:
    return {
        **intended,
        **(transport_added or {}),
        **target_headers(upstream_port, route),
        SECRET_HEADER: secret,
        MANIFEST_HEADER: manifest_value(list(intended)),
    }
