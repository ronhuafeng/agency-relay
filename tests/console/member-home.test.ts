import { describe, expect, it } from "vitest";
import type { ConsolePrincipal } from "../../src/auth/principal";
import type { AttentionItem } from "../../src/console/attention";
import type { MemberAccessModel, MemberKeyFact, ServiceReason } from "../../src/console/member-access";
import type { MemberSpace } from "../../src/console/member-data";
import { homeHeadline, memberHomeFacts, type Phrase } from "../../src/console/member-home";
import type { SurfaceId } from "../../src/plans/execution-plans";

// The page has no list of things to do, so what it says must be complete by construction: each
// attention item stands somewhere on it, and the headline never claims a service that is not known to work.

const NOW = new Date("2026-12-21T11:08:00.000Z");
const SURFACES: SurfaceId[] = ["codex", "grok", "xai"];
const space: MemberSpace = { ownerId: "member", principal: { id: "member" } as ConsolePrincipal };
const service = (status: "active" | "disabled"): MemberSpace => ({ ...space, ownerId: "build", service: { id: "build", display_name: "Build", status } as MemberSpace["service"] });

type KeyState = MemberKeyFact["key"]["lifecycle"]["state"];
const key = (id: string, state: KeyState = "active", expires = "2027-06-01T00:00:00.000Z", replaceable = true) => ({
  key: { id, name: id, status: state === "revoked" ? "revoked" : "active", expires_at: expires, grants: ["surface:codex"], lifecycle: { state } },
  bindings: [{ surface: "codex", state: "ready", via: "team" }], preflight: [], replacement: { allowed: replaceable, reason: null },
  family: { id: null, liveSecrets: 1, relatives: [] }, tasks: { known: true, value: [] }
}) as unknown as MemberKeyFact;

function access(reasons: Partial<Record<SurfaceId, ServiceReason>> = {}, keys: MemberKeyFact[] | null = [key("desk")], extra: Partial<MemberAccessModel> = {}): MemberAccessModel {
  return {
    keys: keys ? { known: true, value: keys } : { known: false }, capacity: "available", personalCodex: false, canCreate: true, asOf: NOW.toISOString(),
    surfaces: SURFACES.map(id => ({ id, quota: { known: false }, entitlement: "eligible", default: "configured", selectable: true, existing: { known: false }, reason: reasons[id] ?? "metadata-ready" })),
    ...extra
  } as MemberAccessModel;
}

const unavailable = (impact: AttentionItem["impact"], reason?: string): AttentionItem => ({ id: "service:codex:unavailable", object: { type: "service", id: "codex" }, condition: "service_unavailable",
  since: "2026-12-21T09:00:00.000Z", impact, refusal: { day: "2026-12-21", reason: "reauth_required" }, ...(reason ? { reason } : {}) });
const denied = (reason: string, services: SurfaceId[]): AttentionItem => ({ id: `users:${reason}:denied_today`, object: { type: "users", ids: ["member"] }, condition: "denied_today", reason,
  since: "2026-12-21T09:00:00.000Z", impact: { denials: 3, services } });
const subscription = (condition: AttentionItem["condition"], id = "mine"): AttentionItem => ({ id: `credential:${id}:${condition}`, object: { type: "credential", id, label: "ChatGPT", personal: true, source: "chatgpt" }, condition, since: null, impact: {} });
const expiring = (...ids: string[]): AttentionItem => ({ id: "api_keys:expiring_in_use", object: { type: "api_keys", ids }, condition: "expiring_in_use", since: null,
  impact: { keys: ids.length, earliest: { id: ids[0]!, userId: "member", owner: "member", name: ids[0]!, expiresAt: "2026-12-24T00:00:00.000Z" } } });

type Facts = ReturnType<typeof memberHomeFacts>;
const shown = (home: Facts) => [...home.services.flatMap(row => row.states.map(state => state.item)), ...(home.keys.known ? home.keys.value.map(row => row.item) : []), ...(home.notes ?? []).map(note => note.item)]
  .filter(item => item !== null);
const codex = (home: Facts) => home.services[0]!;
const said = (text: Phrase) => text.map(part => typeof part === "string" ? part : "together" in part ? part.together : part.label).join("");

