import { CATALOG_OPERATIONS } from "../../src/catalog/catalog";
import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished } from "vitest";
import { consoleResponse } from "../../src/console/dashboard";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedUser } from "../support/rows";
import { adminForm, createKey, DASHBOARD_ADMIN_ID, importSharedCredential, makeFixture, SHARED_CREDENTIAL_ID } from "../router/fixture";

// The operation catalog as an administrator reads it: a directory of capabilities or upstream
// sources, the operations a capability, a source or a filter lists, each with its latest record
// through the chosen connection, the connection's test, and an operation's own page.

const NOW = new Date("2026-12-21T11:08:00.000Z");
const PROXY = { EGRESS_PROXY: { fetch: async () => new Response(null) }, EGRESS_PROXY_SECRET: "s" };
const IDENTITY = { actorKind: "console", email: "admin@example.test", userId: "admin", role: "admin", requestId: null } as const;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

function setup(proxy = true) {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const env = { DB: db.binding, ...(proxy ? PROXY : {}) } as unknown as Env;
  seedUser(db, { id: "admin", email: "admin@example.test", role: "admin" });
  seedUser(db, { id: "wang", email: "wang@example.test" });
  seedCredential(db, { id: "team", label: "Team Codex" });
  seedCredential(db, { id: "spare", label: "Spare Codex" });
  seedCredential(db, { id: "grokc", capability_source: "grok", label: "Team Grok" });
  const audit = db.sqlite.prepare(`INSERT INTO request_audit (id, created_at, user_id, key_id, credential_id, plan_id, status, upstream_status, latency_ms)
    VALUES (?, ?, 'wang', 'k1', ?, ?, ?, ?, 10)`);
  // Through Team: a success after the refusal below, and a catalog read before it.
  audit.run("r1", ago(60), "team", "codex.responses", "ok", 200);
  audit.run("r2", ago(180), "team", "codex.models", "ok", 200);
  audit.run("r3", ago(90), "team", "codex.responses_websocket", "ok", 101);
  // Through Spare: one failure.
  audit.run("r4", ago(120), "spare", "codex.responses", "error", 502);
  db.sqlite.prepare(`INSERT INTO admission_denials (day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at)
    VALUES ('2026-12-21', 'k1', 'wang', 'surface:codex', 'team', 'surface_credit_exhausted', 41, ?, ?)`).run(ago(150), ago(120));
  return { db, env };
}

async function open(env: Env, search: string) {
  const response = await consoleResponse({
    env, url: new URL(`https://admin.example.test/admin?view=catalog${search}`), identity: IDENTITY, now: NOW, requestId: "req_catalog",
    loadCodexAccount: async () => { throw new Error("The catalog reads no provider account"); }
  } as Parameters<typeof consoleResponse>[0]);
  expect(response.status).toBe(200);
  return new JSDOM(await response.text()).window.document;
}

const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, " ").trim();
const row = (page: Document, id: string) => page.querySelector(`[data-operation="${id}"]`);
const state = (page: Document, id: string) => row(page, id)?.querySelector("[data-record-state]")?.getAttribute("data-record-state");
const capabilities = (page: Document) => [...page.querySelectorAll("[data-capability]")].map(node => node.getAttribute("data-capability"));
/** The page a link of this one opens. */
const follow = (env: Env, page: Document, selector: string) => open(env, page.querySelector(selector)!.getAttribute("href")!.replace("/admin?view=catalog", ""));
const operations = (page: Document) => [...page.querySelectorAll("[data-operation]")].map(node => node.getAttribute("data-operation"));

