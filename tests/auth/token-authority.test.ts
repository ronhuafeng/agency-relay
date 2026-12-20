import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { decryptJson, encryptJson } from "../../src/crypto";
import { SHARED_CREDENTIAL_ID } from "../router/fixture";
import { TokenAuthority, type TokenRecords } from "../../src/auth/token-authority";
import { readTokenResult, type TokenResult } from "../../src/auth/token-result";
import type { CapabilitySource } from "../../src/auth/credential-policy";
import type { GrokTokenRecord } from "../../src/auth/token-records";
import type { TokenCiphertext } from "../../src/crypto";
import { seedCredential } from "../support/rows";
import { createTestD1, type TestD1 } from "../support/sqlite-d1";

const EXPIRED = "2026-06-24T00:00:00.000Z";
const FUTURE = "2099-01-01T00:00:00.000Z";

/** The two kinds of connection, each with its own stored shape, D1 row and error vocabulary. */
const PROVIDERS = [
  {
    source: "chatgpt" as const,
    key: "token",
    id: SHARED_CREDENTIAL_ID,
    inactiveCode: "credential_inactive",
    transientCode: "codex_token_refresh_failed",
    record: (overrides: Record<string, unknown> = {}) => ({
      auth_id: SHARED_CREDENTIAL_ID,
      access_token: "old_access",
      refresh_token: "old_refresh",
      expires_at: EXPIRED,
      status: "active",
      ...overrides
    }),
    tombstone: { auth_id: SHARED_CREDENTIAL_ID, access_token: "", status: "revoked" }
  },
  {
    source: "grok" as const,
    key: "subscription_credential",
    id: "sub_grok",
    inactiveCode: "credential_inactive",
    transientCode: "grok_token_refresh_failed",
    record: (overrides: Record<string, unknown> = {}) => ({
      account_id: "sub_grok",
      access_token: "old_access",
      refresh_token: "old_refresh",
      oidc_client_id: "grok-client",
      expires_at: EXPIRED,
      status: "active",
      ...overrides
    }),
    tombstone: { account_id: "sub_grok", access_token: "", status: "revoked" }
  }
];

type Provider = (typeof PROVIDERS)[number];

function save(fixture: TokenAuthorityFixture, provider: Provider, overrides: Record<string, unknown> = {}) {
  return fixture.authority.save(provider.source, provider.record(overrides) as TokenRecords[CapabilitySource]);
}

