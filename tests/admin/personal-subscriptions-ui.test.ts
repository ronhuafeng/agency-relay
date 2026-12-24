// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MemberKeyForm } from "../../src/console/ui/forms";
import type { MemberKeyFormModel } from "../../src/console/ui/models";
import { PersonalSubscriptionsPage } from "../../src/console/ui/pages/personal-subscriptions";
import { consoleReturnTarget } from "../../src/console/return-target";

describe("member personal subscriptions", () => {
  type Model = Parameters<typeof PersonalSubscriptionsPage>[0]["model"];
  const show = (model: Partial<Model>) => {
    document.body.innerHTML = renderToStaticMarkup(createElement(PersonalSubscriptionsPage, {model: {retentionDays: 30, tokens: {requests: 0, measured: 0, total: 0}, countedFrom: null, connections: [], ...model}}));
  };
  const mine: Model["connections"][number] = {id: "mine", generation: 1, label: "我的连接", email: "mine@example.test", status: "active", cause: null,
    keys: [{id: "affected", name: "开发", key_prefix: "relay_123", requests: 1234}, {id: "ended", name: "旧密钥", key_prefix: null, requests: 5}]};

  it("shows affected keys and puts each connection's recovery where it is needed", () => {
    show({connections: [mine,
      {id: "disconnected", generation: 1, label: "旧连接", email: null, status: "disconnected", cause: null, keys: []},
      {id: "renamed", generation: 1, label: "改邮箱后的连接", email: null, status: "reauth_required", cause: "relay_login", keys: []},
      {id: "expired", generation: 1, label: "失效的连接", email: null, status: "reauth_required", cause: "authorization", keys: []}
    ]});
    // The settings heading around this page names it; the page adds no second top-level heading.
    expect(document.querySelector('h1')).toBeNull();
    // A connection names the account to sign in with, when the last sign-in reported it; those needing the member come first.
    expect([...document.querySelectorAll("section[data-connection-status]")].map(section => [section.id, section.querySelector("h2")!.textContent])).toEqual([
      ["renamed", "改邮箱后的连接"], ["expired", "失效的连接"], ["mine", "我的连接（mine@example.test）"], ["disconnected", "旧连接"]]);
    const forms = [...document.forms].map(form => form.getAttribute("action"));
    expect(forms).toContain("/me/credentials/mine/disconnect");
    expect(forms).not.toContain("/me/credentials/disconnected/disconnect");
    for (const id of ["mine", "disconnected", "renamed", "expired"]) expect(forms.filter(action => action === `/me/credentials/${id}/reconnect`)).toHaveLength(1);
    expect(document.querySelector('[role="status"] a[href="https://chatgpt.com/"]')).not.toBeNull();
    const disconnect = document.querySelector<HTMLFormElement>('form[action="/me/credentials/mine/disconnect"]')!;
    expect(new FormData(disconnect).get("confirm")).toBe("1");
    expect([...document.querySelectorAll("#mine tbody tr")].map(row => [row.querySelector("a")!.getAttribute("href"), row.querySelector("td:last-child")!.textContent])).toEqual([
      ["/admin?area=me&view=keys&key=affected", "1,234"], ["/admin?area=me&view=keys&key=ended", "5"]]);
    // Only a serving connection can take a new key.
    expect([...document.querySelectorAll('a[href*="client=codex"]')].map(link => link.closest("section")!.id)).toEqual(["mine"]);
    // Every connection that cannot serve requests says how to recover, and why it stopped; an active one says nothing.
    const recovery = (id: string) => document.querySelector<HTMLElement>(`#${id} [data-connection-recovery]`);
    expect(recovery("mine")).toBeNull();
    expect(recovery("disconnected")?.dataset.connectionRecovery).toBe("disconnected");
    expect([recovery("renamed")?.dataset.recoveryCause, recovery("expired")?.dataset.recoveryCause]).toEqual(["relay_login", "authorization"]);
    expect(recovery("renamed")?.textContent).not.toBe(recovery("expired")?.textContent);
    // Reauthorizing leads only where it is what the connection needs; disconnecting never looks stronger than it.
    const action = (id: string, command: string) => document.querySelector(`form[action="/me/credentials/${id}/${command}"] button[type="submit"]`)?.getAttribute("data-variant");
    expect([action("renamed", "reconnect"), action("mine", "reconnect"), action("disconnected", "reconnect")]).toEqual(["default", "outline", "outline"]);
    expect([action("renamed", "disconnect"), action("mine", "disconnect")]).toEqual(["danger", "danger"]);
  });

  it("reads the remaining allowance only for a connection that serves requests", () => {
    show({connections: [mine, {id: "expired", generation: 1, label: "失效的连接", email: null, status: "reauth_required", cause: "authorization", keys: []},
      {id: "disconnected", generation: 1, label: "旧连接", email: null, status: "disconnected", cause: null, keys: []}]});
    expect([...document.querySelectorAll("[data-allowance]")].map(note => note.closest("section")!.id)).toEqual(["mine"]);
    // The served page has no figure of its own to show before ChatGPT answers.
    expect(document.querySelector("[data-allowance]")!.textContent).not.toMatch(/\d/);
  });

  it("heads request counts with the period they cover", () => {
    const heading = () => document.querySelector("#mine th:last-child")!.textContent;
    show({connections: [mine]});
    expect(heading()).toContain("30 天");
    show({countedFrom: "2026-12-02", connections: [mine]});
    expect(heading()).toContain("12 月 2 日");
    expect(heading()).not.toContain("30 天");
  });

  it.each([
    ["every request recorded", {requests: 3, measured: 3, total: 1500}, "recorded", ["1,500"], ["3/3"]],
    ["some requests recorded", {requests: 3, measured: 2, total: 1500}, "recorded", ["1,500", "2/3"], []],
    ["a recorded zero", {requests: 3, measured: 3, total: 0}, "recorded", ["0 令牌"], []],
    ["no request recorded", {requests: 3, measured: 0, total: 0}, "unavailable", [], ["0 令牌", "0/3"]],
    ["no request", {requests: 0, measured: 0, total: 0}, "none", [], ["0 令牌"]],
    ["ledgers unread", null, "unread", [], ["0"]]
  ] as const)("never shows missing tokens as zero: %s", (_, tokens, state, shown, hidden) => {
    show({tokens, connections: [{...mine, keys: [{id: "affected", name: "开发", key_prefix: "relay_123", requests: tokens && tokens.requests}]}]});
    const usage = document.querySelector<HTMLElement>("[data-usage-tokens]")!;
    expect(usage.dataset.usageTokens).toBe(state);
    for (const text of shown) expect(usage.textContent).toContain(text);
    for (const text of hidden) expect(usage.textContent).not.toContain(text);
    // Recovery stays available whatever happened to the counts, and an unread count is not a zero.
    expect(document.querySelector('form[action="/me/credentials/mine/reconnect"]')).not.toBeNull();
    if (tokens === null) expect(document.querySelector("#mine tbody td:last-child")!.textContent).not.toMatch(/\d/);
  });

  it("submits the personal connection choice from the native form", () => {
    const model: MemberKeyFormModel = {
      action: "/me/keys", returnHref: "/admin?area=me&view=keys", canCreate: true, lead: null, surfaces: [],
      expiry: {id:"expiry", name:"expires_at", label:"到期", value:"", required:false, options: []},
      codexConnection: {id:"connection", name:"personal_codex_id", label:"Codex 使用的连接", value:"", required:false,
        options:[{value:"",label:"组织默认",disabled:false},{value:"mine",label:"我的连接",disabled:false}]}
    };
    document.body.innerHTML = renderToStaticMarkup(createElement(MemberKeyForm, {model}));
    const form = document.querySelector('form')!;
    const select = form.querySelector('select[name="personal_codex_id"]') as unknown as HTMLSelectElement;
    expect(new FormData(form).get("personal_codex_id")).toBe("");
    select.value = "mine";
    expect(new FormData(form).get("personal_codex_id")).toBe("mine");
  });

  it("keeps personal subscription URLs out of delegated service and callback return targets", () => {
    expect(consoleReturnTarget("/admin?area=me&view=credentials")).not.toBeNull();
    expect(consoleReturnTarget("/me/service-accounts/svc_one?view=credentials")).toBeNull();
    expect(consoleReturnTarget("/me/credentials/callback")).toBeNull();
  });
});
