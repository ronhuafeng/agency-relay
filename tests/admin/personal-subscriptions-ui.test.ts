// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MemberKeyForm } from "../../src/console/ui/forms";
import type { MemberKeyFormModel } from "../../src/console/ui/models";
import { PersonalSubscriptionsPage } from "../../src/console/ui/pages/personal-subscriptions";
import { consoleReturnTarget } from "../../src/console/return-target";

describe("member personal subscriptions", () => {
  it("shows affected keys, observed-use coverage and a separate reconnect action", () => {
    document.body.innerHTML = renderToStaticMarkup(createElement(PersonalSubscriptionsPage, {model: {
      connections: [
        {id: "mine", label: "我的连接", email: "mine@example.test", status: "active",
          activeKeys: [{id: "affected", name: "开发", key_prefix: "relay_123"}],
          usage: [{keyId: "affected", keyName: "开发", requests: 3, measured: 0, totalTokens: null}]},
        {id: "disconnected", label: "旧连接", email: null, status: "disconnected", activeKeys: [], usage: []},
        {id: "renamed", label: "改邮箱后的连接", email: null, status: "reauth_required", activeKeys: [], usage: []}
      ]
    }}));
    // The settings heading around this page names it; the page adds no second top-level heading.
    expect(document.querySelector('h1')).toBeNull();
    // A card names the account to sign in with, when the last sign-in reported it.
    expect([...document.querySelectorAll("[data-slot=card-title] h2")].map(title => [title.closest("[data-slot=card]")!.id, title.textContent])).toEqual([
      ["renamed", "改邮箱后的连接"], ["mine", "我的连接（mine@example.test）"], ["disconnected", "旧连接"]]);
    const forms = [...document.forms].map(form => form.getAttribute("action"));
    expect(forms).toContain("/me/credentials/mine/disconnect");
    expect(forms).not.toContain("/me/credentials/disconnected/disconnect");
    expect(forms).toContain("/me/credentials/disconnected/reconnect");
    expect(document.querySelector('[role="status"] a[href="https://chatgpt.com/"]')).not.toBeNull();
    const disconnect = document.querySelector<HTMLFormElement>('form[action="/me/credentials/mine/disconnect"]')!;
    expect(new FormData(disconnect).get("confirm")).toBe("1");
    expect(document.querySelector('a[href="/admin?area=me&view=keys&key=affected"]')).not.toBeNull();
    const row = document.querySelector("tbody tr")!;
    expect(row.textContent).toContain("0 / 3");
    // Missing counts and allowance read as unavailable, never as zero.
    expect(row.querySelector("[data-usage-tokens]")?.getAttribute("data-usage-tokens")).toBe("unavailable");
    expect(row.querySelector('[data-usage-tokens="unavailable"]')?.textContent).not.toMatch(/\d/);
    expect(document.querySelector('[data-plan-allowance]')?.getAttribute("data-plan-allowance")).toBe("unavailable");
    // Every connection that cannot serve requests says how to recover; an active one says nothing.
    const recovery = (id: string) => document.querySelector(`form[action="/me/credentials/${id}/reconnect"]`)!
      .closest('[data-slot="card"]')!.querySelector<HTMLElement>("[data-connection-recovery]");
    expect(recovery("mine")).toBeNull();
    expect(recovery("disconnected")?.dataset.connectionRecovery).toBe("disconnected");
    expect(recovery("renamed")?.dataset.connectionRecovery).toBe("reauth_required");
    expect(recovery("renamed")?.textContent).toMatch(/\S/);
    // Reauthorizing leads only where it is what the connection needs; disconnecting never looks stronger than it.
    const action = (id: string, command: string) => document.querySelector(`form[action="/me/credentials/${id}/${command}"] button[type="submit"]`)?.getAttribute("data-variant");
    expect([action("renamed", "reconnect"), action("mine", "reconnect"), action("disconnected", "reconnect")]).toEqual(["default", "outline", "outline"]);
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
