import { describe, expect, it } from "vitest";
import type { Subject } from "../../src/auth/changes";
import type { TimelineChange, TimelineEntry } from "../../src/timeline/timeline";
import { describeActor, describeChange, timelineDays } from "../../src/console/timeline-rows";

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
    const denials: TimelineEntry = { kind: "denials", day: at.slice(0, 10), at, from: at, to: at, reason: "credit_exhausted", credentialId: "team", count: 17, users: 1, keys: 1 };
    const caption = (scope?: Subject) => timelineDays([denials], { labels, now: new Date(at), member: false, scope })[0]!.rows[0]!.caption;
    expect(caption()).toBe("Team Codex · 1 个账号、1 把密钥");
    expect(caption(["user", "wang"])).toBe("Team Codex · 1 把密钥");
    expect(caption(["api_key", "k1"])).toBe("Team Codex");
    expect(caption(["credential", "team"])).toBe("1 个账号、1 把密钥");
  });
});
