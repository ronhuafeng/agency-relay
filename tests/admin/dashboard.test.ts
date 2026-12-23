import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { consoleResponse } from "../../src/console/dashboard";
import type { CodexAccountSnapshot } from "../../src/codex/account";

import { consoleError } from "../../src/console/ui/messages";
import { makeFixture } from "../router/fixture";
import type { DatabaseSync } from "node:sqlite";
import { seedCredential, seedKey, seedUser, setAllowance, setDefaultCredential } from "../support/rows";
import { createTestD1, type ReadFailure, type TestD1 } from "../support/sqlite-d1";
import { COST_LABELS } from "../../src/console/usage-cost";


const SEEDED = "2026-01-01T00:00:00.000Z";

function emptyEnv(): Env {
  return dashboardFixture().env;
}

function dashboardFixture(): { env: Env; db: DashboardTestDatabase } {
  const testDb = createTestD1();
  onTestFinished(() => testDb.close());
  const db = new DashboardTestDatabase(testDb);
  return {
    db,
    env: makeFixture({env: {DB: testDb.binding}}).env
  };
}

/** A key's grants are its bindings: this binds each grant to a seeded connection of its provider. */
function grantBindings(db: DashboardTestDatabase, grants: readonly string[]): Record<string, string> {
  return Object.fromEntries(grants.map(grant => {
    const [id, source] = grant === "surface:codex" ? ["granted-codex", "chatgpt"] as const : ["granted-grok", "grok"] as const;
    if (!db.sqlite.prepare("SELECT 1 FROM credentials WHERE id = ?").get(id)) seedCredential(db, { id, capability_source: source, at: SEEDED });
    return [grant, id];
  }));
}

interface DashboardUsageSeed {
  first_day?: string;
  day: string;
  user_id: string;
  email?: string;
  plan_id: string;
  response_model: string;
  requests: number;
  ok_requests: number;
  error_requests: number;
  input_tokens: number;
  cached_input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  total_tokens: number;
  token_measurements: number;
  provider_cost_usd_ticks: number;
  cost_measurements: number;
  last_seen_at: string;
}

interface DashboardMediaSeed {
  day: string;
  user_id: string;
  email?: string;
  plan_id: string;
  capability: string;
  started_jobs: number;
  completed_jobs: number;
  failed_jobs: number;
  expired_jobs: number;
  outputs: number;
  video_seconds: number;
  output_measurements: number;
  duration_measurements: number;
  provider_cost_usd_ticks: number;
  cost_measurements: number;
  last_seen_at: string;
}

class DashboardTestDatabase {
  private auditSequence = 0;

  constructor(private readonly testDb: TestD1) {}

  get sqlite(): DatabaseSync {
    return this.testDb.sqlite;
  }

  failReads(table: string): ReadFailure {
    return this.testDb.failReads(table);
  }

