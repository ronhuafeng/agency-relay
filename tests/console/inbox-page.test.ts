import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished } from "vitest";
import { consoleResponse } from "../../src/console/dashboard";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedKey, seedUser } from "../support/rows";

// The administrator's inbox and timeline, rendered from the four ledgers as an administrator reads
// them: each condition with its one action, request totals from their two sources, and changes as
// sentences that name current objects.

const NOW = new Date("2026-12-21T11:08:00.000Z");
const PROXY = { EGRESS_PROXY: { fetch: async () => new Response(null) }, EGRESS_PROXY_SECRET: "s" };
const IDENTITY = { actorKind: "console", email: "admin@example.test", userId: "admin", role: "admin", requestId: null } as const;

function setup() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const env = { DB: db.binding, ...PROXY } as unknown as Env;
  seedUser(db, { id: "admin", email: "admin@example.test", role: "admin" });
  seedUser(db, { id: "wang", email: "wang@example.test" });
  seedCredential(db, { id: "team", status: "reauth_required", label: "Team Codex" });
  seedKey(db, { id: "k1", user_id: "wang", name: "Laptop", bindings: { "surface:codex": "team" } });
  const change = (id: string, at: string, actorKind: string, action: string, subjects: string, meta = "{}") =>
    db.sqlite.prepare(`INSERT INTO control_changes (id, at, actor_kind, actor_email, actor_user_id, actor_role, action, result, meta, subjects)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'ok', ?, ?)`).run(id, at, actorKind, actorKind === "console" ? "admin@example.test" : null,
      actorKind === "console" ? "admin" : null, actorKind === "console" ? "admin" : null, action, meta, subjects);
  change("chg_reauth", "2026-12-21T10:00:00.000Z", "system", "credential.reauth_required", '[["credential","team"]]');
  change("chg_credit", "2026-12-21T09:00:00.000Z", "console", "credit_policy.set", '[["user","wang"]]',
    JSON.stringify({ user_id: "wang", surface_grant: "surface:codex", monthly_allowance: 50 }));
  db.sqlite.prepare(`INSERT INTO admission_denials (day, key_id, user_id, surface_grant, credential_id, reason, denials, first_at, last_at)
    VALUES ('2026-12-21', 'k1', 'wang', 'surface:codex', 'team', 'reauth_required', 23, '2026-12-21T10:01:00.000Z', '2026-12-21T11:04:00.000Z')`).run();
  return { db, env };
}

async function open(env: Env, search: string) {
  const response = await consoleResponse({ env, url: new URL(`https://admin.example.test/admin${search}`), identity: IDENTITY, now: NOW, requestId: "req_inbox",
    loadCodexAccount: async () => { throw new Error("The inbox and timeline never read a Codex account"); } });
  expect(response.status).toBe(200);
  return new JSDOM(await response.text()).window.document;
}

const text = (node: Element | null | undefined) => node?.textContent?.replace(/\s+/g, " ").trim();