describe("catalog by capability", () => {
  it("reaches every connected operation through its capability, and the rest only on request", async () => {
    const { env } = setup();
    const page = await open(env, "");
    const groups = [...page.querySelectorAll("[data-group]")].map(node => node.getAttribute("data-group"));
    expect(groups).toContain("build_reason");
    expect(groups).not.toContain("not_connected");
    const connected = CATALOG_OPERATIONS.filter(operation => operation.connected);
    expect(new Set(capabilities(page))).toEqual(new Set(connected.map(operation => operation.capabilityId)));
    expect(capabilities(page)).toHaveLength(new Set(capabilities(page)).size);
    // What no shared connection serves stands apart from what one does.
    const personal = [...page.querySelectorAll('[data-group="personal"] [data-capability]')].map(node => node.getAttribute("data-capability"));
    expect(personal.length).toBeGreaterThan(0);
    for (const id of capabilities(page)) expect(connected.filter(operation => operation.capabilityId === id).every(operation => operation.personalOnly === true)).toBe(personal.includes(id));

    const responses = await follow(env, page, '[data-capability="responses"]');
    expect(operations(responses)).toEqual(["codex.responses", "grok.responses", "xai.responses"]);
    expect(responses.querySelectorAll("[data-operation]:not(:has(a))")).toHaveLength(0);

    const all = await open(env, "&coverage=all");
    expect([...all.querySelectorAll("[data-group]")].map(node => node.getAttribute("data-group"))).toContain("not_connected");
    // An operation without a plan is named, and opens nothing.
    const unconnected = CATALOG_OPERATIONS.find(operation => operation.groupId === "not_connected")!;
    const listed = await follow(env, all, `[data-capability="${unconnected.capabilityId}"]`);
    expect(row(listed, unconnected.id)).not.toBeNull();
    expect(row(listed, unconnected.id)?.querySelector("a")).toBeNull();
    expect((await open(env, "&capability=no_such_capability")).querySelector('[data-empty="capability"]')).not.toBeNull();
  });

  it("counts a capability's failed operations even when another of them succeeded later", async () => {
    const { db, env } = setup();
    const failed = (page: Document) => page.querySelector('[data-capability="responses"] [data-failed]')?.getAttribute("data-failed");
    // Codex failed through Spare, then succeeded through Team.
    expect(failed(await open(env, ""))).toBeUndefined();
    expect(failed(await open(env, "&credential=chatgpt:spare"))).toBe("1");
    db.sqlite.prepare(`INSERT INTO request_audit (id, created_at, user_id, key_id, credential_id, plan_id, status, upstream_status, latency_ms)
      VALUES ('r5', ?, 'wang', 'k1', 'grokc', 'grok.responses', 'error', 502, 10)`).run(ago(90));
    expect(failed(await open(env, ""))).toBe("1");
  });

  it("states today's refusals of the listed services, each reason with its own count", async () => {
    const { db, env } = setup();
    const deny = db.sqlite.prepare(`INSERT INTO admission_denials (day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at)
      VALUES (?, 'k1', 'wang', ?, ?, ?, ?, ?, ?)`);
    deny.run("2026-12-21", "surface:codex", "team", "reauth_required", 7, ago(300), ago(300));
    deny.run("2026-12-20", "surface:grok", "grokc", "reauth_required", 99, ago(60 * 24), ago(60 * 24));
    deny.run("2026-12-21", "surface:xai", "grokc", "reauth_required", 5, ago(30), ago(30));
    const refusals = async (search: string) => text((await open(env, search)).querySelector("[data-refusals]"));
    const all = await refusals("");
    for (const stated of ["Codex", "至少 41 次", "额度用完", "至少 7 次", "xAI API", "至少 5 次"]) expect(all).toContain(stated);
    // Yesterday's are no reason to act today.
    expect(all).not.toContain("99");
    // A list of Codex operations does not state xAI's.
    expect(await refusals("&capability=image_variations")).toContain("至少 41 次");
    expect(await refusals("&capability=image_variations")).not.toContain("xAI API");
    // The operation's own page counts all of its service's, and names the latest reason.
    const own = text((await open(env, "&op=codex.responses")).querySelector('[data-outcome="refused"]'));
    expect(own).toContain("至少 48");
    expect(own).toContain("额度用完");
  });

  it("reads each operation's latest record through the chosen connection only", async () => {
    const { env } = setup();
    const all = "&q=/", connected = (page: Document) => Number(page.querySelector("[data-connected]")?.getAttribute("data-connected"));
    const team = await open(env, `&credential=chatgpt:team${all}`);
    expect(state(team, "codex.responses")).toBe("ok");
    // Refusals are counted for the service, so the later one does not stand in for this operation's own record.
    expect(state(team, "codex.models")).toBe("ok");
    expect(text(team.querySelector("[data-refusals]"))).toContain("额度用完");
    expect(text(row(team, "codex.responses_websocket")?.querySelector("[data-record-state]"))).toContain("HTTP 已接受");
    expect(state(team, "codex.audio_speech")).toBe("none");
    // A ChatGPT connection serves Codex only, and a shared one never an operation that needs a personal connection.
    expect(operations(team).some(id => id?.startsWith("grok.") || id?.startsWith("xai."))).toBe(false);
    const personalOnly = new Set(CATALOG_OPERATIONS.filter(operation => operation.personalOnly).map(operation => operation.id));
    expect(personalOnly.size).toBeGreaterThan(0);
    expect(operations(team).filter(id => personalOnly.has(id!))).toEqual([]);
    expect(connected(await open(env, "&credential=chatgpt:team"))).toBe(operations(team).length);
    expect((team.querySelector('select[name="credential"]') as unknown as HTMLSelectElement).value).toBe("chatgpt:team");

    const spare = await open(env, `&credential=chatgpt:spare${all}`);
    expect(state(spare, "codex.responses")).toBe("failed");
    expect(state(spare, "codex.models")).toBe("none");

    const grok = await open(env, `&credential=grok:grokc${all}`);
    expect(operations(grok).length).toBeGreaterThan(0);
    expect(operations(grok).every(id => id?.startsWith("grok.") || id?.startsWith("xai."))).toBe(true);
    expect(state(grok, "grok.responses")).toBe("none");

    // Every connection: the latest of both, and a refusal on one connection does not hide a later success.
    expect(state(await open(env, all), "codex.responses")).toBe("ok");
  });

  it("filters by text or client path and by latest record, with counts that follow the text", async () => {
    const { env } = setup();
    const byPath = await open(env, "&credential=chatgpt:team&q=/backend-api/codex/models");
    expect(operations(byPath)).toContain("codex.models");
    expect(operations(byPath)).not.toContain("codex.responses");

    const failed = await open(env, "&credential=chatgpt:spare&state=failed");
    expect(operations(failed)).toEqual(["codex.responses"]);
    const chip = (page: Document, value: string) => page.querySelector(`[data-choice="${value}"]`);
    expect(chip(failed, "failed")?.hasAttribute("aria-current")).toBe(true);
    expect(text(chip(failed, "failed")?.querySelector("span"))).toBe("1");
    expect(Number(text(chip(failed, "all")?.querySelector("span")))).toBeGreaterThan(1);
    // A service is found by the name its rows show; the filters can be dropped together, without the connection.
    const named = operations(await open(env, "&q=xAI API"));
    expect(named).toContain("xai.responses");
    expect(named.filter(id => !id?.startsWith("xai."))).toEqual([]);
    expect(failed.querySelector("[data-filter-clear]")?.getAttribute("href")).toBe("/admin?view=catalog&credential=chatgpt%3Aspare");
    // The form's 全部连接 choice arrives as an empty connection: no filter, not a malformed address.
    expect(operations(await open(env, "&credential=&q=xAI API"))).toEqual(named);
    // The record filters keep the connection, and one that would list nothing is not offered.
    expect(chip(failed, "none")?.getAttribute("href")).toContain("credential=chatgpt%3Aspare");
    expect(chip(failed, "ok")).toBeNull();
    // The text also finds operations without a plan: the list says how many it leaves out and opens them, keeping the text.
    const unconnected = CATALOG_OPERATIONS.find(operation => operation.groupId === "not_connected")!;
    const search = `&q=${encodeURIComponent(unconnected.id)}`, bare = await open(env, search);
    expect(row(bare, unconnected.id)).toBeNull();
    const more = bare.querySelector("[data-connected] + a")!.getAttribute("href")!;
    expect(new URL(more, "https://x.test").searchParams.get("q")).toBe(unconnected.id);
    expect(row(await open(env, more.replace("/admin?view=catalog", "")), unconnected.id)).not.toBeNull();
    // A filter that lists nothing says so and stays selected.
    const nothing = await open(env, "&credential=chatgpt:spare&state=ok");
    expect(nothing.querySelector('[data-empty="operations"]')).not.toBeNull();
    expect(chip(nothing, "ok")?.hasAttribute("aria-current")).toBe(true);
  });

  it("shows the chosen connection's test only while it still speaks for the connection, and who can repeat it", async () => {
    const { db, env } = setup();
    const page = await open(env, "&credential=chatgpt:team");
    expect(page.querySelector("[data-connection-test-outcome]")?.getAttribute("data-connection-test-outcome")).toBe("none");
    // The administrator has no key bound to Team, so a test cannot go through real admission.
    expect(page.querySelector('[data-retest="blocked"]')).not.toBeNull();
    expect(page.querySelector('form[data-action="connection-test"]')).toBeNull();
    // An authorization past its expiry is stated even while the stored status is active.
    const head = (document: Document) => document.querySelector("[data-connection-status]");
    expect(head(page)).toBeNull();
    db.sqlite.prepare("UPDATE credentials SET expires_at = ? WHERE id = 'team'").run(ago(120));
    expect(text(head(await open(env, "&credential=chatgpt:team")))).toContain("授权已到期");

    db.sqlite.prepare(`INSERT INTO probes (id, actor, operation, upstream, connection, generation, revision, egress, started, finished, status, outcome)
      VALUES ('p1', 'admin', 'L2', 'chatgpt', 'team', 'stale-generation', '1', 'proxy', ?, ?, 200, 'success')`).run(ago(5), ago(5));
    const stale = await open(env, "&credential=chatgpt:team");
    const test = stale.querySelector("[data-connection-test-outcome]");
    expect([test?.getAttribute("data-connection-test-outcome"), test?.getAttribute("data-connection-test-current")]).toEqual(["success", "false"]);
  });
});