describe("member home", () => {
  it("shows every attention item, whatever the services' states are and whether or not the keys could be read", () => {
    const items = [
      unavailable({ keys: 1, liveKeys: 2, denials: 4 }), subscription("reauth_required"), subscription("refresh_failing", "second"), subscription("retiring", "third"),
      denied("surface_credit_exhausted", ["codex"]), denied("surface_disabled", ["grok"]), denied("scope_denied", ["codex", "xai"]), denied("invalid_api_key", []), denied("user_inactive", ["codex"]),
      expiring("desk", "gone")
    ];
    const reasons: ServiceReason[] = ["access-denied", "personal-reauth", "paused", "binding-unavailable", "unknown", "disabled", "zero", "exhausted", "capacity", "no-key", "default-unavailable", "default-unknown", "expired", "binding-unknown", "metadata-ready"];
    for (const reason of reasons) for (const keys of [[key("desk")], [], null]) for (const owner of [space, service("active"), service("disabled")]) {
      const all = Object.fromEntries(SURFACES.map(id => [id, reason]));
      const home = memberHomeFacts(owner, access(all, keys), items, NOW);
      expect(new Set(shown(home)), `${reason} ${keys?.length ?? "unread"} ${owner.service?.status ?? "own"}`).toEqual(new Set(items.map(item => item.id)));
      // Each alone too: no item depends on another to be shown.
      for (const item of items) expect(shown(memberHomeFacts(owner, access(all, keys), [item], NOW)), `${reason} ${item.id}`).toContain(item.id);
    }
  });

  it("says that attention could not be read instead of saying that nothing needs the member", () => {
    expect(memberHomeFacts(space, access(), null, NOW).notes).toBeNull();
    expect(memberHomeFacts(space, access(), [], NOW).notes).toEqual([]);
  });

  it("opens with what stopped, then with what works, and never counts an unread service as working", () => {
    const line = (...reasons: Parameters<typeof homeHeadline>[0][number]["reason"][]) => homeHeadline(SURFACES.map((id, index) => ({ id, reason: reasons[index]!, held: true, partial: false })));
    expect(line("metadata-ready", "metadata-ready", "metadata-ready")).toBe("3 个服务都可以用");
    expect(line("metadata-ready", "zero", "disabled")).toBe("xAI API 不可用");
    expect(line("metadata-ready", "zero", "zero")).toBe("Codex 可以用");
    expect(line("binding-unavailable", "metadata-ready", "paused")).toBe("Codex、xAI API 不可用");
    expect(line("binding-unavailable", "exhausted", "metadata-ready")).toBe("Codex 不可用，Grok 额度用完");
    expect(line("expired", "expired", "expired")).toBe("Codex、Grok、xAI API 密钥已过期");
    expect(line("unknown", "binding-unknown", "default-unknown")).toBe("服务状态暂时无法读取");
    expect(line("binding-unknown", "metadata-ready", "metadata-ready")).toBe("Codex 状态无法读取");
    const without = (reason: ServiceReason) => homeHeadline(SURFACES.map(id => ({ id, reason, held: false, partial: false })));
    expect(without("no-key")).toBe("创建一把密钥就能使用 Codex、Grok、xAI API");
    expect(without("zero")).toBe("管理员还没有开通额度");
    expect(without("disabled")).toBe("现在没有可以用的服务");
  });

  it("keeps a service that some keys still reach as usable, and says which part is not", () => {
    const home = memberHomeFacts(space, access({ grok: "zero", xai: "zero" }), [unavailable({ keys: 2, liveKeys: 3, denials: 0 }, "paused")], NOW);
    expect(home.headline).toBe("Codex 可以用，部分密钥不可用");
    expect(codex(home).states).toMatchObject([{ item: "service:codex:unavailable", tone: "bad" }]);
    expect(said(codex(home).states[0]!.detail!)).toMatch(/3 把密钥中的 2 把/);
    // A key on the member's own subscription is such a part too, but only while a live key uses it.
    const own = (state: "ready" | "personal-reauth") => ({ ...key("laptop"), bindings: [{ surface: "codex" as const, state, via: { personal: "ChatGPT" } }] });
    const line = (state: "ready" | "personal-reauth") => memberHomeFacts(space, access({ grok: "zero", xai: "zero" }, [key("desk"), own(state)]), [subscription("reauth_required")], NOW).headline;
    expect([line("personal-reauth"), line("ready")]).toEqual(["Codex 可以用，部分密钥不可用", "Codex 可以用"]);
  });

  it("states a blocked connection once when none of the keys can be served for different causes", () => {
    const home = memberHomeFacts(space, access({ codex: "binding-unavailable" }), [unavailable({ keys: 1, liveKeys: 2, denials: 0 })], NOW);
    expect(codex(home).states.map(state => state.item)).toEqual(["service:codex:unavailable"]);
  });

  it("counts refusals as a lower bound and leads to their own group in the timeline", () => {
    const [state] = codex(memberHomeFacts(space, access({ codex: "binding-unavailable" }), [unavailable({ keys: 1, liveKeys: 1, denials: 1234 })], NOW)).states;
    expect(state!.detail).toContainEqual({ label: "至少 1,234 次请求被拒", href: "/admin?area=me&view=timeline&kind=denials&window=1d&entry=denials%3A2026-12-21%3Areauth_required" });
    // Without a refusal there is no count to state.
    const [quiet] = codex(memberHomeFacts(space, access({ codex: "binding-unavailable" }), [unavailable({ keys: 1, liveKeys: 1, denials: 0 })], NOW)).states;
    expect(quiet!.detail!.every(part => typeof part === "string")).toBe(true);
  });

  it("offers uncharged operations only to a member who still holds a key for the service", () => {
    const note = (reason: ServiceReason, keys: MemberKeyFact[]) => codex(memberHomeFacts(space, access({ codex: reason }, keys), [denied("surface_credit_exhausted", ["codex"])], NOW)).states[0]!.note;
    for (const reason of ["zero", "exhausted"] as const) {
      expect(note(reason, [key("desk")]), reason).toContain("不计额度的操作");
      expect(note(reason, []), reason).toBe("没有有效密钥。加额度请联系管理员。");
    }
  });

  it("offers the one step that restores or starts work, and none that a disabled account cannot take", () => {
    const step = (owner: MemberSpace, model: MemberAccessModel, items: AttentionItem[] = []) => memberHomeFacts(owner, model, items, NOW).step?.href ?? null;
    expect(step(space, access({}, [key("desk")]), [subscription("reauth_required")])).toBe("/admin?area=me&view=credentials");
    // A subscription that still serves needs no new authorization.
    expect(step(space, access({}, [key("desk")]), [subscription("retiring")])).toBeNull();
    const old = key("old", "expired", "2026-12-01T00:00:00.000Z");
    expect(step(space, access({ codex: "expired" }, [old]))).toBe("/admin?area=me&view=keys&key=old");
    expect(step(space, access({}, []))).toBe("/admin?area=me&view=keys#member-key-form");
    expect(step(space, access({}, [], { canCreate: false }))).toBeNull();
    for (const keys of [[], [old]]) expect(step(service("disabled"), access({}, keys))).toBeNull();
    const stopped = memberHomeFacts(service("disabled"), access(), [], NOW);
    expect([stopped.addKey, stopped.services.map(row => row.href)]).toEqual([null, [null, null, null]]);
  });

  it("lists the keys that still count, the first to expire first, with a step only where one is due", () => {
    const home = memberHomeFacts(space, access({}, [key("later"), key("soon", "active", "2026-12-24T00:00:00.000Z"), key("stuck", "active", "2026-12-25T00:00:00.000Z", false), key("old", "expired", "2026-12-01T00:00:00.000Z"), key("gone", "revoked")]),
      [expiring("soon")], NOW);
    const rows = home.keys.known ? home.keys.value : [];
    expect(rows.map(row => [row.id, row.item, row.step?.label ?? null])).toEqual([["soon", "api_keys:expiring_in_use", "更换密钥"], ["stuck", null, "查看密钥"], ["later", null, null]]);
    expect(home.notes).toEqual([]);
  });
});
