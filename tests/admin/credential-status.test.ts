import { describe, expect, it, onTestFinished, vi } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { handleRequest } from "../../src/router";
import { seedCredential, seedUser, type CredentialSeed } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const now = new Date("2026-10-06T12:00:00.000Z");
const origin = "https://admin.example.test";
interface StatusPayload {
  actorId: string;
  credentials: Array<{ key: string; state: string; refreshable: boolean; admissionState: "enabled" | "paused" | null; statusLabel: string; tone: string; hint: string | null; expiresAt: string | null; lastRefreshAt: string | null }>;
  revision: string;
}
interface FailurePayload { error: { code: string } }

async function fixture() {
  let atMetadataRead: (() => void) | undefined;
  const db = createTestD1({ onPrepare: sql => {
    if (sql.includes("FROM credentials WHERE kind = 'shared' ORDER BY key")) atMetadataRead?.();
  } });
  onTestFinished(() => db.close());
  const providerFetch = vi.fn(async () => { throw new Error("Status must not probe a provider"); });
  const authority = {
    idFromName: vi.fn(() => { throw new Error("Status must not read provider secrets"); }),
    get: vi.fn(() => { throw new Error("Status must not read provider secrets"); })
  };
  const env = {
    DB: db.binding, CONSOLE_HOST: "admin.example.test", CONSOLE_EMAIL_DOMAIN: "example.test",
    API_KEY_HASH_PEPPER: "synthetic-status-pepper", ADMIN_SECRET: "synthetic-operator",
    TOKEN_AUTHORITY: authority
  } as unknown as Env;
  for (const [id, role] of [["status-admin", "admin"], ["status-member", "user"]] as const) {
    seedUser(db, { id, email: `${id}@example.test`, role, at: now.toISOString() });
  }
  const cookie = async (id: string) => createConsoleSession(env, { id, email: `${id}@example.test`, sessionEpoch: 0 }, now);
  const admin = await cookie("status-admin");
  const member = await cookie("status-member");
  const read = (token: string | null = admin, input: { method?: string; host?: string; headers?: HeadersInit } = {}) => {
    const headers = new Headers(input.headers);
    headers.set("Accept", "application/json");
    if (token) headers.set("Cookie", `__Host-agency-console=${token}`);
    return handleRequest(new Request(`${input.host ?? origin}/admin/credential-status?actorId=spoofed`, { method: input.method ?? "GET", headers }),
      env, { waitUntil: () => {} }, { now: () => now, fetch: providerFetch });
  };
  const seed = (id: string, status: NonNullable<CredentialSeed["status"]>, expires: string | null = null, source: "chatgpt" | "grok" = "chatgpt", lastRefresh: string | null = null) => {
    seedCredential(db, { id, capability_source: source, label: "Private credential label", status,
      expires_at: expires, last_refresh_at: lastRefresh, at: now.toISOString() });
  };
  return { db, env, admin, member, read, seed, providerFetch, authority,
    duringMetadata: (action: () => void) => { atMetadataRead = action; } };
}