describe("TokenAuthority", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe.each(PROVIDERS)("one record lifecycle for $source", (provider) => {
    it("marks reauth_required locally when the record is expired without refresh material", async () => {
      const fixture = makeTokenAuthorityFixture();
      await save(fixture, provider, { refresh_token: undefined });

      await expect(fixture.authority.fresh(provider.source)).rejects.toMatchObject({ code: "reauth_required" });
      expect(fixture.db.statusOf(provider.id)).toBe("reauth_required");
      await expect(fixture.authority.fresh(provider.source)).rejects.toMatchObject({ code: "reauth_required" });
      expect(fixture.fetchMock).not.toHaveBeenCalled();
    });

    it("returns an unexpired access token without refresh", async () => {
      const fixture = makeTokenAuthorityFixture();
      await save(fixture, provider, { access_token: "current_access", expires_at: FUTURE });

      await expect(fixture.authority.fresh(provider.source)).resolves.toMatchObject({ access_token: "current_access" });
      expect(fixture.fetchMock).not.toHaveBeenCalled();
      expect(fixture.storage.alarmAt).toBeTypeOf("number");
    });

    it.each(["active", "retiring"])("refreshes a %s connection once for concurrent callers and keeps its row status", async (status) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-07-26T00:00:00.000Z"));
      const fixture = makeTokenAuthorityFixture({
        fetch: async (_input, init) => {
          expect(new URLSearchParams(String(init?.body)).get("refresh_token")).toBe("old_refresh");
          return Response.json({ access_token: "new_access", refresh_token: "new_refresh", expires_in: 3600 });
        }
      });
      await save(fixture, provider, { expires_at: "2026-07-26T00:05:00.000Z" });
      fixture.db.setStatus(provider.id, status);

      const results = await Promise.all([
        fixture.authority.fresh(provider.source),
        fixture.authority.fresh(provider.source),
        fixture.authority.fresh(provider.source)
      ]);

      expect(results.map((result) => (result as unknown as { access_token: string }).access_token))
        .toEqual(["new_access", "new_access", "new_access"]);
      expect(fixture.fetchMock).toHaveBeenCalledTimes(1);
      await expect(stored(fixture, provider)).resolves.toMatchObject({
        access_token: "new_access",
        refresh_token: "new_refresh",
        expires_at: "2026-07-26T01:00:00.000Z",
        status: "active"
      });
      expect(fixture.db.row(provider.id)).toMatchObject({
        status,
        expires_at: "2026-07-26T01:00:00.000Z",
        last_refresh_at: "2026-07-26T00:00:00.000Z"
      });
    });

    it("uses alarm refresh and reschedules the next alarm", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date("2026-07-26T00:00:00.000Z"));
      const fixture = makeTokenAuthorityFixture({
        tokenResponse: { access_token: "alarm_access", refresh_token: "alarm_refresh", expires_in: 3600 }
      });
      await save(fixture, provider, { expires_at: "2026-07-26T00:00:30.000Z" });

      await fixture.authority.alarm();

      expect(fixture.fetchMock).toHaveBeenCalledTimes(1);
      await expect(fixture.authority.fresh(provider.source)).resolves.toMatchObject({ access_token: "alarm_access" });
      expect(fixture.fetchMock).toHaveBeenCalledTimes(1);
      expect(fixture.storage.alarmAt).toBeGreaterThanOrEqual(Date.parse("2026-07-26T00:50:00.000Z"));
    });

    it("fails closed for a persisted record without a current status", async () => {
      const fixture = makeTokenAuthorityFixture();
      for (const status of [undefined, "unknown"]) {
        // JSON drops an undefined status, as a record written without one would read back.
        await fixture.storage.put(provider.key, await encryptJson("secret", provider.record({ expires_at: FUTURE, status })));

        await expect(fixture.authority.fresh(provider.source)).rejects.toMatchObject({ code: provider.inactiveCode });
      }
    });

    it("marks reauth_required on a permanent refresh failure and blocks later callers", async () => {
      const fixture = makeTokenAuthorityFixture({ refreshStatus: 400, refreshBody: { error: "invalid_grant" } });
      await save(fixture, provider);

      await expect(fixture.authority.fresh(provider.source)).rejects.toMatchObject({ code: "reauth_required" });
      expect(fixture.db.statusOf(provider.id)).toBe("reauth_required");
      await expect(stored(fixture, provider)).resolves.toMatchObject({ status: "reauth_required" });
      expect(fixture.storage.alarmAt).toBeUndefined();

      await expect(fixture.authority.fresh(provider.source)).rejects.toMatchObject({ code: "reauth_required" });
      expect(fixture.fetchMock).toHaveBeenCalledTimes(1);
    });

    it("treats an untyped failure as transient even when its message names invalid_grant", async () => {
      const fixture = makeTokenAuthorityFixture({ fetch: async () => { throw new Error("connection reset: invalid_grant"); } });
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      await save(fixture, provider);

      await expect(fixture.authority.fresh(provider.source)).rejects.toBeDefined();
      expect(fixture.db.statusOf(provider.id)).toBe("active");
      await expect(stored(fixture, provider)).resolves.toMatchObject({ status: "active", access_token: "old_access" });
      expect(fixture.storage.alarmAt).toBeTypeOf("number");
    });

    it("returns a plain transient failure without provider text and stays retryable", async () => {
      const marker = "provider-body-marker";
      const fixture = makeTokenAuthorityFixture({ refreshStatus: 502, refreshBody: { error: "server_error", error_description: marker } });
      const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
      await save(fixture, provider);

      const result = structuredClone(await fixture.raw.refreshNow(provider.source));
      expect(result).toEqual({
        ok: false,
        error: { status: 502, type: "upstream_error", code: provider.transientCode, message: expect.any(String) }
      });
      expect(JSON.stringify(result)).not.toContain(marker);
      expect(result).not.toBeInstanceOf(Error);
      expect(log.mock.calls.flat().join(" ")).not.toContain(marker);
      expect(log).toHaveBeenCalledWith(JSON.stringify({
        event: "credential_refresh_failed",
        capability_source: provider.source,
        credential_id: provider.id,
        failure_code: provider.transientCode,
        permanent: false
      }));
      expect(fixture.db.statusOf(provider.id)).toBe("active");
      expect(fixture.storage.alarmAt).toBeTypeOf("number");

      await expect(fixture.authority.fresh(provider.source)).rejects.toMatchObject({ code: provider.transientCode });
      expect(fixture.fetchMock).toHaveBeenCalledTimes(2);
    });

    it("notifies only after reconnect status is stored, without changing the token failure", async () => {
      const observed: string[] = [];
      const fixture = makeTokenAuthorityFixture({
        refreshStatus: 400, refreshBody: { error: "invalid_grant" },
        notify: async () => { observed.push(fixture.db.statusOf(provider.id) ?? "missing"); }
      });
      await save(fixture, provider);
      await expect(fixture.authority.refreshNow(provider.source)).rejects.toMatchObject({ code: "reauth_required" });
      await Promise.all(fixture.notifications);
      expect(observed).toEqual(["active", "reauth_required"]);
      expect(fixture.db.statusOf(provider.id)).toBe("reauth_required");
    });

    it("does not wait for notification delivery before completing a refresh", async () => {
      let release!: () => void;
      const delivered = new Promise<void>(done => { release = done; });
      const fixture = makeTokenAuthorityFixture({ notify: () => delivered });
      try {
        await save(fixture, provider);
        await expect(fixture.authority.refreshNow(provider.source)).resolves.toEqual({ refresh_available: true });
        expect(fixture.db.statusOf(provider.id)).toBe("active");
        expect(fixture.notifications).toHaveLength(2);
      } finally { release(); await Promise.all(fixture.notifications); }
    });

    it("revokes the record to a tombstone that keeps no token material", async () => {
      const fixture = makeTokenAuthorityFixture();
      await save(fixture, provider, { id_token: "old_id", expires_at: FUTURE });
      expect(fixture.storage.alarmAt).toBeTypeOf("number");

      await fixture.authority.revoke(provider.source);

      await expect(stored(fixture, provider)).resolves.toEqual(provider.tombstone);
      expect(fixture.storage.alarmAt).toBeUndefined();
      await expect(fixture.authority.fresh(provider.source)).rejects.toMatchObject({ code: provider.inactiveCode });
      await expect(fixture.authority.refreshNow(provider.source)).rejects.toMatchObject({ code: provider.inactiveCode });
      expect(fixture.fetchMock).not.toHaveBeenCalled();
    });

    it("creates no storage when revoking a name that never stored a record", async () => {
      const fixture = makeTokenAuthorityFixture();

      await fixture.authority.revoke(provider.source);

      expect(fixture.storage.size).toBe(0);
      expect(fixture.storage.alarmAt).toBeUndefined();
    });

    it("removes a stored record that can no longer be read", async () => {
      const fixture = makeTokenAuthorityFixture();
      await fixture.storage.put(provider.key, await encryptJson("another-key", provider.record({ expires_at: FUTURE })));

      await fixture.authority.revoke(provider.source);

      await expect(fixture.storage.get(provider.key)).resolves.toBeUndefined();
    });

    it("does not let an older refresh restore a revoked record or its alarm", async () => {
      const fixture = makeTokenAuthorityFixture();
      const gate = holdFetch(fixture);
      await save(fixture, provider);

      const refresh = fixture.authority.refreshNow(provider.source);
      await gate.entered;
      await fixture.authority.revoke(provider.source);
      gate.release();

      await expect(refresh).rejects.toMatchObject({ code: "credential_lifecycle_changed" });
      await expect(stored(fixture, provider)).resolves.toEqual(provider.tombstone);
      expect(fixture.storage.alarmAt).toBeUndefined();
      expect(fixture.db.row(provider.id)).toMatchObject({ status: "active", expires_at: EXPIRED });
    });

    it("does not let an older refresh restore a D1 revocation when cleanup did not run", async () => {
      const fixture = makeTokenAuthorityFixture();
      const gate = holdFetch(fixture);
      await save(fixture, provider);

      const refresh = fixture.authority.refreshNow(provider.source);
      await gate.entered;
      fixture.db.setStatus(provider.id, "revoked");
      gate.release();

      await expect(refresh).rejects.toMatchObject({ code: "credential_lifecycle_changed" });
      expect(fixture.db.statusOf(provider.id)).toBe("revoked");
      await expect(stored(fixture, provider)).resolves.toMatchObject({ status: "active", access_token: "old_access" });
    });

    it("does not let an older refresh overwrite a newer saved record", async () => {
      const fixture = makeTokenAuthorityFixture();
      const gate = holdFetch(fixture);
      await save(fixture, provider);
      const refresh = fixture.authority.refreshNow(provider.source);
      await gate.entered;
      await save(fixture, provider, { access_token: "saved_access", refresh_token: "saved_refresh", expires_at: FUTURE });
      gate.release();

      await expect(refresh).rejects.toMatchObject({ code: "credential_lifecycle_changed" });
      await expect(fixture.authority.fresh(provider.source)).resolves.toMatchObject({ access_token: "saved_access" });
      expect(fixture.fetchMock).toHaveBeenCalledTimes(1);
    });

    it("does not let an older permanent failure mark a newer record reauth_required", async () => {
      const fixture = makeTokenAuthorityFixture();
      const gate = holdFetch(fixture, () => Response.json({ error: "invalid_grant" }, { status: 400 }));
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      await save(fixture, provider);
      const refresh = fixture.authority.refreshNow(provider.source);
      await gate.entered;
      await save(fixture, provider, { access_token: "saved_access", refresh_token: "saved_refresh", expires_at: FUTURE });
      gate.release();

      await expect(refresh).rejects.toMatchObject({ code: "credential_lifecycle_changed" });
      expect(fixture.db.statusOf(provider.id)).toBe("active");
      await expect(stored(fixture, provider)).resolves.toMatchObject({ status: "active", access_token: "saved_access" });
    });

    it("does not join a new record to an older in-flight refresh", async () => {
      let releaseFirst: (() => void) | undefined;
      let releaseSecond: (() => void) | undefined;
      let enteredFirst: (() => void) | undefined;
      let enteredSecond: (() => void) | undefined;
      const firstEntered = new Promise<void>((resolve) => { enteredFirst = resolve; });
      const secondEntered = new Promise<void>((resolve) => { enteredSecond = resolve; });
      const fixture = makeTokenAuthorityFixture({
        fetch: async () => {
          if (!releaseFirst) {
            enteredFirst?.();
            await new Promise<void>((resolve) => { releaseFirst = resolve; });
            return Response.json({ access_token: "stale_access", refresh_token: "stale_refresh", expires_in: 3600 });
          }
          enteredSecond?.();
          await new Promise<void>((resolve) => { releaseSecond = resolve; });
          return Response.json({ access_token: "fresh_access", refresh_token: "fresh_refresh", expires_in: 3600 });
        }
      });
      await save(fixture, provider);
      const first = fixture.authority.refreshNow(provider.source);
      await firstEntered;
      await save(fixture, provider, { access_token: "replacement_access", refresh_token: "replacement_refresh" });
      const second = fixture.authority.fresh(provider.source);
      await secondEntered;
      releaseFirst?.();
      await expect(first).rejects.toMatchObject({ code: "credential_lifecycle_changed" });
      releaseSecond?.();
      await expect(second).resolves.toMatchObject({ access_token: "fresh_access" });
      await expect(stored(fixture, provider)).resolves.toMatchObject({ access_token: "fresh_access" });
    });

  });

  it("keeps ChatGPT row columns a new token does not report, and clears Grok ones a new credential lacks", async () => {
    const fixture = makeTokenAuthorityFixture();
    const [codex, grok] = PROVIDERS;
    await save(fixture, codex!, { email: "admin@example.com", account_id: "acct_1", expires_at: FUTURE });
    await save(fixture, codex!, { email: undefined, account_id: undefined, expires_at: FUTURE });
    expect(fixture.db.row(codex!.id)).toMatchObject({ upstream_email: "admin@example.com", upstream_account_id: "acct_1" });

    await save(fixture, grok!, { account_ref: "ref_1", expires_at: FUTURE });
    expect(fixture.db.row(grok!.id)).toMatchObject({ upstream_account_id: "ref_1" });
    await save(fixture, grok!, { expires_at: undefined });
    expect(fixture.db.row(grok!.id)).toMatchObject({ upstream_account_id: null, expires_at: null });
  });

  it("force refreshes an unexpired ChatGPT token without returning raw token values", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-24T00:00:00.000Z"));
    const fixture = makeTokenAuthorityFixture({
      tokenResponse: {
        access_token: "forced_access",
        refresh_token: "forced_refresh",
        id_token: makeJwt({
          email: "admin@example.com",
          "https://api.openai.com/auth": {
            chatgpt_account_id: "acct_forced"
          }
        }),
        expires_in: 7200
      }
    });
    await fixture.authority.save("chatgpt", {
      auth_id: SHARED_CREDENTIAL_ID,
      access_token: "current_access",
      refresh_token: "current_refresh",
      expires_at: FUTURE,
      status: "active"
    });

    const result = await fixture.authority.refreshNow("chatgpt");

    expect(fixture.fetchMock).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ refresh_available: true });
    expect(JSON.stringify(result)).not.toContain("forced_access");
    expect(JSON.stringify(result)).not.toContain("forced_refresh");
    expect(fixture.db.row(SHARED_CREDENTIAL_ID)).toMatchObject({
      upstream_account_id: "acct_forced",
      upstream_email: "admin@example.com",
      status: "active",
      expires_at: "2026-06-24T02:00:00.000Z",
      last_refresh_at: "2026-06-24T00:00:00.000Z"
    });
  });

  it("rejects a ChatGPT force refresh when no refresh token is stored, without marking reconnect", async () => {
    const fixture = makeTokenAuthorityFixture();
    await fixture.authority.save("chatgpt", {
      auth_id: SHARED_CREDENTIAL_ID,
      access_token: "current_access",
      expires_at: FUTURE,
      status: "active"
    });

    await expect(fixture.authority.refreshNow("chatgpt")).rejects.toMatchObject({ code: "missing_refresh_token" });
    expect(fixture.fetchMock).not.toHaveBeenCalled();
    expect(fixture.db.statusOf(SHARED_CREDENTIAL_ID)).toBe("active");
  });

  it("rejects a successful ChatGPT refresh response without a new access token", async () => {
    const fixture = makeTokenAuthorityFixture({ tokenResponse: { refresh_token: "new_refresh", expires_in: 3600 } });
    await fixture.authority.save("chatgpt", expiredCodexToken());

    await expect(fixture.authority.fresh("chatgpt")).rejects.toMatchObject({ code: "missing_access_token" });
  });

  it.each([
    [400, { error: "refresh_token_expired" }],
    [400, { error: "refresh_token_invalidated" }],
    [400, { error: { code: "refresh_token_reused" } }],
    [400, { error: { code: "refresh_token_expired" } }],
    [400, { error: { code: "refresh_token_invalidated" } }],
    [400, { error: { code: "invalid_grant" } }],
    [401, { error: "unknown_auth_rejection" }]
  ])("persists ChatGPT reconnect status for a terminal OAuth response (%s, %j)", async (refreshStatus, refreshBody) => {
    const fixture = makeTokenAuthorityFixture({ refreshStatus, refreshBody });
    expect((await fixture.raw.save("chatgpt", expiredCodexToken())).ok).toBe(true);
    await expect(fixture.authority.refreshNow("chatgpt")).rejects.toMatchObject({ code: "reauth_required" });
    expect(fixture.db.statusOf(SHARED_CREDENTIAL_ID)).toBe("reauth_required");
    expect(fixture.storage.alarmAt).toBeUndefined();
    await expect(fixture.authority.fresh("chatgpt")).rejects.toMatchObject({ code: "reauth_required" });
    expect(fixture.fetchMock).toHaveBeenCalledTimes(1);
  });

  it("marks Grok reauth_required on terminal invalid_client", async () => {
    const fixture = makeTokenAuthorityFixture({ refreshStatus: 400, refreshBody: { error: "invalid_client" } });
    await fixture.authority.save("grok", grokCredential());

    await expect(fixture.authority.fresh("grok")).rejects.toMatchObject({ code: "reauth_required" });
    expect(fixture.db.statusOf("sub_grok")).toBe("reauth_required");
    expect(fixture.storage.alarmAt).toBeUndefined();
  });

  it("requires one reimport for Grok credentials missing OIDC metadata", async () => {
    const fixture = makeTokenAuthorityFixture();
    await fixture.authority.save("grok", { ...grokCredential(), oidc_client_id: undefined });

    await expect(fixture.authority.fresh("grok")).rejects.toMatchObject({ code: "reauth_required" });
    expect(fixture.fetchMock).not.toHaveBeenCalled();
    expect(fixture.db.statusOf("sub_grok")).toBe("reauth_required");
  });

  it("serves a stored Grok record that still holds fields no longer written", async () => {
    const fixture = makeTokenAuthorityFixture();
    const grok = PROVIDERS[1]!;
    await fixture.storage.put(grok.key, await encryptJson("secret", grok.record({
      capability_source: "grok", email: "grok@example.com", account_ref: "ref_1", expires_at: FUTURE
    })));

    await expect(fixture.authority.fresh("grok")).resolves.toEqual({ access_token: "old_access", upstream_account_id: "ref_1" });
    expect(fixture.fetchMock).not.toHaveBeenCalled();
  });
});

