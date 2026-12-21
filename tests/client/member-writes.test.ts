/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initializeRecovery } from "../../src/console/client/recovery";
import { initializeMutations } from "../../src/console/client/mutations";
import { memberWrites } from "../../src/console/client/member-writes";
import { browserLayout, element, submit } from "../support/browser-dom";
let dispose: (() => void) | null = null;
beforeEach(() => {
  history.replaceState(null, "", "/admin?area=me&view=keys");
  document.body.className = "console-simple";
  document.body.innerHTML = '<header class="site-header"><div class="identity" data-console-actor-id="actor-A" data-console-email="viewer@example.test" data-console-role="user"></div></header><nav data-member-nav><a href="/admin">首页</a></nav><main id="content"><form method="post" action="/me/keys"><input name="name" value="测试密钥"><button type="submit">创建密钥</button></form></main>';
  browserLayout();
});
afterEach(() => {dispose?.(); dispose = null; vi.restoreAllMocks(); vi.unstubAllGlobals();});
const html = (body: string): string => `<!doctype html><html><head><title>我的密钥 · Agency Relay</title></head><body class="console-simple"><header class="site-header"><div class="identity" data-console-actor-id="actor-A" data-console-email="viewer@example.test" data-console-role="user"></div></header><main id="content">${body}</main></body></html>`;
/** The server's acknowledgement of a member key command (memberMutationPage). */
const confirmed = (keysHref: string): string => `<section data-member-result="confirmed" data-member-return="${keysHref.replaceAll("&", "&amp;")}"><p>acknowledged</p></section>`;
describe("member mutation outcomes", () => {
  it.each(["response lost", "navigation abort"])("keeps unknown exit protection after transport rejects before beforeunload: %s", async failure => {
    let reject!: (error: Error) => void;
    const fetch = vi.fn().mockReturnValue(new Promise<Response>((_resolve, fail) => {reject = fail;}));
    vi.stubGlobal("fetch", fetch); dispose = initializeMutations(memberWrites());
    const form = element("form",HTMLFormElement); submit(form);
    reject(failure === "navigation abort" ? new DOMException("Navigation interrupted transport", "AbortError") : new Error("Response lost"));
    await vi.waitFor(() => expect(element("main", HTMLElement).hasAttribute("data-console-writes-blocked")).toBe(true));
    expect(form.hasAttribute("aria-busy")).toBe(false);
    expect(element("main",HTMLElement).dataset.consoleOutcome).toBe("unknown");
    const leaving = new Event("beforeunload", {cancelable:true}); window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    submit(form); expect(fetch).toHaveBeenCalledOnce();
    expect(element('button[type=submit]',HTMLButtonElement).disabled).toBe(true);
    // A native fresh-read document gets a new runtime with no old outcome.
    dispose(); document.body.innerHTML = new DOMParser().parseFromString(html('<div data-member-view="keys">Current server state</div>'), "text/html").body.innerHTML;
    dispose = initializeMutations(memberWrites());
    const readLeaving = new Event("beforeunload", {cancelable:true}); window.dispatchEvent(readLeaving);
    expect(readLeaving.defaultPrevented).toBe(false);
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("shows the one-time result once and leaves a GET address for refresh", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(html('<article data-one-time-key><h1>密钥已创建</h1><a download="codex-config.toml">下载</a></article>'), {headers: {"Content-Type": "text/html"}}));
    vi.stubGlobal("fetch", fetch); dispose = initializeMutations(memberWrites()); const form = element("form", HTMLFormElement); submit(form); submit(form);
    await vi.waitFor(() => expect(document.querySelector("[data-one-time-key]")).not.toBe(null)); expect(fetch).toHaveBeenCalledTimes(1); expect(location.pathname).toBe("/admin"); expect(location.search).toBe("?area=me&view=keys");
  });
  it("reads current state before reporting a revocation as complete", async () => {
    const form = element("form", HTMLFormElement); form.action = "/me/keys/preview/revoke";
    const fetch = vi.fn().mockResolvedValueOnce(new Response(html(confirmed("/admin?area=me&view=keys&key=preview")), {headers: {"Content-Type": "text/html"}}))
      .mockResolvedValueOnce(new Response(html('<div data-member-view="keys"><h1>Keys</h1><p data-key-status="revoked">current</p></div>'), {headers: {"Content-Type": "text/html"}}));
    vi.stubGlobal("fetch", fetch); dispose = initializeMutations(memberWrites()); submit(form);
    await vi.waitFor(() => expect(element("[data-member-feedback]", HTMLElement).dataset.refresh).toBe("current")); expect(fetch).toHaveBeenCalledTimes(2); expect(fetch.mock.calls[1]?.[0]).toBe("/admin?area=me&view=keys&key=preview");
    expect(document.querySelector('[data-member-view="keys"] [data-key-status="revoked"]')).not.toBeNull();
  });
  it("reconciles the selected key when an acknowledgement names another key", async () => {
    const form = element("form", HTMLFormElement);
    form.action = "/me/keys/selected/revoke";
    const wrongReturn = "/admin?area=me&view=keys&key=another";
    form.insertAdjacentHTML("beforeend", '<input name="key_return" value="' + wrongReturn + '">');
    const response = new Response(html(confirmed(wrongReturn)), {headers: {"Content-Type":"text/html"}});
    const fetch = vi.fn().mockResolvedValue(response);
    vi.stubGlobal("fetch",fetch); dispose = initializeMutations(memberWrites()); submit(form);
    await vi.waitFor(() => expect(document.querySelector('[data-member-feedback][data-state="error"] a')?.getAttribute('href')).toBe('/admin?area=me&view=keys&key=selected'));
    expect(element("main",HTMLElement).dataset.consoleOutcome).toBe("unknown");
    expect(fetch).toHaveBeenCalledOnce();
  });
  it("blocks a second write after an unknown network result", async () => {
    const form = element("form", HTMLFormElement); form.action = "/me/keys/preview/revoke"; const fetch = vi.fn();
    element("main",HTMLElement).insertAdjacentHTML("beforeend",'<form id="another-write" method="post" action="/me/keys/revoke-all"><button type="submit">撤销全部</button></form>');
    fetch.mockRejectedValue(new Error("lost"));
    vi.stubGlobal("fetch", fetch); dispose = initializeMutations(memberWrites()); submit(form);
    await vi.waitFor(() => expect(element("[data-member-feedback]", HTMLElement).textContent).toContain("不要重复提交")); const count = fetch.mock.calls.length; submit(form); expect(fetch).toHaveBeenCalledTimes(count); expect(element('button[type=submit]', HTMLButtonElement).disabled).toBe(true);
    expect(element("main", HTMLElement).hasAttribute("data-console-writes-blocked")).toBe(true);
    expect(element('#another-write button',HTMLButtonElement).disabled).toBe(true);
    expect(submit(element('#another-write',HTMLFormElement)).defaultPrevented).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(count);
  });
  it.each(["response", "network"])("retains confirmed revoke after list %s failure without replay", async failure => {
    const form = element("form", HTMLFormElement); form.action = "/me/keys/preview/revoke";
    // The acknowledgement document replaces the page; any write it still offers stays blocked.
    const acknowledgement = confirmed("/admin?area=me&view=keys&key=preview") + '<form id="another-write" method="post" action="/me/keys"><input name="name" value="Unsaved"><button type="submit">Create</button></form>';
    const fetch = vi.fn().mockResolvedValueOnce(new Response(html(acknowledgement),{headers:{"Content-Type":"text/html"}}));
    if (failure === "response") fetch.mockResolvedValueOnce(new Response("",{status:503})); else fetch.mockRejectedValueOnce(new Error("lost read"));
    vi.stubGlobal("fetch",fetch); dispose=initializeMutations(memberWrites()); submit(form);
    await vi.waitFor(()=>expect(document.querySelector('[data-member-feedback][data-state="success"][data-refresh="stale"]')).not.toBeNull());
    expect(document.querySelector('[data-member-feedback][data-state="error"]')).toBeNull();
    expect(element("main",HTMLElement).dataset.consoleOutcome).toBe("confirmed");
    const leaving = new Event("beforeunload", {cancelable:true}); window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(false);
    expect(element("main", HTMLElement).hasAttribute("data-console-writes-blocked")).toBe(true);
    expect(element('#another-write button',HTMLButtonElement).disabled).toBe(true);
    submit(element('#another-write',HTMLFormElement));expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("handles native confirmed rename and preserves the exact GET return",async()=>{
    const form=element("form",HTMLFormElement);form.action="/me/keys/preview/rename";
    const fetch=vi.fn().mockResolvedValueOnce(new Response(html('<section data-member-result="confirmed" data-member-return="/admin?area=me&view=keys&key=preview"><h1>操作已完成</h1><p>名称已保存。</p></section>'),{headers:{"Content-Type":"text/html"}})).mockResolvedValueOnce(new Response("",{status:503}));
    vi.stubGlobal("fetch",fetch);dispose=initializeMutations(memberWrites());submit(form);
    await vi.waitFor(()=>expect(document.querySelector('[data-member-feedback][data-state="success"][data-refresh="stale"]')).not.toBeNull());
    expect(location.search).toBe("?area=me&view=keys&key=preview");expect(fetch).toHaveBeenCalledTimes(2);
  });
  it("recognizes an expired-session terminal rejection and removes private member content",async()=>{
    document.querySelector("nav")?.insertAdjacentHTML("beforebegin",'<div class="identity"><strong>private@example.test</strong></div>');
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(html('<section data-console-terminal-result data-console-next="/login"><h1>操作未执行</h1><p>登录已失效。</p><a href="/login">重新登录</a></section>'),{status:403,headers:{"Content-Type":"text/html"}})));
    dispose=initializeMutations(memberWrites());submit(element("form",HTMLFormElement));
    await vi.waitFor(()=>expect(document.querySelector('[data-console-terminal-result]')).not.toBeNull());
    expect(document.querySelector('form,[data-member-nav],.identity')).toBeNull();
    expect(document.body.textContent).not.toContain('操作结果尚未确认');expect(location.pathname).toBe('/login');
  });
  it.each([
    [400,"missing_surface_grants"],
    [404,"key_not_found"],
    [403,"user_inactive"]
  ])("explains a %i %s object rejection and keeps form values for correction", async (status, code) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({error: {message: "Rejected object operation", code}}), {status, headers: {"Content-Type": "application/json"}})));
    dispose = initializeMutations(memberWrites()); submit(element("form", HTMLFormElement)); await vi.waitFor(() => expect(document.querySelector(`[data-member-feedback][role="alert"][data-error-code="${code}"]`)?.textContent).toBeTruthy()); expect(document.body.textContent).not.toContain("Rejected object operation"); expect(element("input", HTMLInputElement).value).toBe("测试密钥"); expect(element('button[type=submit]', HTMLButtonElement).disabled).toBe(false);
    expect(element("main", HTMLElement).hasAttribute("data-console-writes-blocked")).toBe(false);
  });
  it.each([[404,"service_not_found","authority"],[403,"admin_auth_required","login"],[403,"console_identity_changed","login"]] as const)("discards the current scope on a known %i %s rejection",async(status,code,state)=>{
    history.replaceState(null,"","/admin?area=me&view=keys");
    const shell=document.createElement("div");shell.className="shell";
    shell.append(element("nav",HTMLElement),element("main",HTMLElement));document.body.append(shell);
    const fetch=vi.fn().mockResolvedValue(Response.json({error:{message:"Authority rejected",code}},{status}));
    vi.stubGlobal("fetch",fetch);
    const stopMember=initializeMutations(memberWrites());const stopRecovery=initializeRecovery(stopMember);
    dispose=()=>{stopMember();stopRecovery();};
    const form=element("form",HTMLFormElement);submit(form);submit(form);
    await vi.waitFor(()=>expect(document.querySelector("[data-console-recovery]")?.getAttribute("data-recovery-state")).toBe(state));
    const action=new URL(element("main a",HTMLAnchorElement).href);
    if(state==="login"){
      expect(action.pathname).toBe("/login");
      expect(action.searchParams.get("return")).toBe("/admin?area=me&view=keys");
    }else expect(action.pathname+action.search).toBe("/admin?area=me&view=keys");
    expect(document.querySelector(".shell,.identity,input,form,[data-member-feedback]")).toBeNull();
    expect(document.querySelector("[data-console-outcome]")?.getAttribute("data-console-outcome")).toBe("rejected");
    expect(fetch).toHaveBeenCalledOnce();
    expect(fetch).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({method:"POST"}));
  });
});

it('does not repopulate a departed page with a delayed one-time result', async () => {
  let complete!: (response: Response) => void;
  const fetch = vi.fn().mockReturnValue(new Promise<Response>(done => {complete=done;})); vi.stubGlobal('fetch',fetch);
  dispose = initializeMutations(memberWrites()); submit(element('form',HTMLFormElement)); dispose();
  document.body.innerHTML = '<main id="content" data-console-recovery>Read again</main>';
  complete(new Response(html('<article data-one-time-key>INVALID-DISPLAY-ONLY</article>'), {headers:{'Content-Type':'text/html'}}));
  await new Promise(done => setTimeout(done,0));
  expect(document.querySelector('[data-one-time-key],[data-member-feedback]')).toBeNull();
  expect(document.querySelector('[data-console-recovery]')).not.toBeNull(); expect(fetch).toHaveBeenCalledTimes(1);
});
