import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { adminDashboardResponse } from "../../src/console/dashboard";
import { type DashboardMutationFlash } from "../../src/console/dashboard-data";
import { unavailableCodexAccountSnapshot, type CodexAccountSnapshot } from "../../src/codex/account";
import { seedCredential, seedKey, seedUser, setDefaultCredential } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";
import { CREDENTIAL_COLUMNS } from "../../src/auth/credentials";

// Both providers' credentials come from one inventory read.
const CREDENTIAL_READ = `SELECT ${CREDENTIAL_COLUMNS} FROM credentials`;

function fixture(failure?: string) {
  const db = createTestD1({ onPrepare: sql => { if (failure && sql.includes(failure)) throw new Error("Synthetic required read failure"); } });
  onTestFinished(() => db.close());
  const at = "2026-09-12T09:00:00.000Z";
  for (const id of ["collision", "chatgpt-only", "name / & 中文"]) {
    seedCredential(db, { id, label: id === "name / & 中文" ? "Long <script> label & 中文" : "Same label", expires_at: at, at });
  }
  for (const id of ["twin", "grok-only"]) {
    seedCredential(db, { id, capability_source: "grok", label: "Same label", status: "reauth_required", at });
  }
  const load = vi.fn(async () => unavailableCodexAccountSnapshot());
  const render = async (query = "", mutationFlash?: DashboardMutationFlash, path = "/admin", view = "credentials") => {
    const response = await adminDashboardResponse({
      env: { DB: db.binding, ADMIN_DASHBOARD_HOST: "admin.example.test" } as Env,
      url: new URL(`https://admin.example.test${path}?view=${view}&range=30d${query}`),
      identity: { actorKind: "console", email: "operator@example.test", userId: null, role: "admin", requestId: null },
      now: new Date("2026-09-12T12:00:00.000Z"), requestId: "credential-detail", loadCodexAccount: load, mutationFlash
    });
    return { response, html: await response.text() };
  };
  return { db, render, load };
}

const detail = (html: string) => new JSDOM(html).window.document.querySelector('.account-detail')?.outerHTML ?? "";
const linkedSection = (html: string) => new JSDOM(html).window.document.getElementById('credential-keys')?.outerHTML ?? "";

function seedLinkedKey(f: ReturnType<typeof fixture>, id: string, input: { person?: string; email?: string; status?: "active" | "revoked"; expires?: string; personStatus?: "active" | "disabled"; grants?: string[]; rawScopes?: string; source?: "chatgpt" | "grok"; credential?: string; bound?: string[] } = {}) {
  const person = input.person ?? `Person ${id}`;
  const grants = input.grants ?? ["surface:grok", "surface:xai"];
  const at = "2026-09-12T09:00:00.000Z";
  seedUser(f.db, { id: person, ...(input.email ? { email: input.email } : {}), status: input.personStatus ?? "active", at });
  const credential = input.credential ?? (input.source === "chatgpt" ? "collision" : "twin");
  const bound = input.bound ?? grants;
  if (bound.includes("surface:xai")) f.db.sqlite.prepare("INSERT OR IGNORE INTO xai_connection_access (user_id,credential_id,updated_at) VALUES(?,?,?)").run(person, credential, at);
  seedKey(f.db, { id, user_id: person, key_hash: `private_hash_${id}`, status: input.status ?? "active", scopes: input.rawScopes ?? grants,
    expires_at: input.expires ?? "2099-01-01T00:00:00.000Z", at, bindings: Object.fromEntries(bound.map(grant => [grant, credential])) });
}

