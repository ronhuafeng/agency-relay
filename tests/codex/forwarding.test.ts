import { describe, expect, it, vi } from "vitest";
import { SHARED_CREDENTIAL_ID } from "../router/fixture";
import { queryUsageDaily, queryUsageSummary } from "../../src/usage/queries";
import { handleRequest } from "../../src/router";
import {
  admin,
  createKey,
  createUser,
  importSharedCredential,
  makeFixture
} from "../router/fixture";

describe("Codex forwarding", () => {
  it("authenticates with one joined read and defers a throttled last-used write", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "auth-hot-path@example.com");
    const key = await createKey(fixture, user.user.id, ["surface:codex"]);
    await importSharedCredential(fixture);
    const preparedBefore = fixture.db.preparedSql.length;
    let releaseTouch: (() => void) | undefined;
    fixture.db.apiKeyTouchBarrier = new Promise<void>((resolve) => {
      releaseTouch = resolve;
    });

    const first = await handleRequest(new Request("https://api.trustedtunnel.app/v1/models", {
      headers: { Authorization: `Bearer ${key.api_key}` }
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(first.status).toBe(200);
    expect(fixture.db.apiKeys.get(key.key.id)?.last_used_at).toBeNull();
    const authenticationSql = fixture.db.preparedSql.slice(preparedBefore);
    expect(authenticationSql.filter((sql) => sql.includes("FROM api_keys AS ak"))).toHaveLength(1);
    expect(authenticationSql).not.toContain("SELECT * FROM users WHERE id = ?");

    releaseTouch?.();
    await fixture.ctx.flush();
    expect(fixture.db.apiKeys.get(key.key.id)?.last_used_at).toBe("2026-06-24T00:00:00.000Z");
    const touchCount = fixture.db.preparedSql.filter((sql) => sql.startsWith("UPDATE api_keys SET last_used_at")).length;

    const second = await handleRequest(new Request("https://api.trustedtunnel.app/v1/models", {
      headers: { Authorization: `Bearer ${key.api_key}` }
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(second.status).toBe(200);
    await fixture.ctx.flush();
    expect(fixture.db.preparedSql.filter((sql) => sql.startsWith("UPDATE api_keys SET last_used_at"))).toHaveLength(touchCount);
  });

  it("uses one shared ChatGPT credential for multiple users and records per-key audit", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);

    try {
      const alice = await createUser(fixture, "alice@example.com");
      const bob = await createUser(fixture, "bob@example.com");
      const aliceKey = await createKey(fixture, alice.user.id, ["surface:codex"]);
      const bobKey = await createKey(fixture, bob.user.id, ["surface:codex"]);

      const importResponse = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials/shared_default/import", {
        method: "POST",
        body: {
          access_token: "shared_access",
          refresh_token: "shared_refresh",
          expires_at: "2026-06-24T12:00:00.000Z",
          upstream_account_id: "acct_shared",
          email: "admin@example.com"
        }
      });
      expect(importResponse.status).toBe(201);
      const importBody = await importResponse.json();
      expect(importBody).toMatchObject({
        credential: {
          id: SHARED_CREDENTIAL_ID,
          capability_source: "chatgpt",
          kind: "shared",
          status: "active"
        },
        diagnostics: {
          expires_at_defaulted: false,
          refresh_available: true,
          secrets_echoed: false
        }
      });
      expectPublicChatGptCredentialShape((importBody as { credential: unknown }).credential);
      expect(fixture.tokenAuthority.savedToken?.access_token).toBe("shared_access");

      const getSharedCredential = await admin(fixture, "https://admin.example.test/admin/credentials/shared_default", { method: "GET" });
      expect(getSharedCredential.status).toBe(200);
      const sharedCredentialBody = await getSharedCredential.json();
      expect(sharedCredentialBody).toMatchObject({
        credential: {
          id: SHARED_CREDENTIAL_ID,
          kind: "shared",
          status: "active"
        }
      });
      expectPublicChatGptCredentialShape((sharedCredentialBody as { credential: unknown }).credential);
      expect(JSON.stringify(sharedCredentialBody)).not.toContain("shared_access");
      expect(JSON.stringify(sharedCredentialBody)).not.toContain("shared_refresh");

      const refreshSharedCredential = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials/shared_default/refresh", { method: "POST" });
      expect(refreshSharedCredential.status).toBe(200);
      const refreshBody = await refreshSharedCredential.json();
      expect(refreshBody).toMatchObject({
        credential: {
          id: SHARED_CREDENTIAL_ID,
          kind: "shared",
          status: "active",
          upstream_account_id: "acct_shared",
          upstream_email: "admin@example.com",
          expires_at: "2026-06-24T01:00:00.000Z",
          last_refresh_at: "2026-06-24T00:00:00.000Z"
        },
        diagnostics: {
          refreshed: true,
          refresh_available: true,
          previous_expires_at: "2026-06-24T12:00:00.000Z",
          expires_at_changed: true
        }
      });
      expectPublicChatGptCredentialShape((refreshBody as { credential: unknown }).credential);
      expect(fixture.tokenAuthority.refreshCalls).toBe(1);
      expect(JSON.stringify(refreshBody)).not.toContain("shared_access");
      expect(JSON.stringify(refreshBody)).not.toContain("shared_refresh");
      expect(JSON.stringify(refreshBody)).not.toContain("refreshed_access");
      expect(JSON.stringify(refreshBody)).not.toContain("refreshed_refresh");

      const aliceStream = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${aliceKey.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "hello", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(aliceStream.status).toBe(200);
      await expect(aliceStream.text()).resolves.toContain("resp_sse");

      const bobStream = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${bobKey.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "stream", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(bobStream.status).toBe(200);
      expect(bobStream.headers.get("Content-Type")).toContain("text/event-stream");
      await bobStream.text();

      const fetchCountBeforeMissingCompact = fixture.fetchCalls.length;
      const missingCompact = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses/compact", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${bobKey.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: [], stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(missingCompact.status).toBe(404);
      await expect(missingCompact.json()).resolves.toMatchObject({ error: { code: "not_found" } });
      expect(fixture.fetchCalls).toHaveLength(fetchCountBeforeMissingCompact);

      await fixture.ctx.flush();
      expect(fixture.tokenAuthority.names.length).toBeGreaterThan(0);
      expect(fixture.tokenAuthority.names.every((name) => name === SHARED_CREDENTIAL_ID)).toBe(true);
      expect(fixture.fetchCalls.every((call) => call.authorization === "Bearer refreshed_access")).toBe(true);
      expect(fixture.db.audit).toHaveLength(2);
      expect(new Set(fixture.db.audit.map((row) => row.user_id))).toEqual(new Set([alice.user.id, bob.user.id]));
      expect(new Set(fixture.db.audit.map((row) => row.credential_id))).toEqual(new Set([SHARED_CREDENTIAL_ID]));
      expect(fixture.db.audit.every((row) => typeof row.request_id === "string")).toBe(true);
      expect(fixture.db.audit.every((row) => row.status === "ok" && row.error_code === null)).toBe(true);

      for (const call of logSpy.mock.calls) {
        const rendered = call.join(" ");
        expect(rendered).not.toContain("shared_access");
        expect(rendered).not.toContain("shared_refresh");
        expect(rendered).not.toContain(aliceKey.api_key);
        expect(rendered).not.toContain(bobKey.api_key);
      }

      const statusBeforeDisconnect = fixture.db.credentials.get("shared_default")?.status;
      expect(statusBeforeDisconnect).toBeDefined();
      const blockedDisconnect = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials/shared_default", { method: "DELETE" });
      expect(blockedDisconnect.status).toBe(409);
      expect(fixture.db.credentials.get("shared_default")?.status).toBe(statusBeforeDisconnect);
      const forcedDisconnect = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials/shared_default/force-disconnect", { method: "POST" });
      expect(forcedDisconnect.status).toBe(200);

      const afterDisconnect = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${aliceKey.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "after disconnect" })
      }), fixture.env, fixture.ctx, fixture.deps);
      // #63: Slot authority rejects a disconnected ChatGPT credential (no parallel D1 gate).
      expect(afterDisconnect.status).toBe(401);
      await expect(afterDisconnect.json()).resolves.toMatchObject({
        error: { code: expect.stringMatching(/credential_inactive|missing_credential_token|reauth_required/) }
      });
    } finally {
      logSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });

  it("forwards future Responses bytes once without forcing stream", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "opaque@example.com");
    const key = await createKey(fixture, user.user.id, ["surface:codex"]);
    await importSharedCredential(fixture);
    const requestBytes = new TextEncoder().encode(
      '{ "model": "future-model", "stream": false, "future_field": { "kept": true } }'
    );

    const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${key.api_key}`,
        "Content-Type": "application/json"
      },
      body: requestBytes
    }), fixture.env, fixture.ctx, fixture.deps);

    expect(response.status).toBe(200);
    await response.text();
    await fixture.ctx.flush();
    expect(fixture.fetchCalls).toHaveLength(1);
    expect(fixture.fetchCalls[0].rawBody).toEqual(requestBytes);
    expect(fixture.db.audit).toHaveLength(1);
    expect(fixture.db.audit[0]).toMatchObject({ response_model: "N/A" });
  });

  it.each([true, false])("streams each Responses request after an overload (declared length: %s)", async (declaredLength) => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "streaming-upload@example.com");
    const key = await createKey(fixture, user.user.id, ["surface:codex"]);
    await importSharedCredential(fixture);
    let releaseUploadRemainder!: () => void;
    const uploadRemainder = new Promise<void>((resolve) => { releaseUploadRemainder = resolve; });
    let fetches = 0;
    const overload = 'event: error\ndata: {"type":"error","code":"server_is_overloaded","headers":{"Retry-After":"300"}}\n\n';
    const originalFetch = fixture.deps.fetch;
    fixture.deps.fetch = async (input, init) => {
      const current = ++fetches;
      const response = await originalFetch(input, init);
      return current === 1
        ? new Response(overload, { headers: { "Content-Type": "text/event-stream", "Retry-After": "300" } })
        : response;
    };
    const first = new TextEncoder().encode('{"model":"gpt-5.4","input":"');
    const second = new TextEncoder().encode('streamed"}');
    const requestBytes = new Uint8Array(first.byteLength + second.byteLength);
    requestBytes.set(first);
    requestBytes.set(second, first.byteLength);
    let pullCount = 0;
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        pullCount += 1;
        if (pullCount === 1) {
          controller.enqueue(first);
          return;
        }
        await uploadRemainder;
        controller.enqueue(second);
        controller.close();
      }
    });

    const headers = new Headers({
      Authorization: `Bearer ${key.api_key}`,
      "Content-Type": "application/json"
    });
    if (declaredLength) headers.set("Content-Length", String(requestBytes.byteLength));
    const send = (body: ReadableStream<Uint8Array> | Uint8Array<ArrayBuffer>) => handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
      method: "POST",
      headers,
      body,
      duplex: "half"
    } as RequestInit), fixture.env, fixture.ctx, fixture.deps);

    const firstResponse = send(body);
    try {
      await vi.waitFor(() => expect(fetches).toBe(1));
      releaseUploadRemainder();
      const overloaded = await firstResponse;
      expect(overloaded.status).toBe(200);
      expect(overloaded.headers.get("Retry-After")).toBe("300");
      await expect(overloaded.text()).resolves.toBe(overload);
      await fixture.ctx.flush();

      const retry = await send(requestBytes);
      expect(retry.status).toBe(200);
      await retry.text();
      await fixture.ctx.flush();
      expect(fixture.fetchCalls).toHaveLength(2);
      for (const call of fixture.fetchCalls) {
        expect(call.rawBody).toEqual(requestBytes);
        expect(call.headers.get("Chatgpt-Account-Id")).toBe("acct_shared");
      }
    } finally {
      releaseUploadRemainder();
      const response = await firstResponse;
      if (!response.bodyUsed) await response.body?.cancel();
      await fixture.ctx.flush();
    }
  });

  it("does not add observer read-ahead and cancels an interrupted upload exactly once", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "cancel-upload@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);
      const abortController = new AbortController();
      let pullCount = 0;
      let fetchAttempts = 0;
      let markFetchStarted: (() => void) | undefined;
      const fetchStarted = new Promise<void>((resolve) => { markFetchStarted = resolve; });
      let cancellations = 0;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          pullCount += 1;
          controller.enqueue(new Uint8Array(1024));
        },
        cancel() {
          cancellations++;
        }
      });
      fixture.deps.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        fetchAttempts += 1;
        const reader = (init?.body as ReadableStream<Uint8Array>).getReader();
        const first = await reader.read();
        expect(first.done).toBe(false);
        markFetchStarted?.();
        return await new Promise<Response>((_resolve, reject) => {
          const abort = () => {
            void reader.cancel("client aborted").then(
              () => reject(new Error("client aborted")), reject
            );
          };
          if (init?.signal?.aborted) {
            abort();
          } else {
            init?.signal?.addEventListener("abort", abort, { once: true });
          }
        });
      }) as typeof fetch;

      const request = new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: { "Authorization": `Bearer ${key.api_key}` },
        body,
        signal: abortController.signal,
        duplex: "half"
      } as RequestInit);
      const responsePromise = handleRequest(request, fixture.env, fixture.ctx, fixture.deps);
      let pullsBeforeAbort: number;
      try {
        await Promise.race([fetchStarted, responsePromise.then(() => {
          throw new Error("Request finished before the first upload chunk");
        })]);
        await new Promise(resolve => setImmediate(resolve));
        pullsBeforeAbort = pullCount;
      } finally {
        abortController.abort();
        await responsePromise;
        await fixture.ctx.flush();
      }
      expect(request.signal.aborted).toBe(true);
      expect((await responsePromise).status).toBe(499);
      expect(pullsBeforeAbort).toBeLessThan(4);
      expect(cancellations).toBe(1);

      expect(fetchAttempts).toBe(1);
      expect(fixture.db.audit).toHaveLength(1);
      expect(fixture.db.audit[0]).toMatchObject({
        status: "error",
        upstream_status: null,
        error_code: "client_request_aborted"
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it("forwards invalid JSON bytes without inspecting the request body", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "hostile@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);
      const requestBytes = new Uint8Array([0xff, 0x00, 0x7b, 0x22, 0x6d, 0x6f, 0x64]);

      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: { "Authorization": `Bearer ${key.api_key}` },
        body: requestBytes
      }), fixture.env, fixture.ctx, fixture.deps);

      expect(response.status).toBe(200);
      await response.text();
      await fixture.ctx.flush();
      expect(fixture.fetchCalls).toHaveLength(1);
      expect(fixture.fetchCalls[0].rawBody).toEqual(requestBytes);
      expect(fixture.db.audit).toHaveLength(1);
      expect(fixture.db.audit[0].response_model).toBe("N/A");
      const outcome = logSpy.mock.calls
        .map(([value]) => JSON.parse(String(value)) as Record<string, unknown>)
        .find((value) => value.event === "provider_attempt_outcome" && value.plan_id === "codex.responses");
      expect(outcome).toBeDefined();
      expect(outcome).not.toHaveProperty("model");
      expect(outcome).toHaveProperty("requested_model", null);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("forwards an oversized request without request-model observation", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "oversized-observer@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);
      const requestBytes = new TextEncoder().encode(JSON.stringify({
        model: "not-observed-after-limit",
        input: "with-usage",
        padding: "x".repeat(70 * 1024)
      }));

      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: { "Authorization": `Bearer ${key.api_key}` },
        body: requestBytes
      }), fixture.env, fixture.ctx, fixture.deps);

      expect(response.status).toBe(200);
      await response.text();
      await fixture.ctx.flush();
      expect(fixture.fetchCalls[0].rawBody).toEqual(requestBytes);
      expect(fixture.db.audit[0].response_model).toBe("gpt-5.4");
      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:gpt-5.4`)).toMatchObject({
        requests: 1,
        total_tokens: 201
      });
      const outcome = logSpy.mock.calls
        .map(([value]) => JSON.parse(String(value)) as Record<string, unknown>)
        .find((value) => value.event === "provider_attempt_outcome" && value.plan_id === "codex.responses");
      expect(outcome).toBeDefined();
      expect(outcome).not.toHaveProperty("model");
      expect(outcome).toHaveProperty("requested_model", null);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("delegates future response fields to Backend and records the resulting attempt", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "carol@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);

      const importResponse = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials/shared_default/import", {
        method: "POST",
        body: {
          access_token: "shared_access",
          expires_at: "2026-06-24T12:00:00.000Z",
          upstream_account_id: "acct_shared"
        }
      });
      expect(importResponse.status).toBe(201);

      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: "gpt-5.4",
          input: "hello",
          previous_response_id: "resp_1"
        })
      }), fixture.env, fixture.ctx, fixture.deps);

      expect(response.status).toBe(200);
      await response.text();
      expect(fixture.fetchCalls).toHaveLength(1);
      expect(fixture.fetchCalls[0].body.previous_response_id).toBe("resp_1");

      await fixture.ctx.flush();
      expect(fixture.db.audit).toHaveLength(1);
      expect(fixture.db.audit[0]).toMatchObject({
        user_id: user.user.id,
        key_id: key.key.id,
        credential_id: SHARED_CREDENTIAL_ID,
        status: "ok",
        upstream_status: 200,
        error_code: null
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it("records Responses usage and does not open a ChatGPT compact route", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "erin@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);

      const withUsage = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "with-usage", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(withUsage.status).toBe(200);
      await expect(withUsage.text()).resolves.toContain("resp_usage");

      const fetchCountBeforeMissingCompact = fixture.fetchCalls.length;
      const missingCompact = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses/compact", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "compact-usage" })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(missingCompact.status).toBe(404);
      await expect(missingCompact.json()).resolves.toMatchObject({ error: { code: "not_found" } });
      expect(fixture.fetchCalls).toHaveLength(fetchCountBeforeMissingCompact);

      const missingUsage = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "audit-secret-prompt", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(missingUsage.status).toBe(200);
      await expect(missingUsage.text()).resolves.toContain("audit-secret-output");

      const error = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: "gpt-5.4",
          input: "bad",
          stream_options: { include_usage: true }
        })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(error.status).toBe(200);
      await error.text();

      await fixture.ctx.flush();

      // Binding persistence is not part of the Provider Attempt lifecycle.
      // The contract is proved by the resulting Credit and accounting rows below.

      const usage = fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:gpt-5.4`);
      expect(usage).toMatchObject({
        user_id: user.user.id,
        day: "2026-06-24",
        plan_id: "codex.responses",
        response_model: "gpt-5.4",
        requests: 1,
        ok_requests: 1,
        error_requests: 0,
        input_tokens: 23,
        cached_input_tokens: 3,
        output_tokens: 178,
        reasoning_tokens: 163,
        total_tokens: 201,
        last_seen_at: "2026-06-24T00:00:00.000Z"
      });
      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses_compact:gpt-5.4`)).toBeUndefined();
      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:N/A`)).toMatchObject({
        requests: 2,
        ok_requests: 2,
        total_tokens: 0
      });

      expect(fixture.db.audit).toHaveLength(3);
      expect(fixture.db.audit[0]).toMatchObject({
        input_tokens: 23,
        cached_input_tokens: 3,
        output_tokens: 178,
        reasoning_tokens: 163,
        total_tokens: 201
      });
      expect(fixture.db.audit[1]).toMatchObject({
        input_tokens: null,
        output_tokens: null,
        total_tokens: null
      });

      expect(fixture.db.audit[2]).toMatchObject({
        status: "ok",
        error_code: null
      });
      const auditJson = JSON.stringify(fixture.db.audit);
      expect(auditJson).not.toContain("audit-secret-prompt");
      expect(auditJson).not.toContain("audit-secret-output");
      expect(auditJson).not.toContain("response.completed");
    } finally {
      logSpy.mockRestore();
    }
  });

  it("splits usage_daily aggregates by response model", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "model-stats@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);

      const first = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "with-usage" })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(first.status).toBe(200);
      await first.text();

      const error = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          model: "gpt-5.4-mini",
          input: "bad",
          stream_options: { include_usage: true }
        })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(error.status).toBe(200);
      await error.text();

      await fixture.ctx.flush();

      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:gpt-5.4`)).toMatchObject({
        requests: 1,
        ok_requests: 1,
        error_requests: 0,
        input_tokens: 23,
        cached_input_tokens: 3,
        output_tokens: 178,
        reasoning_tokens: 163,
        total_tokens: 201
      });
      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:N/A`)).toMatchObject({
        requests: 1,
        ok_requests: 1,
        error_requests: 0,
        input_tokens: 0,
        output_tokens: 0,
        total_tokens: 0
      });
    } finally {
      logSpy.mockRestore();
    }
  });

  it("does not create request audit or usage facts when token lookup fails before upstream", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "token-failure@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);
      await fixture.tokenAuthority.revoke("chatgpt");

      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4-mini", input: "token failure" })
      }), fixture.env, fixture.ctx, fixture.deps);
      // Slot authority fails closed with auth error (no dual D1 gate).
      expect(response.status).toBe(401);
      await fixture.ctx.flush();

      expect(fixture.db.audit).toHaveLength(0);
      expect(fixture.db.usageDaily.size).toBe(0);
      const events = logSpy.mock.calls.map(([value]) => JSON.parse(String(value)).event);
      expect(events).toEqual(["plan_ingress", "plan_local_rejection"]);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("separates headerless HTTP success, terminal completion, model and token coverage in the ledger", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const {user} = await createUser(fixture, "metering@example.com");
      const key = await createKey(fixture, user.id, ["surface:codex"]);
      await importSharedCredential(fixture);
      const provider = fixture.deps.fetch;
      const replies = [
        'data: {"type":"response.completed","response":{"id":"a","model":"gpt-5.4","usage":{"input_tokens":10,"input_tokens_details":{"cached_tokens":0},"output_tokens":7,"total_tokens":17}}}\n\n',
        '{"object":"response","id":"b","model":"gpt-5.4","status":"incomplete","usage":{"total_tokens":0}}',
        'data: {"type":"response.completed","response":{"id":"c","model":"gpt-5.4"}}\n\n',
        'data: {"type":"response.created","response":{"model":"gpt-5.4"}}\n\n',
        "<html>unrelated</html>"
      ];
      for (const [index, reply] of replies.entries()) {
        fixture.deps.fetch = async (input, init) => {
          if (!String(input).endsWith("/responses")) return provider(input, init);
          await new Response(init?.body).arrayBuffer();
          return new Response(new TextEncoder().encode(reply));
        };
        const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
          method: "POST",
          headers: { Authorization: `Bearer ${key.api_key}`, "Content-Type": "application/json",
            ...(index % 2 ? {} : { Accept: "application/json" }) },
          body: JSON.stringify({ model: "gpt-5.5", stream: true })
        }), fixture.env, fixture.ctx, fixture.deps);
        expect(response.status).toBe(200);
        expect(response.headers.has("content-type")).toBe(false);
        expect(await response.text()).toBe(reply);
        await fixture.ctx.flush();
      }
      const outcomes = logSpy.mock.calls.map(([value]) => JSON.parse(String(value)))
        .filter(row => row.event === "provider_attempt_outcome");
      expect(outcomes.map(row => row.requested_model)).toEqual(Array(5).fill("gpt-5.5"));
      expect(fixture.db.audit).toMatchObject([
        { terminal_event: "completed", response_model: "gpt-5.4", total_tokens: 17 },
        { terminal_event: "incomplete", response_model: "gpt-5.4", total_tokens: 0 },
        { terminal_event: "completed", response_model: "gpt-5.4", total_tokens: null },
        { terminal_event: null, response_model: "N/A" },
        { terminal_event: null, response_model: "N/A" }
      ]);
      // The observation failure is reported by the request's outcome event, not stored in the audit row.
      expect(outcomes.slice(3)).toMatchObject([
        { observation_error_code: "response_observation_premature_eof" },
        { observation_error_code: "response_observation_skipped" }
      ]);
      const query = {mode: "day" as const, day: "2026-06-24", user_id: user.id, limit: 1};
      const counts = {requests: 5, ok_requests: 5, error_requests: 0, terminal_measurements: 3,
        confirmed_completions: 2, model_measurements: 3, token_measurements: 2, total_tokens: 17,
        api_equivalent_measurements: 1};
      const report = await queryUsageSummary(fixture.env, query);
      expect(report.totals).toMatchObject(counts);
      expect(report.rows).toMatchObject([{response_model: "gpt-5.4", requests: 3, confirmed_completions: 2}]);
      expect((await queryUsageDaily(fixture.env, query)).responses).toMatchObject([counts]);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("attributes one request and its tokens to the observed response model", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "response-model@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);

      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "request-model", input: "with-usage", stream: true })
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(response.status).toBe(200);
      await response.text();
      await fixture.ctx.flush();

      expect(fixture.db.audit[0]).toMatchObject({
        response_model: "gpt-5.4",
        total_tokens: 201
      });
      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:gpt-5.4`)).toMatchObject({
        requests: 1,
        input_tokens: 23,
        output_tokens: 178,
        total_tokens: 201
      });
      expect(fixture.db.usageDaily.size).toBe(1);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("merges different requested payload models into one response-model Usage row", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "response-model-only@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);

      for (const requestedModel of ["alias-a", "alias-b"]) {
        const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${key.api_key}`,
            "Content-Type": "application/json"
          },
          body: JSON.stringify({ model: requestedModel, input: "with-usage", stream: true })
        }), fixture.env, fixture.ctx, fixture.deps);
        expect(response.status).toBe(200);
        await response.text();
      }
      await fixture.ctx.flush();

      expect(fixture.db.usageDaily.size).toBe(1);
      expect(fixture.db.usageDaily.get(`${user.user.id}:2026-06-24:codex.responses:gpt-5.4`)).toMatchObject({
        response_model: "gpt-5.4",
        requests: 2,
        total_tokens: 402
      });
      expect(fixture.db.audit).toHaveLength(2);
      expect(fixture.db.audit.every((row) => !("requested_model" in row))).toBe(true);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("records the received Codex redirect status while returning a stable rejection", async () => {
    const fixture = makeFixture();
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    try {
      const user = await createUser(fixture, "codex-redirect@example.com");
      const key = await createKey(fixture, user.user.id, ["surface:codex"]);
      await importSharedCredential(fixture);
      const originalFetch = fixture.deps.fetch;
      fixture.deps.fetch = async (input, init) => {
        if (String(input).endsWith("/responses")) {
          if (init?.body !== undefined) {
            await new Response(init.body).arrayBuffer();
          }
          return Response.redirect("https://attacker.example/capture", 307);
        }
        return originalFetch(input, init);
      };

      const response = await handleRequest(new Request("https://api.trustedtunnel.app/v1/responses", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${key.api_key}`,
          "Content-Type": "application/json"
        },
        body: JSON.stringify({ model: "gpt-5.4", input: "redirect" })
      }), fixture.env, fixture.ctx, fixture.deps);

      expect(response.status).toBe(502);
      await expect(response.json()).resolves.toMatchObject({
        error: {
          type: "api_error",
          code: "upstream_redirect_rejected"
        }
      });
      await fixture.ctx.flush();

      expect(fixture.db.audit).toHaveLength(1);
      expect(fixture.db.audit[0]).toMatchObject({
        upstream_status: 307,
        error_code: "upstream_redirect_rejected"
      });
      expect(JSON.stringify(logSpy.mock.calls)).not.toContain("attacker.example");
      const outcomes = logSpy.mock.calls
        .map(([value]) => JSON.parse(String(value)))
        .filter((row) => row.event === "provider_attempt_outcome");
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0]).toMatchObject({
        upstream_status: 307,
        error_code: "upstream_redirect_rejected"
      });
    } finally {
      logSpy.mockRestore();
    }
  });
});

function expectPublicChatGptCredentialShape(credential: unknown): void {
  expect(Object.keys(credential as Record<string, unknown>).sort()).toEqual([
    "admission_state",
    "capability_source",
    "created_at",
    "expires_at",
    "id",
    "kind",
    "label",
    "last_refresh_at",
    "status",
    "updated_at",
    "upstream_account_id",
    "upstream_email"
  ]);
}
