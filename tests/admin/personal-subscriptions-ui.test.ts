// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MemberKeyForm } from "../../src/console/ui/forms";
import { readMemberKeyForm } from "../../src/console/ui/models";
import { PersonalSubscriptionsPage } from "../../src/console/ui/pages/personal-subscriptions";
import { consoleReturnTarget } from "../../src/console/return-target";

describe("member personal subscriptions", () => {
  it("shows affected keys, observed-use coverage and a separate reconnect action", () => {
    document.body.innerHTML = renderToStaticMarkup(createElement(PersonalSubscriptionsPage, {model: {
      configured: true,
      connections: [
        {id: "mine", label: "我的连接", status: "active", upstreamCleanup: null, cleanupCanRetry: false,
          activeKeys: [{id: "affected", name: "开发", key_prefix: "relay_123"}],
          usage: [{keyId: "affected", keyName: "开发", requests: 3, measured: 0, totalTokens: null}]},
        {id: "disconnected", label: "旧连接", status: "disconnected", activeKeys: [], usage: [], upstreamCleanup: "confirmed", cleanupCanRetry: false},
        {id: "cleanup", label: "等待撤权", status: "disconnected", activeKeys: [], usage: [], upstreamCleanup: "unconfirmed", cleanupCanRetry: true}
      ]
    }}));
    expect(document.querySelector('h1')?.textContent).toBe("我的订阅");
    const forms = [...document.forms].map(form => form.getAttribute("action"));
    expect(forms).toContain("/me/subscriptions/mine/disconnect");
    expect(forms).not.toContain("/me/subscriptions/disconnected/disconnect");
    expect(forms).toContain("/me/subscriptions/disconnected/reconnect");
    expect(forms).not.toContain("/me/subscriptions/cleanup/reconnect");
    expect(forms).toContain("/me/subscriptions/cleanup/disconnect");
    expect(document.querySelector('[role="status"][data-upstream-cleanup="unconfirmed"]')).not.toBeNull();
    const disconnect = document.querySelector<HTMLFormElement>('form[action="/me/subscriptions/mine/disconnect"]')!;
    expect(new FormData(disconnect).get("confirm")).toBe("1");
    expect(document.querySelector('a[href="/admin?area=me&view=keys&key=affected"]')).not.toBeNull();
    const row = document.querySelector("tbody tr")!;
    expect(row.textContent).toContain("未取得");
    expect(row.textContent).toContain("0 / 3");
  });

  it("keeps the personal choice through SSR and the client island parser", () => {
    const model = readMemberKeyForm({
      action: "/me/ui/keys", canCreate: true, lead: null, surfaces: [],
      expiry: {id:"expiry", name:"expires_at", label:"到期", value:"", required:false, options: []},
      codexConnection: {id:"connection", name:"personal_codex_id", label:"Codex 使用的连接", value:"", required:false,
        options:[{value:"",label:"组织默认",disabled:false},{value:"mine",label:"我的连接",disabled:false}]}
    });
    expect(model).not.toBeNull();
    document.body.innerHTML = renderToStaticMarkup(createElement(MemberKeyForm, {model: model!}));
    const form = document.querySelector('form')!;
    const select = form.querySelector('select[name="personal_codex_id"]') as unknown as HTMLSelectElement;
    expect(new FormData(form).get("personal_codex_id")).toBe("");
    select.value = "mine";
    expect(new FormData(form).get("personal_codex_id")).toBe("mine");
  });

  it("keeps personal subscription URLs out of delegated service and callback return targets", () => {
    expect(consoleReturnTarget("/admin?area=me&view=subscriptions")).not.toBeNull();
    expect(consoleReturnTarget("/me/service-accounts/svc_one?view=subscriptions")).toBeNull();
    expect(consoleReturnTarget("/me/subscriptions/callback")).toBeNull();
  });
});
