import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { expect, onTestFinished, vi, type Mock } from "vitest";
import { hmacSha256Hex, keyPrefix } from "../../src/crypto";
import { HttpError } from "../../src/errors";
import { handleRequest } from "../../src/router";
import { seedIdentityVersions } from "../support/identity-version";
import type { CredentialTokenInput, CredentialTokenRecord, FreshAccessToken } from "../../src/auth/token-records";
import type { CapabilitySource } from "../../src/auth/credential-policy";
import type { AppDependencies } from "../../src/types";
import type { MediaUsageSummaryRow, UsageSummaryRow } from "../../src/usage/types";

/** A ledger row as seeded: the owner's kind and name come from the seeded account. */
export type UsageSeed<T> = Omit<T, "account_kind" | "display_name">;
import { codexAccountResponses } from "../fixtures/codex-account";
import { seedCredential, seedKey, seedUser } from "../support/rows";
import { egressProxyTo } from "../support/upstream";
import { createTestD1, type ReadFailure, type TestD1 } from "../support/sqlite-d1";

/** The shared ChatGPT credential every router fixture starts with. */
export const SHARED_CREDENTIAL_ID = "shared_default";

export interface Fixture {
  env: Env;
  db: RouterTestDatabase;
  tokenAuthority: FakeTokenAuthority;
  accountResponses: Map<string, unknown>;
  fetchCalls: Array<{
    url: string;
    method: string;
    authorization: string | null;
    headers: Headers;
    body: Record<string, unknown>;
    rawBody: Uint8Array;
  }>;
  ctx: FakeExecutionContext;
  deps: AppDependencies;
}

export interface FixtureOptions {
  env?: Partial<Env>;
  requestAuditSchema?: "full" | "missing";
  usageSchema?: "full" | "missing";
  /** Runs before every write statement, after the fixture's own hooks. */
  beforeRun?: (sql: string) => void | Promise<void>;
}

const fixtureEnvBindings = {
  EGRESS_PROXY_SECRET: "egress-secret",
  TOKEN_ENCRYPTION_KEY_V1: "secret",
  API_KEY_HASH_PEPPER: "pepper",
  ADMIN_SECRET: "admin-secret",
  CONSOLE_HOST: "admin.example.test",
  CONSOLE_EMAIL_DOMAIN: "example.com",
  RUNTIME_MCP_ORIGIN: "",
  RUNTIME_CREDENTIALS: undefined as unknown as Env["RUNTIME_CREDENTIALS"],
  RUNTIME_OAUTH: undefined as unknown as Env["RUNTIME_OAUTH"],
  FEISHU_APP_ID: "cli_test",
  FEISHU_APP_SECRET: "test-secret",
  REQUEST_AUDIT_RETENTION_DAYS: "30",
  CREDENTIAL_EVENTS: undefined as unknown as Env["CREDENTIAL_EVENTS"]
} satisfies Omit<Env, "DB" | "TOKEN_AUTHORITY">;

function fixtureEnv(
  db: RouterTestDatabase,
  tokenAuthority: FakeTokenAuthority,
  overrides: Partial<Env> | undefined
): Env {
  const env: Env = {
    ...fixtureEnvBindings,
    DB: db.binding,
    TOKEN_AUTHORITY: new FakeDurableObjectNamespace(tokenAuthority) as unknown as Env["TOKEN_AUTHORITY"]
  };
  return overrides === undefined ? env : Object.assign(env, overrides);
}

