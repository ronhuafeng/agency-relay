from __future__ import annotations

import http.client
import http.server
import json
import os
import pathlib
import subprocess
import tempfile
import threading
import time
import unittest

from egress_test_support import (
    FIXTURE_ROUTE, MANIFEST_HEADER, ORIGIN_HEADER, PROTOCOL, ROUTE_HEADER, SECRET_HEADER, SHIM_DIR, loopback_origin,
)
from test_models import unused_port, wait_until_healthy
from test_streaming import read_request_body

SECRET = "forward-target-secret"


class RecordingUpstream(http.server.BaseHTTPRequestHandler):
    requests: list[dict[str, object]] = []

    def do_POST(self) -> None:
        body = read_request_body(self)
        self.__class__.requests.append({
            "method": self.command,
            "path": self.path,
            "body": body.decode(),
            "headers": {name.lower() for name in self.headers.keys()},
        })
        payload = b'{"ok":true}'
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    do_GET = do_POST
    do_PATCH = do_POST
    do_PUT = do_POST
    do_DELETE = do_POST

    def log_message(self, _format: str, *_args: object) -> None:
        return


def start_upstream() -> tuple[http.server.ThreadingHTTPServer, threading.Thread]:
    upstream = http.server.ThreadingHTTPServer(("127.0.0.1", 0), RecordingUpstream)
    thread = threading.Thread(target=upstream.serve_forever, daemon=True)
    thread.start()
    return upstream, thread


def send(
    shim_port: int,
    method: str,
    target: str,
    headers: list[tuple[str, str]],
    body: bytes | None = None,
) -> tuple[int, bytes]:
    """One request with the request target and header lines exactly as given."""
    connection = http.client.HTTPConnection("127.0.0.1", shim_port, timeout=5)
    try:
        connection.putrequest(method, target, skip_accept_encoding=True)
        for name, value in headers:
            connection.putheader(name, value)
        if body is not None:
            connection.putheader("Content-Length", str(len(body)))
        connection.endheaders(body)
        response = connection.getresponse()
        return response.status, response.read()
    finally:
        connection.close()


def control(origin: str | None, route: str | None = FIXTURE_ROUTE, secret: str | None = SECRET) -> list[tuple[str, str]]:
    headers = [("Authorization", "Bearer shared-token"), (MANIFEST_HEADER, json.dumps(["authorization"]))]
    if secret is not None:
        headers.append((SECRET_HEADER, secret))
    if origin is not None:
        headers.append((ORIGIN_HEADER, origin))
    if route is not None:
        headers.append((ROUTE_HEADER, route))
    return headers


def error_code(body: bytes) -> str:
    return json.loads(body)["error"]["code"]


