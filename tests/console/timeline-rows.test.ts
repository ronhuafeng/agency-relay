import { describe, expect, it } from "vitest";
import type { Subject } from "../../src/auth/changes";
import type { TimelineChange, TimelineEntry } from "../../src/timeline/timeline";
import { changeValues, describeActor, describeChange, recentRows, requestRecordsLink, timelineDays } from "../../src/console/timeline-rows";

// On an object's own page its records do not name the object: the page already does. The full
// timeline names every object, and a change of the object's name keeps the name it changed.

const labels = new Map([
  ["user:wang", "wang@example.test"], ["user:admin", "admin@example.test"],
  ["api_key:k1", "Laptop"], ["credential:team", "Team Codex"], ["tool:docs", "飞书文档"]
]);
const at = "2026-12-20T08:00:00.000Z";
const change = (action: string, subjects: Subject[], meta: Record<string, unknown> = {}, userId = "admin"): TimelineChange =>
  ({ kind: "change", id: `chg_${action}`, at, action, result: "ok", actor: { kind: "console", userId, role: "admin" }, meta, subjects });

describe("a timeline scoped to one object", () => {
  it("drops the object's own name and keeps every other object's", () => {
    const allowance = change("credit_policy.set", [["user", "wang"]], { surface_grant: "surface:codex", monthly_allowance: 50 });
    expect(describeChange(allowance, labels)).toBe("wang@example.test 的 Codex 额度改为每月 50");
    expect(describeChange(allowance, labels, ["user", "wang"])).toBe("Codex 额度改为每月 50");

    const replaced = change("key.replace.create", [["user", "wang"], ["api_key", "k1"]]);
    expect(describeChange(replaced, labels, ["user", "wang"])).toBe("更换密钥「Laptop」");
    expect(describeChange(replaced, labels, ["api_key", "k1"])).toBe("wang@example.test 更换密钥");

    const path = change("runtime.path", [["tool", "docs"]]);
    expect(describeChange(path, labels, ["tool", "docs"])).not.toContain("飞书文档");
    expect(describeChange(path, labels)).toContain("飞书文档");
  });

  it("names the connection a migration left, wherever the stored subjects list it", () => {
    const names = new Map([...labels, ["credential:alt", "Backup Codex"]]);
    // Stored subjects are sorted, so the replacement can come first.
    const move = (action: string) => change(action, [["credential", "alt"], ["credential", "team"]], { replacement_credential_id: "alt" });
    for (const action of ["credential.retire", "credential.migrate_bindings", "credential.migrate_defaults"]) {
      for (const scope of [undefined, ["credential", "alt"]] as const) {
        expect(describeChange(move(action), names, scope as Subject | undefined)).toContain("Team Codex");
        expect(describeChange(move(action), names, scope as Subject | undefined)).not.toContain("Backup Codex");
      }
      expect(describeChange(move(action), names, ["credential", "team"])).not.toMatch(/Team Codex|Backup Codex/);
    }
  });

  it("keeps the name a rename changed", () => {
    const renamed = change("runtime.rename", [["tool", "docs"]], { from: "文档", to: "飞书文档" });
    expect(describeChange(renamed, labels, ["tool", "docs"])).toBe(describeChange(renamed, labels));
  });

  it("calls an account's own changes 本人操作 on its page, and by name elsewhere", () => {
    const own = change("user.email", [["user", "wang"]], {}, "wang");
    expect(describeActor(own, labels, ["user", "wang"])).toBe("本人操作");
    expect(describeActor(own, labels)).toBe(describeActor(own, labels, ["tool", "docs"]));
    expect(describeActor(own, labels)).not.toBe("本人操作");
    const byAdmin = change("user.email", [["user", "wang"]]);
    expect(describeActor(byAdmin, labels, ["user", "wang"])).not.toBe("本人操作");
  });

  it("does not count the object itself among those refused", () => {
    const denials: TimelineEntry = { kind: "denials", day: at.slice(0, 10), at, from: at, to: at, reason: "credit_exhausted", credentialId: "team", count: 17, users: 1, keys: 1, surfaceGrants: ["surface:codex"] };
    const caption = (scope?: Subject) => timelineDays([denials], { labels, now: new Date(at), member: false, scope, requestsLink: () => null })[0]!.rows[0]!.caption;
    expect(caption()).toBe("Team Codex，1 个账号的 1 把密钥");
    expect(caption(["user", "wang"])).toBe("Team Codex，1 把密钥");
    expect(caption(["api_key", "k1"])).toBe("Team Codex");
    expect(caption(["credential", "team"])).toBe("1 个账号的 1 把密钥");
  });
});