export function makeFixture(options: FixtureOptions = {}): Fixture {
  const db = new RouterTestDatabase(
    options.requestAuditSchema ?? "full",
    options.usageSchema ?? "full",
    options.beforeRun
  );
  onTestFinished(() => db.close());
  const tokenAuthority = new FakeTokenAuthority(db);
  const accountResponses = codexAccountResponses();
  const fetchCalls: Fixture["fetchCalls"] = [];
  const env = fixtureEnv(db, tokenAuthority, options.env);
  const deps: AppDependencies = {
    fetch: async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      const rawBody = init?.body === undefined
        ? new Uint8Array()
        : new Uint8Array(await new Response(init.body).arrayBuffer());
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(new TextDecoder().decode(rawBody)) as Record<string, unknown>;
      } catch {
        // The upstream fixture accepts opaque hostile input; individual tests own the response semantics.
      }
      fetchCalls.push({
        url,
        method: init?.method ?? "GET",
        authorization: headers.get("Authorization"),
        headers,
        body,
        rawBody
      });
      if (new URL(url).pathname === "/healthz") {
        return new Response(null, { status: 200 });
      }
      const accountResponse = accountResponses.get(new URL(url).pathname);
      if (accountResponse !== undefined) {
        return Response.json(accountResponse);
      }
      if (new URL(url).pathname.endsWith("/models")) {
        return new Response('{"models":[{"slug":"upstream-model"}]}', {
          status: 200,
          headers: { "Content-Type": "application/json", ETag: '"upstream-models"' }
        });
      }
      if (body.input === "with-usage") {
        return new Response([
          "event: response.completed",
          "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_usage\",\"object\":\"response\",\"model\":\"gpt-5.4\",\"usage\":{\"input_tokens\":23,\"input_tokens_details\":{\"cached_tokens\":3},\"output_tokens\":178,\"output_tokens_details\":{\"reasoning_tokens\":163},\"total_tokens\":201}}}",
          ""
        ].join("\n"), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" }
        });
      }
      if (body.input === "stream-usage") {
        return new Response(new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode("event: response.created\ndata: {\"type\":\"response.created\"}\n\n"));
            controller.enqueue(encoder.encode(`${[
              "event: response.completed",
              "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_stream_usage\",\"object\":\"response\",\"model\":\"gpt-5.4\",\"usage\":{\"input_tokens\":11,\"input_tokens_details\":{\"cached_tokens\":4},\"output_tokens\":13,\"output_tokens_details\":{\"reasoning_tokens\":5},\"total_tokens\":24}}}"
            ].join("\n")}\n\n`));
            controller.close();
          }
        }), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" }
        });
      }
      if (body.input === "stream-duplicate-usage") {
        return new Response(new ReadableStream({
          start(controller) {
            const encoder = new TextEncoder();
            controller.enqueue(encoder.encode("event: response.created\ndata: {\"type\":\"response.created\"}\n\n"));
            const completed = `${[
              "event: response.completed",
              "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_stream_usage\",\"object\":\"response\",\"model\":\"gpt-5.4\",\"usage\":{\"input_tokens\":11,\"input_tokens_details\":{\"cached_tokens\":4},\"output_tokens\":13,\"output_tokens_details\":{\"reasoning_tokens\":5},\"total_tokens\":24}}}"
            ].join("\n")}\n\n`;
            controller.enqueue(encoder.encode(completed));
            controller.enqueue(encoder.encode(completed));
            controller.close();
          }
        }), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" }
        });
      }
      if (body.input === "stream-cancel-before-completed") {
        return new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode("event: response.created\ndata: {\"type\":\"response.created\"}\n\n"));
          },
          cancel() {
            return undefined;
          }
        }), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" }
        });
      }
      if (body.input === "audit-secret-prompt") {
        return new Response([
          "event: response.completed",
          "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_audit_secret\",\"object\":\"response\",\"output_text\":\"audit-secret-output\"}}",
          ""
        ].join("\n"), {
          status: 200,
          headers: { "Content-Type": "text/event-stream" }
        });
      }
      return new Response([
        "event: response.completed",
        "data: {\"type\":\"response.completed\",\"response\":{\"id\":\"resp_sse\",\"object\":\"response\"}}",
        ""
      ].join("\n"), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" }
      });
    },
    now: () => new Date("2026-06-24T00:00:00.000Z"),
    sleep: async () => undefined
  };
  // Whichever egress an origin uses, the request reaches deps.fetch as the real upstream request,
  // resolved per call so tests may replace it.
  if (!("EGRESS_PROXY" in (options.env ?? {}))) {
    env.EGRESS_PROXY = egressProxyTo((input, init) => deps.fetch(input, init)).EGRESS_PROXY;
  }
  return { env, db, tokenAuthority, accountResponses, fetchCalls, ctx: new FakeExecutionContext(), deps };
}

export async function createUser(fixture: Fixture, email: string): Promise<{ user: { id: string } }> {
  const response = await admin(fixture, "https://api.trustedtunnel.app/admin/users", {
    method: "POST",
    body: { email }
  });
  expect(response.status).toBe(201);
  return response.json();
}