class ForwardTargetTest(unittest.TestCase):
    """The proxy forwards what the Worker names; it holds no route table of its own."""

    @classmethod
    def setUpClass(cls) -> None:
        RecordingUpstream.requests = []
        cls.upstream, cls.upstream_thread = start_upstream()
        cls.origin = loopback_origin(cls.upstream.server_port)
        cls.shim_port = unused_port()
        handle, name = tempfile.mkstemp(prefix="egress-target-", suffix=".log")
        os.close(handle)
        cls.log_path = pathlib.Path(name)
        cls.log_writer = cls.log_path.open("w")
        cls.shim = subprocess.Popen(
            ["node", str(SHIM_DIR / "server.mjs")],
            env={
                **os.environ,
                "BIND_HOST": "127.0.0.1",
                "PORT": str(cls.shim_port),
                "CODEX_EGRESS_SECRET": SECRET,
                "CODEX_ALLOW_INSECURE_LOCAL_UPSTREAM": "1",
            },
            stdout=subprocess.DEVNULL,
            stderr=cls.log_writer,
        )
        wait_until_healthy(cls.shim_port)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.shim.terminate()
        cls.shim.wait(timeout=5)
        cls.log_writer.close()
        cls.log_path.unlink(missing_ok=True)
        cls.upstream.shutdown()
        cls.upstream.server_close()
        cls.upstream_thread.join(timeout=5)

    def events(self, kind: str) -> list[dict[str, object]]:
        self.log_writer.flush()
        events = []
        for line in self.log_path.read_text().splitlines():
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue
            if event.get("event") == kind:
                events.append(event)
        return events

    def assert_never_forwarded(self, method: str, target: str, headers: list[tuple[str, str]]) -> tuple[int, bytes]:
        before = len(RecordingUpstream.requests)
        status, body = send(self.shim_port, method, target, headers)
        self.assertEqual(len(RecordingUpstream.requests), before)
        return status, body

    def test_forwards_any_method_path_and_query_to_the_named_origin(self) -> None:
        cases = [
            ("GET", "/backend-api/tbo/d~1?cursor=a%2Fb", None),
            ("PUT", "/backend-api/ps/plugins/p.2/shares", b'{"a":1}'),
            ("PATCH", "/backend-api/settings/account_user_setting?feature=voice_name&value=test", None),
            ("DELETE", "/v1/files/file-1", None),
            ("POST", "/brand/new/item-7.v2/actions", b'{"b":2}'),
        ]
        for method, target, body in cases:
            with self.subTest(method=method, target=target):
                status, _ = send(self.shim_port, method, target, control(self.origin), body)
                self.assertEqual(status, 200)
                forwarded = RecordingUpstream.requests[-1]
                self.assertEqual(
                    (forwarded["method"], forwarded["path"], forwarded["body"]),
                    (method, target, (body or b"").decode()),
                )
                for name in (SECRET_HEADER, MANIFEST_HEADER, ORIGIN_HEADER, ROUTE_HEADER):
                    self.assertNotIn(name, forwarded["headers"])

    def test_logs_the_route_label_and_never_the_path(self) -> None:
        label = "/backend-api/brand/{item_id}/actions"
        status, _ = send(
            self.shim_port, "POST", "/backend-api/brand/item-secret-7/actions?cursor=private-cursor",
            control(self.origin, label), b"{}",
        )
        self.assertEqual(status, 200)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            if any(event.get("path") == label for event in self.events("egress_transport_outcome")):
                break
            time.sleep(0.05)
        for kind in ("egress_request_accepted", "egress_transport_outcome"):
            self.assertIn(label, [event.get("path") for event in self.events(kind)])
        self.log_writer.flush()
        logged = self.log_path.read_text()
        self.assertNotIn("item-secret-7", logged)
        self.assertNotIn("private-cursor", logged)

    def test_rejects_an_origin_header_that_is_not_one_plain_origin(self) -> None:
        port = self.upstream.server_port
        origins: list[list[tuple[str, str]]] = [
            control(None),
            control("chatgpt.com"),
            control("null"),
            # Plain HTTP is for the loopback test upstream only.
            control("http://upstream.invalid"),
            control(f"http://localhost:{port}"),
            control("ftp://127.0.0.1"),
            # More than an origin: a path, credentials or a query.
            control(f"http://127.0.0.1:{port}/"),
            control(f"http://127.0.0.1:{port}/backend-api"),
            control(f"http://user@127.0.0.1:{port}"),
            control(f"http://127.0.0.1:{port}?x=1"),
            # Two values: neither is trusted.
            [*control(self.origin), (ORIGIN_HEADER, self.origin)],
        ]
        for headers in origins:
            with self.subTest(headers=[value for name, value in headers if name == ORIGIN_HEADER]):
                status, body = self.assert_never_forwarded("GET", "/backend-api/tbo", headers)
                self.assertEqual(status, 403)
                self.assertEqual(error_code(body), PROTOCOL["errors"]["invalidOrigin"])

    def test_rejects_request_targets_that_name_another_authority(self) -> None:
        other = unused_port()
        for target in (f"//127.0.0.1:{other}/x", f"http://127.0.0.1:{other}/x", f"/\\127.0.0.1:{other}/x"):
            with self.subTest(target=target):
                status, _ = self.assert_never_forwarded("GET", target, control(self.origin))
                self.assertIn(status, (400, 403))

    def test_forwards_without_a_usable_route_label_and_logs_none_of_it(self) -> None:
        labels: list[list[tuple[str, str]]] = [
            control(self.origin, None),
            control(self.origin, "label-no-slash/x"),
            control(self.origin, "/label-query?cursor=1"),
            control(self.origin, "/label-fragment#f"),
            control(self.origin, "/label space"),
            control(self.origin, "/label-" + "a" * 301),
            [*control(self.origin, "/label-first"), (ROUTE_HEADER, "/label-second")],
        ]
        unlabeled_before = [event.get("path") for event in self.events("egress_transport_outcome")].count("-")
        for headers in labels:
            with self.subTest(headers=[value[:40] for name, value in headers if name == ROUTE_HEADER]):
                # The label only annotates diagnostics; it never decides whether a request is forwarded.
                status, _ = send(self.shim_port, "GET", "/backend-api/tbo", headers)
                self.assertEqual(status, 200)
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            unlabeled = [event.get("path") for event in self.events("egress_transport_outcome")].count("-")
            if unlabeled - unlabeled_before >= len(labels):
                break
            time.sleep(0.05)
        self.assertEqual(unlabeled - unlabeled_before, len(labels))
        self.log_writer.flush()
        self.assertNotIn("label-", self.log_path.read_text())

    def test_authenticates_before_reading_the_target(self) -> None:
        for secret in (None, "wrong-secret"):
            for origin in (self.origin, "https://attacker.example"):
                with self.subTest(secret=secret, origin=origin):
                    status, body = self.assert_never_forwarded(
                        "GET", "/backend-api/tbo", control(origin, secret=secret)
                    )
                    self.assertEqual(status, 401)
                    self.assertEqual(error_code(body), PROTOCOL["errors"]["invalidSecret"])

    def test_health_is_the_proxys_own_only_without_a_target(self) -> None:
        before = len(RecordingUpstream.requests)
        self.assertEqual(send(self.shim_port, "GET", "/healthz", []), (200, b"ok\n"))
        self.assertEqual(len(RecordingUpstream.requests), before)
        # An upstream path of the same name is still an ordinary forward.
        status, _ = send(self.shim_port, "GET", "/healthz", control(self.origin))
        self.assertEqual(status, 200)
        self.assertEqual(RecordingUpstream.requests[-1]["path"], "/healthz")


