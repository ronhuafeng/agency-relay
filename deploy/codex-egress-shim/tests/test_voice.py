from __future__ import annotations

import http.server
import os
import subprocess
import threading
import unittest
import urllib.error
import urllib.request

from egress_test_support import SHIM_DIR, protected_headers
from test_models import unused_port, wait_until_healthy
from test_streaming import read_request_body


class VoiceUpstream(http.server.BaseHTTPRequestHandler):
    requests: list[dict[str, str | None]] = []

    def do_POST(self) -> None:
        body = read_request_body(self)
        self.__class__.requests.append({
            "path": self.path,
            "body": body.decode(),
            "authorization": self.headers.get("Authorization"),
            "type": self.headers.get("Content-Type"),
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


class VoicePassthroughTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        VoiceUpstream.requests = []
        cls.upstream = http.server.ThreadingHTTPServer(("127.0.0.1", 0), VoiceUpstream)
        cls.upstream_thread = threading.Thread(target=cls.upstream.serve_forever, daemon=True)
        cls.upstream_thread.start()
        cls.secret = "voice-fixture-secret"
        cls.shim_port = unused_port()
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
            stderr=subprocess.DEVNULL,
        )
        wait_until_healthy(cls.shim_port)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.shim.terminate()
        cls.shim.wait(timeout=5)
        cls.upstream.shutdown()
        cls.upstream.server_close()
        cls.upstream_thread.join(timeout=5)

    def post(self, path: str, body: bytes | None, method: str = "POST") -> None:
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.shim_port}{path}",
            data=body,
            headers=protected_headers(self.secret, {
                "Authorization": "Bearer shared-token",
                "Content-Type": "application/json",
            }),
            method=method,
        )
        with urllib.request.urlopen(request, timeout=5) as response:
            self.assertEqual(response.status, 200)
            self.assertEqual(response.read(), b'{"ok":true}')

    def rejected(self, path: str, method: str = "POST") -> None:
        before = len(VoiceUpstream.requests)
        with self.assertRaises(urllib.error.HTTPError) as caught:
            self.post(path, b"{}" if method == "POST" else None, method)
        self.assertEqual(caught.exception.code, 404)
        caught.exception.close()
        self.assertEqual(len(VoiceUpstream.requests), before)

    def test_forwards_each_allowlisted_chatgpt_path_unchanged(self) -> None:
        room = "/backend-api/messaging/rooms/r-1"
        reaction = room + "/messages/m~2/reactions"
        for method, paths in [
            ("GET", ["/backend-api/codex/models?client_version=1", "/backend-api/settings/voices?voice_mode=wingman",
                     "/backend-api/wham/accounts/check", "/backend-api/celsius/ws/user", "/backend-api/tbo?cursor=a%2Fb",
                     "/backend-api/tbo/primary", "/backend-api/tbo/d~1", "/backend-api/tbo/d~1/automations", room,
                     room + "/messages?limit=20", "/backend-api/messaging/rooms/r_a/files/f-2",
                     "/backend-api/estuary/content?id=test", "/backend-api/estuary/decryption_proxy",
                     "/backend-api/estuary/public_content/enc/id_1"]),
            ("POST", ["/backend-api/codex/responses", "/backend-api/codex/realtime/calls?intent=quicksilver",
                      "/backend-api/codex/live", "/backend-api/transcribe", "/backend-api/files",
                      "/backend-api/files/file_42/uploaded", "/backend-api/codex/images/generations",
                      "/backend-api/codex/images/edits", "/backend-api/codex/alpha/search",
                      "/backend-api/messaging/dots/d~1/dm", room + "/messages", reaction, room + "/read", room + "/live",
                      room + "/responding_heartbeat", "/backend-api/messaging/rooms/r_a/files"]),
            ("PATCH", ["/backend-api/settings/account_user_setting?feature=voice_name&value=test"]),
            ("DELETE", [reaction]),
        ]:
            for path in paths:
                with self.subTest(method=method, path=path):
                    self.post(path, b"{}" if method == "POST" else None, method)
                    self.assertEqual(VoiceUpstream.requests[-1]["path"], path)
        self.assertEqual(VoiceUpstream.requests[-1]["authorization"], "Bearer shared-token")

    def test_personal_backend_methods_preserve_path_and_body(self) -> None:
        for method, path in [
            ("GET", "/backend-api/wham/usage"),
            ("GET", "/backend-api/wham/profiles/me"),
            ("GET", "/backend-api/wham/rate-limit-reset-credits"),
            ("GET", "/backend-api/ps/plugins/list?scope=GLOBAL&limit=2"),
            ("PUT", "/backend-api/ps/plugins/p.2/shares"),
            ("DELETE", "/backend-api/wham/remote/control/environments/e-1/clients/c_2"),
            ("POST", "/backend-api/codex/memories/trace_summarize"),
            ("POST", "/backend-api/ps/mcp"),
        ]:
            with self.subTest(method=method, path=path):
                body = b'{"a":1}' if method in ("POST", "PUT") else None
                self.post(path, body, method)
                self.assertEqual(VoiceUpstream.requests[-1]["path"], path)
                self.assertEqual(VoiceUpstream.requests[-1]["body"], (body or b"").decode())
        for path in ["/backend-api/ps/plugins/p%2Fq/shares", "/backend-api/ps/plugins/p/extra/shares",
                     "/backend-api/ps/plugins/.p/shares", "/backend-api/wham/usage"]:
            with self.subTest(path=path):
                self.rejected(path, "PUT")

    def test_rejects_paths_methods_and_queries_outside_the_allowlist(self) -> None:
        room = "/backend-api/messaging/rooms/r-1"
        for method, path in [
            ("POST", "/v1/audio/speech"), ("POST", "/backend-api/codex/audio/speech"),
            ("POST", "/backend-api/codex/responses/compact"), ("POST", "/backend-api/responses"),
            ("POST", "/backend-api/messaging/rooms/r%2Ff/files"), ("POST", "/backend-api/estuary/content"),
            ("GET", "/backend-api/estuary/public_content/enc/x/z"),
            ("DELETE", room), ("DELETE", room + "/messages"), ("DELETE", "/backend-api/tbo/d"),
            ("GET", "/backend-api/messaging/rooms/r~1"), ("GET", "/backend-api/files/f~1/uploaded"),
            ("DELETE", room + "/messages/m_2/reactions/more"),
            ("PATCH", "/backend-api/settings/account_user_setting?feature=voice_name&value=%20"),
            ("PATCH", "/backend-api/settings/account_user_setting?feature=memory&value=on"),
            ("PATCH", "/backend-api/settings/account_user_setting?feature=voice_name&value=a&extra=1"),
        ]:
            with self.subTest(method=method, path=path):
                self.rejected(path, method)

    def test_legacy_codex_relative_paths_reach_the_same_chatgpt_paths(self) -> None:
        # Workers released before full ChatGPT paths are still accepted during the transition.
        for method, legacy, path in [
            ("GET", "/models", "/backend-api/codex/models"),
            ("POST", "/realtime/calls?intent=quicksilver", "/backend-api/codex/realtime/calls?intent=quicksilver"),
            ("POST", "/live", "/backend-api/codex/live"),
            ("POST", "/transcribe", "/backend-api/transcribe"),
            ("POST", "/files/file_42/uploaded", "/backend-api/files/file_42/uploaded"),
            ("GET", "/settings/voices", "/backend-api/settings/voices"),
            ("PATCH", "/settings/account_user_setting?feature=voice_name&value=test",
             "/backend-api/settings/account_user_setting?feature=voice_name&value=test"),
            ("POST", "/messaging/rooms/r-1/live", "/backend-api/messaging/rooms/r-1/live"),
            ("GET", "/estuary/content", "/backend-api/estuary/content"),
        ]:
            with self.subTest(method=method, path=legacy):
                self.post(legacy, b"{}" if method == "POST" else None, method)
                self.assertEqual(VoiceUpstream.requests[-1]["path"], path)
        for method, legacy in [("POST", "/v1/audio/speech"), ("DELETE", "/messaging/rooms/r-1"),
                               ("PATCH", "/settings/account_user_setting?feature=memory&value=on")]:
            with self.subTest(method=method, path=legacy):
                self.rejected(legacy, method)