describe("catalog by upstream source", () => {
  it("lists each source's egress, both egress tests and the one egress action that applies", async () => {
    const { db, env } = setup();
    db.sqlite.prepare(`INSERT INTO egress_selections (upstream, selection, seq, updated_at) VALUES ('xai', 'proxy', 3, ?)`).run(ago(60 * 20));
    db.sqlite.prepare(`INSERT INTO probes (id, actor, operation, upstream, connection, generation, revision, egress, started, finished, status, outcome)
      VALUES ('o1', 'admin', 'L1', 'chatgpt', '', '', '1', 'direct', ?, ?, 403, 'edge')`).run(ago(2), ago(2));
    const page = await open(env, "&by=source");
    const source = (id: string) => page.querySelector(`tr[data-source="${id}"]`);
    expect([...page.querySelectorAll("tr[data-source]")].map(node => node.getAttribute("data-source")))
      .toEqual(["chatgpt", "openai", "chatgpt_api", "codex_cloud", "grok_cli", "xai"]);
    expect(source("chatgpt")?.querySelector("[data-egress]")?.getAttribute("data-egress")).toBe("代理");
    expect(text(source("chatgpt")?.querySelector('[data-egress-test="direct"]'))).toContain("上游 403");
    expect(source("chatgpt")?.querySelector('[data-egress-test="direct"]')?.getAttribute("data-tone")).toBe("bad");
    // The egress without a test claims none.
    expect(source("chatgpt")?.querySelector('[data-egress-test="proxy"]')).toBeNull();
    const change = (id: string) => source(id)?.querySelector('form[data-action="egress-change"]');
    expect((change("chatgpt")?.querySelector('input[name="change"]') as HTMLInputElement).value).toBe("switch");
    expect((change("chatgpt")?.querySelector('input[name="egress"]') as HTMLInputElement).value).toBe("direct");
    // An administrator's selection is restored, at the version it was read.
    expect(source("xai")?.querySelector("[data-egress]")?.getAttribute("data-egress")).toBe("代理");
    expect((change("xai")?.querySelector('input[name="change"]') as HTMLInputElement).value).toBe("restore");
    expect((change("xai")?.querySelector('input[name="seq"]') as HTMLInputElement).value).toBe("3");
    expect(change("xai")?.getAttribute("data-confirmation")).toContain("xAI");
    expect(page.querySelector("[data-proxy]")).toBeNull();
    // A source opens its own operations, and an operation opened from there leads back to them.
    const chatgpt = await follow(env, page, 'tr[data-source="chatgpt"] a.name');
    expect(new Set(operations(chatgpt))).toEqual(new Set(CATALOG_OPERATIONS.filter(operation => operation.connected && operation.upstream === "chatgpt").map(operation => operation.id)));
    const operation = await follow(env, chatgpt, '[data-operation="codex.responses"] a');
    expect(operation.querySelector("[data-selected-operation]")?.getAttribute("data-selected-operation")).toBe("codex.responses");
    expect([...operation.querySelectorAll("[data-task-close]")].map(node => node.getAttribute("href"))).toContain("/admin?view=catalog&source=chatgpt");

    // Without a ready proxy no source can be switched onto it.
    const { env: direct } = setup(false);
    const unready = await open(direct, "&by=source");
    expect(unready.querySelector('[data-proxy="unready"]')).not.toBeNull();
    expect(unready.querySelector('tr[data-source="openai"] form[data-action="egress-change"]')).toBeNull();
    expect(unready.querySelector('tr[data-source="chatgpt"] form[data-action="egress-change"] input[name="egress"]')?.getAttribute("value")).toBe("direct");
  });
});