describe("what a change recorded", () => {
  const values = (action: string, meta: Record<string, unknown>, member = false) => changeValues(change(action, [], meta), labels, member);

  it("reads a stopped or unlimited allowance as what it is, and an organization default as a number", () => {
    const set = (mode: string, monthly: number | null) => describeChange(change("credit_policy.set", [["user", "wang"]], { surface_grant: "surface:codex", mode, monthly_allowance: monthly }), labels);
    expect(set("disabled", null)).toBe("wang@example.test 的 Codex 额度改为停用");
    expect(set("unlimited", null)).toBe("wang@example.test 的 Codex 额度改为不限");
    expect(describeChange(change("credit_default.set", [], { surface_grant: "surface:codex", monthly_allowance: 80 }), labels)).toBe("Codex 组织默认额度改为每月 80");
  });

  it("states the value before and after an email, manager, xAI permission or allowance change", () => {
    expect(values("user.email", { previous_email: "old@example.test", email: "wang@example.test" })).toEqual([["变化", "old@example.test → wang@example.test"]]);
    expect(values("service.owner.change", { previous_owner_user_id: null, owner_user_id: "wang" })).toEqual([["变化", "未分配 → wang@example.test"]]);
    expect(values("xai_access.grant", { previous_granted: false, granted: true, revision: 4 })).toEqual([["变化", "未授予 → 已授予"], ["权限版本", "4"]]);
    expect(values("credit_policy.set", { previous_mode: null, previous_monthly_allowance: null, mode: "limited", monthly_allowance: 50 })).toEqual([["变化", "组织默认 → 每月 50"]]);
    expect(values("credit_policy.delete", { previous_mode: "disabled", previous_monthly_allowance: null })).toEqual([["变化", "停用 → 组织默认"]]);
    expect(values("credit_default.set", { previous_monthly_allowance: 80, monthly_allowance: 60 })).toEqual([["变化", "每月 80 → 每月 60"]]);
    // A record that did not keep the earlier value states none.
    expect(values("credit_policy.set", { monthly_allowance: 50 })).toEqual([]);
  });

  it("does not tell a member who else managed their service account", () => {
    expect(values("service.owner.change", { previous_owner_user_id: "admin", owner_user_id: "wang" }, true)).toEqual([]);
  });
});

describe("a day's requests", () => {
  const link = (subject?: Subject) => requestRecordsLink(subject, at.slice(0, 10))?.href ?? null;

  it("link to the requests the heading counts, or nowhere when no filter lists them", () => {
    const day = "/admin?view=requests&audit_from=2026-12-20&audit_to=2026-12-20";
    expect(link()).toBe(day);
    expect(link(["user", "wang"])).toBe(`${day}&audit_user=wang`);
    expect(link(["api_key", "k1"])).toBe(`${day}&audit_key=k1`);
    expect(link(["credential", "team"])).toBe(`${day}&audit_credential=team`);
    // An upstream serves many plans; the request list filters by one.
    expect(link(["upstream", "chatgpt"])).toBeNull();
  });

  it("become a row of their own in a list without day headings, newest first by the time each row shows", () => {
    const day = at.slice(0, 10), time = (hour: string) => `${day}T${hour}:00:00.000Z`;
    const entries: TimelineEntry[] = [
      { kind: "requests", day, at: time("10"), from: time("02"), to: time("10"), total: 2, failed: 1, bySurface: { codex: 2 } },
      { ...change("user.disable", [["user", "wang"]]), at: time("07") },
      { kind: "denials", day, at: time("11"), from: time("01"), to: time("11"), reason: "surface_credit_exhausted", credentialId: "", count: 9, users: 1, keys: 1, surfaceGrants: ["surface:codex"] }
    ];
    const now = new Date(time("12"));
    const rows = recentRows(timelineDays(entries, { labels, now, member: true, requestsLink: day => ({ label: "", href: `/requests/${day}` }) }), now);
    expect(rows.map(row => [row.kind, row.link?.href ?? null])).toEqual([["denials", null], ["requests", `/requests/${day}`], ["change", null]]);
  });
});