interface TokenAuthorityFixture {
  authority: TokenAuthority;
  raw: TokenAuthority;
  storage: FakeStorage;
  db: TokenAuthorityDatabase;
  fetchMock: ReturnType<typeof vi.fn>;
  notifications: Promise<unknown>[];
}

function makeTokenAuthorityFixture(options: {
  tokenResponse?: Record<string, unknown>;
  refreshStatus?: number;
  refreshBody?: Record<string, unknown>;
  fetch?: typeof fetch;
  notify?: () => Promise<void>;
} = {}): TokenAuthorityFixture {
  const storage = new FakeStorage();
  const db = new TokenAuthorityDatabase();
  onTestFinished(() => db.close());
  const fetchMock = vi.fn(options.fetch ?? (async (_input: RequestInfo | URL, init?: RequestInit) => {
    expect(String(init?.body)).toContain("grant_type=refresh_token");
    return new Response(JSON.stringify(options.refreshBody ?? options.tokenResponse ?? {
      access_token: "refreshed_access",
      refresh_token: "refreshed_refresh",
      expires_in: 3600
    }), {
      status: options.refreshStatus ?? 200,
      headers: { "Content-Type": "application/json" }
    });
  }));
  const env: Env = {
    EGRESS_PROXY_SECRET: "",
    TOKEN_ENCRYPTION_KEY_V1: "secret",
    API_KEY_HASH_PEPPER: "pepper",
    ADMIN_SECRET: "admin-secret",
    ADMIN_DASHBOARD_HOST: "admin.example.test",
    CONSOLE_EMAIL_DOMAIN: "example.com",
    RUNTIME_MCP_ORIGIN: "",
    RUNTIME_CREDENTIALS: undefined as unknown as Env["RUNTIME_CREDENTIALS"],
    RUNTIME_OAUTH: undefined as unknown as Env["RUNTIME_OAUTH"],
    FEISHU_APP_ID: "cli_test",
    FEISHU_APP_SECRET: "test-secret",
    REQUEST_AUDIT_RETENTION_DAYS: "30",
    CREDENTIAL_EVENTS: (options.notify ? { idFromName: (name: string) => name, get: () => ({ publish: options.notify }) } : undefined) as unknown as Env["CREDENTIAL_EVENTS"],
    DB: db.binding,
    TOKEN_AUTHORITY: undefined as unknown as Env["TOKEN_AUTHORITY"]
  };

  vi.stubGlobal("fetch", fetchMock);
  const notifications: Promise<unknown>[] = [];
  const raw = new TokenAuthority({
    storage, waitUntil: (promise: Promise<unknown>) => { notifications.push(promise); }
  } as unknown as DurableObjectState, env);
  return { authority: throwingAuthority(raw), raw, storage, db, fetchMock, notifications };
}