/** Issues a key through the operator seam with one binding per grant: the shared fixture connection of each provider. */
export async function createKey(fixture: Fixture, userId: string, grants: string[]): Promise<{ api_key: string; key: { id: string; key_prefix: string; key_hash?: string } }> {
  fixture.db.ensureCredentialsForScopes(grants);
  if (grants.includes("surface:xai")) {
    await fixture.env.DB.prepare("INSERT OR IGNORE INTO xai_connection_access (user_id,credential_id,updated_at) VALUES (?, 'sub_grok_test', ?)").bind(userId, fixture.deps.now().toISOString()).run();
  }
  const credential_bindings = grants.map((grant) => ({
    surface_grant: grant,
    credential_id: grant === "surface:codex" ? SHARED_CREDENTIAL_ID : "sub_grok_test"
  }));
  const response = await admin(fixture, `https://api.trustedtunnel.app/admin/users/${userId}/keys`, {
    method: "POST",
    body: { name: "Fixture key", grants, credential_bindings }
  });
  expect(response.status).toBe(201);
  return response.json() as Promise<{ api_key: string; key: { id: string; key_prefix: string; key_hash?: string } }>;
}


export async function importSharedCredential(fixture: Fixture): Promise<void> {
  fixture.db.ensureCredentialsForScopes(["surface:codex"]);
  const response = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials/shared_default/import", {
    method: "POST",
    body: {
      access_token: "shared_access",
      expires_at: "2026-06-24T12:00:00.000Z",
      upstream_account_id: "acct_shared"
    }
  });
  expect(response.status).toBe(201);
}


/** The client key of a Grok fixture. */
export const GROK_RELAY_KEY = "cfwd_grok_plan_test_secret";
const GROK_FIXTURE_NOW = "2026-07-23T00:00:00.000Z";

export interface GrokFixture extends Fixture {
  /** The upstream every Grok and xAI request reaches. */
  fetchMock: Mock<typeof fetch>;
  /** How often a Grok credential slot was resolved. */
  slotResolveCount(): number;
}

/**
 * Member `user_grok` holds key `key_grok` (secret GROK_RELAY_KEY) with `scopes`. Each Grok or xAI
 * surface is bound to the active Grok connection `sub_grok_prod`, whose slot holds the provider
 * token `grok-production-provider-secret`; an xAI grant also gets that connection's xAI access.
 */
export async function makeGrokFixture(
  upstream: typeof fetch,
  scopes: readonly string[] = ["surface:grok"],
  options: Pick<FixtureOptions, "beforeRun"> = {}
): Promise<GrokFixture> {
  const fixture = makeFixture(options);
  const fetchMock = vi.fn(upstream);
  fixture.deps.fetch = fetchMock;
  fixture.deps.now = () => new Date(GROK_FIXTURE_NOW);
  const at = GROK_FIXTURE_NOW;
  seedUser(fixture.db, { id: "user_grok", email: "grok@example.com", at });
  seedCredential(fixture.db, {
    id: "sub_grok_prod",
    capability_source: "grok",
    label: "grok",
    expires_at: "2099-01-01T00:00:00.000Z",
    at
  });
  // The database admits an xAI binding only for a member already granted the connection.
  if (scopes.includes("surface:xai")) {
    fixture.db.sqlite.prepare("INSERT INTO xai_connection_access (user_id, credential_id, updated_at) VALUES ('user_grok', 'sub_grok_prod', ?)").run(at);
  }
  const grokSurfaces = scopes.filter((scope) => scope === "surface:grok" || scope === "surface:xai");
  seedKey(fixture.db, {
    id: "key_grok",
    user_id: "user_grok",
    key_prefix: keyPrefix(GROK_RELAY_KEY),
    key_hash: await hmacSha256Hex(fixture.env.API_KEY_HASH_PEPPER, GROK_RELAY_KEY),
    last_used_at: at,
    at,
    bindings: Object.fromEntries(grokSurfaces.map((scope) => [scope, "sub_grok_prod"]))
  });
  fixture.tokenAuthority.currentName = "sub_grok_prod";
  await fixture.tokenAuthority.save("grok", "sub_grok_prod", {
    access_token: "grok-production-provider-secret",
    refresh_token: "refresh",
    expires_at: "2099-01-01T00:00:00.000Z",
    status: "active"
  });
  return { ...fixture, fetchMock, slotResolveCount: () => fixture.tokenAuthority.grokSlotResolutions };
}

export const DASHBOARD_ADMIN_ID = "usr_dashboard_admin";
export const DASHBOARD_ADMIN_EMAIL = "operator@example.com";