describe("inbox", () => {
  it("lists a condition with its impact and one action, and counts it on the navigation of every page", async () => {
    const { env } = setup();
    const inbox = await open(env, "");
    const item = inbox.querySelector('[data-attention="credential:team:reauth_required"]');
    expect(item?.getAttribute("data-tone")).toBe("bad");
    expect(text(item?.querySelector("h2"))).toContain("Team Codex 需要重新连接");
    expect(text(item)).toContain("1 个账号的 1 把密钥受影响，已有至少 23 次请求被拒。");
    expect(text(item)).toContain("10:00 UTC");
    const action = item?.querySelector("a");
    expect(text(action)).toBe("重新连接");
    expect(action?.getAttribute("href")).toContain("team");
    const count = inbox.querySelector('[data-nav-group="inbox"] .nav-count');
    const items = inbox.querySelectorAll("[data-attention]").length;
    expect(Number(count?.textContent)).toBe(items);
    // The heading answers the page's question with the same number.
    expect(text(inbox.querySelector("h1"))).toBe(`${items} 件事需要处理`);
    expect(inbox.querySelectorAll('[data-attention] a[data-variant="default"]')).toHaveLength(1);

    const people = await open(env, "?view=people");
    expect(people.querySelector('[data-nav-group="inbox"] .nav-count')?.textContent).toBe(count?.textContent);
  });

  it("counts admitted requests and explicit failures from the daily aggregate, refusals from the denial ledger", async () => {
    const { db, env } = setup();
    const audit = db.sqlite.prepare(`INSERT INTO request_audit (id, created_at, user_id, key_id, plan_id, status, upstream_status, latency_ms)
      VALUES (?, ?, 'wang', 'k1', 'codex.responses', ?, ?, 10)`);
    audit.run("r1", "2026-12-20T08:00:00.000Z", "ok", 200);
    audit.run("r2", "2026-12-20T08:01:00.000Z", "error", 502);
    audit.run("r3", "2026-12-21T08:00:00.000Z", "ok", 200);
    // Outside a one-day range.
    audit.run("r4", "2026-12-14T08:00:00.000Z", "error", 500);
    const metrics = (document: Document) => [...document.querySelectorAll("[data-metric]")].map(node => node.textContent);

    expect(metrics(await open(env, ""))).toEqual(["3", "1", "至少 23"]);
    expect(metrics(await open(env, "?range=30d"))).toEqual(["4", "2", "至少 23"]);
    const today = await open(env, "?range=1d");
    expect(metrics(today)).toEqual(["1", "0", "至少 23"]);
    expect(today.querySelector('.segment a[aria-current="true"]')?.textContent).toBe("1 天");
  });

  it("states that nothing needs action when every condition is repaired", async () => {
    const { db, env } = setup();
    db.sqlite.prepare("UPDATE credentials SET status = 'active' WHERE id = 'team'").run();
    db.sqlite.prepare("DELETE FROM admission_denials").run();
    const inbox = await open(env, "");
    const conditions = [...inbox.querySelectorAll("[data-attention]")].map(item => item.getAttribute("data-attention"));
    expect(conditions).not.toContain("credential:team:reauth_required");
    expect(inbox.querySelector('[data-nav-group="inbox"] .nav-count')?.textContent ?? "0").toBe(String(conditions.length));
  });

  it("says that nothing needs action and what was checked, without an empty list", async () => {
    const { db, env } = setup();
    db.sqlite.exec("DELETE FROM admission_denials; UPDATE credentials SET status = 'active' WHERE id = 'team'");
    seedCredential(db, { id: "grok", capability_source: "grok" });
    for (const [surface, credential] of [["surface:codex", "team"], ["surface:grok", "grok"], ["surface:xai", "grok"]]) {
      db.sqlite.prepare("INSERT OR REPLACE INTO organization_surface_credential_defaults (surface_grant, credential_id, created_at, updated_at) VALUES (?1, ?2, ?3, ?3)").run(surface!, credential!, NOW.toISOString());
    }
    const inbox = await open(env, "");
    expect([...inbox.querySelectorAll("[data-attention]")].map(item => item.getAttribute("data-attention"))).toEqual([]);
    expect(text(inbox.querySelector("h1"))).toBe("没有需要处理的事");
    expect(inbox.querySelector('section[aria-label="待处理"]')).toBeNull();
    expect(text(inbox.querySelector("[data-checked-scope]"))).toContain("2 个上游连接");
  });

  it("shows the latest changes as sentences naming current objects", async () => {
    const { db, env } = setup();
    db.sqlite.prepare("UPDATE users SET email = 'wei@example.test' WHERE id = 'wang'").run();
    const rows = [...(await open(env, "")).querySelectorAll("section[aria-labelledby=inbox-changes] [data-record-kind]")];
    expect(rows.map(row => text(row.querySelector("p")))).toEqual([
      "Team Codex 转为需要重新连接",
      "wei@example.test 的 Codex 额度改为每月 50"
    ]);
  });
});