describe("credential linked access", () => {
  it("shows the bound ChatGPT allowance and its reset without presenting an expired window as current", async () => {
    const f = fixture();
    const weeklyWindow = {
      usedPercent: 45.25, windowSeconds: 604_800, resetAfterSeconds: null,
      resetsAt: Date.parse("2026-09-17T20:00:00.000Z") / 1000
    };
    const snapshot: CodexAccountSnapshot = {
      ...unavailableCodexAccountSnapshot(),
      usage: {
        status: "available",
        data: {
          planType: "synthetic",
          rateLimit: {
            allowed: true, limitReached: false,
            primaryWindow: { usedPercent: 65, windowSeconds: 18_000, resetAfterSeconds: null, resetsAt: weeklyWindow.resetsAt },
            secondaryWindow: weeklyWindow
          },
          credits: null, spendControl: null, additionalRateLimits: [], rateLimitReachedType: null,
          resetCreditAvailableCount: null
        }
      }
    };
    f.load.mockResolvedValueOnce(snapshot);
    const current = new JSDOM((await f.render("&credential=chatgpt%3Acollision")).html).window.document;
    const remaining = current.querySelector('[data-subscription-remaining="available"]');
    expect(remaining?.querySelector("strong")?.textContent).toBe("54.75%");
    expect(remaining?.querySelector("time")?.dateTime).toBe("2026-09-17T20:00:00.000Z");

    const policy = { enabled: true, defaultPercent: 0, weekdays: {}, dates: { "2026-09-12": 10, "2026-09-13": 20 } };
    f.db.sqlite.prepare("UPDATE credentials SET daily_usage_policy=? WHERE id='collision'").run(JSON.stringify(policy));
    f.db.sqlite.prepare(`INSERT INTO codex_daily_usage_observations
      (credential_id,day,reset_at,window_seconds,low_bps,high_bps,observed_at)
      VALUES ('collision','2026-09-12',?,604800,7000,7000,'2026-09-12T09:00:00Z')`).run(weeklyWindow.resetsAt);
    weeklyWindow.usedPercent = 75;
    f.load.mockResolvedValueOnce(snapshot);
    const updated = new JSDOM((await f.render("&credential=chatgpt%3Acollision")).html).window.document;
    expect(updated.querySelector('[data-daily-usage-plan="fits"] strong')?.textContent).toBe("25%");
    expect(updated.querySelector('[data-subscription-remaining] strong')?.textContent).toBe("25%");

    weeklyWindow.resetsAt = Date.parse("2026-09-12T11:59:00.000Z") / 1000;
    f.load.mockResolvedValueOnce(snapshot);
    const expired = new JSDOM((await f.render("&credential=chatgpt%3Acollision")).html).window.document;
    expect(expired.querySelector('[data-subscription-remaining="unavailable"]')).not.toBeNull();
    expect(expired.querySelector('[data-subscription-remaining] strong')).toBeNull();
  });

  it("isolates providers and credentials, groups a key's clients, and links its exact owner", async () => {
    const f = fixture();
    seedLinkedKey(f, "grok-both", { person: "People / <team> & 中文", email: "people/<team>&中文@example.test" });
    seedLinkedKey(f, "codex-only", { source: "chatgpt", grants: ["surface:codex"] });
    seedLinkedKey(f, "grok-other", { credential: "grok-only" });
    f.db.sqlite.prepare("INSERT INTO xai_connection_access (user_id,credential_id,updated_at) VALUES (?, 'grok-only', 't')").run("People / <team> & 中文");
    f.db.sqlite.prepare("UPDATE api_key_surface_credentials SET credential_id='grok-only' WHERE api_key_id='grok-both' AND surface_grant='surface:xai'").run();
    const { html } = await f.render("&credential=grok%3Atwin&q=not-matching");
    const list = linkedSection(html);
    expect(new JSDOM(list).window.document.querySelector('[data-linked-keys]')?.getAttribute('data-linked-keys')).toBe('1');
    expect(list.match(/data-linked-key=/g)).toHaveLength(1);
    // The owner is labelled by their mailbox; the link names their exact ID.
    expect(list).toContain("people/&lt;team&gt;&amp;中文@example.test");
    expect(list).toContain("Grok");
    expect(list).not.toContain("xAI API");
    expect(list).not.toContain("codex-only");
    expect(list).not.toContain("grok-other");
    expect(list).toContain('href="/admin?view=people&amp;person=People%20%2F%20%3Cteam%3E%20%26%20%E4%B8%AD%E6%96%87&amp;key=grok-both"');
    expect(list).not.toContain("<form");
    expect(html).not.toContain("private_hash_");
    const other = await f.render("&credential=grok%3Agrok-only");
    expect(linkedSection(other.html).match(/data-linked-key=/g)).toHaveLength(2);
    expect(linkedSection(other.html)).toContain("Grok · xAI API");
    const codex = await f.render("&credential=chatgpt%3Acollision");
    expect(linkedSection(codex.html)).toContain('data-linked-key="codex-only"');
    expect(linkedSection(codex.html)).not.toContain("grok-both");
    expect(f.load.mock.calls).toEqual([["collision"]]);
  });

  it.each([
    [{}, "有效"], [{ status: "revoked" }, "已撤销"], [{ expires: "2026-09-12T12:00:00.000Z" }, "已过期"],
    [{ personStatus: "disabled" }, "已暂停 — 账号已停用"],
    [{ rawScopes: "surface:grok" }, "Grok — 未授予"],
    [{ grants: ["surface:grok"], bound: ["surface:grok", "surface:xai"] }, "xAI API — 未授予"]
  ] as const)("keeps access state explicit: %j", async (input, label) => {
    const f = fixture();
    seedLinkedKey(f, "state-key", input as Parameters<typeof seedLinkedKey>[2]);
    const { html } = await f.render("&credential=grok%3Atwin");
    expect(linkedSection(html)).toContain(label);
  });

  it("counts every linked key and pages without duplicating multi-client bindings", async () => {
    const f = fixture();
    for (let i = 0; i < 65; i++) seedLinkedKey(f, `key-${String(i).padStart(3, "0")}`);
    const first = await f.render("&credential=grok%3Atwin&q=ChatGPT");
    expect(new JSDOM(linkedSection(first.html)).window.document.querySelector('[data-linked-keys]')?.getAttribute('data-linked-keys')).toBe('65');
    expect(linkedSection(first.html).match(/data-linked-key=/g)).toHaveLength(40);
    expect(linkedSection(first.html)).toContain('q=ChatGPT&amp;page=2#credential-keys');
    const second = await f.render("&credential=grok%3Atwin&q=ChatGPT&page=2");
    expect(linkedSection(second.html).match(/data-linked-key=/g)).toHaveLength(25);
    expect(linkedSection(second.html)).toContain('data-linked-key="key-064"');
    expect(second.html).toContain('name="return_page" value="2"');
    expect(new JSDOM(second.html).window.document.querySelector("a[data-task-close]")?.getAttribute("href")).toBe("/admin?view=credentials&q=ChatGPT#credentials-list");
    const switchLink = second.html.match(/class="account-link"[^>]*href="([^"]*credential=chatgpt%3Acollision[^"]*)"/)?.[1];
    expect(switchLink).toBeDefined();
    expect(switchLink).not.toContain("page=");
    const beyond = await f.render("&credential=grok%3Atwin&page=3");
    expect(beyond.html).toContain('data-empty="page"');
    expect(beyond.html).not.toContain('data-empty="none"');
    expect(new JSDOM(linkedSection(beyond.html)).window.document.querySelector("[data-linked-keys]")?.getAttribute("data-linked-keys")).toBe("65");
    expect(f.load).not.toHaveBeenCalled();
  });

  it("keeps missing linked-access reads unavailable and skips them outside exact details", async () => {
    const f = fixture();
    const failure = f.db.failReads("api_keys");
    for (const query of ["", "&task=add-credential", "&credential=grok%3Amissing"]) expect((await f.render(query)).response.status).toBe(200);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    const { response, html } = await f.render("&credential=grok%3Atwin", { kind: "credential_refreshed", capability_source: "grok", credential_id: "twin" });
    expect(failure.fired).toBeGreaterThan(0);
    expect(response.status).toBe(503);
    expect(html).toContain('data-mutation-flash="credential_refreshed"');
    expect(html).toContain("data-dashboard-unavailable");
    expect(html).not.toContain("data-linked-keys=");
    expect(html).not.toContain('data-empty="none"');
    expect(f.load).not.toHaveBeenCalled();
  });

  it("keeps disconnect unavailable until the retirement impact is known and recovers on a fresh read", async () => {
    const f = fixture();
    const failure = f.db.failReads("organization_surface_credential_defaults");
    f.db.sqlite.prepare("UPDATE credentials SET expires_at=NULL WHERE id='collision'").run();
    const failed = await f.render("&credential=chatgpt%3Acollision");
    expect(failure.fired).toBeGreaterThan(0);
    expect(failed.response.status).toBe(200);
    const failedDocument = new JSDOM(failed.html).window.document;
    expect(failedDocument.querySelector('[data-retirement="unavailable"] [data-read-state="unavailable"] a')?.getAttribute("href")).toBe("/admin?view=credentials&credential=chatgpt%3Acollision");
    expect(failedDocument.querySelector('[data-retirement="true"]')).toBeNull();
    const disconnect = failedDocument.querySelector<HTMLButtonElement>('[data-action="logout-chatgpt"] button');
    expect(disconnect?.disabled).toBe(true);
    expect(disconnect?.dataset.disconnectBlock).toBe("impact-unread");
    expect(failedDocument.querySelector<HTMLButtonElement>('[data-action="refresh-chatgpt"] button')?.disabled).toBe(false);
    expect(failedDocument.querySelector('[data-action="logout-chatgpt"] .confirmation-fallback')).toBeNull();

    failure.restore();
    const recovered = await f.render("&credential=chatgpt%3Acollision");
    const recoveredDocument = new JSDOM(recovered.html).window.document;
    expect(recovered.response.status).toBe(200);
    expect(recoveredDocument.querySelector('[data-retirement="unavailable"]')).toBeNull();
    expect(recoveredDocument.querySelector('[data-retirement-block="true"]')).toBeNull();
    expect(recoveredDocument.querySelector<HTMLButtonElement>('[data-action="logout-chatgpt"] button')?.disabled).toBe(false);
    expect(recoveredDocument.querySelector('[data-action="logout-chatgpt"] .confirmation-fallback')).not.toBeNull();
  });

  it.each([false,true])("keeps unrevoked bindings blocking disconnect without disabling connection recovery (expired and disabled=%s)", async expired => {
    const f = fixture();
    f.db.sqlite.prepare("UPDATE credentials SET expires_at=NULL WHERE id='collision'").run();
    seedLinkedKey(f, "live-codex", { source: "chatgpt", grants: ["surface:codex"], ...(expired ? {expires:"2026-01-01T00:00:00.000Z",personStatus:"disabled"} : {}) });
    const { html } = await f.render("&credential=chatgpt%3Acollision");
    const document = new JSDOM(html).window.document;
    expect(document.querySelector<HTMLElement>('[data-retirement-block="true"]')?.dataset).toMatchObject({liveKeys: "1", defaultConnections: "0"});
    const disconnect = document.querySelector<HTMLButtonElement>('[data-action="logout-chatgpt"] button');
    expect(disconnect?.disabled).toBe(true);
    expect(disconnect?.dataset.disconnectBlock).toBe("live-keys");
    expect(document.querySelector<HTMLButtonElement>('[data-action="refresh-chatgpt"] button')?.disabled).toBe(false);
  });
});