function throwingAuthority(raw: TokenAuthority): TokenAuthority {
  return new Proxy(raw, {
    get(target, property, receiver) {
      const value = Reflect.get(target, property, receiver);
      if (typeof value !== "function") return value;
      return async (...args: unknown[]) => {
        const result: unknown = await (value as (...inner: unknown[]) => Promise<unknown>).apply(target, args);
        if (result && typeof result === "object" && "ok" in result) {
          return readTokenResult(result as TokenResult<unknown>);
        }
        return result;
      };
    }
  }) as TokenAuthority;
}

function expiredCodexToken(access = "old_access", refresh = "old_refresh") {
  return {
    auth_id: SHARED_CREDENTIAL_ID,
    access_token: access,
    refresh_token: refresh,
    expires_at: "2026-06-24T00:00:00.000Z",
    status: "active" as const
  };
}

function holdFetch(
  fixture: TokenAuthorityFixture,
  response: () => Response = () => Response.json({
    access_token: "refreshed_access",
    refresh_token: "refreshed_refresh",
    expires_in: 3600
  })
): { entered: Promise<void>; release: () => void } {
  let releaseFetch: (() => void) | undefined;
  let markEntered: (() => void) | undefined;
  const entered = new Promise<void>((resolve) => { markEntered = resolve; });
  fixture.fetchMock.mockImplementation(async () => {
    markEntered?.();
    await new Promise<void>((resolve) => { releaseFetch = resolve; });
    return response();
  });
  return { entered, release: () => releaseFetch?.() };
}

