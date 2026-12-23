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
    const item = [...inbox.querySelectorAll(".attention-list > li")].find(li => li.textContent?.includes("Team Codex"));
    expect(text(item?.querySelector("h2"))).toBe("需要重新连接");
    expect(text(item)).toContain("影响 1 把密钥、1 个账号。此后至少 23 次请求被拒。");
    const action = item?.querySelector("a");
    expect(text(action)).toBe("重新连接");
    expect(action?.getAttribute("href")).toContain("team");
    const count = inbox.querySelector('[data-nav-group="inbox"] .nav-count');
    expect(Number(count?.textContent)).toBe(inbox.querySelectorAll(".attention-list > li").length);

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
    const metrics = (document: Document) => [...document.querySelectorAll(".metric-row strong")].map(node => node.textContent);

    expect(metrics(await open(env, ""))).toEqual(["3", "1", "至少 23"]);
    expect(metrics(await open(env, "?range=30d"))).toEqual(["4", "2", "至少 23"]);
    const today = await open(env, "?range=1d");
    expect(metrics(today)).toEqual(["1", "0", "至少 23"]);
    expect(today.querySelector('.segmented a[aria-current="true"]')?.textContent).toBe("1 天");
  });

  it("states that nothing needs action when every condition is repaired", async () => {
    const { db, env } = setup();
    db.sqlite.prepare("UPDATE credentials SET status = 'active' WHERE id = 'team'").run();
    db.sqlite.prepare("DELETE FROM admission_denials").run();
    const inbox = await open(env, "");
    const conditions = [...inbox.querySelectorAll(".attention-list h2")].map(text);
    expect(conditions).not.toContain("需要重新连接");
    expect(inbox.querySelector('[data-nav-group="inbox"] .nav-count')?.textContent ?? "0").toBe(String(conditions.length));
  });

  it("shows the latest changes as sentences naming current objects", async () => {
    const { db, env } = setup();
    db.sqlite.prepare("UPDATE users SET email = 'wei@example.test' WHERE id = 'wang'").run();
    const rows = [...(await open(env, "")).querySelectorAll("#inbox-changes ~ * .timeline-row, section[aria-labelledby=inbox-changes] .timeline-row")];
    expect(rows.map(row => text(row.querySelector(".timeline-body p")))).toEqual([
      "Team Codex 转为需要重新连接",
      "wei@example.test 的 Codex 额度改为每月 50"
    ]);
  });
});

describe("timeline", () => {
  it("merges the four ledgers by day and filters by kind with the count each kind holds", async () => {
    const { env } = setup();
    const page = await open(env, "?view=timeline");
    const chips = (doc: Document) => Object.fromEntries([...doc.querySelectorAll(".chip-group a")].map(chip => [chip.childNodes[0]?.textContent?.trim(), chip.querySelector("b")?.textContent ?? null]));
    expect(chips(page)).toEqual({ 全部: null, 变更: "2", 请求: "0", 被拒: "至少 23", 连接测试: "0" });
    expect(text(page.querySelector(".timeline-day"))).toBe("今天 · 12-21 UTC");
    const titles = [...page.querySelectorAll(".timeline-row .timeline-body > p:first-child")].map(text);
    expect(titles).toContain("至少 23 次请求被拒 · 连接需要重新连接");

    const denials = await open(env, "?view=timeline&kind_filter=denials");
    expect([...denials.querySelectorAll(".timeline-row")]).toHaveLength(1);
    expect(chips(denials)).toEqual({ 全部: null, 变更: null, 请求: null, 被拒: "至少 23", 连接测试: null });
  });

  it("opens one record's facts and the current objects it touched", async () => {
    const { env } = setup();
    const page = await open(env, "?view=timeline&entry=chg_reauth");
    const selection = page.querySelector(".timeline-selection");
    expect(text(selection?.querySelector("h2"))).toBe("Team Codex 转为需要重新连接");
    expect(page.querySelector('.timeline-row[aria-current="true"]')?.textContent).toContain("Team Codex 转为需要重新连接");
    const touched = selection?.querySelector(".value-rows a");
    expect(text(touched)).toBe("Team Codex");
    expect(touched?.getAttribute("href")).toContain("team");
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
      return [...page.querySelectorAll(".timeline-selection .value-rows a")].map(link => link.getAttribute("href")).filter(href => href?.includes("conn-"));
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
    expect(text(page.querySelector(".timeline-subject strong"))).toBe("wang@example.test");
    expect(page.querySelector(".timeline-subject a")?.getAttribute("href")).toBe("/admin?view=timeline");
    const titles = [...page.querySelectorAll(".timeline-row .timeline-body > p:first-child")].map(text);
    expect(titles.some(title => title?.includes("额度改为每月 50"))).toBe(true);
    expect(titles.some(title => title?.includes("转为需要重新连接"))).toBe(false);
  });

  it("answers an object that does not exist as missing", async () => {
    const { env } = setup();
    const response = await consoleResponse({ env, url: new URL("https://admin.example.test/admin?view=timeline&subject=user:nobody"), identity: IDENTITY, now: NOW, requestId: "req_inbox",
      loadCodexAccount: async () => { throw new Error("The timeline never reads a Codex account"); } });
    expect(response.status).toBe(404);
    expect(text(new JSDOM(await response.text()).window.document.querySelector(".timeline-subject strong"))).toBe("没有这个对象");
  });
});