  seedAudits(...rows: Array<{
    plan: string;
    status: "ok" | "error";
    at: string;
    upstream: number;
    user_id?: string;
    key_id?: string;
  }>): void {
    const statement = this.testDb.sqlite.prepare(
      `INSERT INTO request_audit
         (id, request_id, plan_id, user_id, status, upstream_status,
          latency_ms, created_at, key_id, credential_id)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
    );
    for (const row of rows) {
      const userId = row.user_id ?? "usr_dashboard";
      this.ensureUser(userId);
      // Every request is recorded under the key that authenticated it.
      const keyId = row.key_id ?? `key_${userId}`;
      if (this.sqlite.prepare("SELECT 1 FROM api_keys WHERE id = ?").get(keyId) === undefined) seedKey(this, { id: keyId, user_id: userId, at: SEEDED });
      this.auditSequence += 1;
      statement.run(
        `audit_${this.auditSequence}`,
        `request_${this.auditSequence}`,
        row.plan,
        userId,
        row.status,
        row.upstream,
        row.at,
        keyId,
        this.connectionFor(row.plan)
      );
    }
  }

  seedUsageRows(...rows: DashboardUsageSeed[]): void {
    const statement = this.testDb.sqlite.prepare(
      `INSERT INTO usage_daily
         (user_id, day, plan_id, response_model, requests, ok_requests,
          error_requests, input_tokens, cached_input_tokens, output_tokens,
          reasoning_tokens, total_tokens, token_measurements,
          provider_cost_usd_ticks, cost_measurements, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of rows) {
      this.ensureUser(row.user_id, row.email);
      const firstDay = row.first_day ?? row.day;
      if (firstDay !== row.day) {
        statement.run(
          row.user_id,
          firstDay,
          row.plan_id,
          row.response_model,
          0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
          `${firstDay}T00:00:00.000Z`
        );
      }
      statement.run(
        row.user_id,
        row.day,
        row.plan_id,
        row.response_model,
        row.requests,
        row.ok_requests,
        row.error_requests,
        row.input_tokens,
        row.cached_input_tokens,
        row.output_tokens,
        row.reasoning_tokens,
        row.total_tokens,
        row.token_measurements,
        row.provider_cost_usd_ticks,
        row.cost_measurements,
        row.last_seen_at
      );
    }
  }

  seedMediaRows(...rows: DashboardMediaSeed[]): void {
    const statement = this.testDb.sqlite.prepare(
      `INSERT INTO media_usage_daily
         (user_id, day, plan_id, capability, credential_id, started_jobs,
          completed_jobs, failed_jobs, expired_jobs, outputs, video_seconds,
          output_measurements, duration_measurements, last_seen_at,
          provider_cost_usd_ticks, cost_measurements)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of rows) {
      this.ensureUser(row.user_id, row.email);
      statement.run(
        row.user_id,
        row.day,
        row.plan_id,
        row.capability,
        this.connectionFor(row.plan_id),
        row.started_jobs,
        row.completed_jobs,
        row.failed_jobs,
        row.expired_jobs,
        row.outputs,
        row.video_seconds,
        row.output_measurements,
        row.duration_measurements,
        row.last_seen_at,
        row.provider_cost_usd_ticks,
        row.cost_measurements
      );
    }
  }

  /** The shared connection a plan's records go through: ChatGPT for Codex, Grok otherwise. */
  private connectionFor(planId: string): string {
    const source = planId.startsWith("codex.") ? "chatgpt" : "grok";
    const id = `dashboard-${source}`;
    if (this.sqlite.prepare("SELECT 1 FROM credentials WHERE id = ?").get(id) === undefined) seedCredential(this, { id, capability_source: source, at: SEEDED });
    return id;
  }

  private ensureUser(id: string, email?: string): void {
    if (this.sqlite.prepare("SELECT 1 FROM users WHERE id = ?").get(id) === undefined) seedUser(this, { id, email, at: SEEDED });
  }
}

const softFailAccount: CodexAccountSnapshot = {
  profile: {status: "unavailable"},
  usage: {status: "unavailable"},
  resetCredits: {status: "unavailable"}
};

describe("Dashboard", () => {
  it.each([
    "view=people&tab=defaults", "view=credentials&task=add-credential", "view=people&task=add-person",
    "view=people&person=Alex&section=keys&task=give-access", "view=people&person=Alex&key=key-Alex",
    "view=people&person=Sam", "view=people&person=Alex&task=configure-client&key=key-Alex"
  ])("keeps editable drafts out of browser form-state persistence (%s)", async query => {
    const {env, db} = dashboardFixture();
    seedUser(db, { id:"Alex", email:"alex@example.com", at: SEEDED });
    seedUser(db, { id:"Sam", at: SEEDED });
    seedKey(db, {id:"key-Alex", user_id:"Alex", key_prefix:"preview_Alex", bindings:grantBindings(db, ["surface:codex"]), created_at:"2026-07-01T00:00:00.000Z"});
    const response = await consoleResponse({
      env, url:new URL(`https://admin.example.test/admin?${query}`),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now:new Date("2026-07-28T12:00:00.000Z"), requestId:"draft-history-policy",
      loadCodexAccount:async () => softFailAccount
    });
    expect(response.status).toBe(200);
    const doc = new JSDOM(await response.text()).window.document;
    const forms = Array.from(doc.querySelectorAll<HTMLFormElement>('form[data-dashboard-draft]'));
    expect(forms.length).toBeGreaterThan(0);
    for (const form of forms) {
      expect(form.getAttribute("autocomplete")).toBe("off");
      expect(form.querySelector('[autocomplete="on"]')).toBeNull();
    }
  });

  it.each([["codex", "Codex"], ["grok", "Grok"], ["xai", "xAI API"]])("reports a %s binding update as that operation, not provider refresh", async (surface, label) => {
    const { env } = dashboardFixture();
    const render = async (kind: "credential_binding" | "credential_refreshed") => (await consoleResponse({
      env, url: new URL("https://admin.example.test/admin?view=people"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "binding-outcome",
      mutationFlash: kind === "credential_binding" ? { kind, key_id: "key-one", user_id: "member", surface_grant: `surface:${surface}` } : { kind, capability_source: "grok", credential_id: "grok-one" },
      loadCodexAccount: async () => softFailAccount
    })).text();
    const binding = await render("credential_binding");
    const notice = new JSDOM(binding).window.document.querySelector('[data-mutation-flash="credential_binding"]');
    expect(notice?.getAttribute("role")).toBe("status");
    expect(notice?.getAttribute("data-surface-grant")).toBe(`surface:${surface}`);
    expect(notice?.querySelector("h2")?.textContent).toContain(label);
    expect(notice?.querySelector("code")?.textContent).toBe("key-one");
    expect(binding).not.toContain('data-mutation-flash="credential_refreshed"');
    const refreshed = await render("credential_refreshed");
    expect(new JSDOM(refreshed).window.document.querySelector<HTMLElement>('[data-mutation-flash="credential_refreshed"]')?.dataset.capabilitySource).toBe("grok");
  });

  it.each([
    ["2026-07-28T12:00:00.001Z", false],
    ["2026-07-28T12:00:00.000Z", true],
    ["2026-07-27T12:00:00.000Z", true]
  ])("shows effective key expiry for %s", async (expires_at, expired) => {
    const { env, db } = dashboardFixture();
    seedUser(db, { id: "Alex", email:"alex@example.com", at: SEEDED });
    seedKey(db, { id: "key-alex", user_id: "Alex", key_prefix: "preview_alex", bindings: grantBindings(db, ["surface:codex"]), expires_at, created_at: "2026-07-01T00:00:00.000Z" });
    const read = async (section: string) => {
      const response = await consoleResponse({
        env, url: new URL(`https://admin.example.test/admin?view=people&person=Alex${section}`),
        identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
        now: new Date("2026-07-28T12:00:00.000Z"), requestId: "key-expiry",
        loadCodexAccount: async () => softFailAccount
      });
      expect(response.status).toBe(200);
      return response.text();
    };
    // The keys tab states each key's expiry; the default tab, each service's access through them.
    const [keys, html] = [await read("&section=keys"), await read("")];
    for (const view of ["people"]) {
      const keyRow = keys.match(/<(?:tr|li)[^>]*data-(?:setup-)?key-id="key-alex"[\s\S]*?<\/(?:tr|li)>/)?.[0];
      expect(keyRow).toBeDefined();
      if (expired) {
        expect(keyRow).toContain('data-key-state="expired"');
        expect(keyRow).not.toMatch(/data-action="(?:replace-key|create-setup-package)"/);
        if (view === "people") {
          expect(html).toContain('data-access-client="codex" data-access-state="expired"');
          expect(keyRow).toContain('preview_alex"');
        }
      } else {
        expect(keyRow).toContain('data-key-state="active"');
        expect(keyRow).not.toContain("<form");
        if (view === "people") expect(html).toContain('data-access-client="codex" data-access-state="granted"');
      }
    }
  });

  it("keeps active grants with a valid key and marks a disabled person's retained grants paused", async () => {
    const { env, db } = dashboardFixture();
    seedUser(db, { id: "Alex", email:"alex@example.com", at: SEEDED });
    seedUser(db, { id: "Morgan", email:"morgan@example.com",status:"disabled", at: SEEDED });
    for (const key of [
      { id: "alex-expired", user_id: "Alex", expires_at: "2026-07-01T00:00:00.000Z" },
      { id: "alex-valid", user_id: "Alex" },
      { id: "morgan-valid", user_id: "Morgan" },
      { id: "morgan-revoked", user_id: "Morgan", status: "revoked" as const, grants: ["surface:grok"] }
    ].map(({ grants = ["surface:codex"], ...key }) => ({ key_prefix: key.id, bindings: grantBindings(db, grants), created_at: "2026-07-01T00:00:00.000Z", ...key }))) seedKey(db, key);
    db.seedAudits({ user_id: "Morgan", key_id: "morgan-valid", plan: "codex.responses", status: "ok", upstream: 200, at: "2026-07-28T10:00:00.000Z" });
    const render = async (view: string) => (await consoleResponse({
      env, url: new URL(`https://admin.example.test/admin?view=${view}`),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "key-paused",
      loadCodexAccount: async () => softFailAccount
    })).text();
    const people = await render("people");
    const peopleDocument = new JSDOM(people).window.document;
    const active = peopleDocument.querySelector('[data-user-id="Alex"]');
    expect(active?.querySelector('[data-label="服务"]')?.textContent).toBe("Codex");
    expect(active?.querySelector('[data-label="服务"] .muted')).toBeNull();
    const paused = peopleDocument.querySelector('[data-user-id="Morgan"]');
    // A row state is a word, never a colour swatch alone; a disabled account's services read as paused.
    expect(paused?.querySelector('[data-label="状态"]')?.textContent).toBe("已停用");
    expect(paused?.querySelector('[data-label="服务"] .muted')?.textContent).toBe("Codex");
    const activeDetail = await render("people&person=Alex");
    expect(activeDetail).toContain('data-access-client="codex" data-access-state="granted"');
    const pausedDetail = await render("people&person=Morgan");
    expect(pausedDetail).toContain('data-access-client="codex" data-access-state="paused"');
    expect(pausedDetail).toContain('data-access-client="grok" data-access-state="none"');
    expect(pausedDetail).toContain('data-access-client="xai" data-access-state="none"');
    // The key page of a disabled account's key reads as paused, and keeps the request that proved its client.
    const keyPage = new JSDOM(await render("people&person=Morgan&task=configure-client&key=morgan-valid")).window.document;
    expect(keyPage.querySelector('[data-key-detail="morgan-valid"] [data-key-state]')?.getAttribute("data-key-state")).toBe("paused");
    const recorded = keyPage.querySelector<HTMLElement>('[data-client-verification="codex"][data-result="works"]');
    expect(recorded?.dataset.recordedAt).toMatch(/^2026-07-28T10:00/);
  });

  it("preserves the exact person in fresh-access links and never defaults a missing person to someone else", async () => {
    const { env, db } = dashboardFixture();
    const person = "张 & Morgan / Ops ".repeat(7).trim();
    seedCredential(db, { id: "fresh-default", label: "Dashboard ChatGPT", at: SEEDED });
    setAllowance(db, 12, { surface_grant: "surface:codex" });
    setDefaultCredential(db, "surface:codex", "fresh-default", "t");
    seedUser(db, { id: person, at: SEEDED });
    seedUser(db, { id: "Alex", email:"alex@example.com", at: SEEDED });
    seedKey(db, { id: "expired-target", user_id: person, key_prefix: "preview_target", bindings: grantBindings(db, ["surface:codex"]), expires_at: "2026-07-01T00:00:00.000Z", created_at: "2026-07-01T00:00:00.000Z" });
    const render = async (url: string) => (await consoleResponse({
      env, url: new URL(url), identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "key-target",
      loadCodexAccount: async () => softFailAccount
    })).text();
    const setup = await render(`https://admin.example.test/admin?view=people&person=${encodeURIComponent(person)}&task=configure-client&key=expired-target`);
    expect(setup).toContain(`href="/admin?view=people&amp;person=${encodeURIComponent(person)}&amp;section=keys&amp;task=give-access#give-access"`);
    const selected = await render(`https://admin.example.test/admin?view=people&person=${encodeURIComponent(person)}&section=keys&task=give-access`);
    expect(selected).toContain(`<input type="hidden" name="user_id" value="${person.replaceAll("&", "&amp;")}"/>`);
    expect(selected).toContain(`data-dashboard-url="/admin?view=people&amp;person=${encodeURIComponent(person)}&amp;section=keys&amp;task=give-access"`);
    expect(new JSDOM(selected).window.document.querySelector("#give-access .person-form-actions a")?.getAttribute("href")).toBe(`/admin?view=people&person=${encodeURIComponent(person)}&section=keys`);
    const missing = await render("https://admin.example.test/admin?view=people&person=missing&section=keys&task=give-access");
    expect(missing).toContain('data-person-missing=""');
    expect(missing).not.toContain('name="user_id"');
    expect(missing).not.toContain('data-action="credit-set"');
  });

  it("keeps each person's actions and keys inside their selected detail", async () => {
    const { env, db } = dashboardFixture();
    for (const id of ["Alex", "Morgan"]) {
      seedUser(db, { id, email:`${id.toLowerCase()}@example.com`, at: SEEDED });
      seedKey(db, { id: `key-${id}`, user_id: id, key_prefix: `preview_${id}`, bindings: grantBindings(db, ["surface:codex"]), created_at: "2026-07-01T00:00:00.000Z" });
    }
    const render = async (query = "") => (await consoleResponse({
      env, url: new URL(`https://admin.example.test/admin?view=people${query}`),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "person-selection",
      loadCodexAccount: async () => softFailAccount
    })).text();
    const list = await render();
    expect(list).toContain('person=Alex');
    expect(list).toContain('person=Morgan');
    expect(new JSDOM(list).window.document.querySelectorAll('.people-table form')).toHaveLength(0);
    const selected = await render("&person=Alex");
    const detail = new JSDOM(selected).window.document.querySelector('[data-person-detail="Alex"]')?.outerHTML ?? "";
    expect(detail).toContain('data-access-client="codex" data-access-state="granted"');
    expect(detail).toContain('person=Alex&amp;section=keys&amp;task=give-access');
    expect(detail).not.toContain('action="/admin/ui/keys"');
    const keys = new JSDOM(await render("&person=Alex&section=keys")).window.document.querySelector('[data-person-detail="Alex"]')?.outerHTML ?? "";
    expect(keys).toContain('data-key-id="key-Alex"');
    expect(keys).toContain('key=key-Alex');
    const keyDetail = await render("&person=Alex&key=key-Alex");
    expect(keyDetail).toContain('action="/admin/ui/keys/key-Alex/revoke"');
    expect(keyDetail).toContain('action="/admin/ui/keys/key-Alex/credential-bindings/codex"');
    // One allowance form per service, whose mode also stops the service.
    expect(detail.match(/data-action="credit-set"/g)).toHaveLength(3);
    const creditDoc = new JSDOM(detail).window.document;
    expect([...creditDoc.querySelectorAll('form[data-action="credit-set"] select[name=mode]')].map(select => [...select.querySelectorAll("option")].map(option => option.getAttribute("value")))).toEqual(Array(3).fill(["limited", "unlimited", "disabled"]));
    expect(detail).not.toContain('Morgan');
    const task = await render("&person=Alex&section=keys&task=give-access");
    expect(task).toContain('<title>创建密钥 · Agency Relay 控制台</title>');
    expect(task).toContain('data-dashboard-url="/admin?view=people&amp;person=Alex&amp;section=keys&amp;task=give-access"');
    expect(task).toContain('name="user_id" value="Alex"');
    expect(task).toContain('data-dashboard-draft="access" data-draft-scope="Alex"');
    expect(new JSDOM(task).window.document.querySelector("a[aria-label=\"收起创建密钥\"]")?.getAttribute("href")).toContain("person=Alex");
    expect(new JSDOM(task).window.document.querySelector("#give-access .person-form-actions a")?.textContent).toBe("取消");
    // The task opens on the keys tab, beside the keys it adds to, under the account's head.
    expect(new JSDOM(task).window.document.querySelector('[data-key-id="key-Alex"]')).not.toBeNull();
    expect(new JSDOM(task).window.document.querySelector('[data-action="credit-set"]')).toBeNull();
    expect(new JSDOM(task).window.document.querySelector('[data-action="user-status"]')).not.toBeNull();
    const adding = await render("&task=add-person");
    expect(adding).toContain('action="/admin/ui/users"');
    expect(adding).toContain('>取消</a>');
    expect(adding).not.toContain('name="user_id"');
    expect(adding).toContain('data-dashboard-url="/admin?view=people&amp;task=add-person"');
  });

  it.each(["view=people&task=unknown", "view=inbox&task=add-person", "view=people&task=add-person&task=add-person", "view=people&task=give-access", "view=people&task=give-access&person=", "view=catalog&task=give-access&person=Alex"])("rejects an invalid task query %s", async (query) => {
    const response = await consoleResponse({
      env: emptyEnv(), url: new URL(`https://admin.example.test/admin?${query}`),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "invalid-task", loadCodexAccount: async () => softFailAccount
    });
    expect(response.status).toBe(400);
  });

  it.each([
    ["inbox", "control_changes"],
    ["credentials", "credentials"],
    ["people", "users"],
    ["people", "api_keys"],
    ["requests", "request_audit"],
    ["usage", "usage_daily"]
  ])("shows unavailable %s data when %s cannot be read", async (view, table) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    const testDb = createTestD1();
    onTestFinished(() => testDb.close());
    const failure = testDb.failReads(table);
    const response = await consoleResponse({
      env: makeFixture({env: {DB: testDb.binding}}).env,
      url: new URL(`https://admin.example.test/admin?view=${view}`),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "read-failed",
      loadCodexAccount: async () => softFailAccount
    });
    expect(failure.fired).toBeGreaterThan(0);
    expect(response.status).toBe(503);
    const html = await response.text();
    expect(html).toContain("data-dashboard-unavailable");
    expect(html).toContain('aria-label="控制台页面"');
    expect(html).toContain(`href="/admin?view=${view}${view === "inbox" || view === "usage" ? "&amp;range=7d" : ""}"`);
    expect(html).toContain(">重试<");
    expect(html).not.toContain("data-empty=");
    expect(html).not.toContain(failure.message);
    expect(JSON.stringify(log.mock.calls)).not.toContain(failure.message);
  });

  it("retains an input error when the following dashboard read is unavailable", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    const db = createTestD1();
    onTestFinished(() => db.close());
    const failure = db.failReads("users");
    const response = await consoleResponse({
      env: makeFixture({env: {DB: db.binding}}).env,
      url: new URL("https://admin.example.test/admin?view=people"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-09-12T09:00:00Z"), requestId: "input-read-failure",
      loadCodexAccount: async () => softFailAccount,
      mutationFlash: { kind: "user_create_error", email: "", ...consoleError("invalid_email") }
    });
    const html = await response.text();
    expect(failure.fired).toBeGreaterThan(0);
    expect(response.status).toBe(503);
    expect(html).toContain('data-dashboard-mutation="user_create_error"');
    expect(new JSDOM(html).window.document.querySelector("[data-mutation-input-error]")?.getAttribute("data-error-code")).toBe("invalid_email");
    expect(html).not.toContain('data-mutation-flash="user_created"');
  });

  it("keeps a completed setup package available when the following read fails", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    const testDb = createTestD1();
    onTestFinished(() => testDb.close());
    const failure = testDb.failReads("api_keys");
    const response = await consoleResponse({
      env: makeFixture({env: {DB: testDb.binding}}).env,
      url: new URL("https://admin.example.test/admin?view=people&person=Alex&task=configure-client&key=key-test"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "read-after-create",
      loadCodexAccount: async () => softFailAccount,
      mutationFlash: { kind: "key_created", token: "cfwd_test_only", key_id: "key-test", key_prefix: "cfwd_test", user_id: "Alex", person: "alex@example.com", grants: ["surface:codex"] }
    });
    expect(failure.fired).toBeGreaterThan(0);
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain('data-one-time-key="true"');
    expect(html).toContain('data-dashboard-mutation="key_created"');
    expect(html).toContain('download="codex-config.toml"');
    expect(html).toContain("data-dashboard-unavailable");
    expect(html).toContain('href="/admin?view=people&amp;person=Alex&amp;task=configure-client&amp;key=key-test"');
    expect(html).toContain(">重试<");
    expect(html).toContain('data-dashboard-url="/admin?view=people&amp;person=Alex&amp;task=configure-client&amp;key=key-test"');
    expect(JSON.stringify(log.mock.calls)).not.toContain("cfwd_test_only");
  });

  it("verifies each setup key only from its own person, client, and real-task observations", async () => {
    const { env, db } = dashboardFixture();
    seedUser(db, { id: "Alex", at: SEEDED });
    for (const id of ["old-key", "new-key"]) seedKey(db, {
      id, user_id: "Alex", key_prefix: id,
      bindings: grantBindings(db, ["surface:codex", "surface:grok"]),
      created_at: "2026-07-28T00:00:00.000Z"
    });
    db.seedAudits(
      { user_id: "Alex", key_id: "old-key", plan: "codex.responses", status: "ok", at: "2026-07-28T10:00:00.000Z", upstream: 200 },
      { user_id: "Alex", plan: "codex.responses", status: "ok", at: "2026-07-28T11:00:00.000Z", upstream: 200 },
      { user_id: "Morgan", key_id: "new-key", plan: "codex.responses", status: "ok", at: "2026-07-28T11:00:00.000Z", upstream: 200 },
      { user_id: "Alex", key_id: "new-key", plan: "codex.models", status: "ok", at: "2026-07-28T11:00:00.000Z", upstream: 200 },
      { user_id: "Alex", key_id: "new-key", plan: "grok.models", status: "ok", at: "2026-07-28T11:00:00.000Z", upstream: 200 }
    );
    const render = async (key: string) => (await consoleResponse({
      env, url: new URL(`https://admin.example.test/admin?view=people&person=Alex&task=configure-client&key=${key}`),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "req_setup_key",
      loadCodexAccount: async () => softFailAccount
    })).text();
    // A body-terminal plan's ok is a recorded result: the old key's own Responses success verifies it.
    expect(await render("old-key")).toContain('data-client-verification="codex" data-result="works"');
    const initial = await render("new-key");
    expect(initial).toContain('data-client-verification="codex" data-result="not-verified"');
    expect(initial).toContain('data-client-verification="grok" data-result="not-verified"');
    expect(initial).not.toContain('data-result="works"');

    db.seedAudits(
      { user_id: "Alex", key_id: "new-key", plan: "codex.responses", status: "error", at: "2026-07-28T11:05:00.000Z", upstream: 500 },
      { user_id: "Alex", key_id: "new-key", plan: "codex.responses", status: "ok", at: "2026-07-28T11:10:00.000Z", upstream: 200 },
      { user_id: "Alex", key_id: "new-key", plan: "grok.responses", status: "ok", at: "2026-07-28T11:10:00.000Z", upstream: 200 },
      { user_id: "Alex", key_id: "new-key", plan: "grok.responses", status: "error", at: "2026-07-28T11:15:00.000Z", upstream: 500 }
    );
    const verified = new JSDOM(await render("new-key")).window.document;
    const outcome = (client: string) => verified.querySelector<HTMLElement>(`[data-client-verification="${client}"]`)?.dataset;
    // The key's latest Codex Responses outcome is a recorded success after an earlier error.
    expect(outcome("codex")?.result).toBe("works");
    expect(Date.parse(outcome("codex")?.recordedAt ?? "")).toBe(Date.parse("2026-07-28T11:10:00.000Z"));
    expect(outcome("grok")?.result).toBe("failed");
    expect(Date.parse(outcome("grok")?.recordedAt ?? "")).toBe(Date.parse("2026-07-28T11:15:00.000Z"));
  });

  it("keeps expired credential recovery scoped and distinct from connection or client success", async () => {
    const { env, db } = dashboardFixture();
    seedCredential(db, { id: "expired-account", label: "Dashboard ChatGPT", expires_at: "2026-07-29T09:00:00.000Z", at: SEEDED });
    seedCredential(db, { id: "home-grok", capability_source: "grok", label: "Dashboard Grok", expires_at: "2026-07-29T09:00:00.000Z", at: SEEDED });
    const render = async (view: string) => (await consoleResponse({
      env, url: new URL(`https://admin.example.test/admin?view=${view}`),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-29T12:00:00.000Z"), requestId: "req_expired_accounts",
      loadCodexAccount: async () => softFailAccount
    })).text();
    for (const [attribute, path, selection, label] of [
      ['data-capability-source="chatgpt"', "/admin/ui/credentials/expired-account", "chatgpt:expired-account", "Dashboard ChatGPT"],
      ['data-capability-source="grok"', "/admin/ui/credentials/home-grok", "grok:home-grok", "Dashboard Grok"]
    ]) {
      const credentials = await render(`credentials&credential=${encodeURIComponent(selection)}`);
      const cardElement = new JSDOM(credentials).window.document.querySelector(`[${attribute}]`);
      const card = cardElement?.outerHTML;
      expect(card).toBeDefined();
      expect(card).toContain('data-mgmt-state="expired"');
      expect(cardElement?.querySelector("[data-credential-status]")?.textContent).toMatch(/\S/);
      expect(card).toContain('2026-07-29 09:00 UTC');
      expect(cardElement?.querySelector('[data-operator-hint="true"]:not([hidden])')).toBeNull();
      expect(cardElement?.querySelector('[data-credential-hint]')?.textContent).toBe("");
      expect(card).toContain(`action="${path}/refresh"`);
      expect(card).toContain(`action="${path}/oauth/start"`);
      expect(card).toContain(`action="${path}/logout"`);
      // Reconnecting replaces the stored connection, so the start form requires an explicit confirmation naming it.
      expect(cardElement?.querySelector(`form[action="${path}/oauth/start"]`)?.getAttribute("data-confirmation")).toContain(label);
    }
    // The inbox lists both expired connections, each with its action on its own connection page.
    const inbox = new JSDOM(await render("inbox")).window.document;
    for (const [id, selection] of [["expired-account", "chatgpt:expired-account"], ["home-grok", "grok:home-grok"]]) {
      const item = inbox.querySelector(`[data-attention="credential:${id}:expired"]`);
      expect(item?.querySelector("a")?.getAttribute("href")).toContain(`credential=${encodeURIComponent(selection!)}`);
    }
  });

  it("groups provisional metering by subscription authority without model-only aggregation", async () => {
    const { env, db } = dashboardFixture();
    db.seedUsageRows(
      {
        first_day: "2026-07-22",
        day: "2026-07-24",
        user_id: "usr_1",
        email: "a@example.com",
        plan_id: "codex.responses",
        response_model: "gpt-5.1-codex",
        requests: 9,
        ok_requests: 8,
        error_requests: 1,
        input_tokens: 100,
        cached_input_tokens: 10,
        output_tokens: 50,
        reasoning_tokens: 0,
        total_tokens: 150,
        token_measurements: 9,
        provider_cost_usd_ticks: 0,
        cost_measurements: 0,
        last_seen_at: "2026-07-24T00:00:00.000Z"
      },
      {
        day: "2026-07-24",
        user_id: "usr_1",
        email: "a@example.com",
        plan_id: "grok.responses",
        response_model: "grok-4.5-build",
        requests: 1,
        ok_requests: 1,
        error_requests: 0,
        input_tokens: 10,
        cached_input_tokens: 0,
        output_tokens: 5,
        reasoning_tokens: 0,
        total_tokens: 15,
        token_measurements: 1,
        provider_cost_usd_ticks: 5944000,
        cost_measurements: 1,
        last_seen_at: "2026-07-24T01:00:00.000Z"
      },
      {
        day: "2026-07-22",
        user_id: "usr_unmeasured",
        email: "unmeasured@example.com",
        plan_id: "xai.responses",
        response_model: "gpt-5.6-sol",
        requests: 3,
        ok_requests: 3,
        error_requests: 0,
        input_tokens: 120000,
        cached_input_tokens: 0,
        output_tokens: 3456,
        reasoning_tokens: 0,
        total_tokens: 123456,
        token_measurements: 0,
        provider_cost_usd_ticks: 0,
        cost_measurements: 0,
        last_seen_at: "2026-07-22T00:30:00.000Z"
      }
    );
    db.seedMediaRows({
      day: "2026-07-24",
      user_id: "usr_1",
      email: "a@example.com",
      plan_id: "xai.images_generations",
      capability: "image_generation",
      started_jobs: 1,
      completed_jobs: 1,
      failed_jobs: 0,
      expired_jobs: 0,
      outputs: 1,
      video_seconds: 0,
      output_measurements: 1,
      duration_measurements: 0,
      provider_cost_usd_ticks: 500000000,
      cost_measurements: 1,
      last_seen_at: "2026-07-24T02:00:00.000Z"
    });

    const response = await consoleResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=usage&range=7d&section=details"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_v3_usage",
      loadCodexAccount: async () => softFailAccount
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    const document = new JSDOM(html).window.document;
    const records = [...document.querySelectorAll(".usage-record")];
    expect(records).toHaveLength(4);
    const record = (plan: string) => records.find(item => item.getAttribute("data-usage-plan") === plan);
    expect(record("codex.responses")?.getAttribute("data-subscription-authority")).toBe("chatgpt");
    expect(record("grok.responses")?.getAttribute("data-subscription-authority")).toBe("grok");
    expect(record("xai.images_generations")?.getAttribute("data-subscription-authority")).toBe("xai");
    expect(record("codex.responses")?.querySelector(".usage-record-measurement")?.textContent).toContain("150");
    expect(record("codex.responses")?.querySelector('[data-cost-basis="api_equivalent"]')).not.toBeNull();
    expect(record("grok.responses")?.querySelector(".usage-record-cost")?.textContent).toContain("$0.0006");
    expect(record("xai.images_generations")?.querySelector(".usage-record-cost")?.textContent).toContain("$0.0500");
    expect(record("xai.responses")?.querySelector(".usage-record-measurement")?.textContent).toContain("未记录");
    expect(html).not.toContain("123,456");
    expect(document.querySelector("a[download]")?.getAttribute("href")).toBe("/admin/usage?from=2026-07-22&to=2026-07-28&limit=1000&breakdown=credential");
  });

  it("answers usage filtered to an account that does not exist as a missing object, not an empty report", async () => {
    const { env, db } = dashboardFixture();
    seedUser(db, { id: "usr_builds", account_kind: "service", display_name: "Daily builds", at: SEEDED });
    const read = (person: string) => consoleResponse({
      env, url: new URL(`https://admin.example.test/admin?view=usage&range=7d&person=${person}`),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "usage-person", loadCodexAccount: async () => softFailAccount
    });
    const missing = await read("usr_absent");
    expect(missing.status).toBe(404);
    const missingDoc = new JSDOM(await missing.text()).window.document;
    expect(missingDoc.querySelector('[data-empty="person"]')).not.toBeNull();
    expect(missingDoc.body.textContent).not.toContain("usr_absent");
    const present = await read("usr_builds");
    expect(present.status).toBe(200);
    const presentDoc = new JSDOM(await present.text()).window.document;
    expect(presentDoc.querySelector('[data-empty="person"]')).toBeNull();
    expect(presentDoc.querySelector(".usage-filter-context")?.textContent).toContain("Daily builds");
  });

  it("renders product pages and advanced diagnostics", async () => {
    const env = emptyEnv();
    for (const [view, markers] of [
      ["catalog", ['data-dashboard-view="catalog"']],
      ["credentials", ['data-view-role="credentials"', 'id="credentials-list"', "添加上游连接"]],
      [
        "people",
        [
          'data-view-role="people"',
          'aria-label="账号"',
          'data-empty="none"',
          'task=add-person'
        ]
      ],
      [
        "requests",
        [
          'aria-label="筛选请求记录"',
          'aria-label="保留的请求记录"',
          'id="request-history"'
        ]
      ]
    ] as const) {
      const response = await consoleResponse({
        env,
        url: new URL(`https://admin.example.test/admin?view=${view}`),
        identity: { actorKind: "admin_secret", email: "op@example.com", userId: null, role: "admin", requestId: null },
        now: new Date("2026-07-28T12:00:00.000Z"),
        requestId: `req_v3_${view}`,
        loadCodexAccount: async () => softFailAccount
      });
      expect(response.status).toBe(200);
      const html = await response.text();
      for (const marker of markers) {
        expect(html).toContain(marker);
      }
      expect(html).not.toContain("ADMIN_SECRET");
    }
  });

  it("explains each access choice in product language before it is granted", async () => {
    const { env, db } = dashboardFixture();
    seedUser(db, { id: "Alex", at: SEEDED });
    const response = await consoleResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=people&person=Alex&section=keys&task=give-access"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-08-02T00:00:00.000Z"),
      requestId: "req_access_capabilities",
      loadCodexAccount: async () => softFailAccount
    });

    expect(response.status).toBe(200);
    const html = await response.text();
    const document = new JSDOM(html).window.document;
    const accessCard = (id: "codex" | "grok" | "xai") => {
      const card = document.querySelector(`[data-access-choice="${id}"]`);
      if (!card) throw new Error(`Missing ${id} access card`);
      return card;
    };
    const codex = accessCard("codex");
    const grok = accessCard("grok");
    const xai = accessCard("xai");

    expect(document.querySelector('[data-access-choices="three"]')).not.toBeNull();
    expect(document.querySelector('[data-access-choices="three"]')?.closest("fieldset")?.querySelector("legend")?.textContent).toBe("新密钥包含的服务");
    expect(codex.getAttribute("data-access-level")).toBe("everyday");
    expect(codex.querySelector('input[name="clients"][value="codex"]')).not.toBeNull();
    expect(codex.querySelector("[data-access-badge]")).toBeNull();
    expect(grok.getAttribute("data-access-level")).toBe("everyday");
    expect(grok.querySelector("[data-access-badge]")).toBeNull();
    expect(grok.querySelector('input[name="clients"][value="grok"]')).not.toBeNull();
    expect(xai.getAttribute("data-access-level")).toBe("selected");
    expect(xai.querySelector("[data-access-badge]")?.getAttribute("data-access-badge")).toBe("selected");
    expect(xai.querySelector("[data-access-note]")?.textContent).toMatch(/\S/);
    expect(codex.querySelector("[data-access-note]")).toBeNull();
    expect(grok.querySelector("[data-access-note]")).toBeNull();
    expect(new JSDOM(html).window.document.querySelector('[data-action="give-access"]')?.textContent).not.toContain("surface:xai");
  });

  it("keeps key management directly reachable and sorted by last used", async () => {
    const { env, db } = dashboardFixture();
    seedUser(db, { id: "usr_a", email: "a@example.com", at: SEEDED });
    for (const key of [
      {
        id: "key_old",
        user_id: "usr_a",
        key_prefix: "mp_old",
        bindings: grantBindings(db, ["surface:codex"]),
        last_used_at: "2026-07-01T00:00:00.000Z",
        created_at: "2026-01-02T00:00:00.000Z"
      },
      {
        id: "key_new",
        user_id: "usr_a",
        key_prefix: "mp_new",
        bindings: grantBindings(db, ["surface:codex", "surface:grok"]),
        last_used_at: "2026-07-20T00:00:00.000Z",
        created_at: "2026-01-03T00:00:00.000Z"
      },
      {
        id: "key_never",
        user_id: "usr_a",
        key_prefix: "mp_never",
        last_used_at: null,
        created_at: "2026-01-04T00:00:00.000Z"
      }
    ]) seedKey(db, key);
    const requestAuditReads = db.failReads("request_audit");

    const response = await consoleResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=people&person=usr_a&section=keys"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_keys_table",
      loadCodexAccount: async () => softFailAccount
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('data-advanced-keys="true"');
    const keysDocument = new JSDOM(html).window.document;
    expect(keysDocument.querySelector('[data-advanced-keys] a[aria-label$=" · mp_new"]')?.getAttribute("href")).toContain("key=");
    expect(html).toContain("mp_new");
    expect(html).toContain("mp_old");
    expect(html).toContain("mp_never");
    expect(html).toContain("Codex、Grok");
    // last-used desc: newer prefix appears before older in table body order
    const bodyIdx = html.indexOf('data-advanced-keys="true"');
    const newIdx = html.indexOf("mp_new", bodyIdx);
    const oldIdx = html.indexOf("mp_old", bodyIdx);
    const neverIdx = html.indexOf("mp_never", bodyIdx);
    expect(newIdx).toBeGreaterThan(-1);
    expect(oldIdx).toBeGreaterThan(newIdx);
    expect(neverIdx).toBeGreaterThan(oldIdx);
    expect(html).not.toContain("ChatGPT account");
    expect(html).not.toContain("ADMIN_SECRET");
    // Today's request counts come from request records; when they fail, the keys stay readable.
    expect(requestAuditReads.fired).toBeGreaterThan(0);
    expect(keysDocument.querySelectorAll("[data-key-id]")).toHaveLength(3);

  });

  it("uses one exact-filtered request inventory and does not chart without a Responses plan", async () => {
    const { env, db } = dashboardFixture();
    db.seedAudits(
      ...Array.from({ length: 9 }, (_, index) => ({
        plan: "codex.models",
        status: "ok" as const,
        upstream: 200,
        at: `2026-07-28T${String(index + 2).padStart(2, "0")}:00:00.000Z`
      })),
      {
        plan: "codex.models",
        status: "error",
        upstream: 500,
        at: "2026-07-27T10:00:00.000Z"
      }
    );

    const response = await consoleResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=requests"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_traffic_no_log",
      loadCodexAccount: async () => softFailAccount
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    const document = new JSDOM(html).window.document;
    const filters = document.querySelector('form[aria-label="筛选请求记录"]');
    expect(filters?.querySelector('[name="audit_plan"]')).not.toBeNull();
    expect(filters?.querySelector('[name="audit_user"]')).not.toBeNull();
    expect(document.querySelectorAll('[data-request-record]')).toHaveLength(10);
    expect(document.querySelector('[data-request-range] .info-popover button')?.getAttribute('aria-label')).toBe('记录范围');
    expect(document.querySelector('[data-request-range]')?.getAttribute('data-request-range')).toBe('all');
    expect(document.querySelector('[data-completion-chart], [data-completion-state]')).toBeNull();
  });

  it("rejects an unknown view and keeps shell-nav contract", async () => {
    const env = emptyEnv();
    const bad = await consoleResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=absent"),
      identity: { actorKind: "admin_secret", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_unknown_view",
      loadCodexAccount: async () => softFailAccount
    });
    expect(bad.status).toBe(400);

    const overview = await consoleResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=inbox&range=7d"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_shell_a",
      loadCodexAccount: async () => softFailAccount
    });
    const usage = await consoleResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=usage&range=7d"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_shell_b",
      loadCodexAccount: async () => softFailAccount
    });
    const overviewHtml = await overview.text();
    const usageHtml = await usage.text();
    expect(overviewHtml).toContain('data-dashboard-nav="grouped"');
    expect(usageHtml).toContain('data-dashboard-view="usage"');
  });

  it("filters usage records and totals by the selected model", async () => {
    const { env, db } = dashboardFixture();
    db.seedUsageRows(
      {
        day: "2026-07-24",
        user_id: "usr_1",
        email: "a@example.com",
        plan_id: "codex.responses",
        response_model: "gpt-5.1-codex",
        requests: 2,
        ok_requests: 2,
        error_requests: 0,
        input_tokens: 20,
        cached_input_tokens: 0,
        output_tokens: 20,
        reasoning_tokens: 0,
        total_tokens: 40,
        token_measurements: 2,
        provider_cost_usd_ticks: 0,
        cost_measurements: 0,
        last_seen_at: "2026-07-24T00:00:00.000Z"
      },
      {
        day: "2026-07-25",
        user_id: "usr_1",
        email: "a@example.com",
        plan_id: "codex.responses",
        response_model: "gpt-5.2-codex",
        requests: 4,
        ok_requests: 4,
        error_requests: 0,
        input_tokens: 40,
        cached_input_tokens: 0,
        output_tokens: 20,
        reasoning_tokens: 0,
        total_tokens: 60,
        token_measurements: 4,
        provider_cost_usd_ticks: 0,
        cost_measurements: 0,
        last_seen_at: "2026-07-25T00:00:00.000Z"
      }
    );

    const read = async (section: string) => {
      const response = await consoleResponse({
        env,
        url: new URL(`https://admin.example.test/admin?view=usage&range=7d${section}&model=gpt-5.1-codex`),
        identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
        now: new Date("2026-07-28T12:00:00.000Z"),
        requestId: "req_model_filter",
        loadCodexAccount: async () => softFailAccount
      });
      expect(response.status).toBe(200);
      return response.text();
    };
    // The records are on the 用量明细 tab; the per-service chart on the default tab. Both honour the filter.
    const html = await read("&section=details");
    const chart = new JSDOM(await read("")).window.document;
    const doc = new JSDOM(html).window.document;
    const records = doc.querySelectorAll(".usage-record");
    expect(records).toHaveLength(1);
    expect(records[0]?.textContent).toContain("gpt-5.1-codex");
    expect(html).not.toContain("gpt-5.2-codex");
    expect(records[0]?.querySelector('.usage-record-count')?.textContent).toContain('2');
    expect(records[0]?.querySelector('.usage-record-measurement')?.textContent).toContain('40');
    const facts = [...chart.querySelectorAll('[data-trend-plan="codex.responses"] .usage-metrics > div')];
    const totals = Object.fromEntries(facts.map(fact => [fact.querySelector("dt")?.textContent, fact.querySelector("dd")?.textContent]));
    expect(totals["请求"]).toBe("2");
    expect(totals["令牌"]).toMatch(/^40(?:\s|$)/);
    expect(totals[COST_LABELS.api_equivalent]).toBeUndefined();
  });

  it("soft-fails ChatGPT detail on Credentials", async () => {
    const { env, db } = dashboardFixture();
    seedCredential(db, { id: "auth_dashboard", label: "Dashboard ChatGPT", at: SEEDED });
    const load = vi.fn(async () => softFailAccount);
    const response = await consoleResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=credentials&credential=chatgpt%3Aauth_dashboard&section=limits"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_soft",
      loadCodexAccount: load
    });
    expect(response.status).toBe(200);
    expect(load).toHaveBeenCalledWith("auth_dashboard");
    const html = await response.text();
    const dossier = new JSDOM(html).window.document.querySelector('[data-chatgpt-dossier]')!;
    expect(dossier.getAttribute('data-upstream-read')).toBe('unavailable');
    expect(dossier.querySelector('[data-slot="badge"]')).not.toBeNull();
    expect(html).not.toContain("access_token");
  });
});