export function seedDashboardAdmin(fixture: Fixture): void {
  if (fixture.db.users.has(DASHBOARD_ADMIN_ID)) return;
  seedUser(fixture.db, { id: DASHBOARD_ADMIN_ID, email: DASHBOARD_ADMIN_EMAIL, role: "admin" });
}

export async function admin(fixture: Fixture, url: string, input: { method: string; body?: unknown }): Promise<Response> {
  if (new URL(url).hostname === fixture.env.CONSOLE_HOST) {
    seedDashboardAdmin(fixture);
    const headers: Record<string, string> = {
      Cookie: `__Host-agency-console=${await consoleCookie(fixture, DASHBOARD_ADMIN_EMAIL)}`,
      "Content-Type": "application/json"
    };
    if (input.method !== "GET" && input.method !== "HEAD") {
      headers.Origin = `https://${fixture.env.CONSOLE_HOST}`;
    }
    return handleRequest(new Request(url, {
      method: input.method,
      headers,
      body: input.body === undefined ? undefined : JSON.stringify(input.body)
    }), fixture.env, fixture.ctx, fixture.deps);
  }

  return handleRequest(new Request(url, {
    method: input.method,
    headers: {
      "Authorization": "Bearer admin-secret",
      "Content-Type": "application/json"
    },
    body: input.body === undefined ? undefined : JSON.stringify(input.body)
  }), fixture.env, fixture.ctx, fixture.deps);
}

