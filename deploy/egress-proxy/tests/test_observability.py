from __future__ import annotations

import http.server
import json
import pathlib
import threading
import time
import unittest
import urllib.request

from egress_test_support import (
    OUTCOME_FIELDS, TRACE_HEADER, loopback_origin, open_log, protected_headers, read_request_body, start_proxy,
    stop_proxy,
)


EVENTS = [
    b'event: response.created\ndata: {"type":"response.created"}\n\n',
    b'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"ok"}\n\n',
    b'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_test"}}\n\n',
]


class DelayedUpstream(http.server.BaseHTTPRequestHandler):
    def do_POST(self) -> None:
        self.server.received_trace_ids.append(self.headers.get(TRACE_HEADER))  # type: ignore[attr-defined]
        read_request_body(self)
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("X-Backend-Meta", "fixture-backend-meta")
        self.send_header("Connection", "X-Upstream-Hop")
        self.send_header("X-Upstream-Hop", "fixture-hop-value")
        self.send_header(TRACE_HEADER, "forged-backend-transport-trace")
        self.end_headers()
        for event in EVENTS:
            self.wfile.write(event)
            self.wfile.flush()
            time.sleep(0.05)

    def log_message(self, _format: str, *_args: object) -> None:
        return



class EgressObservabilityTest(unittest.TestCase):
    def test_records_correlated_transport_trace_without_exposing_body_or_secret(self) -> None:
        upstream = http.server.ThreadingHTTPServer(("127.0.0.1", 0), DelayedUpstream)
        upstream.received_trace_ids = []  # type: ignore[attr-defined]
        upstream_thread = threading.Thread(target=upstream.serve_forever, daemon=True)
        upstream_thread.start()
        secret = "fixture-egress-secret"
        trace_id = "11111111-1111-4111-8111-111111111111"
        stderr_path, stderr_writer = open_log("egress-observability-")
        proxy, proxy_port = start_proxy(secret, stderr=stderr_writer)
        stderr = ""

        try:
            request = urllib.request.Request(
                f"http://127.0.0.1:{proxy_port}/backend-api/codex/responses",
                data=b'{"model":"fixture","input":"fixture-prompt"}',
                headers=protected_headers(secret, {
                    "Content-Type": "application/json",
                    "Authorization": "Bearer fixture-bearer-token",
                }, {
                    "Cookie": "fixture-cookie",
                    "Forwarded": "for=fixture-forwarded-identity",
                }, upstream_port=upstream.server_port, trace_id=trace_id),
                method="POST",
            )
            started_at = time.monotonic()
            with urllib.request.urlopen(request, timeout=5) as response:
                self.assertIsNone(response.headers.get(TRACE_HEADER))
                self.assertEqual(response.headers.get("X-Backend-Meta"), "fixture-backend-meta")
                self.assertIsNone(response.headers.get("X-Upstream-Hop"))
                self.assertNotIn("x-upstream-hop", (response.headers.get("Connection") or "").lower())
                body = response.read()
            elapsed = time.monotonic() - started_at

            self.assertEqual(body, b"".join(EVENTS))
            # This fixture measures full-response timing; test_streaming.py owns the early-event gate.
            self.assertGreaterEqual(elapsed, 0.10)
            self._wait_for_outcome_count(stderr_path, stderr_writer, 1)
        finally:
            stop_proxy(proxy)
            stderr_writer.close()
            stderr = stderr_path.read_text()
            stderr_path.unlink(missing_ok=True)
            upstream.shutdown()
            upstream.server_close()
            upstream_thread.join(timeout=5)

        self.assertNotIn(secret, stderr)
        self.assertNotIn("response.output_text.delta", stderr)
        self.assertNotIn("fixture-prompt", stderr)
        self.assertNotIn("fixture-bearer-token", stderr)
        self.assertNotIn("fixture-cookie", stderr)
        self.assertNotIn("fixture-forwarded-identity", stderr)
        self.assertNotIn("fixture-backend-meta", stderr)
        self.assertNotIn("fixture-hop-value", stderr)
        self.assertNotIn("forged-backend-transport-trace", stderr)
        self.assertEqual(upstream.received_trace_ids, [None])  # type: ignore[attr-defined]

        json_events = [json.loads(line) for line in stderr.splitlines() if line.startswith("{")]
        accepted = next(event for event in json_events if event.get("event") == "egress_request_accepted")
        outcome = next(event for event in json_events if event.get("event") == "egress_transport_outcome")
        self.assertEqual(accepted, {
            "event": "egress_request_accepted",
            "schema_version": 2,
            "transport_trace_id": trace_id,
            "method": "POST",
            "origin": loopback_origin(upstream.server_port),
        })
        self.assertEqual(set(outcome), OUTCOME_FIELDS)
        self.assertEqual(outcome["schema_version"], 2)
        self.assertEqual(outcome["transport_trace_id"], trace_id)
        self.assertEqual(outcome["method"], "POST")
        self.assertEqual(outcome["origin"], loopback_origin(upstream.server_port))
        self.assertEqual(outcome["status"], 200)
        self.assertEqual(outcome["transport_outcome"], "completed")
        self.assertEqual(outcome["transport_stage"], "response_write")
        self.assertGreaterEqual(outcome["duration_ms"], 0)
        self.assertGreaterEqual(outcome["first_request_upload_byte_ms"], 0)
        self.assertGreaterEqual(outcome["request_upload_complete_ms"], outcome["first_request_upload_byte_ms"])
        self.assertEqual(
            outcome["request_upload_bytes"],
            len(b'{"model":"fixture","input":"fixture-prompt"}'),
        )
        self.assertGreater(outcome["request_upload_chunks"], 0)
        self.assertTrue(outcome["request_upload_complete"])
        self.assertGreaterEqual(outcome["upstream_headers_ms"], 0)
        self.assertGreaterEqual(outcome["first_upstream_byte_ms"], outcome["upstream_headers_ms"])
        self.assertGreaterEqual(outcome["first_downstream_submit_ms"], outcome["first_upstream_byte_ms"])
        self.assertEqual(outcome["upstream_read_bytes"], len(b"".join(EVENTS)))
        self.assertGreater(outcome["upstream_read_chunks"], 0)
        self.assertEqual(outcome["downstream_submit_bytes"], len(b"".join(EVENTS)))
        self.assertEqual(outcome["downstream_submit_chunks"], outcome["upstream_read_chunks"])
        transport_events = [
            event["event"] for event in json_events
            if event.get("event") in ("egress_request_accepted", "egress_transport_outcome")
        ]
        self.assertEqual(transport_events, ["egress_request_accepted", "egress_transport_outcome"])

    def _wait_for_outcome_count(
        self,
        stderr_path: pathlib.Path,
        stderr_writer: object,
        expected: int,
    ) -> None:
        deadline = time.monotonic() + 5
        count = 0
        while time.monotonic() < deadline:
            stderr_writer.flush()  # type: ignore[attr-defined]
            count = sum(
                1
                for line in stderr_path.read_text().splitlines()
                if line.startswith("{")
                and json.loads(line).get("event") == "egress_transport_outcome"
            )
            if count >= expected:
                return
            time.sleep(0.02)
        self.fail(f"expected {expected} egress outcomes, got {count}")


if __name__ == "__main__":
    unittest.main()
