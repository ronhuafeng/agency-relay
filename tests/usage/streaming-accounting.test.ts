import { describe, expect, it, vi } from "vitest";
import { handleRequest } from "../../src/router";
import { createKey, createUser, importSharedCredential, makeFixture } from "../router/fixture";

describe("streaming Responses accounting through the router", () => {
  it("atomically commits audit metadata and Responses usage at terminal observation", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "hank@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);

      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "stream-usage", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toContain("text/event-stream");

      expect(fixture.db.audit).toHaveLength(0);
      expect(fixture.db.usageDaily.size).toBe(0);

      await response.text();
      await fixture.ctx.flush();
      expect(fixture.db.audit).toHaveLength(1);
      expect(fixture.db.audit[0]).toMatchObject({
        user_id: user.user.id,
        key_id: key.key.id,
        status: "ok",
        upstream_status: 200,
        input_tokens: 11,
        output_tokens: 13,
        total_tokens: 24
      });
      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:gpt-5.4`)).toMatchObject({
        requests: 1,
        input_tokens: 11,
        cached_input_tokens: 4,
        output_tokens: 13,
        reasoning_tokens: 5,
        total_tokens: 24
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it("records a client cancel before response.completed as an aborted attempt without inventing usage", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "iris@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);

      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "stream-cancel-before-completed", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(response.status).toBe(200);
      const reader = response.body?.getReader();
      expect(reader).toBeTruthy();
      const firstChunk = await reader!.read();
      expect(new TextDecoder().decode(firstChunk.value)).toContain("response.created");
      await reader!.cancel("client disconnected");

      await fixture.ctx.flush();

      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:N/A`)).toMatchObject({
        requests: 1,
        ok_requests: 0,
        error_requests: 1,
        input_tokens: 0,
        output_tokens: 0,
        total_tokens: 0
      });
      expect(fixture.db.audit[0]).toMatchObject({
        status: "error",
        upstream_status: 200,
        error_code: "client_request_aborted",
        input_tokens: null,
        output_tokens: null,
        total_tokens: null
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it("captures streaming usage after pass-through consumption", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "fran@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);

      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "stream-usage", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(response.status).toBe(200);
      expect(response.headers.get("Content-Type")).toContain("text/event-stream");
      const streamed = await response.text();
      expect(streamed).toContain("response.created");
      expect(streamed).toContain("response.completed");

      await fixture.ctx.flush();
      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:gpt-5.4`)).toMatchObject({
        requests: 1,
        ok_requests: 1,
        error_requests: 0,
        input_tokens: 11,
        cached_input_tokens: 4,
        output_tokens: 13,
        reasoning_tokens: 5,
        total_tokens: 24
      });
      expect(fixture.db.audit[0]).toMatchObject({
        input_tokens: 11,
        cached_input_tokens: 4,
        output_tokens: 13,
        reasoning_tokens: 5,
        total_tokens: 24
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it("keeps a streaming response model on the request-start UTC day", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "midnight@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);
      fixture.deps.now = () => new Date("2026-06-24T23:59:59.900Z");

      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "stream-usage", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      fixture.deps.now = () => new Date("2026-06-25T00:00:00.100Z");

      await response.text();
      await fixture.ctx.flush();

      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:gpt-5.4`)).toMatchObject({
        requests: 1,
        total_tokens: 24
      });
      expect([...fixture.db.usageDaily.keys()].some((keyValue) => keyValue.includes(":2026-06-25:"))).toBe(false);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("keeps first and last seen ordered when streams complete out of request order", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "out-of-order@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);
      const request = () => new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "stream-usage", stream: true })
      });

      fixture.deps.now = () => new Date("2026-06-24T10:00:00.000Z");
      const first = await handleRequest(request(), fixture.env, fixture.ctx, fixture.deps);
      fixture.deps.now = () => new Date("2026-06-24T10:01:00.000Z");
      const second = await handleRequest(request(), fixture.env, fixture.ctx, fixture.deps);

      await second.text();
      await fixture.ctx.flush();
      await first.text();
      await fixture.ctx.flush();

      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:gpt-5.4`)).toMatchObject({
        requests: 2,
        last_seen_at: "2026-06-24T10:01:00.000Z"
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it("applies duplicate streaming terminal usage exactly once", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "jules@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);

      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "stream-duplicate-usage", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(response.status).toBe(200);
      await response.text();
      await fixture.ctx.flush();

      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:gpt-5.4`)).toMatchObject({
        requests: 1,
        ok_requests: 1,
        input_tokens: 11,
        cached_input_tokens: 4,
        output_tokens: 13,
        reasoning_tokens: 5,
        total_tokens: 24
      });
      expect(fixture.db.audit).toHaveLength(1);
      expect(fixture.db.audit[0]).toMatchObject({
        total_tokens: 24
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it("reports request_audit schema drift without suppressing the accounting failure", async () => {
    const fixture = makeFixture({ requestAuditSchema: "missing" });
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "gina@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);

      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "with-usage", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(response.status).toBe(200);
      await response.text();
      await fixture.ctx.flush();

      expect(fixture.db.audit).toHaveLength(0);
      const outcomes = logSpy.mock.calls.map(([value]) => String(value))
        .filter((value) => JSON.parse(value).event === "provider_attempt_outcome");
      expect(outcomes).toHaveLength(1);
      const [outcome] = outcomes;
      expect(JSON.parse(outcome!)).toMatchObject({ accounting_committed: false });
      expect(outcome).not.toContain("no column named request_id");
      expect(errorSpy).toHaveBeenCalledTimes(1);
      expect(String(errorSpy.mock.calls[0][0])).toBe(
        '{"event":"request_accounting_failed","plan_id":"codex.responses","error_kind":"d1_schema"}'
      );
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});