describe("administrator credential status metadata", () => {
  it("projects only stored state and the current actor without provider or secret reads", async () => {
    const f = await fixture();
    f.seed("collision", "active", "2026-10-07T12:00:00.000Z", "chatgpt", "2026-10-06T11:30:00.000Z");
    f.seed("team", "reauth_required", null, "grok", "2026-10-06T11:25:00.000Z");
    f.seed("pending", "pending_credential");
    f.seed("expired", "active", now.toISOString());
    f.seed("soon", "active", "2026-10-06T12:05:00.000Z");
    f.seed("revoked", "revoked");
    const response = await f.read();
    const body = await response.json() as StatusPayload;
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(Object.keys(body).sort()).toEqual(["actorId", "credentials", "revision"]);
    expect(body.actorId).toBe("status-admin");
    expect(body.credentials).toEqual([
      { admissionState: "enabled", key: "chatgpt:collision", refreshable: true, state: "active", statusLabel: "已连接", tone: "ok", hint: null, expiresAt: "2026-10-07T12:00:00.000Z", lastRefreshAt: "2026-10-06T11:30:00.000Z" },
      { admissionState: "enabled", key: "chatgpt:expired", refreshable: true, state: "expired", statusLabel: "授权已到期", tone: "bad", hint: null, expiresAt: now.toISOString(), lastRefreshAt: null },
      { admissionState: "enabled", key: "chatgpt:pending", refreshable: false, state: "absent", statusLabel: "授权未完成", tone: "neutral", hint: null, expiresAt: null, lastRefreshAt: null },
      { admissionState: "enabled", key: "chatgpt:revoked", refreshable: false, state: "revoked", statusLabel: "已断开", tone: "neutral", hint: null, expiresAt: null, lastRefreshAt: null },
      { admissionState: "enabled", key: "chatgpt:soon", refreshable: true, state: "expiring_soon", statusLabel: "即将过期", tone: "warn", hint: null, expiresAt: "2026-10-06T12:05:00.000Z", lastRefreshAt: null },
      { admissionState: null, key: "grok:team", refreshable: false, state: "reauth_required", statusLabel: "需要重新连接", tone: "bad", hint: "请重新登录。登录完成前，客户端不能使用这个连接。", expiresAt: null, lastRefreshAt: "2026-10-06T11:25:00.000Z" }
    ]);
    expect(typeof body.revision).toBe("string");
    const again = await (await f.read()).json() as StatusPayload;
    expect(again.revision === body.revision).toBe(true);
    f.db.sqlite.prepare("UPDATE credentials SET status='reauth_required' WHERE id='collision'").run();
    const changed = await (await f.read()).json() as StatusPayload;
    expect(changed.revision === body.revision).toBe(false);
    expect(f.providerFetch.mock.calls.length).toBe(0);
    expect(f.authority.idFromName.mock.calls.length + f.authority.get.mock.calls.length).toBe(0);
  });

  it.each(["chatgpt", "grok"] as const)("updates %s expiry and refresh dates, including date-only revision changes", async source => {
    const f = await fixture();
    f.seed("dates", "active", "2026-10-07T12:00:00.000Z", source, "2026-10-06T10:00:00.000Z");
    const initial = await (await f.read()).json() as StatusPayload;
    const expiresAt = "2026-10-08T12:00:00.000Z";
    f.db.sqlite.prepare(`UPDATE credentials SET expires_at=? WHERE id='dates'`).run(expiresAt);
    const expiryChanged = await (await f.read()).json() as StatusPayload;
    expect(expiryChanged.credentials[0]?.state).toBe("active");
    expect(expiryChanged.credentials[0]?.expiresAt).toBe(expiresAt);
    expect(expiryChanged.revision === initial.revision).toBe(false);
    const lastRefreshAt = "2026-10-06T11:55:00.000Z";
    f.db.sqlite.prepare(`UPDATE credentials SET last_refresh_at=? WHERE id='dates'`).run(lastRefreshAt);
    const refreshChanged = await (await f.read()).json() as StatusPayload;
    expect(refreshChanged.credentials[0]?.state).toBe("active");
    expect(refreshChanged.credentials[0]?.expiresAt).toBe(expiresAt);
    expect(refreshChanged.credentials[0]?.lastRefreshAt).toBe(lastRefreshAt);
    expect(refreshChanged.revision === expiryChanged.revision).toBe(false);
    expect(Object.keys(refreshChanged.credentials[0]!).sort()).toEqual(["admissionState", "expiresAt", "hint", "key", "lastRefreshAt", "refreshable", "state", "statusLabel", "tone"]);
    expect(f.providerFetch.mock.calls.length).toBe(0);
    expect(f.authority.idFromName.mock.calls.length + f.authority.get.mock.calls.length).toBe(0);
  });

  it("distinguishes a successfully read empty inventory from unavailable metadata", async () => {
    const f = await fixture();
    const empty = await f.read();
    expect(empty.status).toBe(200);
    expect((await empty.json() as StatusPayload).credentials).toEqual([]);
    f.seed("present", "active");
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    const failure = f.db.failReads("credentials");
    const failed = await f.read(f.admin, { headers: { "X-Client-Request-Id": "fixture-caller-reference" } });
    const body = await failed.json() as FailurePayload;
    expect(failure.fired).toBeGreaterThan(0);
    expect(failed.status).toBe(500);
    expect(Object.keys(body)).toEqual(["error"]);
    expect(body.error.code).toBe("internal_error");
    expect(failed.headers.get("x-request-id")).toBe("fixture-caller-reference");
    const reference = failed.headers.get("x-relay-error-id");
    expect(reference).toMatch(/^[0-9a-f-]{36}$/);
    expect(log.mock.calls.flat().map(line => JSON.parse(line))).toEqual([{
      event: "internal_error_redacted", category: "internal_error", stage: "request_dispatch", error_id: reference, error_kind: "unknown"
    }]);
    expect(JSON.stringify([body, [...failed.headers]])).not.toContain(failure.message);
    failure.restore();
    const recovered = await f.read();
    expect(recovered.status).toBe(200);
    expect((await recovered.json() as StatusPayload).credentials.map(account => account.key)).toEqual(["chatgpt:present"]);
  });

  it("rejects an oversized inventory instead of publishing a truncated success", async () => {
    const f = await fixture();
    for (let index = 0; index < 1001; index++) f.seed(`account-${index}`, "active");
    const response = await f.read();
    const body = await response.json() as FailurePayload;
    expect(response.status).toBe(503);
    expect(Object.keys(body)).toEqual(["error"]);
    expect(body.error.code).toBe("credential_status_unavailable");
  });

  it("does not treat an unsuccessful D1 result envelope as a successfully empty inventory", async () => {
    const f = await fixture();
    const actual = f.env.DB;
    f.env.DB = new Proxy(actual, { get(target, property) {
      if (property !== "prepare") {
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      }
      return (sql: string) => {
        const statement = target.prepare(sql);
        if (!sql.includes("FROM credentials WHERE kind = 'shared' ORDER BY key")) return statement;
        return new Proxy(statement, { get(bound, method) {
          if (method === "all") return async () => ({ ...await bound.all(), success: false });
          const value = Reflect.get(bound, method);
          return typeof value === "function" ? value.bind(bound) : value;
        } });
      };
    } });
    const response = await f.read();
    const body = await response.json() as FailurePayload;
    expect(response.status).toBe(503);
    expect(Object.keys(body)).toEqual(["error"]);
    expect(body.error.code).toBe("credential_status_unavailable");
  });

  it("denies members and sessions missing from the request", async () => {
    const f = await fixture();
    for (const token of [f.member, null]) {
      const response = await f.read(token);
      expect(response.status).toBe(403);
      expect(Object.keys(await response.json() as FailurePayload)).toEqual(["error"]);
    }
    expect(f.providerFetch.mock.calls.length).toBe(0);
  });

  it("does not accept the operator bearer or non-GET reads as browser admin authority", async () => {
    const f = await fixture();
    for (const [response, status] of [
      [await f.read(null, { headers: { Authorization: `Bearer ${f.env.ADMIN_SECRET}` } }), 403],
      // The operator API host has no console status route at all.
      [await f.read(null, { host: "https://api.trustedtunnel.app", headers: { Authorization: `Bearer ${f.env.ADMIN_SECRET}` } }), 404],
      [await f.read(f.admin, { method: "POST", headers: { Origin: origin } }), 404]
    ] as const) {
      expect(response.status).toBe(status);
      expect(Object.keys(await response.json() as FailurePayload)).toEqual(["error"]);
    }
  });

  const transitions = ["expired", "demoted", "mailbox-migrated", "disabled"] as const;
  function invalidate(f: Awaited<ReturnType<typeof fixture>>, transition: typeof transitions[number]) {
    if (transition === "expired") f.db.sqlite.prepare("UPDATE console_sessions SET expires_at=? WHERE user_id='status-admin'").run(now.toISOString());
    if (transition === "demoted") f.db.sqlite.prepare("UPDATE users SET role='user' WHERE id='status-admin'").run();
    if (transition === "mailbox-migrated") f.db.sqlite.prepare("UPDATE users SET email='renamed@example.test', console_session_epoch=console_session_epoch+1 WHERE id='status-admin'").run();
    if (transition === "disabled") f.db.sqlite.prepare("UPDATE users SET status='disabled', console_session_epoch=console_session_epoch+1 WHERE id='status-admin'").run();
  }

  it.each(transitions)("rejects an already %s session through current SQL authority", async transition => {
    const f = await fixture();
    f.seed("private", "active");
    invalidate(f, transition);
    const response = await f.read();
    expect(response.status).toBe(403);
    expect(Object.keys(await response.json() as FailurePayload)).toEqual(["error"]);
  });

  it.each(transitions)("does not return a captured admin projection after %s during its metadata read", async transition => {
    const f = await fixture();
    f.seed("private", "active");
    f.duringMetadata(() => invalidate(f, transition));
    const response = await f.read();
    const body = await response.json() as FailurePayload;
    expect(response.status).toBe(403);
    expect(Object.keys(body)).toEqual(["error"]);
    expect(body.error.code).toBe("console_identity_changed");
  });
});


it("publishes administrative pause independently of health and includes it in the metadata revision", async () => {
  const f = await fixture();
  f.seed("same-id", "reauth_required"); f.seed("grok-id", "active", null, "grok");
  const enabled = await (await f.read()).json() as StatusPayload;
  f.db.sqlite.exec("UPDATE credentials SET admission_state='paused' WHERE id='same-id'");
  const paused = await (await f.read()).json() as StatusPayload;
  expect(paused.credentials.find(row => row.key === "chatgpt:same-id")).toMatchObject({state:"reauth_required",admissionState:"paused"});
  expect(paused.credentials.find(row => row.key === "grok:grok-id")).toMatchObject({state:"active",admissionState:null});
  expect(paused.revision).not.toBe(enabled.revision);
  expect(f.providerFetch).not.toHaveBeenCalled();
});
