import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";
import { handleRequest } from "../../src/router";
import { DASHBOARD_APP_PATHS, consoleStylesheetPath, consoleClientPath } from "../../src/console/app";
import { memberHref } from "../../src/console/member-href";
import { consoleCookie, makeFixture } from "../router/fixture";
import { seedUser } from "../support/rows";

const ORIGIN = "https://admin.example.test";
describe("shared authenticated console installation", () => {
  it("serves every split console resource with its exact bytes and cache policy", async () => {
    const {consoleChunks} = await import("../../src/console/generated/console-client");
    const {consolePageStyles} = await import("../../src/console/generated/console-styles");
    const f = makeFixture();
    const read = (path: string) => handleRequest(new Request(ORIGIN + path), f.env, f.ctx, f.deps);
    for (const [path, source] of Object.entries({...consoleChunks, ...consolePageStyles})) {
      const asset = await read(path);
      expect(asset.status).toBe(200);
      expect(asset.headers.get("Content-Type")).toContain(path.endsWith(".css") ? "text/css" : "javascript");
      expect(asset.headers.get("Cache-Control")).toContain("immutable");
      expect(await asset.text()).toBe(source);
      expect((await read(path + "?other=1")).status).toBe(404);
    }
  });

  it.each(["user", "admin"] as const)("serves only exact shared resources to an active %s", async role => {
    const f = makeFixture();
    seedUser(f.db, { id: "viewer", email: "viewer@example.com", role, login_capable: true });
    const token = await consoleCookie(f, "viewer@example.com");
    const call = (path: string, cookie = true, origin = ORIGIN) => handleRequest(new Request(`${origin}${path}`, { headers: cookie ? { Cookie: `__Host-agency-console=${token}` } : {} }), f.env, f.ctx, f.deps);
    for (const path of DASHBOARD_APP_PATHS) {
      const response = await call(path);
      expect(response.status).toBe(200);
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      expect(response.headers.get("Content-Type")).toContain(path.endsWith("webmanifest") ? "manifest+json" : path.endsWith("js") ? "javascript" : "image/png");
      expect((await call(path, false)).status).toBe(403);
      expect((await call(path, true, "https://untrusted.invalid")).status).toBe(404);
    }
    // Styles are public and content-addressed so login is styled without a
    // session, while the rest of the PWA and console still need authority.
    const script = consoleClientPath();
    const js = await call(script, false);
    expect(js.status).toBe(200);
    expect(js.headers.get("Content-Type")).toContain("javascript");
    expect(js.headers.get("Cache-Control")).toContain("immutable");
    expect((await call(script, false, "https://untrusted.invalid")).status).toBe(404);
    expect((await call(`${script}?other=1`, false)).status).toBe(404);
    expect((await call("/admin/console-unknown.js", false)).status).toBe(404);
    expect((await handleRequest(new Request(`${ORIGIN}${script}`, {method:"POST"}), f.env, f.ctx, f.deps)).status).not.toBe(200);
    const stylesheet = consoleStylesheetPath();
    const css = await call(stylesheet, false);
    expect(css.status).toBe(200);
    expect(css.headers.get("Content-Type")).toContain("text/css");
    expect(css.headers.get("Cache-Control")).toContain("immutable");
    expect((await call(stylesheet, true, "https://untrusted.invalid")).status).toBe(404);
    expect((await call("/admin/console-unknown.css", false)).status).toBe(404);
    const doc = new JSDOM(await (await call("/")).text()).window.document;
    expect(doc.querySelector('link[rel="stylesheet"]')?.getAttribute("href")).toBe(stylesheet);
    expect(doc.querySelector("head style")).toBeNull();
    const loader = doc.querySelector('body script[data-console-bootstrap]');
    expect(loader).not.toBeNull();
    expect(doc.querySelectorAll('[data-console-bootstrap]')).toHaveLength(1);
    expect(loader?.getAttribute("src")).toBeNull();
    expect(loader?.getAttribute("type")).toBeNull();
    if (role === "admin") expect(loader?.getAttribute("nonce")).toBeTruthy();
    expect(doc.querySelector('head script[data-console-bootstrap]')).toBeNull();
    expect(doc.querySelector('link[rel="manifest"]')?.getAttribute("crossorigin")).toBe("use-credentials");
    expect(doc.querySelector('link[rel="apple-touch-icon"]')?.getAttribute("href")).toBe("/admin/app-icon-192.png");
    expect(doc.querySelector(role === "admin" ? '[data-dashboard-view="overview"]' : '[data-member-view="home"]')).not.toBeNull();
    await f.env.DB.prepare("UPDATE users SET status = 'disabled' WHERE id = 'viewer'").run();
    for (const path of DASHBOARD_APP_PATHS) expect((await call(path)).status).toBe(403);
  });

  it("keeps an administrator's personal HTML separate and current-role home authoritative", async () => {
    const f = makeFixture();
    seedUser(f.db, { id: "viewer", email: "viewer@example.com", role: "admin", login_capable: true });
    seedUser(f.db, { id: "other", email: "other-private@example.com", role: "user", login_capable: true });
    const token = await consoleCookie(f, "viewer@example.com");
    const call = (path: string) => handleRequest(new Request(`${ORIGIN}${path}`, { headers: { Cookie: `__Host-agency-console=${token}` } }), f.env, f.ctx, f.deps);
    const own = await call(memberHref("keys"));
    expect(own.status).toBe(200);
    const ownDoc = new JSDOM(await own.text()).window.document;
    expect(ownDoc.querySelector('[data-member-view="keys"]')).not.toBeNull();
    expect(ownDoc.body.textContent).not.toContain("other-private@example.com");
    expect([...ownDoc.querySelectorAll('[data-member-nav] a[href*="view="]')].every(a => new URL(a.getAttribute("href")!, ORIGIN).searchParams.get("area") === "me")).toBe(true);
    expect((await call("/admin?area=unknown&view=keys")).status).toBe(404);
    expect((await call("/admin?area=me&area=me&view=keys")).status).toBe(404);
    await f.env.DB.prepare("UPDATE users SET role = 'user' WHERE id = 'viewer'").run();
    expect(new JSDOM(await (await call("/")).text()).window.document.querySelector('[data-member-view="home"]')).not.toBeNull();
    expect((await call("/admin?view=access&person=other")).status).toBe(404);
    expect((await call("/admin/codex-auths")).status).toBe(403);
  });

  it("encodes an exact personal key target without accepting caller URL structure", () => {
    const url = new URL(memberHref("setup", "key /?other=1#x"), ORIGIN);
    expect(url.pathname).toBe("/admin");
    expect([...url.searchParams]).toEqual([["area", "me"], ["view", "setup"], ["key", "key /?other=1#x"]]);
  });
});