async function stored(fixture: TokenAuthorityFixture, provider: Provider): Promise<Record<string, unknown>> {
  const encrypted = await fixture.storage.get<TokenCiphertext>(provider.key);
  return decryptJson("secret", encrypted!);
}

function grokCredential(): GrokTokenRecord {
  return {
    account_id: "sub_grok",
    access_token: "old-grok-access",
    refresh_token: "old-grok-refresh",
    oidc_client_id: "grok-client",
    expires_at: "2026-07-26T00:05:00.000Z",
    status: "active"
  };
}

function makeJwt(payload: Record<string, unknown>): string {
  return [
    base64UrlJson({ alg: "none", typ: "JWT" }),
    base64UrlJson(payload),
    ""
  ].join(".");
}

function base64UrlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

class FakeStorage {
  private readonly values = new Map<string, unknown>();
  alarmAt?: number;

  get size(): number {
    return this.values.size;
  }

  async get<T>(key: string): Promise<T | undefined> {
    return this.values.get(key) as T | undefined;
  }

  async put(key: string, value: unknown): Promise<void> {
    this.values.set(key, value);
  }

  async setAlarm(scheduledTime: number): Promise<void> {
    this.alarmAt = scheduledTime;
  }

  async delete(key: string): Promise<boolean> {
    return this.values.delete(key);
  }