describe("exact credential tasks", () => {
  it.each([["  CHatGPT  ", 3], ["Grok", 2], ["需要重新连接", 2], ["访问已过期", 3], ["<script>", 1], ["中文", 1], ["not present", 0]] as const)("searches displayed metadata with %s", async (query, count) => {
    const f = fixture();
    const { response, html } = await f.render(`&q=${encodeURIComponent(query)}`);
    expect(response.status).toBe(200);
    expect([...html.matchAll(/<li data-credential-key=/g)]).toHaveLength(count);
    expect(html).toContain('class="inventory-search"');
    expect(html).toContain('method="get"');
    expect(html).toContain('action="/admin#credentials-list"');
    expect(html).toContain('data-dashboard-search');
    expect(new JSDOM(html).window.document.querySelector('#credentials-list form[method="post"]')).toBeNull();
    expect(f.load).not.toHaveBeenCalled();
    if (!count) {
      expect(html).toContain('data-empty="filter"');
      expect(html).not.toContain('data-empty="none"');
    }
  });

  it("keeps exact detail, parent, creation and native search context independent of matches", async () => {
    const f = fixture();
    const { html } = await f.render("&q=Grok&credential=chatgpt%3Acollision");
    expect(html.match(/<li data-credential-key=/g)).toHaveLength(2);
    expect(detail(html)).toContain('data-capability-source="chatgpt"');
    expect(f.load.mock.calls).toEqual([["collision"]]);
    expect(new JSDOM(html).window.document.querySelector("a[data-task-close]")?.getAttribute("href")).toBe("/admin?view=credentials&q=Grok#credentials-list");
    expect(html).toContain('href="/admin?view=credentials&amp;q=Grok&amp;task=add-credential#credential-detail"');
    expect(html).toContain('name="q" value="Grok"');
    expect(html).toContain('name="return_q" value="Grok"');
    expect(html).toContain('name="credential" value="chatgpt:collision"');
    const add = await f.render("&q=Grok&task=add-credential");
    expect(detail(add.html).match(/name="return_q" value="Grok"/g)).toHaveLength(2);
    expect(detail(add.html)).toContain('action="/admin/ui/credentials"');
    const empty = await f.render("&q=not-present&credential=chatgpt%3Acollision");
    expect(empty.html).toContain('data-empty="filter"');
    expect(detail(empty.html)).toContain('data-capability-source="chatgpt"');
  });

  it("escapes search context without turning it into HTML or navigation fields", async () => {
    const f = fixture();
    const { html } = await f.render(`&q=${encodeURIComponent('"<&task=add-credential')}&task=add-credential`);
    expect(html).toContain('name="return_q" value="&quot;&lt;&amp;task=add-credential"');
    expect(html).toContain('q=%22%3C%26task%3Dadd-credential');
    expect(html).not.toContain('value=""<&');
  });

  it("keeps root-path selection links in the current document's navigation scope", async () => {
    const f = fixture();
    const { html } = await f.render("", undefined, "/");
    expect(html).toContain('href="/?view=credentials&amp;credential=chatgpt%3Acollision#credential-detail"');
    expect(new JSDOM(html).window.document.querySelector('#credentials-list a[href^="/admin?view=credentials"]')).toBeNull();
  });
  it("shows a complete inventory and independent default tasks without reading provider snapshots", async () => {
    const f = fixture();
    const { response, html } = await f.render();
    expect(response.status).toBe(200);
    expect(html.match(/<li data-credential-key=/g)).toHaveLength(5);
    expect(html).toContain("credential=chatgpt%3Acollision");
    expect(html).toContain("credential=grok%3Atwin");
    expect(html).toContain("task=add-credential");
    expect(new JSDOM(html).window.document.querySelector('#credentials-list form[method="post"]')).toBeNull();
    expect(new JSDOM(html).window.document.querySelectorAll('.account-defaults form')).toHaveLength(3);
    expect(html).not.toContain("data-chatgpt-upstream");
    expect(f.load).not.toHaveBeenCalled();
  });

  it.each(["chatgpt", "grok"])("keeps same-label %s controls isolated", async source => {
    const f = fixture();
    const id = source === "chatgpt" ? "collision" : "twin";
    const { response, html } = await f.render(`&credential=${source}%3A${id}`);
    expect(response.status).toBe(200);
    const pane = detail(html);
    expect(pane).toContain(`data-capability-source="${source}"`);
    expect(pane).not.toContain(`data-capability-source="${source === "chatgpt" ? "grok" : "chatgpt"}"`);
    expect(pane).toContain(`data-credential-id="${id}"`);
    const actions = [...pane.matchAll(/<form[^>]*\saction="([^"]+)"/g)].map(match => match[1]);
    const prefix = `/admin/ui/credentials/${id}/`;
    expect(actions.length).toBeGreaterThan(0);
    expect(actions.every(action => action.startsWith(prefix))).toBe(true);
    expect(html).toContain(`data-dashboard-url="/admin?view=credentials&amp;credential=${source}%3A${id}"`);
    expect(new JSDOM(html).window.document.querySelector("a[data-task-close]")?.getAttribute("href")).toBe("/admin?view=credentials#credentials-list");
    if (source === "chatgpt") {
      expect(f.load.mock.calls).toEqual([["collision"]]);
      const dossier = new JSDOM(pane).window.document.querySelector('[data-chatgpt-dossier]')!;
      expect(dossier.getAttribute('data-upstream-read')).toBe('unavailable');
      expect(dossier.querySelector('[data-slot="badge"]')).not.toBeNull();
    } else expect(f.load).not.toHaveBeenCalled();
  });

  it.each(["chatgpt:missing", "grok:chatgpt-only", "chatgpt:grok-only"])("never substitutes controls for %s", async key => {
    const f = fixture();
    const { response, html } = await f.render(`&credential=${encodeURIComponent(key)}`);
    expect(response.status).toBe(200);
    expect(new JSDOM(detail(html)).window.document.querySelector("[data-credential-missing]")).not.toBeNull();
    expect(detail(html)).not.toContain('method="post"');
    expect(f.load).not.toHaveBeenCalled();
  });

  it("preserves and escapes an exact identifier independently of its display label", async () => {
    const f = fixture();
    const { html } = await f.render(`&credential=${encodeURIComponent("chatgpt:name / & 中文")}`);
    expect(f.load.mock.calls).toEqual([["name / & 中文"]]);
    expect(detail(html)).toContain("Long &lt;script&gt; label &amp; 中文");
    expect(detail(html)).toContain('/admin/ui/credentials/name%20%2F%20%26%20%E4%B8%AD%E6%96%87/refresh');
  });

  it("keeps creation separate and native without provider reads", async () => {
    const f = fixture();
    const { html } = await f.render("&task=add-credential");
    expect(detail(html)).toContain('<h2>添加上游连接</h2>');
    const forms = [...new JSDOM(detail(html)).window.document.querySelectorAll<HTMLFormElement>('form[action="/admin/ui/credentials"]')];
    expect(forms.map(form => form.querySelector<HTMLInputElement>('input[name="capability_source"]')?.value)).toEqual(["chatgpt", "grok"]);
    expect(detail(html)).not.toContain('name="return_range"');
    expect(detail(html)).not.toContain('data-mgmt-state=');
    expect(f.load).not.toHaveBeenCalled();
  });

  it.each(["chatgpt", "grok"] as const)("keeps %s sign-in material and cancel bound to its selected credential", async source => {
    const f = fixture();
    const id = source === "chatgpt" ? "collision" : "twin";
    const flash: DashboardMutationFlash = { kind: "credential_oauth_started", capability_source: source, credential_id: id, session_id: "synthetic-pending", authorize_url: "https://example.test/login", redirect_uri: "http://localhost/callback" };
    const { html } = await f.render("", flash);
    const pane = detail(html);
    expect(pane).toContain('data-mgmt-state="authorizing"');
    expect(pane).toContain('name="session_id" value="synthetic-pending"');
    expect(pane).toMatch(new RegExp(`<a[^>]*href="/admin\\?view=credentials&amp;credential=${source}%3A${id}"[^>]*data-action="oauth-cancel"`));
    expect(pane).not.toContain('data-dashboard-draft=');
    expect(pane).not.toContain('name="return_range"');
    const returned = await f.render(`&credential=${source}%3A${id}`);
    expect(returned.html).not.toContain('data-oauth-pending="true"');
    expect(returned.html).not.toContain('synthetic-pending');
  });

  it("keeps a required credential inventory failure unavailable", async () => {
    const f = fixture(CREDENTIAL_READ);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => spy.mockRestore());
    const { response, html } = await f.render("&credential=chatgpt%3Acollision");
    expect(response.status).toBe(503);
    expect(html).toContain("data-dashboard-unavailable");
    expect(html).not.toContain('method="post"');
  });

  it.each(["&credential=", "&credential=unknown%3Acollision", "&credential=chatgpt%3A", "&credential=chatgpt%3A%20", "&credential=chatgpt%3Acollision&credential=grok%3Atwin", "&credential=chatgpt%3Acollision&task=add-credential", "&credential=chatgpt%3Ax%00", "&task=give-access", "&q=one&q=two", "&q=%00", `&q=${"a".repeat(257)}`, "&page=1", "&credential=grok%3Atwin&page=0", "&credential=grok%3Atwin&page=2&page=3", "&credential=grok%3Atwin&page=9007199254740991", "&key_q=test", "&key_page=1"])("rejects an ambiguous or invalid account query: %s", async query => {
    const f = fixture();
    const { response, html } = await f.render(query);
    expect(response.status).toBe(400);
    expect(new JSDOM(html).window.document.querySelector("[data-error-code]")?.getAttribute("data-error-code")).toBe("invalid_query");
    expect(f.load).not.toHaveBeenCalled();
  });
});


