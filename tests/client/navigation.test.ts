/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTaskController, type TaskController } from "../../src/console/client/navigation";
import { initializeRecovery } from "../../src/console/client/recovery";
import { createDrafts } from "../../src/console/client/drafts";
import { browserLayout, dashboardHtml as pageHtml, element, submit } from "../support/browser-dom";
function dashboardHtml(view = "people", body = ""): string {
  return pageHtml(view, `${body}<a id="task-account-link" data-dashboard-link data-task-link href="/admin?view=credentials">Open account task</a><a id="task-usage-link" data-dashboard-link data-task-link href="/admin?view=usage">Open related task</a>`);
}
let navigation: TaskController | null = null;
beforeEach(() => { history.replaceState(null, "", "/admin?view=people"); document.documentElement.innerHTML = new DOMParser().parseFromString(dashboardHtml(), "text/html").documentElement.innerHTML; browserLayout(); });
afterEach(() => { navigation?.dispose(); navigation = null; vi.restoreAllMocks(); vi.unstubAllGlobals(); });
function deferred() {
  let complete: ((response: Response) => void) | undefined;
  const promise = new Promise<Response>((resolve) => {complete = resolve;});
  return {promise, resolve(response: Response): void { if (!complete) throw new Error("not ready"); complete(response); }};
}
function start(): TaskController { navigation = createTaskController(() => {}, createDrafts()); return navigation; }
let stopRecovery: (() => void) | null = null;
afterEach(() => { stopRecovery?.(); stopRecovery = null; });
function startWithRecovery(): void { const current = start(); stopRecovery = initializeRecovery(() => current.dispose()); }
async function expectRecovery(state: string, href: string): Promise<void> {
  await vi.waitFor(() => expect(document.querySelector(`[data-recovery-state="${state}"]`)).not.toBeNull());
  expect(document.querySelector("[data-console-recovery] a")?.getAttribute("href")).toBe(href);
  expect(document.querySelector(".shell,.account-identity,[data-console-actor-id]")).toBeNull();
}
describe("fresh in-document task navigation", () => {
  it("uses a fresh GET, changes the current view and focuses its heading", async () => {
    const fetch = vi.fn().mockResolvedValue(new Response(dashboardHtml("credentials"))); vi.stubGlobal("fetch", fetch); start(); element("#task-account-link", HTMLAnchorElement).click();
    await vi.waitFor(() => expect(document.querySelector("main")?.dataset.dashboardView).toBe("credentials"));
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining("view=credentials"), expect.objectContaining({cache: "no-store", credentials: "same-origin"}));
    expect(document.activeElement?.tagName).toBe("H1"); expect(location.search).toBe("?view=credentials");
    expect(Object.keys(history.state)).toEqual(["relayEntry", "relayDepth"]);
  });
  it("ignores a delayed response after a later navigation has completed", async () => {
    const first = deferred(); const second = deferred();
    vi.stubGlobal("fetch", vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)); start();
    element("#task-account-link", HTMLAnchorElement).click(); element("#task-usage-link", HTMLAnchorElement).click(); second.resolve(new Response(dashboardHtml("usage")));
    await vi.waitFor(() => expect(document.querySelector("main")?.dataset.dashboardView).toBe("usage")); first.resolve(new Response(dashboardHtml("credentials")));
    await new Promise<void>((resolve) => setTimeout(resolve, 0)); expect(document.querySelector("main")?.dataset.dashboardView).toBe("usage");
  });
  it("keeps previous data on network failure and offers a retry", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network"))); start(); element("#task-account-link", HTMLAnchorElement).click();
    await vi.waitFor(() => expect(element("[data-dashboard-notice]", HTMLElement).dataset.state).toBe("error"));
    expect(document.querySelector("main")?.dataset.dashboardView).toBe("people"); expect(element("[data-dashboard-notice] a", HTMLAnchorElement).search).toBe("?view=credentials");
  });
  it("discards unverified state and reopens the exact failed read without replaying writes", async () => {
    const target = "/admin?view=requests&audit_from=2026-10-01&audit_to=2026-10-06#request-history";
    const id = "fa717770-9962-4454-9c4a-a5d6edfd873c";
    const fetch = vi.fn().mockResolvedValue(new Response("", {status: 503, headers: {
      "X-Console-Authority": "unverified", "X-Request-Id": id
    }}));
    vi.stubGlobal("fetch", fetch);
    const current = start();
    const stop = initializeRecovery(() => current.dispose());
    try {
      const link = element("#task-account-link", HTMLAnchorElement);
      link.href = target;
      link.click();
      await vi.waitFor(() => expect(document.querySelector('[data-recovery-state="unavailable"]')).not.toBeNull());
      expect(document.querySelector(".shell,.account-identity,[data-console-actor-id]")).toBeNull();
      expect(document.querySelector("[data-console-recovery] a")?.getAttribute("href")).toBe(target);
      expect(document.querySelector("[data-console-recovery]")?.textContent).toContain(id);
      expect(fetch).toHaveBeenCalledOnce();
    } finally { stop(); }
  });
  it("retains the last verified task with the failed read's reference and exact retry link", async () => {
    const id = "6246ab7f-027d-4b29-88f0-2f340d24201d";
    const html = dashboardHtml("credentials", "<section data-dashboard-unavailable></section>");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(html, {status: 503,
      headers: {"Content-Type":"text/html", "X-Request-Id":id}})));
    start();
    element("#task-account-link", HTMLAnchorElement).click();
    await vi.waitFor(() => expect(element("[data-dashboard-notice]", HTMLElement).textContent).toContain(id));
    expect(element("main", HTMLElement).dataset.dashboardView).toBe("people");
    expect(element("[data-dashboard-notice] a", HTMLAnchorElement).search).toBe("?view=credentials");
  });
  it.each([
    ["admin_auth_required", "login", "/login?return=%2Fadmin%3Fview%3Dcredentials"],
    ["console_identity_changed", "login", "/login?return=%2Fadmin%3Fview%3Dcredentials"],
    ["admin_required", "authority", "/"]
  ])("hands a task read refused with %s to recovery, for the page that was asked for", async (code, state, next) => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({error: {code}}, {status: 403})));
    document.body.insertAdjacentHTML("afterbegin", "<div data-console-status hidden></div>");
    startWithRecovery(); element("#task-account-link", HTMLAnchorElement).click();
    await expectRecovery(state, next);
    expect(element("[data-console-status]", HTMLElement).hidden).toBe(true);
  });
  it("clears admin content for the authenticated member shell on a 404 admin-only route", async () => {
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response('<nav data-member-nav></nav><main><h1>没有这个页面</h1></main>',{status:404,headers:{"Content-Type":"text/html"}})));
    startWithRecovery();element("#task-account-link",HTMLAnchorElement).click();
    await expectRecovery("authority", "/");
  });
  it.each([false, true])("checks successful member-shell role transitions before replacement (personal=%s)", async personal => {
    if (personal) element(".shell nav", HTMLElement).setAttribute("data-member-nav", "true");
    const incoming = new DOMParser().parseFromString(dashboardHtml("usage"), "text/html");
    incoming.querySelector("nav")!.setAttribute("data-member-nav", "true");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(incoming.documentElement.outerHTML, {headers: {"Content-Type": "text/html"}})));
    startWithRecovery(); element("#task-usage-link", HTMLAnchorElement).click();
    if (personal) {
      await vi.waitFor(() => expect(document.querySelector("main")?.dataset.dashboardView).toBe("usage"));
      expect(document.querySelector("[data-console-recovery]")).toBeNull();
      expect(element("[data-dashboard-notice]", HTMLElement).dataset.state).not.toBe("error");
    } else await expectRecovery("authority", "/");
  });
  it.each([["管理员", "成员"], ["成员", "管理员"]])("refreshes the outer identity for an accepted personal response (%s to %s)", async (previousRole, currentRole) => {
    element(".shell nav", HTMLElement).setAttribute("data-member-nav", "true");
    document.querySelector(".site-header")!.outerHTML = `<header class="site-header"><div class="account-identity" data-console-actor-id="actor-A" data-console-email="person@example.test" data-console-role="${previousRole === "管理员" ? "admin" : "user"}"><span class="account-person"><strong>person@example.test</strong><span class="account-role">${previousRole}</span></span></div></header>`;
    const incoming = new DOMParser().parseFromString(dashboardHtml("usage"), "text/html");
    incoming.querySelector("nav")!.setAttribute("data-member-nav", "true");
    incoming.querySelector(".site-header")!.outerHTML = `<header class="site-header"><div class="account-identity" data-console-actor-id="actor-A" data-console-email="person@example.test" data-console-role="${currentRole === "管理员" ? "admin" : "user"}"><span class="account-person"><strong>person@example.test</strong><span class="account-role">${currentRole}</span></span></div></header>`;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(incoming.documentElement.outerHTML, {headers: {"Content-Type": "text/html"}})));
    start(); element("#task-usage-link", HTMLAnchorElement).click();
    await vi.waitFor(() => expect(document.querySelector("main")?.dataset.dashboardView).toBe("usage"));
    expect(document.querySelector(".account-role")?.textContent).toBe(currentRole);
    expect(document.querySelector<HTMLElement>(".account-identity")?.dataset.consoleRole).toBe(currentRole === "管理员" ? "admin" : "user");
    expect(document.querySelector(".account-person strong")?.textContent).toBe("person@example.test");
    expect(element("[data-dashboard-notice]", HTMLElement).dataset.state).not.toBe("error");
  });
  it("retains a personal usage range as explicitly stale on a member-shell read failure", async () => {
    element(".shell nav", HTMLElement).setAttribute("data-member-nav", "true");
    document.querySelector("main")?.insertAdjacentHTML("beforeend", '<section data-usage-range-label="2026-06-18 至 2026-06-24 UTC">Own usage</section>');
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response('<nav data-member-nav></nav><main><h1>暂时不可用</h1></main>', {status: 503, headers: {"Content-Type": "text/html"}})));
    start(); element("#task-account-link", HTMLAnchorElement).click();
    await vi.waitFor(() => expect(element("[data-dashboard-notice]", HTMLElement).dataset.state).toBe("error"));
    const retained = element("[data-usage-range-label]", HTMLElement).dataset.usageRangeLabel;
    expect(retained).toBe("2026-06-18 至 2026-06-24 UTC");
    expect(element("[data-dashboard-notice] [data-notice-message]", HTMLElement).textContent).toContain(retained);
    expect(element("main", HTMLElement).dataset.dashboardView).toBe("people");
    expect(element("[data-dashboard-notice] a", HTMLAnchorElement).search).toBe("?view=credentials");
  });
  it("still clears personal usage once the account is disabled", async () => {
    history.replaceState(null, "", "/admin?area=me&view=usage");
    element(".shell nav", HTMLElement).setAttribute("data-member-nav", "true");
    document.querySelector("main")?.insertAdjacentHTML("beforeend", '<section data-usage-range-label="old range">Own usage</section>');
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(Response.json({error: {code: "user_inactive"}}, {status: 403})));
    startWithRecovery(); element("#task-account-link", HTMLAnchorElement).click();
    await vi.waitFor(() => expect(document.querySelector('[data-recovery-state="authority"]')).not.toBeNull());
    expect(document.querySelector("[data-usage-range-label],.shell,.account-identity")).toBeNull();
  });
  it("keeps unrelated private content for an object-specific denial", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({error: {code: "object_denied"}}), {status: 403}))); start(); element("#task-account-link", HTMLAnchorElement).click();
    await vi.waitFor(() => expect(element("[data-dashboard-notice]", HTMLElement).dataset.errorCode).toBe("page_access_denied"));
    expect(document.querySelector("main")?.dataset.dashboardView).toBe("people");
  });
  it("clears private content when Back confirms that the session expired", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(dashboardHtml("credentials")))
      .mockResolvedValueOnce(new Response(JSON.stringify({error: {code: "admin_auth_required"}}), {status: 403})));
    startWithRecovery(); element("#task-account-link", HTMLAnchorElement).click();
    await vi.waitFor(() => expect(document.querySelector("main")?.dataset.dashboardView).toBe("credentials"));
    history.back();
    await expectRecovery("login", "/login?return=%2Fadmin%3Fview%3Dpeople");
  });
  it("opens a detail at its fragment and closes it onto the row that opened it, even in a closed group", async () => {
    // The filter that shows every row has the same address as closing the detail.
    const list = (detail = "") => dashboardHtml("catalog", `<a id="all" href="/admin?view=catalog">All</a><details><summary>Group</summary>${["a", "b"].map(id =>
      `<a id="row-${id}" data-task-link href="/admin?view=catalog&op=${id}#detail">${id}</a>`).join("")}</details>${detail}`);
    const pages: Record<string, string> = Object.fromEntries(["a", "b"].map(id =>
      [id, list(`<aside id="detail"><a id="close" data-task-link data-task-close href="/admin?view=catalog">Close ${id}</a></aside>`)]));
    vi.stubGlobal("fetch", vi.fn(async (address: string) => new Response(pages[new URL(address).searchParams.get("op") ?? ""] ?? list())));
    document.documentElement.innerHTML = new DOMParser().parseFromString(list(), "text/html").documentElement.innerHTML;
    history.replaceState(null, "", "/admin?view=catalog"); start();
    for (const id of ["a", "b"]) {
      element(`#row-${id}`, HTMLAnchorElement).click();
      await vi.waitFor(() => expect(document.querySelector("#close")?.textContent).toBe(`Close ${id}`));
      expect(document.activeElement?.id).toBe("detail");
    }
    // The second detail was opened from the first: closing returns to its own row, not the first one's.
    element("#close", HTMLAnchorElement).click();
    await vi.waitFor(() => expect(document.querySelector("#close")).toBeNull());
    expect(document.activeElement?.id).toBe("row-b"); expect(element("details", HTMLDetailsElement).open).toBe(true);
    history.back();
    await vi.waitFor(() => expect(document.querySelector("#close")?.textContent).toBe("Close b"));
    expect(document.activeElement?.id).toBe("detail");
  });
  it("focuses the object's heading after a link that reads the same address again", async () => {
    const page = dashboardHtml("people", '<a id="tab" data-dashboard-link href="/admin?view=people">Tab</a><a id="read" data-dashboard-link data-task-link href="/admin?view=people">Read again</a>');
    vi.stubGlobal("fetch", vi.fn(async () => new Response(page)));
    document.documentElement.innerHTML = new DOMParser().parseFromString(page, "text/html").documentElement.innerHTML; start();
    const old = element("#read", HTMLAnchorElement); old.click();
    await vi.waitFor(() => expect(old.isConnected).toBe(false));
    expect(document.activeElement?.tagName).toBe("H1");
  });
  it("moves to a section without fetching and opens a details destination", () => {
    document.querySelector("main")?.insertAdjacentHTML("beforeend", '<nav class="section-links"><a href="#keys">密钥</a></nav><details id="keys"><summary>详情</summary></details>');
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch); start(); element(".section-links a", HTMLAnchorElement).click();
    expect(element("#keys", HTMLDetailsElement).open).toBe(true); expect(document.activeElement?.id).toBe("keys"); expect(fetch).not.toHaveBeenCalled();
  });
  it("blocks navigation while a mutation is pending", () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch); const current = start(); current.setMutationPending(true); element("#task-account-link", HTMLAnchorElement).click();
    expect(fetch).not.toHaveBeenCalled(); expect(element("#task-account-link", HTMLAnchorElement).getAttribute("aria-disabled")).toBe("true");
    current.setMutationPending(false); expect(element("#task-account-link", HTMLAnchorElement).getAttribute("aria-disabled")).toBeNull();
  });
  it("Back loads fresh HTML and restores the source link focus", async () => {
    const access = dashboardHtml("people", '<a id="person-account" data-dashboard-link data-task-link href="/admin?view=credentials">管理账号</a>');
    document.body.innerHTML = new DOMParser().parseFromString(access, "text/html").body.innerHTML;
    vi.stubGlobal("fetch", vi.fn().mockResolvedValueOnce(new Response(dashboardHtml("credentials"))).mockResolvedValueOnce(new Response(access))); start(); element("#person-account", HTMLAnchorElement).click();
    await vi.waitFor(() => expect(location.search).toBe("?view=credentials")); history.back();
    await vi.waitFor(() => expect(document.querySelector("main")?.dataset.dashboardView).toBe("people")); expect(document.activeElement?.id).toBe("person-account");
  });
});