  async deleteAlarm(): Promise<void> {
    this.alarmAt = undefined;
  }

  async transaction<T>(closure: (txn: FakeStorage) => Promise<T>): Promise<T> {
    return closure(this);
  }
}

class TokenAuthorityDatabase {
  readonly binding: D1Database;
  private readonly sqlite: DatabaseSync;
  private readonly testDb: TestD1;

  constructor() {
    this.testDb = createTestD1();
    this.binding = this.testDb.binding;
    this.sqlite = this.testDb.sqlite;
    seedCredential(this.sqlite, { id: SHARED_CREDENTIAL_ID, label: "ChatGPT", at: "2026-06-24T00:00:00.000Z" });
    seedCredential(this.sqlite, { id: "sub_grok", capability_source: "grok", at: "2026-06-24T00:00:00.000Z" });
  }

  close(): void {
    this.testDb.close();
  }

  statusOf(id: string): string | undefined {
    return this.row(id)?.status as string | undefined;
  }

  setStatus(id: string, status: string): void {
    this.sqlite.prepare("UPDATE credentials SET status = ? WHERE id = ?").run(status, id);
  }

  row(id: string): Record<string, unknown> | undefined {
    return this.sqlite.prepare("SELECT * FROM credentials WHERE id = ?").get(id) as Record<string, unknown> | undefined;
  }
}