class ProductionOriginTest(unittest.TestCase):
    def test_refuses_plain_http_unless_the_loopback_test_switch_is_set(self) -> None:
        RecordingUpstream.requests = []
        upstream, upstream_thread = start_upstream()
        shim_port = unused_port()
        environment = {
            **os.environ,
            "BIND_HOST": "127.0.0.1",
            "PORT": str(shim_port),
            "CODEX_EGRESS_SECRET": SECRET,
        }
        environment.pop("CODEX_ALLOW_INSECURE_LOCAL_UPSTREAM", None)
        shim = subprocess.Popen(
            ["node", str(SHIM_DIR / "server.mjs")],
            env=environment,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        try:
            # The proxy needs no upstream configuration to start.
            wait_until_healthy(shim_port)
            status, body = send(
                shim_port, "GET", "/backend-api/tbo", control(loopback_origin(upstream.server_port))
            )
            self.assertEqual(status, 403)
            self.assertEqual(error_code(body), PROTOCOL["errors"]["invalidOrigin"])
            self.assertEqual(RecordingUpstream.requests, [])
            # Production upstreams are https; nothing is sent over plain HTTP.
            status, body = send(shim_port, "GET", "/backend-api/tbo", control("http://upstream.invalid"))
            self.assertEqual(status, 403)
            self.assertEqual(error_code(body), PROTOCOL["errors"]["invalidOrigin"])
        finally:
            shim.terminate()
            shim.wait(timeout=5)
            upstream.shutdown()
            upstream.server_close()
            upstream_thread.join(timeout=5)


if __name__ == "__main__":
    unittest.main()