it('ignores a completed old read after the document has discarded its navigation', async () => {
  const request = deferred(); vi.stubGlobal('fetch', vi.fn().mockReturnValue(request.promise));
  const current = start(); element('#task-account-link', HTMLAnchorElement).click(); current.dispose();
  document.body.innerHTML = '<main id="content" data-console-recovery>Read again</main>';
  request.resolve(new Response(dashboardHtml('credentials')));
  await new Promise(done => setTimeout(done, 0));
  expect(document.querySelector('[data-console-recovery]')).not.toBeNull();
  expect(document.querySelector('[data-dashboard-view]')).toBeNull();
});


describe("native page navigation", () => {
  it("leaves ordinary page links to the browser and fetches only explicit task links", () => {
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch); start();
    let prevented: boolean | undefined;
    document.addEventListener("click", event => { prevented = event.defaultPrevented; event.preventDefault(); }, {once: true});
    element("#account-link", HTMLAnchorElement).click();
    expect(prevented).toBe(false); expect(fetch).not.toHaveBeenCalled();
    expect(document.querySelector("main")?.dataset.dashboardView).toBe("people");
  });
  it("leaves GET search submission native but blocks page links and forms during a write", () => {
    document.querySelector("main")!.insertAdjacentHTML("beforeend", '<form method="get" action="/admin#people-list" data-dashboard-search><input name="view" value="people"><input name="q" value="person"><button type="submit">Search</button></form>');
    const fetch = vi.fn(); vi.stubGlobal("fetch", fetch); const current = start();
    const form = element("form", HTMLFormElement);
    expect(submit(form).defaultPrevented).toBe(false);
    current.setMutationPending(true);
    expect(submit(form).defaultPrevented).toBe(true);
    let prevented: boolean | undefined;
    document.addEventListener("click", event => { prevented = event.defaultPrevented; event.preventDefault(); }, {once: true});
    element("#account-link", HTMLAnchorElement).click();
    expect(prevented).toBe(true); expect(fetch).not.toHaveBeenCalled();
    current.setMutationPending(false);
    expect(submit(form).defaultPrevented).toBe(false);
  });
});