describe("timeline", () => {
  it("merges the four ledgers by day and filters by kind with the count each kind holds", async () => {
    const { env } = setup();
    const page = await open(env, "?view=timeline");
    const chips = (doc: Document) => Object.fromEntries([...doc.querySelectorAll('nav[aria-label="类型"] a[data-choice]')].map(chip => [chip.getAttribute("data-choice"), chip.querySelector("span")?.textContent ?? null]));
    expect(chips(page)).toEqual({ change: "2", requests: "0", denials: "至少 23", probe: "0" });
    expect(text(page.querySelector('section[aria-label="记录"] h2'))).toBe("今天 12-21 UTC");
    const refusals = page.querySelector('[data-record-kind="denials"]');
    expect(text(refusals)).toContain("至少 23 次请求被拒，连接需要重新连接");
    expect(text(refusals)).toContain("Team Codex，1 个账号的 1 把密钥");

    const denials = await open(env, "?view=timeline&kind_filter=denials");
    expect(denials.querySelectorAll("[data-record-kind]")).toHaveLength(1);
    expect(chips(denials)).toEqual({ change: null, requests: null, denials: "至少 23", probe: null });
  });

  it("offers all time only for changes, and leaves it for the longest window when another kind is chosen", async () => {
    const { env } = setup();
    const ranges = (doc: Document) => [...doc.querySelectorAll('nav[aria-label="时段"] a')].map(link => new URL(link.getAttribute("href")!, "https://admin.example.test").searchParams.get("window"));
    expect(ranges(await open(env, "?view=timeline"))).toEqual(["1d", null, "30d"]);
    // Without a kind, all time still reads changes only, and says so on the filter.
    for (const search of ["?view=timeline&kind_filter=change&window=all", "?view=timeline&window=all"]) {
      const all = await open(env, search);
      expect(ranges(all)).toEqual(["1d", null, "30d", "all"]);
      expect(all.querySelector('[data-choice="change"]')?.getAttribute("aria-current")).toBe("true");
      expect(all.querySelector('[data-choice="requests"]')?.getAttribute("href")).toBe("/admin?view=timeline&window=30d&kind_filter=requests");
    }
    const month = await open(env, "?view=timeline&kind_filter=denials&window=30d");
    expect(month.querySelector('section[aria-label="记录"] .sheet-foot a')).toBeNull();
  });

  it("states a day's requests in its heading, with each service's share when there were several", async () => {
    const { db, env } = setup();
    const audit = db.sqlite.prepare("INSERT INTO request_audit (id, created_at, user_id, key_id, plan_id, status) VALUES (?, ?, 'wang', 'k1', ?, ?)");
    audit.run("a1", "2026-12-20T08:00:00.000Z", "codex.responses", "ok");
    audit.run("a2", "2026-12-20T09:00:00.000Z", "codex.responses", "error");
    audit.run("a3", "2026-12-20T10:00:00.000Z", "grok.responses", "ok");
    audit.run("b1", "2026-12-19T08:00:00.000Z", "codex.responses", "ok");
    const page = await open(env, "?view=timeline");
    const days = [...page.querySelectorAll("[data-day-requests]")];
    expect(days.map(day => text(day.querySelector("a")))).toEqual(["3 次请求，1 次失败", "1 次 Codex 请求"]);
    expect(text(days[0]?.querySelector(".sub"))).toBe("Codex 2 次，Grok 1 次");
    expect(days[1]?.querySelector(".sub")).toBeNull();
    expect(days[0]?.querySelector("a")?.getAttribute("href")).toBe("/admin?view=requests&audit_from=2026-12-20&audit_to=2026-12-20");
  });

  it("holds the changes of one minute in one entry, each opened by its own link, and leaves an exception alone", async () => {
    const { db, env } = setup();
    const change = db.sqlite.prepare(`INSERT INTO control_changes (id, at, actor_kind, actor_email, actor_user_id, actor_role, action, result, meta, subjects)
      VALUES (?, ?, 'console', 'admin@example.test', 'admin', 'admin', ?, ?, '{}', '[["user","wang"]]')`);
    change.run("chg_one", "2026-12-19T08:00:01.000Z", "user.disable", "ok");
    change.run("chg_two", "2026-12-19T08:00:02.000Z", "key.revoke_all", "ok");
    change.run("chg_failed", "2026-12-19T08:00:03.000Z", "user.enable", "upstream_failed");
    change.run("chg_later", "2026-12-19T08:01:00.000Z", "user.enable", "ok");
    const page = await open(env, "?view=timeline&entry=chg_one");
    const entries = [...[...page.querySelectorAll("h2")].find(day => text(day) === "12-19")!.closest("section")!.querySelectorAll("li")].map(entry => [...entry.querySelectorAll("a")].map(link => link.id));
    expect(entries).toEqual([["entry-chg_later"], ["entry-chg_failed"], ["entry-chg_two", "entry-chg_one"]]);
    // Only the opened sentence is marked, and the failed change says what happened.
    expect([...page.querySelectorAll('section[aria-label="记录"] [aria-current=true]')].map(row => row.querySelector("a")?.id)).toEqual(["entry-chg_one"]);
    const failed = page.getElementById("entry-chg_failed")?.closest("li");
    expect(failed?.getAttribute("data-tone")).toBe("bad");
    expect(text(failed)).toContain("未生效");
  });

  it("opens one record's facts and the current objects it touched", async () => {
    const { env } = setup();
    const page = await open(env, "?view=timeline&entry=chg_reauth");
    const selection = page.querySelector("aside#timeline-detail");
    expect(text(selection?.querySelector("h2"))).toBe("Team Codex 转为需要重新连接");
    expect(page.querySelector('[data-record-kind][aria-current="true"]')?.textContent).toContain("Team Codex 转为需要重新连接");
    const touched = selection?.querySelector("dl a");
    expect(text(touched)).toBe("Team Codex");
    expect(touched?.getAttribute("href")).toContain("team");
    // Closing returns to the row that opened it.
    const close = selection?.querySelector("[data-task-close]")?.getAttribute("href");
    expect(close).toBe("/admin?view=timeline#entry-chg_reauth");
    expect(page.getElementById("entry-chg_reauth")).not.toBeNull();
  });

  it("tells two connections with one name apart by the object each change links to, and never renders other details", async () => {
    const { db, env } = setup();
    seedCredential(db, { id: "conn-a", capability_source: "grok", label: "同名连接" });
    seedCredential(db, { id: "conn-b", capability_source: "grok", label: "同名连接" });
    for (const [id, credential] of [["chg_a", "conn-a"], ["chg_b", "conn-b"]] as const) {
      db.sqlite.prepare(`INSERT INTO control_changes (id, at, actor_kind, action, result, meta, subjects)
        VALUES (?, '2026-12-21T08:00:00.000Z', 'admin_secret', 'xai_access.grant', 'ok', ?, ?)`)
        .run(id, JSON.stringify({ user_id: "wang", credential_id: credential, never_render: "private-canary" }),
          JSON.stringify([["user", "wang"], ["credential", credential]]));
    }
    const linked = async (entry: string) => {
      const page = await open(env, `?view=timeline&subject=user:wang&entry=${entry}`);
      expect(page.documentElement.outerHTML).not.toContain("private-canary");
      return [...page.querySelectorAll("aside#timeline-detail dl a")].map(link => link.getAttribute("href")).filter(href => href?.includes("conn-"));
    };
    const [a, b] = [await linked("chg_a"), await linked("chg_b")];
    expect(a).toHaveLength(1);
    expect(b).toHaveLength(1);
    expect(a[0]).toContain("conn-a");
    expect(b[0]).toContain("conn-b");
  });

  it("narrows to one object and offers the way back to all objects", async () => {
    const { env } = setup();
    const page = await open(env, "?view=timeline&subject=user:wang");
    expect(text(page.querySelector("h1"))).toBe("wang@example.test 的时间线");
    expect(page.querySelector('nav[aria-label="位置"] a')?.getAttribute("href")).toBe("/admin?view=timeline");
    const titles = [...page.querySelectorAll("[data-record-kind]")].map(text);
    expect(titles.some(title => title?.includes("额度改为每月 50"))).toBe(true);
    expect(titles.some(title => title?.includes("转为需要重新连接"))).toBe(false);
  });

  it("answers an object that does not exist as missing", async () => {
    const { env } = setup();
    const response = await consoleResponse({ env, url: new URL("https://admin.example.test/admin?view=timeline&subject=user:nobody"), identity: IDENTITY, now: NOW, requestId: "req_inbox",
      loadCodexAccount: async () => { throw new Error("The timeline never reads a Codex account"); } });
    expect(response.status).toBe(404);
    const missing = new JSDOM(await response.text()).window.document;
    expect(text(missing.querySelector("h1"))).toBe("没有这个对象");
    expect(missing.querySelector('nav[aria-label="位置"] a')?.getAttribute("href")).toBe("/admin?view=timeline");
    expect(missing.querySelector('nav[aria-label="类型"]')).toBeNull();
  });
});
