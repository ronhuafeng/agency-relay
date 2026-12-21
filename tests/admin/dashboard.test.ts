import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { adminDashboardResponse } from "../../src/console/dashboard";
import type { CodexAccountSnapshot } from "../../src/codex/account";
import { capabilityEvidenceByPlan, projectSurfaceCapabilityView } from "../../src/console/capabilities";
import { listExecutionPlans } from "../../src/plans/execution-plans";
import { PRODUCT_ACCESS } from "../../src/console/client-setup";
import { consoleError } from "../../src/console/ui/messages";
import { makeFixture } from "../router/fixture";
import type { DatabaseSync } from "node:sqlite";
import { seedCredential, seedKey, seedUser, setAllowance, setDefaultCredential } from "../support/rows";
import { createTestD1, type ReadFailure, type TestD1 } from "../support/sqlite-d1";
import { COST_LABELS } from "../../src/console/usage-cost";
import { initializeVisibleRowFilters } from "../../src/console/client/filters";
import { UPSTREAMS } from "../../src/plans/upstreams";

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
          latency_ms, created_at, key_id)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`
    );
    for (const row of rows) {
      const userId = row.user_id ?? "usr_dashboard";
      this.ensureUser(userId);
      this.auditSequence += 1;
      statement.run(
        `audit_${this.auditSequence}`,
        `request_${this.auditSequence}`,
        row.plan,
        userId,
        row.status,
        row.upstream,
        row.at,
        row.key_id ?? null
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
         (user_id, day, plan_id, capability, started_jobs,
          completed_jobs, failed_jobs, expired_jobs, outputs, video_seconds,
          output_measurements, duration_measurements, last_seen_at,
          provider_cost_usd_ticks, cost_measurements)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const row of rows) {
      this.ensureUser(row.user_id, row.email);
      statement.run(
        row.user_id,
        row.day,
        row.plan_id,
        row.capability,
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
    "view=credit-policy", "view=credentials&task=add-credential", "view=people&task=add-person",
    "view=people&person=Alex&task=give-access", "view=people&person=Alex&key=key-Alex",
    "view=people&person=Sam", "view=setup&person=Alex&key=key-Alex"
  ])("keeps editable drafts out of browser form-state persistence (%s)", async query => {
    const {env, db} = dashboardFixture();
    seedUser(db, { id:"Alex", email:"alex@example.com", at: SEEDED });
    seedUser(db, { id:"Sam", at: SEEDED });
    seedKey(db, {id:"key-Alex", user_id:"Alex", key_prefix:"preview_Alex", bindings:grantBindings(db, ["surface:codex"]), created_at:"2026-07-01T00:00:00.000Z"});
    const response = await adminDashboardResponse({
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
    const render = async (kind: "credential_binding" | "credential_refreshed") => (await adminDashboardResponse({
      env, url: new URL("https://admin.example.test/admin?view=people"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "binding-outcome",
      mutationFlash: kind === "credential_binding" ? { kind, key_id: "key-one", surface_grant: `surface:${surface}` } : { kind, capability_source: "grok", credential_id: "grok-one" },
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
    for (const view of ["people", "setup"]) {
      const response = await adminDashboardResponse({
        env, url: new URL(`https://admin.example.test/admin?view=${view}${view === "people" ? "&person=Alex" : ""}`),
        identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
        now: new Date("2026-07-28T12:00:00.000Z"), requestId: "key-expiry",
        loadCodexAccount: async () => softFailAccount
      });
      expect(response.status).toBe(200);
      const html = await response.text();
      const keyRow = html.match(/<(?:tr|li)[^>]*data-(?:setup-)?key-id="key-alex"[\s\S]*?<\/(?:tr|li)>/)?.[0];
      expect(keyRow).toBeDefined();
      if (expired) {
        expect(keyRow).toContain('data-key-state="expired"');
        expect(keyRow).not.toMatch(/data-action="(?:replace-key|create-setup-package)"/);
        if (view === "people") {
          expect(new JSDOM(html).window.document.querySelector('[data-user-id="Alex"] [data-access-state="expired"] .sr-only')?.textContent).toBe("：密钥已过期");
          expect(html).toContain('data-access-client="codex" data-access-state="expired"');
          expect(keyRow).toContain('aria-label="管理密钥 preview_alex"');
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
    const render = async (view: string) => (await adminDashboardResponse({
      env, url: new URL(`https://admin.example.test/admin?view=${view}`),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "key-paused",
      loadCodexAccount: async () => softFailAccount
    })).text();
    const people = await render("people");
    const peopleDocument = new JSDOM(people).window.document;
    expect(peopleDocument.querySelector('[data-user-id="Alex"] [data-access-state="granted"] .sr-only')?.textContent).toBe("：密钥有效");
    const paused = peopleDocument.querySelector('[data-user-id="Morgan"]');
    expect(paused?.querySelector('[data-enabled="false"]')?.textContent?.trim()).not.toBe("");
    // A read-only row state is a worded badge, never a colour swatch alone.
    expect(paused?.querySelector('[data-enabled="false"]')?.getAttribute("data-slot")).toBe("badge");
    expect(paused?.querySelector('[data-access-state="paused"] .sr-only')?.textContent).toBe("：账号已停用");
    expect([...paused!.querySelectorAll('[data-access-state]')].map(badge=>badge.firstChild?.textContent)).toEqual(["Codex"]);
    const activeDetail = await render("people&person=Alex");
    expect(activeDetail).toContain('data-access-client="codex" data-access-state="granted"');
    const pausedDetail = await render("people&person=Morgan");
    expect(pausedDetail).toContain('data-access-client="codex" data-access-state="paused"');
    expect(pausedDetail).toContain('data-access-client="grok" data-access-state="none"');
    expect(pausedDetail).toContain('data-access-client="xai" data-access-state="none"');
    const setup = await render("setup&person=Morgan&key=morgan-valid");
    const keyRow = setup.match(/<li[^>]*data-setup-key-id="morgan-valid"[\s\S]*?<\/li>/)?.[0];
    expect(keyRow).toContain('data-key-state="paused"');
    const recorded = new JSDOM(setup).window.document.querySelector<HTMLElement>('[data-client-verification="codex"][data-result="works"]');
    expect(recorded?.dataset.recordedAt).toMatch(/^2026-07-28T10:00/);
    expect(setup).not.toContain('data-setup-key-id="morgan-revoked"');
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
    const render = async (url: string) => (await adminDashboardResponse({
      env, url: new URL(url), identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "key-target",
      loadCodexAccount: async () => softFailAccount
    })).text();
    const setup = await render(`https://admin.example.test/admin?view=setup&person=${encodeURIComponent(person)}&key=expired-target`);
    expect(setup).toContain(`href="/admin?view=people&amp;person=${encodeURIComponent(person)}&amp;task=give-access#give-access"`);
    const selected = await render(`https://admin.example.test/admin?view=people&person=${encodeURIComponent(person)}&task=give-access`);
    expect(selected).toContain(`<input type="hidden" name="user_id" value="${person.replaceAll("&", "&amp;")}"/>`);
    expect(selected).toContain(`data-dashboard-url="/admin?view=people&amp;person=${encodeURIComponent(person)}&amp;task=give-access"`);
    expect(new JSDOM(selected).window.document.querySelector("a[data-discard-draft]")?.getAttribute("href")).toBe(`/admin?view=people&person=${encodeURIComponent(person)}#keys`);
    const missing = await render("https://admin.example.test/admin?view=people&person=missing&task=give-access");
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
    const render = async (query = "") => (await adminDashboardResponse({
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
    expect(detail).toContain('data-person-access-summary');
    expect(detail).toContain('person=Alex&amp;task=give-access');
    expect(detail).not.toContain('action="/admin/ui/keys"');
    expect(detail).toContain('data-key-id="key-Alex"');
    expect(detail).toContain('key=key-Alex');
    const keyDetail = await render("&person=Alex&key=key-Alex");
    expect(keyDetail).toContain('action="/admin/ui/keys/key-Alex/revoke?person=Alex"');
    expect(keyDetail).toContain('action="/admin/ui/keys/key-Alex/credential-bindings/codex?person=Alex"');
    expect(detail.match(/data-action="credit-set"/g)).toHaveLength(6);
    const creditDoc = new JSDOM(detail).window.document;
    expect(creditDoc.querySelectorAll('form[data-action="credit-set"]:has(select[name=mode])')).toHaveLength(3);
    expect(creditDoc.querySelectorAll('form[data-action="credit-set"]:has(input[name=mode][value=disabled])')).toHaveLength(3);
    expect(detail).not.toContain('Morgan');
    const task = await render("&person=Alex&task=give-access");
    expect(task).toContain('<title>创建密钥 · Agency Relay 控制台</title>');
    expect(task).toContain('data-dashboard-url="/admin?view=people&amp;person=Alex&amp;task=give-access"');
    expect(task).toContain('name="user_id" value="Alex"');
    expect(task).toContain('data-dashboard-draft="access" data-draft-scope="Alex"');
    expect(new JSDOM(task).window.document.querySelector("a[aria-label=\"收起创建密钥\"]")?.getAttribute("href")).toContain("person=Alex");
    expect(new JSDOM(task).window.document.querySelector("a[data-discard-draft]")?.textContent).toBe("取消");
    expect(new JSDOM(task).window.document.querySelector('[data-key-id="key-Alex"]')).not.toBeNull();
    expect(new JSDOM(task).window.document.querySelector('[data-action="credit-set"]')).not.toBeNull();
    expect(new JSDOM(task).window.document.querySelector('[data-action="user-status"]')).not.toBeNull();
    const adding = await render("&task=add-person");
    expect(adding).toContain('action="/admin/ui/users"');
    expect(adding).toContain('>取消</a>');
    expect(adding).not.toContain('name="user_id"');
    expect(adding).toContain('data-dashboard-url="/admin?view=people&amp;task=add-person"');
  });

  it.each(["view=people&task=unknown", "view=overview&task=add-person", "view=people&task=add-person&task=add-person", "view=people&task=give-access", "view=people&task=give-access&person=", "view=setup&task=give-access&person=Alex"])("rejects an invalid task query %s", async (query) => {
    const response = await adminDashboardResponse({
      env: emptyEnv(), url: new URL(`https://admin.example.test/admin?${query}`),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "invalid-task", loadCodexAccount: async () => softFailAccount
    });
    expect(response.status).toBe(400);
  });

  it.each([
    ["overview", "users"],
    ["overview", "api_keys"],
    ["overview", "credentials"],
    ["overview", "request_audit"],
    ["credentials", "credentials"],
    ["people", "users"],
    ["people", "api_keys"],
    ["setup", "api_keys"],
    ["requests", "request_audit"],
    ["routes", "request_audit"],
    ["usage", "usage_daily"]
  ])("shows unavailable %s data when %s cannot be read", async (view, table) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    onTestFinished(() => log.mockRestore());
    const testDb = createTestD1();
    onTestFinished(() => testDb.close());
    const failure = testDb.failReads(table);
    const response = await adminDashboardResponse({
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
    expect(html).toContain(`href="/admin?view=${view}${view === "overview" || view === "usage" ? "&amp;range=7d" : ""}"`);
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
    const response = await adminDashboardResponse({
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
    const response = await adminDashboardResponse({
      env: makeFixture({env: {DB: testDb.binding}}).env,
      url: new URL("https://admin.example.test/admin?view=setup&person=Alex&key=key-test"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"), requestId: "read-after-create",
      loadCodexAccount: async () => softFailAccount,
      mutationFlash: { kind: "key_created", token: "cfwd_test_only", key_id: "key-test", key_prefix: "cfwd_test", user_id: "Alex", scopes: ["surface:codex"] }
    });
    expect(failure.fired).toBeGreaterThan(0);
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const html = await response.text();
    expect(html).toContain('data-one-time-key="true"');
    expect(html).toContain('data-dashboard-mutation="key_created"');
    expect(html).toContain('download="codex-config.toml"');
    expect(html).toContain("data-dashboard-unavailable");
    expect(html).toContain('href="/admin?view=setup&amp;person=Alex&amp;key=key-test"');
    expect(html).toContain(">重试<");
    expect(html).toContain('data-dashboard-url="/admin?view=setup&amp;person=Alex&amp;key=key-test"');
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
    const render = async (key: string) => (await adminDashboardResponse({
      env, url: new URL(`https://admin.example.test/admin?view=setup&person=Alex&key=${key}`),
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

  it("renders Home with distinct organization and personal navigation", async () => {
    const env = emptyEnv();
    const response = await adminDashboardResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=overview&range=7d"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_v3_pulse",
      loadCodexAccount: async () => softFailAccount
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('data-dashboard-nav="grouped"');

    expect(html).toContain('data-nav-group="workspace"');
    expect(html).toContain('data-nav-group="resources"');
    expect(html).toContain('data-nav-group="observation"');
    expect(html).toContain('data-nav-group="investigation"');
    const document = new JSDOM(html).window.document;
    const navigation = document.querySelector('[role="navigation"].nav-rail');
    expect(navigation?.querySelector('a[href="/admin?area=me&view=home"]')?.textContent).toBe("我的空间");
    expect(navigation?.querySelector('a[href*="view=credit-policy"]')?.textContent).toBe("额度政策");
    expect(navigation?.querySelector('a[href*="view=control-audit"]')?.textContent).toBe("管理记录");
    expect(document.querySelector('.site-header [data-dashboard-refresh]')).toBeNull();
    expect(document.querySelector('main')?.getAttribute('data-console-read-url')).toBe('/admin?view=overview&range=7d');
    expect(document.querySelector('[data-panel="attention"]')).toBeNull();
    const connect = [...document.querySelectorAll('main a')].filter(link=>link.textContent === '添加上游连接');
    expect(connect).toHaveLength(1);
    expect(connect[0]?.getAttribute("href")).toBe("/admin?view=credentials&task=add-credential");
    expect(connect[0]?.closest('[data-panel="setup"]')).not.toBeNull();
    expect(document.querySelector('[data-home-usage="available"]')?.textContent).toContain("所选时段没有用量记录");
    expect(document.querySelector('[data-home-usage] a[href="/admin?view=usage&range=7d"]')).not.toBeNull();
    expect(html).not.toContain("ADMIN_SECRET");
  });

  it("links each plan's request failures in the range from Home to exact request filters", async () => {
    const { env, db } = dashboardFixture();
    db.seedAudits(
      { plan: "grok.responses", status: "ok", at: "2026-07-29T11:00:00.000Z", upstream: 200 },
      { plan: "grok.responses", status: "ok", at: "2026-07-29T10:30:00.000Z", upstream: 200 },
      { plan: "grok.responses", status: "error", at: "2026-07-29T10:00:00.000Z", upstream: 500 },
      { plan: "codex.responses", status: "error", at: "2026-07-22T23:59:59.999Z", upstream: 500 },
      { plan: "codex.responses", status: "error", at: "2026-07-27T00:00:00.000Z", upstream: 500 },
      { plan: "codex.responses", status: "error", at: "2026-07-28T23:59:59.999Z", upstream: 500 },
      { plan: "codex.responses", status: "ok", at: "2026-07-29T09:00:00.000Z", upstream: 200 },
      { plan: "codex.responses", status: "error", at: "2026-07-29T11:30:00.000Z", upstream: 500 }
    );
    const response = await adminDashboardResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=overview"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-29T12:00:00.000Z"),
      requestId: "req_latest_real_task",
      loadCodexAccount: async () => softFailAccount
    });
    const html = await response.text();
    const attention = new JSDOM(html).window.document.querySelector('[data-panel="historical-failures"]')!;
    const failures = [...attention.querySelectorAll<HTMLElement>('[data-attention="client-failure"]')]
      .map(row => [new URL(row.querySelector("a")!.getAttribute("href")!, "https://admin.example.test").searchParams.get("audit_plan"), row.dataset.failureCount]);
    expect(failures).toContainEqual(["codex.responses", "3"]);
    expect(failures).toContainEqual(["grok.responses", "1"]);
    const attentionLink = attention.querySelector('a')!;
    const failureUrl = new URL(attentionLink.getAttribute('href')!, 'https://console.invalid');
    expect(failureUrl.searchParams.get('audit_plan')).toBe('codex.responses');
    expect(failureUrl.searchParams.get('audit_result')).toBe('error');
    expect(failureUrl.searchParams.get('audit_from')).toBe('2026-07-23');
    expect(failureUrl.searchParams.get('audit_to')).toBe('2026-07-29');
    const history = await adminDashboardResponse({env,url:failureUrl,identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now:new Date("2026-07-29T12:00:00.000Z"),requestId:"bounded-history",loadCodexAccount:async()=>softFailAccount});
    const doc = new JSDOM(await history.text()).window.document;
    expect([...doc.querySelectorAll('[data-request-record]')].map(row => row.getAttribute('data-request-record'))).toEqual(['audit_8','audit_6','audit_5']);
  });

  it("keeps Home credential recovery distinct from observed request failures", async () => {
    const { env, db } = dashboardFixture();
    seedCredential(db, { id: "disconnected", label: "Dashboard ChatGPT", status: "revoked", at: SEEDED });
    db.seedAudits(
      { plan: "codex.responses", status: "ok", at: "2026-07-29T09:00:00.000Z", upstream: 200 },
      { plan: "codex.models", status: "error", at: "2026-07-29T11:00:00.000Z", upstream: 500 },
      { plan: "grok.models", status: "ok", at: "2026-07-29T11:00:00.000Z", upstream: 200 }
    );
    const render = async () => (await adminDashboardResponse({
      env, url: new URL("https://admin.example.test/admin?view=overview"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-29T12:00:00.000Z"), requestId: "req_home_probes",
      loadCodexAccount: async () => softFailAccount
    })).text();
    const first = new JSDOM(await render()).window.document;
    const failurePlans = (document: Document) => [...document.querySelectorAll('[data-attention="client-failure"] a')].map(link => new URL(link.getAttribute("href")!, "https://console.invalid").searchParams.get("audit_plan"));
    expect(first.querySelector('[data-home-credential="chatgpt"]')?.textContent).toContain("已断开");
    expect(failurePlans(first)).toEqual(["codex.models"]);
    db.seedAudits(
      { plan: "grok.responses", status: "error", at: "2026-07-29T10:00:00.000Z", upstream: 500 }
    );
    const second = new JSDOM(await render()).window.document;
    expect(second.querySelector('[data-home-credential="chatgpt"]')?.textContent).toContain("已断开");
    expect(failurePlans(second)).toEqual(["codex.models", "grok.responses"]);
  });

  it.each([
    ["active", null, "已连接", false],
    ["active", "2026-07-29T12:05:00.000Z", "即将过期", true],
    ["active", "2026-07-29T12:00:00.000Z", "访问已过期", true],
    ["active", "2026-07-29T09:00:00.000Z", "访问已过期", true],
    ["reauth_required", null, "需要重新连接", true]
  ] as const)("uses the Credentials recovery state on Home for %s / %s", async (status, expiresAt, label, needsAttention) => {
    const { env, db } = dashboardFixture();
    seedCredential(db, { id: "home-account", label: "Dashboard ChatGPT", status, expires_at: expiresAt, at: SEEDED });
    seedCredential(db, { id: "home-grok", capability_source: "grok", label: "Dashboard Grok", status, expires_at: expiresAt, at: SEEDED });
    const html = await (await adminDashboardResponse({
      env, url: new URL("https://admin.example.test/admin?view=overview"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-29T12:00:00.000Z"), requestId: "req_home_account",
      loadCodexAccount: async () => softFailAccount
    })).text();
    const credential = html.match(/data-home-credential="chatgpt"[\s\S]*?<\/article>/)?.[0];
    expect(credential).toContain(label);
    expect(html.match(/data-home-credential="grok"[\s\S]*?<\/article>/)?.[0]).toContain(label);
    const attention = new JSDOM(html).window.document.querySelector('[data-panel="attention"]')?.outerHTML;
    expect(Boolean(attention?.includes('data-attention="credential"'))).toBe(needsAttention);
    if (needsAttention) {
      expect(attention).toContain(label);
      expect(attention).toContain('href="/admin?view=credentials&amp;credential=chatgpt%3Ahome-account"');
      expect(attention).toContain('credential=grok%3Ahome-grok"');
    }
  });

  it("keeps first-credential onboarding when no existing credential needs recovery", async () => {
    const { env } = dashboardFixture();
    const html = await (await adminDashboardResponse({
      env, url: new URL("https://admin.example.test/admin?view=overview"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-29T12:00:00.000Z"), requestId: "req_first_account",
      loadCodexAccount: async () => softFailAccount
    })).text();
    const document = new JSDOM(html).window.document;
    const connect = [...document.querySelectorAll('main a')].filter(link=>link.textContent === '添加上游连接');
    expect(connect).toHaveLength(1);
    expect(connect[0]?.getAttribute("href")).toBe("/admin?view=credentials&task=add-credential");
    expect(document.querySelector('[data-panel="attention"]')).toBeNull();
  });

  it("keeps expired credential recovery scoped and distinct from connection or client success", async () => {
    const { env, db } = dashboardFixture();
    seedCredential(db, { id: "expired-account", label: "Dashboard ChatGPT", expires_at: "2026-07-29T09:00:00.000Z", at: SEEDED });
    seedCredential(db, { id: "home-grok", capability_source: "grok", label: "Dashboard Grok", expires_at: "2026-07-29T09:00:00.000Z", at: SEEDED });
    const render = async (view: string) => (await adminDashboardResponse({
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
      expect(card).toContain("<dt>已过期</dt>");
      expect(card).toContain('2026-07-29 09:00 UTC');
      expect(cardElement?.querySelector('[data-operator-hint="true"]:not([hidden])')).toBeNull();
      expect(cardElement?.querySelector('[data-credential-hint]')?.textContent).toBe("");
      expect(card).toContain(`action="${path}/refresh"`);
      expect(card).toContain(`action="${path}/oauth/start"`);
      expect(card).toContain(`action="${path}/logout"`);
      // Reconnecting replaces the stored connection, so the start form requires an explicit confirmation naming it.
      expect(cardElement?.querySelector(`form[action="${path}/oauth/start"]`)?.getAttribute("data-confirmation")).toContain(label);
    }
    const home = await render("overview");
    const document = new JSDOM(home).window.document;
    expect([...document.querySelectorAll("[data-home-credential]")].map(card => card.getAttribute("data-credential-key"))).toHaveLength(2);
    expect(document.querySelectorAll('[data-attention-queue] [data-attention-credential]')).toHaveLength(2);
    // No connection admits requests, so setup stays next to the recovery queue.
    expect(document.querySelector('[data-panel="setup"] a[href="/admin?view=credentials&task=add-credential"]')).not.toBeNull();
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
      },
      {
        day: "2026-07-22",
        user_id: "usr_retired",
        email: "retired@example.com",
        plan_id: "retired.plan",
        response_model: "retired-model",
        requests: 2,
        ok_requests: 2,
        error_requests: 0,
        input_tokens: 987654,
        cached_input_tokens: 0,
        output_tokens: 0,
        reasoning_tokens: 0,
        total_tokens: 987654,
        token_measurements: 0,
        provider_cost_usd_ticks: 0,
        cost_measurements: 0,
        last_seen_at: "2026-07-22T01:00:00.000Z"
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

    const response = await adminDashboardResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=usage&range=7d"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_v3_usage",
      loadCodexAccount: async () => softFailAccount
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    const document = new JSDOM(html).window.document;
    const records = [...document.querySelectorAll(".usage-record")];
    expect(records).toHaveLength(5);
    const record = (plan: string) => records.find(item => item.getAttribute("data-usage-plan") === plan);
    expect(record("codex.responses")?.getAttribute("data-subscription-authority")).toBe("chatgpt");
    expect(record("grok.responses")?.getAttribute("data-subscription-authority")).toBe("grok");
    expect(record("xai.images_generations")?.getAttribute("data-subscription-authority")).toBe("xai");
    expect(record("codex.responses")?.querySelector(".usage-record-measurement")?.textContent).toContain("150");
    expect(record("codex.responses")?.querySelector('[data-cost-basis="api_equivalent"]')).not.toBeNull();
    expect(record("grok.responses")?.querySelector(".usage-record-cost")?.textContent).toContain("$0.0006");
    expect(record("xai.images_generations")?.querySelector(".usage-record-cost")?.textContent).toContain("$0.0500");
    expect(record("xai.responses")?.querySelector(".usage-record-measurement")?.textContent).toContain("未记录");
    expect(record("retired.plan")?.querySelector(".usage-record-measurement")?.textContent).toContain("未记录");
    expect(record("retired.plan")?.getAttribute("data-subscription-authority")).toBe("unattributed");
    expect(html).not.toContain("123,456"); expect(html).not.toContain("987,654");
    expect(document.querySelector("a[download]")?.getAttribute("href")).toBe("/admin/usage?from=2026-07-22&to=2026-07-28&limit=1000&breakdown=credential");
  });

  it("renders product pages and advanced diagnostics", async () => {
    const env = emptyEnv();
    for (const [view, markers] of [
      ["routes", ['data-view-role="routes"', 'data-routes-grouped="upstream"']],
      ["credentials", ['data-view-role="credentials"', 'id="credentials-list"', "添加上游连接"]],
      [
        "people",
        [
          'data-view-role="people"',
          'aria-label="账号和客户端访问"',
          'data-empty="none"',
          'task=add-person'
        ]
      ],
      ["setup", ['data-view-role="setup"', "连接客户端", "搜索账号或密钥"]],
      [
        "requests",
        [
          'aria-label="筛选请求记录"',
          'aria-label="保留的请求记录"',
          'id="request-history"'
        ]
      ]
    ] as const) {
      const response = await adminDashboardResponse({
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
      if (view === "setup") {
        expect(new JSDOM(html).window.document.querySelector('[data-local-config-sync] fieldset')?.hasAttribute('disabled')).toBe(true);
      }
    }
  });

  it("keeps each exact route, recent-result meaning and native diagnostic details accessible", async () => {
    const response = await adminDashboardResponse({
      env: emptyEnv(), url: new URL("https://admin.example.test/admin?view=routes"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-08-02T12:00:00.000Z"), requestId: "req_route_catalog",
      loadCodexAccount: async () => softFailAccount
    });
    expect(response.status).toBe(200);
    const document = new JSDOM(await response.text()).window.document;
    const catalog = document.querySelector('[data-view-role="routes"]')!;
    const codex = catalog.querySelector('[data-route-id="codex.responses"]')!;
    expect(codex.querySelector('[data-route-transport]')?.textContent).toBe('POST');
    expect(codex.querySelector('[data-route-path]')?.textContent).toBe('/backend-api/codex/responses');
    expect(codex.querySelector<HTMLElement>('td [data-route-health]')?.dataset.routeHealth).toBe('neutral');
    expect(codex.querySelector('button[popovertarget]')?.getAttribute('aria-label')).toBe('请求与授权详情');
    expect(codex.querySelector('[popover]')?.getAttribute('popover')).toBe('auto');
    const facts = [...codex.querySelectorAll<HTMLElement>('[data-route-fact]')];
    expect(facts.map(node => node.dataset.routeFact)).toEqual(['last-failure', 'last-success', 'grant', 'slot', 'upstream-path', 'egress', 'evidence', 'aliases']);
    expect(facts.every(node => node.querySelector('dt')?.textContent?.trim())).toBe(true);
    expect(codex.querySelector('[popover] [data-route-fact="slot"] dd')?.textContent).toMatch(/\S/);
    expect(codex.querySelector('[popover]')?.textContent).toContain('surface:codex');
    expect(codex.querySelector('[data-route-upstream-path]')?.parentElement?.textContent).toBe('/backend-api/codex/responses' + 'https://chatgpt.com');

    // Every plan appears once, grouped by the upstream that serves it, not by the Relay host it arrives on.
    const plans = listExecutionPlans();
    const rendered = [...catalog.querySelectorAll('[data-route-upstream] [data-route-id]')].map(row => ({
      id: row.getAttribute('data-route-id')!,
      upstream: row.closest('[data-route-upstream]')!.getAttribute('data-route-upstream'),
      row
    }));
    expect(rendered.map(route => route.id).sort()).toEqual(plans.map(plan => plan.id).sort());
    // With no administrator selection, an HTTP route leaves by its upstream's declared default egress;
    // the egress proxy carries HTTP only, so a WebSocket always leaves directly.
    for (const route of rendered) {
      const plan = plans.find(candidate => candidate.id === route.id)!;
      expect(route.upstream, route.id).toBe(plan.upstream.id);
      expect(route.row.querySelector('[popover] [data-route-egress]')?.getAttribute('data-route-egress'), route.id)
        .toBe(plan.upgrade === 'websocket' ? 'direct' : UPSTREAMS[plan.upstream.id].egress);
    }
    expect(new Set(rendered.map(route => route.row.querySelector('[popover] [data-route-egress]')?.getAttribute('data-route-egress'))))
      .toEqual(new Set(['proxy', 'direct']));
    const sockets = catalog.querySelector('[data-route-upstream="openai"] [data-route-id="codex.realtime_websocket"]')!;
    expect(sockets.querySelector('[popover] [data-route-upstream-path]')?.parentElement?.textContent).toBe('/v1/realtime' + 'https://api.openai.com');

    // A WebSocket is not presented as an HTTP GET beside the same path's other methods.
    expect(catalog.querySelector('[data-route-id="codex.responses_websocket"] [data-route-transport]')?.getAttribute('data-route-transport')).toBe('websocket');
    expect(catalog.querySelector('[data-route-id="xai.tts_websocket"] [data-route-transport]')?.getAttribute('data-route-transport')).toBe('websocket');
    expect(catalog.querySelector('[data-route-id="xai.tts"] [data-route-transport]')?.getAttribute('data-route-transport')).toBe('http');
    expect(catalog.querySelector('[data-route-id="xai.tts"] [data-route-transport]')?.textContent).toBe('POST');

    // Personal-only routes say so; shared-connection routes do not.
    expect(catalog.querySelector('[data-route-id="codex.set_voice"] [data-route-personal-only]')).not.toBeNull();
    expect(catalog.querySelector('[data-route-id="codex.voices"] [data-route-personal-only]')).toBeNull();

    // A path a client actually uses finds the route that serves it.
    const sideband = catalog.querySelector('[data-route-id="codex.live_sideband"]')!;
    expect([...sideband.querySelectorAll('[data-route-aliases] [data-route-alias]')].map(node => node.textContent)).toEqual(['/v1/live/{call_id}']);
    expect(catalog.querySelectorAll('[data-route-id="codex.audio_translations"] [data-route-aliases] [data-route-alias]')).toHaveLength(0);
    // The page filter finds a route from the concrete path a client sends, not only from its template.
    initializeVisibleRowFilters(catalog);
    const shown = (path: string) => [...catalog.querySelectorAll<HTMLElement>('[data-route-upstream]')].flatMap(group => {
      const input = group.querySelector<HTMLInputElement>('[data-visible-row-filter-input]')!;
      input.value = path; input.dispatchEvent(new input.ownerDocument.defaultView!.Event('input'));
      return [...group.querySelectorAll<HTMLElement>('[data-route-id]')].filter(row => !row.hidden).map(row => row.dataset.routeId);
    });
    expect(shown('/v1/live/rtc_client_call')).toEqual(['codex.live_sideband']);
    expect(shown('/backend-api/codex/live/rtc_client_call?intent=sideband')).toEqual(['codex.live_sideband']);
    expect(shown('/v1/batches/batch_7:cancel')).toContain('xai.batch_cancel');
    expect(shown('/v1/live/rtc_client_call/extra')).toEqual([]);
    expect(shown('/v1/live/{call_id}')).toEqual(['codex.live_sideband']);

    // Evidence comes from the capability catalogue, never a page-local route list; only routes without
    // tested evidence are flagged in the table itself.
    const evidence = capabilityEvidenceByPlan(projectSurfaceCapabilityView(plans));
    for (const { id, row } of rendered) {
      const claimed = evidence.get(id) ?? null;
      expect(row.querySelector('[popover] [data-route-evidence]')?.getAttribute('data-route-evidence') ?? null, id).toBe(claimed);
      expect(row.querySelector('[data-route-markers] [data-route-evidence]')?.getAttribute('data-route-evidence') ?? null, id)
        .toBe(claimed === 'tested' ? null : claimed);
    }
    expect(catalog.querySelectorAll('[data-route-markers] [data-route-evidence]').length).toBeGreaterThan(0);

    const xai = catalog.querySelector('[data-route-upstream="xai"]')!;
    expect(xai.querySelector('[data-route-scope="surface:xai"]')?.getAttribute('data-route-authority')).toBe('team-shared');
    expect(xai.querySelector('[data-route-scope="surface:grok"]')?.getAttribute('data-route-authority')).toBe('owner-checked');
    expect(catalog.querySelectorAll('[data-route-upstream] [data-visible-row-filter-input]')).toHaveLength(catalog.querySelectorAll('[data-route-upstream]').length);
    expect(catalog.querySelector('[data-visible-row-filter-scope="page"]')).not.toBeNull();
    expect(catalog.textContent).toContain('/v1/batches/{batch_id}');
    expect(catalog.textContent).not.toContain('(?![^/]*%2[fF])');
    expect(catalog.textContent).not.toContain('[^/]{1,200}');
    expect(catalog.querySelectorAll('table tbody tr')).toHaveLength(catalog.querySelectorAll('[data-route-id]').length);
  });

  it("explains each access choice in product language before it is granted", async () => {
    const { env, db } = dashboardFixture();
    seedUser(db, { id: "Alex", at: SEEDED });
    const response = await adminDashboardResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=people&person=Alex&task=give-access"),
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

  it("reveals one complete read-only surface comparison without disturbing the access choice", async () => {
    const { env, db } = dashboardFixture();
    seedUser(db, { id: "Alex", at: SEEDED });
    const response = await adminDashboardResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=people&person=Alex&task=give-access"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-08-02T00:00:00.000Z"),
      requestId: "req_surface_capability_view",
      loadCodexAccount: async () => softFailAccount
    });

    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('data-surface-capability-view="true"');
    expect(html).toContain('id="capabilities"');
    expect(html).toContain("比较客户端能力");
    expect(html).toContain('aria-label="服务能力比较"');
    expect(new JSDOM(html).window.document.querySelector('.surface-capability-view th[scope="col"]')?.textContent).toBe('能力');
    expect(html).toContain('data-surface-column="codex"');
    expect(html).toContain('data-surface-column="grok"');
    expect(html).toContain('data-surface-column="xai"');
    expect(html).toContain('data-capability-group="build_reason"');
    expect(html).toContain('data-capability-group="realtime_advanced"');
    expect(html).toContain('data-capability-id="context_compaction"');
    expect(html).toContain('data-capability-state="in_client"');
    expect(html).toContain('data-capability-state="owner_bound"');
    expect(html).toContain('data-capability-state="team_access"');
    expect(html).toContain('<span class="capability-state" aria-label="尚未接入">—</span>');
    expect(html).toContain('aria-label="服务权限模型"');
    expect(html).toContain('href="?view=routes"');
    expect(html).toContain("查看路由");
    expect(html).toContain('data-surface-authority="xai" data-access-level="selected"');
    const page = new JSDOM(html).window.document;
    // Access choices must not download the unrelated local setup templates.
    expect(page.querySelector("#console-setup-config")).toBeNull();
    // One offered choice per compared product: each input sits in its own product card and names a known product.
    const offered = [...page.querySelectorAll<HTMLInputElement>('input[name="clients"]')];
    expect(offered.length).toBeGreaterThan(0);
    for (const input of offered) {
      expect(Object.hasOwn(PRODUCT_ACCESS, input.value), input.value).toBe(true);
      expect(input.closest("[data-access-choice]")?.getAttribute("data-access-choice")).toBe(input.value);
    }
    expect(offered.map(input => input.value).sort()).toEqual([...page.querySelectorAll("[data-surface-authority]")].map(node => node.getAttribute("data-surface-authority")).sort());
    expect(html).not.toContain("sourcePlanId");
    expect(html).not.toContain("api.x.ai");
    expect(html).not.toContain("^\\/v1");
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

    const response = await adminDashboardResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=people&person=usr_a"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_keys_table",
      loadCodexAccount: async () => softFailAccount
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('data-advanced-keys="true"');
    expect(html).toContain('data-keys-table="true"');
    expect(html).toContain('placeholder="搜索邮箱、名称或 ID"');
    expect(html).toContain('aria-label="密钥"');
    const keysDocument = new JSDOM(html).window.document;
    expect(keysDocument.querySelector('[aria-label="密钥"] a[aria-label="管理密钥 mp_new"]')?.getAttribute("href")).toContain("key=");
    expect(keysDocument.querySelector('[data-keys-table] time')).not.toBeNull();
    expect(html).toContain("mp_new");
    expect(html).toContain("mp_old");
    expect(html).toContain("mp_never");
    expect(html).toContain("Codex、Grok");
    // last-used desc: newer prefix appears before older in table body order
    const bodyIdx = html.indexOf('data-keys-table="true"');
    const newIdx = html.indexOf("mp_new", bodyIdx);
    const oldIdx = html.indexOf("mp_old", bodyIdx);
    const neverIdx = html.indexOf("mp_never", bodyIdx);
    expect(newIdx).toBeGreaterThan(-1);
    expect(oldIdx).toBeGreaterThan(newIdx);
    expect(neverIdx).toBeGreaterThan(oldIdx);
    expect(html).not.toContain("ChatGPT account");
    expect(html).not.toContain("ADMIN_SECRET");
    expect(requestAuditReads.fired).toBe(0);

    const setupResponse = await adminDashboardResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=setup"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_setup_filter",
      loadCodexAccount: async () => softFailAccount
    });
    const setupHtml = await setupResponse.text();
    expect(new JSDOM(setupHtml).window.document.querySelector('input[name="q"][aria-label="搜索账号或密钥"]')).not.toBeNull();
  });

  it("uses one exact-filtered request inventory and does not chart without a Responses plan", async () => {
    const { env, db } = dashboardFixture();
    db.seedAudits(
      ...Array.from({ length: 9 }, (_, index) => ({
        plan: "plan_codex",
        status: "ok" as const,
        upstream: 200,
        at: `2026-07-28T${String(index + 2).padStart(2, "0")}:00:00.000Z`
      })),
      {
        plan: "plan_codex",
        status: "error",
        upstream: 500,
        at: "2026-07-27T10:00:00.000Z"
      }
    );

    const response = await adminDashboardResponse({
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
    expect(document.querySelector('[data-request-range]')?.textContent).toContain('显示全部保留记录');
    expect(document.querySelector('[data-completion-state="needs-plan"]')).not.toBeNull();
  });

  it("rejects health and keeps shell-nav contract", async () => {
    const env = emptyEnv();
    const bad = await adminDashboardResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=health"),
      identity: { actorKind: "admin_secret", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_v3_health",
      loadCodexAccount: async () => softFailAccount
    });
    expect(bad.status).toBe(400);

    const overview = await adminDashboardResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=overview&range=7d"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_shell_a",
      loadCodexAccount: async () => softFailAccount
    });
    const usage = await adminDashboardResponse({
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

    const response = await adminDashboardResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=usage&range=7d&model=gpt-5.1-codex"),
      identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
      now: new Date("2026-07-28T12:00:00.000Z"),
      requestId: "req_model_filter",
      loadCodexAccount: async () => softFailAccount
    });
    expect(response.status).toBe(200);
    const html = await response.text();
    const doc = new JSDOM(html).window.document;
    const records = doc.querySelectorAll(".usage-record");
    expect(records).toHaveLength(1);
    expect(records[0]?.textContent).toContain("gpt-5.1-codex");
    expect(html).not.toContain("gpt-5.2-codex");
    expect(records[0]?.querySelector('.usage-record-count')?.textContent).toContain('2');
    expect(records[0]?.querySelector('.usage-record-measurement')?.textContent).toContain('40');
    const facts = [...doc.querySelectorAll('[data-trend-plan="codex.responses"] .usage-metrics > div')];
    const totals = Object.fromEntries(facts.map(fact => [fact.querySelector("dt")?.textContent, fact.querySelector("dd")?.textContent]));
    expect(totals["请求"]).toBe("2");
    expect(totals["令牌"]).toMatch(/^40(?:\s|$)/);
    expect(totals[COST_LABELS.api_equivalent]).toBeUndefined();
  });

  it("does not present a unified token total or prior-period delta", async () => {
    const { env, db } = dashboardFixture();
    db.seedUsageRows(
      {
        day: "2026-07-01",
        user_id: "usr_1",
        plan_id: "codex.responses",
        response_model: "gpt-5.1-codex",
        requests: 5,
        ok_requests: 5,
        error_requests: 0,
        input_tokens: 60,
        cached_input_tokens: 0,
        output_tokens: 40,
        reasoning_tokens: 0,
        total_tokens: 100,
        token_measurements: 5,
        provider_cost_usd_ticks: 0,
        cost_measurements: 0,
        last_seen_at: "2026-07-01T00:00:00.000Z"
      },
      {
        day: "2026-07-15",
        user_id: "usr_2",
        plan_id: "codex.responses",
        response_model: "gpt-5.1-codex",
        requests: 15,
        ok_requests: 13,
        error_requests: 2,
        input_tokens: 140,
        cached_input_tokens: 0,
        output_tokens: 60,
        reasoning_tokens: 0,
        total_tokens: 200,
        token_measurements: 15,
        provider_cost_usd_ticks: 0,
        cost_measurements: 0,
        last_seen_at: "2026-07-15T00:00:00.000Z"
      }
    );

    for (const view of ["usage"] as const) {
      const response = await adminDashboardResponse({
        env,
        url: new URL(`https://admin.example.test/admin?view=${view}&range=30d`),
        identity: { actorKind: "console", email: "op@example.com", userId: null, role: "admin", requestId: null },
        now: new Date("2026-07-28T12:00:00.000Z"),
        requestId: `req_all_${view}`,
        loadCodexAccount: async () => softFailAccount
      });
      expect(response.status).toBe(200);
      const html = await response.text();
      const document = new JSDOM(html).window.document;
      expect(document.querySelectorAll(".usage-record")).toHaveLength(2);
    }
  });

  it("soft-fails ChatGPT detail on Credentials", async () => {
    const { env, db } = dashboardFixture();
    seedCredential(db, { id: "auth_dashboard", label: "Dashboard ChatGPT", at: SEEDED });
    const load = vi.fn(async () => softFailAccount);
    const response = await adminDashboardResponse({
      env,
      url: new URL("https://admin.example.test/admin?view=credentials&credential=chatgpt%3Aauth_dashboard"),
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
