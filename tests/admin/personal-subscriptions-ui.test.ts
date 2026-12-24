// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MemberKeyForm } from "../../src/console/ui/forms";
import type { MemberKeyFormModel } from "../../src/console/ui/models";
import { PersonalSubscriptionAuthorization, PersonalSubscriptionsPage } from "../../src/console/ui/pages/personal-subscriptions";
import { consoleReturnTarget } from "../../src/console/return-target";

describe("member personal subscriptions", () => {
  type Model = Parameters<typeof PersonalSubscriptionsPage>[0]["model"];
  const show = (model: Partial<Model>) => {
    document.body.innerHTML = renderToStaticMarkup(createElement(PersonalSubscriptionsPage, {model: {retentionDays: 30, countedFrom: null, connections: [], ...model}}));
  };
  const mine: Model["connections"][number] = {id: "mine", generation: 1, name: "mine@example.test", email: "mine@example.test", status: "active", cause: null,
    keys: [{id: "affected", name: "开发", key_prefix: "relay_123", requests: 1234}, {id: "ended", name: "旧密钥", key_prefix: null, requests: 5}]};

  /** The name a connection's sheet goes by: product, plan and account. */
  const name = (id: string) => document.getElementById(document.getElementById(id)!.getAttribute("aria-labelledby")!)!.textContent!;
  const keyRows = (id: string) => [...document.querySelectorAll(`#${id} tbody tr`)];

  it("shows affected keys and puts each connection's recovery where it is needed", () => {
    show({connections: [mine,
      {id: "disconnected", generation: 1, name: "旧连接", email: null, status: "disconnected", cause: null, keys: []},
      {id: "renamed", generation: 1, name: "改邮箱后的连接", email: null, status: "reauth_required", cause: "relay_login", keys: []},
      {id: "expired", generation: 1, name: "失效的连接", email: null, status: "reauth_required", cause: "authorization", keys: []}
    ]});
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    // A connection names the account to sign in with, when the last sign-in reported it; those needing the member come first.
    expect([...document.querySelectorAll("section[data-connection-status]")].map(section => section.id)).toEqual(["renamed", "expired", "mine", "disconnected"]);
    expect(name("mine")).toContain("mine@example.test");
    const forms = [...document.forms].map(form => form.getAttribute("action"));
    expect(forms).toContain("/me/credentials/mine/disconnect");
    expect(forms).not.toContain("/me/credentials/disconnected/disconnect");
    for (const id of ["mine", "disconnected", "renamed", "expired"]) expect(forms.filter(action => action === `/me/credentials/${id}/reconnect`)).toHaveLength(1);
    expect(document.querySelector('[role="status"] a[href="https://chatgpt.com/"]')).not.toBeNull();
    const disconnect = document.querySelector<HTMLFormElement>('form[action="/me/credentials/mine/disconnect"]')!;
    expect(new FormData(disconnect).get("confirm")).toBe("1");
    const rows = keyRows("mine").map(row => [row.querySelector("a")!.getAttribute("href"), row.textContent] as const);
    expect(rows.map(([href]) => href)).toEqual(["/admin?area=me&view=keys&key=affected", "/admin?area=me&view=keys&key=ended"]);
    expect(rows[0]![1]).toMatch(/(^|\D)1,234(\D|$)/);
    expect(rows[1]![1]).toMatch(/(^|\D)5(\D|$)/);
    // Only a serving connection can take a new key.
    expect([...document.querySelectorAll('a[href*="client=codex"]')].map(link => link.closest("section")!.id)).toEqual(["mine"]);
    // Every connection that cannot serve requests says how to recover, and why it stopped; an active one says nothing.
    const recovery = (id: string) => document.querySelector<HTMLElement>(`#${id} [data-connection-recovery]`);
    expect(recovery("mine")).toBeNull();
    expect(recovery("disconnected")?.dataset.connectionRecovery).toBe("disconnected");
    expect([recovery("renamed")?.dataset.recoveryCause, recovery("expired")?.dataset.recoveryCause]).toEqual(["relay_login", "authorization"]);
    expect(recovery("renamed")?.textContent).not.toBe(recovery("expired")?.textContent);
    // Only a connection that cannot serve asks for its owner on the page itself; a healthy one keeps its actions in its menu.
    const inMenu = (id: string, command: string) => document.querySelector(`form[action="/me/credentials/${id}/${command}"]`)!.closest("[popover]") !== null;
    expect(["renamed", "expired", "disconnected", "mine"].map(id => inMenu(id, "reconnect"))).toEqual([false, false, false, true]);
    expect(["renamed", "mine"].map(id => inMenu(id, "disconnect"))).toEqual([true, true]);
    for (const menu of document.querySelectorAll("[popover][data-slot=action-menu]")) expect(document.querySelectorAll(`button[popovertarget="${menu.id}"]`)).toHaveLength(1);
    // Reauthorizing leads only where it is what the connection needs; disconnecting never looks stronger than it.
    const action = (id: string, command: string) => document.querySelector(`form[action="/me/credentials/${id}/${command}"] button[type="submit"]`)?.getAttribute("data-variant");
    // One filled button on the page: the first connection that needs its owner.
    expect([action("renamed", "reconnect"), action("expired", "reconnect"), action("disconnected", "reconnect")]).toEqual(["default", "outline", "outline"]);
    expect([action("renamed", "disconnect"), action("mine", "disconnect")]).toEqual(["danger", "danger"]);
  });

  it("reads the remaining allowance only for a connection that serves requests", () => {
    show({connections: [mine, {id: "expired", generation: 1, name: "失效的连接", email: null, status: "reauth_required", cause: "authorization", keys: []},
      {id: "disconnected", generation: 1, name: "旧连接", email: null, status: "disconnected", cause: null, keys: []}]});
    expect([...document.querySelectorAll("[data-allowance]")].map(note => note.closest("section")!.id)).toEqual(["mine"]);
    // The served page has no figure of its own to show before ChatGPT answers.
    expect(document.querySelector("[data-allowance]")!.textContent).not.toMatch(/\d/);
  });

  it("tells connections apart by account, and by ID only where the account does not", () => {
    // As the connections are read: an email two of them share carries part of the ID.
    const named = (id: string, email: string | null, all: [string, string | null][]) =>
      email === null ? `ChatGPT · ${id.slice(-8)}` : all.filter(([, other]) => other === email).length > 1 ? `${email} · ${id.slice(-8)}` : email;
    const heads = (...accounts: [string, string | null][]) => {
      show({connections: accounts.map(([id, email]) => ({...mine, id, email, name: named(id, email, accounts)}))});
      return accounts.map(([id]) => name(id));
    };
    expect(heads(["personal_aaaa1111", null])[0]).not.toContain("aaaa1111");
    const [one, other] = heads(["personal_aaaa1111", "a@example.test"], ["personal_bbbb2222", "b@example.test"]);
    expect(one).toContain("a@example.test");
    expect(one! + other).not.toMatch(/aaaa1111|bbbb2222/);
    for (const email of [null, "same@example.test"]) {
      const [first, second] = heads(["personal_aaaa1111", email], ["personal_bbbb2222", email]);
      expect(first).toContain("aaaa1111");
      expect(second).toContain("bbbb2222");
    }
  });

  it("gives each request count the period it covers", () => {
    // The column names it; on a phone, where the column's head is gone, each count does.
    const period = () => [document.querySelector("#mine thead")!.textContent, ...keyRows("mine").map(row => row.querySelector("[data-label]")!.getAttribute("data-label"))];
    show({connections: [mine]});
    for (const text of period()) expect(text).toContain("30 天");
    show({countedFrom: "2026-12-02", connections: [mine]});
    for (const text of period()) { expect(text).toContain("12 月 2 日"); expect(text).not.toContain("30 天"); }
  });

  it("keeps recovery available and shows no number when requests could not be read", () => {
    show({connections: [{...mine, keys: [{id: "affected", name: "开发", key_prefix: "relay_123", requests: null}]}]});
    expect(keyRows("mine")[0]!.textContent).not.toMatch(/\d/);
    expect(document.querySelector('form[action="/me/credentials/mine/reconnect"]')).not.toBeNull();
  });

  it("sends the callback and the cancellation of one sign-in from separate forms", () => {
    const pending = {authorizeUrl: "https://auth.example.test/authorize", redirectUri: "http://localhost:1455/auth/callback", state: "state-1"};
    const page = (reconnects: {name: string} | null) => { document.body.innerHTML = renderToStaticMarkup(createElement(PersonalSubscriptionAuthorization, {pending: {...pending, reconnects}})); };
    page({name: "mine@example.test"});
    const form = (command: string) => document.querySelector<HTMLFormElement>(`form[action="/me/credentials/${command}"]`)!;
    expect(new FormData(form("cancel")).get("state")).toBe("state-1");
    expect(new FormData(form("complete")).has("state")).toBe(false);
    expect([...document.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].map(button => button.form)).toEqual([form("complete"), form("cancel")]);
    expect(document.querySelector("header")!.textContent).toContain("mine@example.test");
    // Without a reported email the connection's own name tells which one it restores; a first sign-in restores none.
    page({name: "ChatGPT · aaaa1111"});
    expect(document.querySelector("header")!.textContent).toContain("aaaa1111");
    page(null);
    expect(document.querySelector("header .identity")).toBeNull();
  });

  it("submits the personal connection choice from the native form", () => {
    const model: MemberKeyFormModel = {
      action: "/me/keys", returnHref: "/admin?area=me&view=keys", cancelHref: null, surfaces: [{name:"surfaces",value:"codex",label:"Codex",checked:true,disabled:false,reason:null}],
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