describe("selected operation", () => {
  it("opens its facts, its records in scope and links to its timeline and requests", async () => {
    const { env } = setup();
    const page = await open(env, "&credential=chatgpt:spare&op=codex.responses");
    const panel = page.querySelector("[data-selected-operation]");
    expect(panel?.getAttribute("data-selected-operation")).toBe("codex.responses");
    expect(page.title).toContain("Codex");
    expect(text(panel)).toContain("/v1/responses");
    expect(panel?.querySelector("[data-operation-records]")?.getAttribute("data-operation-records")).toBe("1");
    const outcomes = [...panel!.querySelectorAll("[data-outcome]")].map(node => node.getAttribute("data-outcome"));
    // Spare refused nothing: Team's refusals are not its own.
    expect(outcomes).toEqual(["failed"]);
    expect(text(panel?.querySelector('[data-outcome="failed"]'))).toContain("502");
    const timeline = new URL(panel!.querySelector('[data-link="operation-timeline"]')!.getAttribute("href")!, "https://x.test");
    expect([timeline.searchParams.get("view"), timeline.searchParams.get("subject")]).toEqual(["timeline", "operation:codex.responses"]);
    const requests = new URL(panel!.querySelector('[data-link="operation-requests"]')!.getAttribute("href")!, "https://x.test");
    expect(requests.searchParams.get("audit_plan")).toBe("codex.responses");
    // The request list reads one plan at a time, so an operation with several plans links to none of them alone.
    const several = CATALOG_OPERATIONS.find(operation => operation.connected && operation.planIds.length > 1)!;
    const merged = await open(env, `&op=${several.id}`);
    expect(merged.querySelector('[data-link="operation-timeline"]')).not.toBeNull();
    expect(merged.querySelector('[data-link="operation-requests"]')).toBeNull();
    // Closing keeps the connection, and returns to the filter the page was opened from.
    const close = (document: Document) => document.querySelector("[data-task-close]")?.getAttribute("href");
    expect(close(page)).toBe("/admin?view=catalog&credential=chatgpt%3Aspare");
    expect(close(await open(env, "&q=responses&op=codex.responses"))).toBe("/admin?view=catalog&q=responses");
    // A failure that a later success followed is history, not a present exception.
    const recovered = await open(env, "&op=codex.responses");
    expect(recovered.querySelector('[data-outcome="ok"]')).not.toBeNull();
    expect(recovered.querySelector('[data-outcome="failed"]')).not.toBeNull();
    expect(recovered.querySelector('[data-outcome="failed"] .state.bad')).toBeNull();
    expect(panel?.querySelector('[data-outcome="failed"] .state.bad')).not.toBeNull();

    const unknown = await open(env, "&op=codex.nonexistent");
    expect(unknown.querySelector('[data-empty="operation"]')).not.toBeNull();
    expect(unknown.querySelector("[data-selected-operation]")).toBeNull();
  });
});