describe("ChatGPT admission presentation", () => {
  // Accept independent health and pause facts; reject a pause rendered as logout
  // or a selectable replacement. Equivalent control layout changes remain valid.
  it.each([["active", "已连接"], ["reauth_required", "需要重新连接"], ["revoked", "已断开"]])("retains %s health while paused and excludes new assignment", async (status, health) => {
    const f = fixture();
    setDefaultCredential(f.db, "surface:codex", "collision", "2026-09-12");
    seedLinkedKey(f, "pause-bound", {source: "chatgpt", grants: ["surface:codex"]});
    f.db.sqlite.prepare("UPDATE credentials SET admission_state='paused',status=?,expires_at=NULL WHERE id='collision'").run(status);
    const {html} = await f.render("&credential=chatgpt%3Acollision");
    const document = new JSDOM(html).window.document;
    const task = document.querySelector('[data-credential-detail="chatgpt:collision"]')!;
    expect(task.querySelector('[data-credential-status]')?.textContent).toBe(health);
    const control = task.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(control.disabled).toBe(status === "revoked");
    expect(task.querySelector('[data-action="chatgpt-resume"]')?.getAttribute("action")).toBe("/admin/ui/credentials/collision/resume");
    expect(task.querySelector<HTMLElement>('[data-credential-admission-form]')?.dataset).toMatchObject({impactKeys: "1", impactBindings: "1", impactDefaults: "1"});
    expect(task.querySelector('[data-admission-impact]')?.textContent).not.toBe("");
    const defaults = new JSDOM((await f.render()).html).window.document;
    const option = defaults.querySelector<HTMLOptionElement>('#default-codex-credential option[value="collision"]')!;
    expect(option.selected).toBe(true); expect(option.disabled).toBe(true); expect(option.dataset.admissionState).toBe("paused");
    expect(document.querySelector('[data-credential-key="grok:twin"]')).not.toBeNull();
    expect(document.querySelector('[data-credential-key="grok:twin"] [data-credential-admission]:not([hidden])')).toBeNull();
    expect(f.load).not.toHaveBeenCalled();
  });

  it("requires impact and explicit native confirmation without blocking credential recovery", async () => {
    const f = fixture();
    const {html} = await f.render("&credential=chatgpt%3Acollision");
    const document = new JSDOM(html).window.document;
    const form = document.querySelector<HTMLFormElement>('[data-action="chatgpt-pause"]')!;
    expect(form.action).toBe("/admin/ui/credentials/collision/pause");
    expect(form.querySelector<HTMLInputElement>('input[name="confirm"]')?.value).toBe("1");
    expect(form.checkValidity()).toBe(false);
    form.querySelector<HTMLInputElement>('[data-confirmation-fallback] input')!.checked = true;
    expect(form.checkValidity()).toBe(true);
    expect(form.dataset.confirmation).toContain("Same label（collision）");
    expect(form.dataset).toMatchObject({admissionState: "enabled", impactKeys: "0", impactBindings: "0", impactDefaults: "0"});
    expect(form.dataset.confirmationDetails).toBeTruthy();
    expect(form.querySelector('[data-confirmation-prompt] [data-confirmation-details]')?.textContent).toBe(form.dataset.confirmationDetails);
    expect(document.querySelector<HTMLButtonElement>('[data-action="refresh-chatgpt"] button')?.disabled).toBe(false);
    const unavailable = fixture();
    const failure = unavailable.db.failReads("organization_surface_credential_defaults");
    const failed = new JSDOM((await unavailable.render("&credential=chatgpt%3Acollision")).html).window.document;
    expect(failure.fired).toBeGreaterThan(0);
    expect(failed.querySelector<HTMLButtonElement>('[data-action="chatgpt-pause"] [role="switch"]')?.disabled).toBe(true);
    expect(failed.querySelector('[data-action="chatgpt-pause"] [data-confirmation-fallback]')).toBeNull();
  });

  it("keeps the exact confirmed credential result metadata-only with read-only recovery", async () => {
    const f = fixture();
    const {html} = await f.render("&credential=chatgpt%3Acollision", {kind:"credential_admission",capability_source:"chatgpt",credential_id:"collision",admission_state:"enabled"});
    const document = new JSDOM(html).window.document;
    expect(document.querySelector<HTMLElement>('[data-mutation-flash="credential_admission"]')?.dataset).toMatchObject({capabilitySource: "chatgpt", admissionState: "enabled"});
    expect(document.querySelector('[data-mutation-flash="credential_admission"]')?.textContent).toContain("恢复接收请求");
    expect(document.querySelector('[data-mutation-flash="credential_admission"] a')?.getAttribute("href")).toBe("/admin?view=credentials&credential=chatgpt%3Acollision");
    expect(f.load).not.toHaveBeenCalled();
  });
});

it("retains a paused key binding as the disabled selected choice instead of substituting another credential", async () => {
  const f = fixture();
  seedLinkedKey(f, "pause-binding", {person:"pause-person",source:"chatgpt",grants:["surface:codex"]});
  f.db.sqlite.exec("UPDATE credentials SET admission_state='paused' WHERE id='collision'");
  const {html} = await f.render("&person=pause-person&key=pause-binding", undefined, "/admin", "people");
  const document = new JSDOM(html).window.document;
  const option = document.querySelector<HTMLOptionElement>('[data-action="credential-binding-set"] option[value="collision"]')!;
  expect(option.selected).toBe(true); expect(option.disabled).toBe(true); expect(option.dataset.optionState).toBe("paused");
  expect(document.querySelector<HTMLOptionElement>('[data-action="credential-binding-set"] option[value="chatgpt-only"]')?.disabled).toBe(false);
});
