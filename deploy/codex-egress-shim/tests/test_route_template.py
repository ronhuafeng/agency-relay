from __future__ import annotations

import http.server
import json
import os
import pathlib
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request

from egress_test_support import PROTOCOL, SHIM_DIR, protected_headers
from test_models import unused_port, wait_until_healthy
from test_streaming import read_request_body

ROUTE_HEADER = PROTOCOL["routeTemplateHeader"]


class TemplateUpstream(http.server.BaseHTTPRequestHandler):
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


class RouteTemplateAdmissionTest(unittest.TestCase):
    """Paths the Worker names with a route template need no shim-side route table."""

    @classmethod
    def setUpClass(cls) -> None:
        TemplateUpstream.requests = []
        cls.upstream = http.server.ThreadingHTTPServer(("127.0.0.1", 0), TemplateUpstream)
        cls.upstream_thread = threading.Thread(target=cls.upstream.serve_forever, daemon=True)
        cls.upstream_thread.start()
        cls.secret = "template-fixture-secret"
        cls.shim_port = unused_port()
        handle, name = tempfile.mkstemp(prefix="egress-template-", suffix=".log")
        os.close(handle)
        cls.log_path = pathlib.Path(name)
        cls.log_writer = cls.log_path.open("w")
        cls.shim = subprocess.Popen(
            ["node", str(SHIM_DIR / "server.mjs")],
            env={
                **os.environ,
                "BIND_HOST": "127.0.0.1",
                "PORT": str(cls.shim_port),
                "CODEX_EGRESS_SECRET": cls.secret,
                "CODEX_ALLOW_INSECURE_LOCAL_UPSTREAM": "1",
                "CODEX_UPSTREAM_BASE_URL": f"http://127.0.0.1:{cls.upstream.server_port}/backend-api/codex",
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

    def send(self, method: str, path: str, template: str | None, body: bytes | None = None) -> int:
        transport = {ROUTE_HEADER: template} if template is not None else None
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.shim_port}{path}",
            data=body,
            headers=protected_headers(self.secret, {"Authorization": "Bearer shared-token"}, transport),
            method=method,
        )
        try:
            with urllib.request.urlopen(request, timeout=5) as response:
                response.read()
                return response.status
        except urllib.error.HTTPError as error:
            error.close()
            return error.code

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

    def test_forwards_an_unlisted_path_and_logs_only_its_template(self) -> None:
        path = "/backend-api/brand/new/item-7.v2/actions?cursor=a%2Fb"
        template = "/backend-api/brand/new/{item_id}/actions"
        self.assertEqual(self.send("PUT", path, template, b'{"a":1}'), 200)
        forwarded = TemplateUpstream.requests[-1]
        self.assertEqual((forwarded["method"], forwarded["path"], forwarded["body"]), ("PUT", path, '{"a":1}'))
        self.assertNotIn(ROUTE_HEADER, forwarded["headers"])
        deadline = time.monotonic() + 5
        while not self.events("egress_transport_outcome") and time.monotonic() < deadline:
            time.sleep(0.05)
        logged = [event.get("path") for kind in ("egress_request_accepted", "egress_transport_outcome") for event in self.events(kind)]
        self.assertIn(template, logged)
        self.assertFalse(any("item-7" in str(value) for value in logged))

    def test_rejects_templates_the_path_does_not_match_or_that_leave_backend_api(self) -> None:
        cases = [
            ("GET", "/backend-api/a/b", "/backend-api/a/c"),
            ("GET", "/backend-api/a/b/c", "/backend-api/a/{id}"),
            ("GET", "/backend-api/a/x%2Fy", "/backend-api/a/{id}"),
            ("GET", "/backend-api/a/..", "/backend-api/a/{id}"),
            ("GET", "/backend-api/a/b", "/backend-api/a/../b"),
            ("GET", "/backend-api/a/b", "/backend-api/a/b/"),
            ("GET", "/v1/a", "/v1/a"),
            ("GET", "/backend-api/a", "/backend-api/a?x=1"),
            ("OPTIONS", "/backend-api/a", "/backend-api/a"),
        ]
        for method, path, template in cases:
            with self.subTest(method=method, path=path, template=template):
                before = len(TemplateUpstream.requests)
                self.assertEqual(self.send(method, path, template), 404)
                self.assertEqual(len(TemplateUpstream.requests), before)

    def test_requests_without_a_template_still_use_the_transition_table(self) -> None:
        self.assertEqual(self.send("GET", "/backend-api/tbo/d~1", None), 200)
        self.assertEqual(TemplateUpstream.requests[-1]["path"], "/backend-api/tbo/d~1")
        self.assertEqual(self.send("GET", "/backend-api/brand/new", None), 404)


if __name__ == "__main__":
    unittest.main()