describe("catalog actions", () => {
  const catalogUrl = (f: ReturnType<typeof makeFixture>, path: string) => `https://${f.env.CONSOLE_HOST}${path}`;

  it("switches and restores an egress through the native form and shows the stored selection", async () => {
    const f = makeFixture();
    const back = "/admin?view=catalog&by=source";
    const switched = await adminForm(f, catalogUrl(f, "/admin/ui/catalog/egress"), new URLSearchParams({
      upstream: "chatgpt", change: "switch", egress: "direct", seq: "0", confirm: "1", return: back
    }));
    expect(switched.status).toBe(200);
    const page = new JSDOM(await switched.text()).window.document;
    expect(page.querySelector('[data-mutation-flash="catalog_changed"]')).not.toBeNull();
    expect(f.db.sqlite.prepare("SELECT selection, seq FROM egress_selections WHERE upstream = 'chatgpt'").get()).toEqual({ selection: "direct", seq: 1 });
    expect(page.querySelector('tr[data-source="chatgpt"] [data-egress]')?.getAttribute("data-egress")).toBe("直连");
    expect(page.querySelector('tr[data-source="chatgpt"] input[name="change"]')?.getAttribute("value")).toBe("restore");

    // A form read at an older version does not overwrite the newer selection.
    const stale = await adminForm(f, catalogUrl(f, "/admin/ui/catalog/egress"), new URLSearchParams({
      upstream: "chatgpt", change: "restore", egress: "proxy", seq: "0", confirm: "1", return: back
    }));
    expect(stale.status).toBe(409);
    expect(new JSDOM(await stale.text()).window.document.querySelector("[data-error-code]")?.getAttribute("data-error-code")).toBe("policy_changed");
    expect(f.db.sqlite.prepare("SELECT selection FROM egress_selections WHERE upstream = 'chatgpt'").get()).toEqual({ selection: "direct" });
    expect(f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM control_changes WHERE action LIKE 'egress.%'").get()).toEqual({ n: 1 });
  });

  it("tests a connection through the administrator's own bound key and shows the result on the page", async () => {
    const f = makeFixture();
    await importSharedCredential(f);
    const back = `/admin?view=catalog&credential=chatgpt%3A${SHARED_CREDENTIAL_ID}`;
    const test = () => adminForm(f, catalogUrl(f, "/admin/ui/catalog/connection-test"), new URLSearchParams({
      credential: `chatgpt:${SHARED_CREDENTIAL_ID}`, surface: "codex", return: back
    }));
    // No key of the administrator's is bound to the connection: nothing is sent.
    const refused = await test();
    expect(refused.status).toBe(403);
    expect(f.db.sqlite.prepare("SELECT COUNT(*) AS n FROM probes").get()).toEqual({ n: 0 });

    await createKey(f, DASHBOARD_ADMIN_ID, ["surface:codex"]);
    f.deps.fetch = async () => Response.json({ models: [{ slug: "model-a" }] });
    const done = await test();
    expect(done.status).toBe(200);
    expect(f.db.sqlite.prepare("SELECT operation, connection, outcome FROM probes").all())
      .toEqual([{ operation: "L2", connection: SHARED_CREDENTIAL_ID, outcome: "success" }]);
    const page = new JSDOM(await done.text()).window.document;
    const result = page.querySelector("[data-connection-test-outcome]");
    expect([result?.getAttribute("data-connection-test-outcome"), result?.getAttribute("data-connection-test-current")]).toEqual(["success", "true"]);
    expect(page.querySelector('form[data-action="connection-test"] input[name="surface"]')?.getAttribute("value")).toBe("codex");
  });
});