/** A console form post as the browser sends it: urlencoded, same-origin, asking for HTML. */
export async function adminForm(fixture: Fixture, url: string, body: URLSearchParams, headers: Record<string, string> = {}): Promise<Response> {
  seedDashboardAdmin(fixture);
  return handleRequest(new Request(url, {
    method: "POST",
    headers: {
      Cookie: `__Host-agency-console=${await consoleCookie(fixture, DASHBOARD_ADMIN_EMAIL)}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Accept": "text/html,application/xhtml+xml",
      "Origin": new URL(url).origin,
      ...headers
    },
    body: body.toString()
  }), fixture.env, fixture.ctx, fixture.deps);
}

export async function consoleCookie(
  fixture: Fixture,
  email: string,
  options: { expired?: boolean } = {}
): Promise<string> {
  const { resolveConsolePrincipal } = await import("../../src/auth/principal");
  const { createConsoleSession } = await import("../../src/auth/console-session");
  const principal = await resolveConsolePrincipal(fixture.env, email, fixture.deps.now());
  const now = options.expired ? new Date(fixture.deps.now().getTime() - 9 * 60 * 60 * 1000) : fixture.deps.now();
  return createConsoleSession(fixture.env, principal, now);
}

export class FakeExecutionContext {
  private readonly promises: Promise<unknown>[] = [];

  waitUntil(promise: Promise<unknown>): void {
    this.promises.push(promise);
  }

  async flush(): Promise<void> {
    let completed = 0;
    while (completed < this.promises.length) {
      const pending = this.promises.slice(completed);
      completed = this.promises.length;
      await Promise.all(pending);
    }
  }
}

export class FakeTokenAuthority {
  savedToken?: CredentialTokenRecord;
  revoked = false;
  refreshCalls = 0;
  grokSlotResolutions = 0;
  readonly names: string[] = [];
  readonly grokTokensByName = new Map<string, {
    credential?: Record<string, unknown>;
    revoked: boolean;
  }>();
  currentName = SHARED_CREDENTIAL_ID;

  constructor(private readonly db: RouterTestDatabase) {}

  async save(kind: CapabilitySource, id: string, record: CredentialTokenInput): Promise<{ ok: true; value: null }> {
    if (kind === "grok") {
      const slot = this.grokTokenSlot();
      slot.credential = { ...record, credential_id: id, capability_source: kind };
      slot.revoked = false;
      return { ok: true, value: null };
    }
    const token: CredentialTokenRecord = { ...record, credential_id: id, capability_source: kind };
    this.savedToken = token;
    this.revoked = false;
    const existing = this.db.credentials.get(id);
    this.db.seedChatGptCredential({
      id,
      kind: "shared",
      upstream_email: token.upstream_email ?? null,
      upstream_account_id: token.upstream_account_id ?? null,
      status: token.status,
      expires_at: token.expires_at ?? null,
      last_refresh_at: token.last_refresh_at ?? null,
      created_at: existing?.created_at ?? "2026-06-24T00:00:00.000Z",
      updated_at: "2026-06-24T00:00:00.000Z"
    });
    return { ok: true, value: null };
  }

  /** The provider of the credential this stub was last addressed by, as its D1 row names it. */
  private kind(): CapabilitySource {
    const row = this.db.sqlite.prepare("SELECT capability_source FROM credentials WHERE id = ?").get(this.currentName) as
      { capability_source: CapabilitySource } | undefined;
    return row?.capability_source ?? (this.grokTokensByName.has(this.currentName) ? "grok" : "chatgpt");
  }

  async fresh(): Promise<{ ok: true; value: FreshAccessToken }> {
    if (this.kind() === "grok") {
      this.grokSlotResolutions += 1;
      const slot = this.grokTokenSlot();
      if (!slot.credential) {
        throw new HttpError(401, "Grok credential has no token", "authentication_error", "missing_credential_token");
      }
      if (slot.revoked) {
        throw new HttpError(401, "Grok credential is not active", "authentication_error", "credential_inactive");
      }
      return {
        ok: true,
        value: {
          access_token: String(slot.credential.access_token),
          ...(slot.credential.upstream_account_id ? { upstream_account_id: String(slot.credential.upstream_account_id) } : {})
        }
      };
    }
    if (this.revoked || !this.savedToken) {
      throw new HttpError(401, "ChatGPT credential is not active", "authentication_error", "credential_inactive");
    }
    if (this.savedToken.status === "reauth_required") {
      throw new HttpError(401, "ChatGPT credential requires reauthorization", "authentication_error", "reauth_required");
    }
    return {
      ok: true as const,
      value: {
        access_token: this.savedToken.access_token,
        upstream_account_id: this.savedToken.upstream_account_id
      }
    };
  }

  async refreshNow(): Promise<{ ok: true; value: { refresh_available: boolean } }> {
    if (this.kind() === "grok") {
      const slot = this.grokTokenSlot();
      if (!slot.credential) {
        throw new HttpError(401, "Grok credential has no token", "authentication_error", "missing_credential_token");
      }
      slot.credential = {
        ...slot.credential,
        access_token: "refreshed_subscription_access",
        last_refresh_at: "2026-06-24T00:00:00.000Z"
      };
      return { ok: true, value: { refresh_available: Boolean(slot.credential.refresh_token) } };
    }
    if (this.revoked || !this.savedToken) {
      throw new HttpError(401, "ChatGPT credential is not active", "authentication_error", "credential_inactive");
    }
    if (!this.savedToken.refresh_token) {
      throw new HttpError(401, "ChatGPT credential has no refresh token", "authentication_error", "missing_refresh_token");
    }
    this.refreshCalls += 1;
    this.savedToken = {
      ...this.savedToken,
      access_token: "refreshed_access",
      refresh_token: "refreshed_refresh",
      expires_at: "2026-06-24T01:00:00.000Z",
      last_refresh_at: "2026-06-24T00:00:00.000Z",
      status: "active"
    };
    this.db.updateChatGptCredential({
      status: "active",
      expires_at: this.savedToken.expires_at,
      last_refresh_at: this.savedToken.last_refresh_at,
      updated_at: "2026-06-24T00:00:00.000Z"
    });
    return { ok: true as const, value: { refresh_available: true } };
  }

  /** A test may name the provider when it revokes without addressing a credential first. */
  async revoke(kind: CapabilitySource = this.kind()): Promise<void> {
    if (kind === "grok") {
      this.grokTokenSlot().revoked = true;
      return;
    }
    this.revoked = true;
  }

  private grokTokenSlot() {
    let slot = this.grokTokensByName.get(this.currentName);
    if (!slot) {
      slot = { revoked: false };
      this.grokTokensByName.set(this.currentName, slot);
    }
    return slot;
  }
}

class FakeDurableObjectNamespace {
  constructor(private readonly stub: FakeTokenAuthority) {}

  idFromName(name: string): DurableObjectId {
    return {
      name,
      toString: () => name,
      equals: (other: DurableObjectId) => other.toString() === name
    };
  }

  get(id: DurableObjectId) {
    const name = id.toString();
    this.stub.names.push(name);
    this.stub.currentName = name;
    return this.stub;
  }
}

export class RouterTestDatabase {
  readonly binding: D1Database;
  readonly preparedSql: string[] = [];
  apiKeyTouchBarrier?: Promise<void>;
  readonly sqlite: DatabaseSync;
  private readonly testDb: TestD1;

  constructor(
    requestAuditSchema: "full" | "missing" = "full",
    usageSchema: "full" | "missing" = "full",
    beforeRun?: (sql: string) => void | Promise<void>
  ) {
    this.testDb = createTestD1({
      onPrepare: (sql) => this.preparedSql.push(sql),
      beforeRun: async (sql) => {
        if (sql.replace(/\s+/g, " ").trim().startsWith("UPDATE api_keys SET last_used_at")) {
          await this.apiKeyTouchBarrier;
        }
        await beforeRun?.(sql);
      }
    });
    this.binding = this.testDb.binding;
    this.sqlite = this.testDb.sqlite;
    seedIdentityVersions(this.sqlite);
    // Production defaults stay at zero. Proxy fixtures inherit a finite allowance so
    // existing client tests can pass issuance and admission.
    this.sqlite.prepare(
      "UPDATE organization_surface_credit_defaults SET monthly_allowance = 1000000"
    ).run();
    if (requestAuditSchema === "missing") {
      this.sqlite.exec("DROP TABLE request_audit");
    }
    if (usageSchema === "missing") {
      // An unavailable ledger takes its writers with it; the audit insert itself still commits.
      this.sqlite.exec("DROP TRIGGER response_usage; DROP TRIGGER video_start_usage; DROP TRIGGER video_terminal_usage; DROP TABLE usage_daily; DROP TABLE media_usage_daily");
    }
  }

  close(): void {
    this.testDb.close();
  }

  /** See TestD1.failReads. */
  failReads(table: string, options?: { message?: string; times?: number }): ReadFailure {
    return this.testDb.failReads(table, options);
  }

  forgetIdentityVersions(): void {
    this.sqlite.prepare("DELETE FROM upstream_identity_version").run();
  }

  get users(): Map<string, Record<string, unknown>> {
    return this.tableMap("users", (row) => String(row.id));
  }

  get apiKeys(): Map<string, Record<string, unknown>> {
    return this.tableMap("api_keys", (row) => String(row.id));
  }

  /** Every provider's credentials, by id. */
  get credentials(): Map<string, Record<string, unknown>> {
    return this.tableMap("credentials", (row) => String(row.id));
  }

  get audit(): Array<Record<string, unknown>> {
    return this.tableRows("request_audit");
  }

  get usageDaily(): Map<string, Record<string, unknown>> {
    return this.tableMap("usage_daily", (row) => [
      row.user_id,
      row.day,
      row.plan_id,
      row.response_model
    ].map(String).join(":"));
  }

  get videoJobs(): Array<Record<string, unknown>> {
    return this.tableRows("video_jobs");
  }

  get fileOwners(): Array<Record<string, unknown>> {
    return this.tableRows("xai_file_owners");
  }

  get mediaUsageDaily(): Array<Record<string, unknown>> {
    return this.tableRows("media_usage_daily");
  }

  /** The sum of one media_usage_daily column over every row. */
  mediaTotal(column: string): number {
    const row = this.sqlite.prepare(`SELECT COALESCE(SUM(${column}), 0) AS value FROM media_usage_daily`).get() as { value: number };
    return Number(row.value);
  }

  /** Makes every later `statement` on `table` fail inside the database, as a failed D1 write does. */
  failWrites(statement: "INSERT" | "UPDATE" | "DELETE", table: string): void {
    this.sqlite.exec(
      `CREATE TRIGGER fail_${statement.toLowerCase()}_${table} BEFORE ${statement} ON ${table}
       BEGIN SELECT RAISE(FAIL, 'injected database failure'); END`
    );
  }

  /** Every recorded change, with `subjects` as the "type:id" objects it names. */
  get controlChanges(): Array<Record<string, unknown> & { subjects: string[] }> {
    return this.tableRows("control_changes").map(row => ({
      ...row, subjects: (JSON.parse(String(row.subjects)) as Array<[string, string]>).map(([type, id]) => `${type}:${id}`)
    }));
  }

  get surfaceCreditPolicies(): Map<string, Record<string, unknown>> {
    return this.tableMap("user_surface_credit_policies", (row) =>
      `${String(row.user_id)}:${String(row.surface_grant)}`
    );
  }

  /** A key's grants: its binding rows, in grant order. */
  keyGrants(id: string): string[] {
    return (this.sqlite.prepare("SELECT surface_grant FROM api_key_surface_credentials WHERE api_key_id = ? ORDER BY surface_grant")
      .all(id) as Array<{ surface_grant: string }>).map(row => row.surface_grant);
  }

  ensureCredentialsForScopes(scopes: readonly string[]): void {
    if (scopes.includes("surface:codex") && !this.credentials.has(SHARED_CREDENTIAL_ID)) {
      this.seedChatGptCredential({
        id: SHARED_CREDENTIAL_ID,
        kind: "shared",
        upstream_email: null,
        upstream_account_id: null,
        status: "pending_credential",
        expires_at: null,
        last_refresh_at: null,
        created_at: "2026-06-24T00:00:00.000Z",
        updated_at: "2026-06-24T00:00:00.000Z"
      });
    }
    if (scopes.some((scope) => scope === "surface:grok" || scope === "surface:xai")
      && !this.credentials.has("sub_grok_test")) {
      seedCredential(this, {
        id: "sub_grok_test",
        capability_source: "grok",
        label: "Grok test",
        status: "pending_credential",
        at: "2026-06-24T00:00:00.000Z"
      });
    }
  }

  seedChatGptCredential(row: Record<string, unknown>): void {
    this.sqlite.prepare(
      `INSERT INTO credentials
         (id, kind, upstream_email, upstream_account_id, status, expires_at, last_refresh_at, created_at, updated_at, capability_source, label)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'chatgpt', 'ChatGPT')
       ON CONFLICT(id) DO UPDATE SET
         upstream_email = excluded.upstream_email,
         upstream_account_id = excluded.upstream_account_id,
         status = excluded.status,
         expires_at = excluded.expires_at,
         last_refresh_at = excluded.last_refresh_at,
         updated_at = excluded.updated_at`
    ).run(...sqliteValues(
      row.id,
      row.kind,
      row.upstream_email,
      row.upstream_account_id,
      row.status,
      row.expires_at,
      row.last_refresh_at,
      row.created_at,
      row.updated_at
    ));
  }

  updateChatGptCredential(input: {
    status: string;
    expires_at: string | null | undefined;
    last_refresh_at: string | null | undefined;
    updated_at: string;
  }): void {
    this.sqlite.prepare(
      `UPDATE credentials
       SET status = ?, expires_at = ?, last_refresh_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      input.status,
      input.expires_at ?? null,
      input.last_refresh_at ?? null,
      input.updated_at,
      SHARED_CREDENTIAL_ID
    );
  }

  updateCredentialStatus(id: string, status: string, expiresAt: string): void {
    this.sqlite.prepare(
      `UPDATE credentials
       SET status = ?, expires_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(status, expiresAt, "2026-06-24T00:00:00.000Z", id);
  }

  /** Every request is recorded under the key that authenticated it and the connection it used. */
  seedAudits(...rows: Array<Record<string, unknown>>): void {
    this.ensureCredentialsForScopes(["surface:codex"]);
    for (const row of rows) {
      const userId = String(row.user_id);
      this.ensureUser(userId, null);
      const keyId = String(row.key_id ?? `key_${userId}`);
      if (this.sqlite.prepare("SELECT 1 FROM api_keys WHERE id = ?").get(keyId) === undefined) seedKey(this, { id: keyId, user_id: userId });
      this.sqlite.prepare(
        `INSERT INTO request_audit
           (id, plan_id, user_id, key_id, credential_id, status, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      ).run(...sqliteValues(
        row.id,
        row.plan_id ?? "codex.responses",
        userId,
        keyId,
        row.credential_id ?? SHARED_CREDENTIAL_ID,
        row.status,
        row.created_at
      ));
    }
  }

  seedUsage(row: Record<string, unknown>): void {
    const userId = String(row.user_id);
    this.ensureUser(userId, row.email ?? null);
    this.sqlite.prepare(
      `INSERT INTO usage_daily
         (user_id, day, plan_id, response_model, requests, ok_requests,
          error_requests, input_tokens, cached_input_tokens, output_tokens,
          reasoning_tokens, total_tokens, token_measurements,
          provider_cost_usd_ticks, cost_measurements, last_seen_at,
          api_equivalent_usd_ticks, api_equivalent_measurements)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(...sqliteValues(
      userId,
      row.day,
      row.plan_id ?? "codex.responses",
      row.response_model ?? "N/A",
      row.requests ?? 0,
      row.ok_requests ?? 0,
      row.error_requests ?? 0,
      row.input_tokens ?? 0,
      row.cached_input_tokens ?? 0,
      row.output_tokens ?? 0,
      row.reasoning_tokens ?? 0,
      row.total_tokens ?? 0,
      row.token_measurements ?? 0,
      row.provider_cost_usd_ticks ?? 0,
      row.cost_measurements ?? 0,
      row.last_seen_at ?? `${String(row.day)}T00:00:00.000Z`,
      row.api_equivalent_usd_ticks ?? 0,
      row.api_equivalent_measurements ?? 0
    ));
  }

  /** Each job starts through the shared connection unless the row names its own. */
  seedVideoJobs(...rows: Array<Record<string, unknown>>): void {
    this.ensureCredentialsForScopes(["surface:codex"]);
    for (const row of rows) {
      const userId = String(row.user_id ?? "retention_user");
      this.ensureUser(userId, null);
      this.sqlite.prepare(
        `INSERT INTO video_jobs
           (request_id_hash, user_id, plan_id, capability, status,
            video_seconds, outputs, provider_cost_usd_ticks, start_credential_id, created_at,
            updated_at, terminal_at, usage_finalized_at)
         VALUES (?, ?, ?, 'video_generation',
                 'pending', NULL, NULL, NULL, ?, ?, ?, NULL, NULL)`
      ).run(...sqliteValues(row.request_id_hash, userId, row.plan_id ?? "grok.videos_generations",
        row.start_credential_id ?? SHARED_CREDENTIAL_ID, row.updated_at, row.updated_at));
    }
  }

  seedUsageSummary(rows: UsageSeed<UsageSummaryRow>[]): void {
    this.sqlite.exec("DELETE FROM usage_daily");
    for (const row of rows) {
      if (row.first_day !== row.last_day) {
        this.seedUsage({
          ...row,
          day: row.first_day,
          requests: 0,
          ok_requests: 0,
          error_requests: 0,
          input_tokens: 0,
          cached_input_tokens: 0,
          output_tokens: 0,
          reasoning_tokens: 0,
          total_tokens: 0,
          token_measurements: 0,
          provider_cost_usd_ticks: 0,
          cost_measurements: 0,
          last_seen_at: `${row.first_day}T00:00:00.000Z`
        });
      }
      this.seedUsage({ ...row, day: row.last_day });
    }
  }

  /** Media rows are attributed to the shared connection. */
  seedMediaUsageSummary(rows: UsageSeed<MediaUsageSummaryRow>[]): void {
    this.sqlite.exec("DELETE FROM media_usage_daily");
    this.ensureCredentialsForScopes(["surface:codex"]);
    for (const row of rows) {
      const userId = String(row.user_id);
      this.ensureUser(userId, row.email ?? null);
      this.sqlite.prepare(
        `INSERT INTO media_usage_daily
           (user_id, day, plan_id, capability, credential_id, started_jobs,
            completed_jobs, failed_jobs, expired_jobs, outputs, video_seconds,
            output_measurements, duration_measurements, provider_cost_usd_ticks,
            cost_measurements, last_seen_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(...sqliteValues(
        userId,
        row.last_day,
        row.plan_id,
        row.capability,
        SHARED_CREDENTIAL_ID,
        row.started_jobs,
        row.completed_jobs,
        row.failed_jobs,
        row.expired_jobs,
        row.outputs,
        row.video_seconds,
        row.output_measurements,
        row.duration_measurements,
        row.provider_cost_usd_ticks,
        row.cost_measurements,
        row.last_seen_at
      ));
    }
  }

  private ensureUser(id: string, email: unknown): void {
    if (!this.users.has(id)) seedUser(this, { id, email: email as string | null });
  }

  private tableRows(table: string): Array<Record<string, unknown>> {
    try {
      return this.sqlite.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all() as Array<Record<string, unknown>>;
    } catch {
      return [];
    }
  }

  private tableMap(
    table: string,
    key: (row: Record<string, unknown>) => string
  ): Map<string, Record<string, unknown>> {
    return new Map(this.tableRows(table).map((row) => [key(row), row]));
  }
}

function sqliteValues(...values: unknown[]): SQLInputValue[] {
  return values as SQLInputValue[];
}
