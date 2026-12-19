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

    def test_forwards_realtime_live_and_rewrites_transcribe(self) -> None:
        before = len(VoiceUpstream.requests)
        self.post("/realtime/calls?intent=quicksilver", b'{"sdp":"v=0"}')
        self.post("/live", b'{"sdp":"v=0"}')
        self.post("/transcribe", b"audio")
        self.assertEqual(
            [item["path"] for item in VoiceUpstream.requests[before:]],
            [
                "/backend-api/codex/realtime/calls?intent=quicksilver",
                "/backend-api/codex/live",
                "/backend-api/transcribe",
            ],
        )
        self.assertEqual(VoiceUpstream.requests[before]["authorization"], "Bearer shared-token")
        self.assertEqual(VoiceUpstream.requests[before + 2]["body"], "audio")

    def test_native_image_and_voice_targets(self) -> None:
        before = len(VoiceUpstream.requests)
        self.post("/images/generations", b"{}")
        self.post("/images/edits", b"{}")
        self.post("/settings/voices?voice_mode=wingman", None, "GET")
        self.post("/settings/account_user_setting?feature=voice_name&value=test", None, "PATCH")
        self.assertEqual([item["path"] for item in VoiceUpstream.requests[before:]], [
            "/backend-api/codex/images/generations", "/backend-api/codex/images/edits",
            "/backend-api/settings/voices?voice_mode=wingman",
            "/backend-api/settings/account_user_setting?feature=voice_name&value=test",
        ])

    def test_personal_backend_methods_preserve_path_and_body(self) -> None:
        for method, path in [
            ("GET", "/wham/usage"),
            ("GET", "/wham/profiles/me"),
            ("GET", "/wham/rate-limit-reset-credits"),
            ("GET", "/ps/plugins/list?scope=GLOBAL&limit=2"),
            ("PUT", "/ps/plugins/p.2/shares"),
            ("DELETE", "/wham/remote/control/environments/e-1/clients/c_2"),
            ("POST", "/codex/memories/trace_summarize"),
            ("POST", "/ps/mcp"),
        ]:
            body = b'{"a":1}' if method in ("POST", "PUT") else None
            self.post(path, body, method)
            self.assertEqual(VoiceUpstream.requests[-1]["path"], "/backend-api" + path)
            self.assertEqual(VoiceUpstream.requests[-1]["body"], (body or b"").decode())
        for path in ["/ps/plugins/p%2Fq/shares", "/ps/plugins/p/extra/shares", "/wham/usage"]:
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.post(path, b"{}", "PUT")
            self.assertEqual(caught.exception.code, 404)
            caught.exception.close()

    def test_dot_methods_and_backend_root(self) -> None:
        room = "/messaging/rooms/r-1"
        reaction = room + "/messages/m~2/reactions"
        for method, paths in [
            ("GET", ["/wham/accounts/check", "/celsius/ws/user", "/tbo?cursor=a%2Fb", "/tbo/primary",
                     "/tbo/d~1", "/tbo/d~1/automations", room, room + "/messages?limit=20"]),
            ("POST", ["/messaging/dots/d~1/dm", room + "/messages", reaction,
                      room + "/read", room + "/live", room + "/responding_heartbeat"]),
            ("DELETE", [reaction]),
        ]:
            for path in paths:
                self.post(path, b"{}" if method == "POST" else None, method)
                self.assertEqual(VoiceUpstream.requests[-1]["path"], "/backend-api" + path)
        for path in [room, room + "/messages", "/tbo/d~1", "/messaging/dots/d~1/dm", reaction + "/more"]:
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.post(path, None, "DELETE")
            self.assertEqual(caught.exception.code, 404)
            caught.exception.close()

    def test_search_room_and_content_paths(self) -> None:
        before = len(VoiceUpstream.requests)
        self.post("/alpha/search", b"{}")
        self.post("/messaging/rooms/r_a/files", b"upload")
        for path in ["/messaging/rooms/r_a/files/f-2", "/estuary/content?id=test",
                     "/estuary/decryption_proxy", "/estuary/public_content/enc/id_1"]:
            self.post(path, None, "GET")
        self.assertEqual([item["path"] for item in VoiceUpstream.requests[before:]], [
            "/backend-api/codex/alpha/search", "/backend-api/messaging/rooms/r_a/files",
            "/backend-api/messaging/rooms/r_a/files/f-2", "/backend-api/estuary/content?id=test",
            "/backend-api/estuary/decryption_proxy", "/backend-api/estuary/public_content/enc/id_1",
        ])
        for path in ["/messaging/rooms/r%2Ff/files", "/estuary/content", "/estuary/public_content/enc/x/z"]:
            with self.assertRaises(urllib.error.HTTPError) as caught:
                self.post(path, b"{}")
            self.assertEqual(caught.exception.code, 404)
            caught.exception.close()

    def test_file_control_routes_use_the_backend_root(self) -> None:
        before = len(VoiceUpstream.requests)
        self.post("/files", b"{}")
        self.post("/files/file_42/uploaded", b"{}")
        self.assertEqual([item["path"] for item in VoiceUpstream.requests[before:]],
                         ["/backend-api/files", "/backend-api/files/file_42/uploaded"])

    def test_still_rejects_unknown_post_paths(self) -> None:
        before = len(VoiceUpstream.requests)
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.shim_port}/v1/audio/speech",
            data=b"{}",
            headers=protected_headers(self.secret, {
                "Authorization": "Bearer shared-token",
                "Content-Type": "application/json",
            }),
            method="POST",
        )
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(request, timeout=5)
        self.assertEqual(caught.exception.code, 404)
        caught.exception.close()
        self.assertEqual(len(VoiceUpstream.requests), before)
