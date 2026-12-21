import { readFileSync } from "node:fs";
import { test, expect } from "@playwright/test";
import { createPreviewFixture } from "../../scripts/console-preview/fixtures";
import { forwardPreviewRequest, type PreviewTheme } from "../../scripts/console-preview/transport";
import { workbenchDocument } from "../../scripts/console-preview/workbench";

const workbench = workbenchDocument(readFileSync("scripts/console-preview/workbench.html", "utf8"), "");

test("a standalone preview applies the chosen theme to the linked stylesheet and browser theme color", async ({ page }) => {
  const origin = "http://preview.test";
  const asset = "/admin/console-abc.css";
  const html = `<link rel="stylesheet" href="${asset}"><meta name="theme-color" content="white" media="(prefers-color-scheme: light)"><meta name="theme-color" content="black" media="(prefers-color-scheme: dark)"><body>Preview</body>`;
  const css = "body { background:white; } @media (prefers-color-scheme:dark) { body { background:black; } }";
  const fixture = await createPreviewFixture("empty");
  let theme: PreviewTheme = "system";
  try {
    await page.route(origin + "/**", async route => {
      const result = await forwardPreviewRequest({
        url: new URL(route.request().url()), method: "GET", headers: {}, body: Buffer.alloc(0),
        localOrigin: origin, cookie: "", theme, fixture,
        handleRequest: async request => {
          const url = new URL(request.url);
          if (url.pathname === "/") return new Response(html, {headers: {"Content-Type": "text/html"}});
          if (url.pathname === asset && !url.search) return new Response(css, {headers: {"Content-Type": "text/css"}});
          return new Response(null, {status: 404});
        }
      });
      await route.fulfill({status: result.status, headers: result.headers, body: result.content});
    });
    for (const host of ["light", "dark"] as const) {
      await page.emulateMedia({colorScheme: host});
      for (const selected of ["dark", "light", "system"] as const) {
        theme = selected;
        await page.goto(origin);
        const dark = (selected === "system" ? host : selected) === "dark";
        await expect(page.locator("body")).toHaveCSS("background-color", dark ? "rgb(0, 0, 0)" : "rgb(255, 255, 255)");
        const matches = await page.locator('meta[name="theme-color"]').evaluateAll(nodes =>
          (nodes as HTMLMetaElement[]).filter(node => matchMedia(node.media).matches).map(node => node.content));
        expect(matches).toEqual([dark ? "black" : "white"]);
      }
    }
  } finally {
    await page.unrouteAll({behavior: "wait"});
    await fixture.close();
  }
});

// JSDOM cannot distinguish a fragment navigation from a reload, so only the real
// browser proves that refresh replaces the document and keeps the selected object.
// Overlapping configurations, failed configurations and resize are proven in
// tests/client/preview-workbench.test.ts.
test("refresh replaces the document and keeps the selected object", async ({page}) => {
  let revision = "original";
  const unexpected: string[] = [];
  const object = "/admin?view=credentials&credential=chatgpt%3Asynthetic&q=team#credential-detail";
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== "http://preview.test") {unexpected.push(url.origin); await route.abort(); return;}
    if (url.pathname === "/__preview") return route.fulfill({contentType:"text/html",body:workbench});
    if (url.pathname === "/__preview/data") return route.fulfill({json:{snapshot:false}});
    if (url.pathname === "/__preview/revision") return route.fulfill({body:revision});
    if (url.pathname === "/__preview/config") return route.fulfill({status:200,body:""});
    if (url.pathname === "/admin") return route.fulfill({contentType:"text/html",body:`<!doctype html><html><body><a href="${object}">Open account</a><p>${revision}</p></body></html>`});
    unexpected.push(url.pathname); await route.abort();
  });
  try {
    await page.goto("http://preview.test/__preview?role=admin&scene=populated&page=credit-policy&width=768&theme=light");
    const frame = page.frameLocator("#preview");
    await expect(page.getByRole("status")).toContainText("已加载");
    await frame.getByRole("link",{name:"Open account"}).click();
    await expect(page.getByRole("link",{name:"独立打开"})).toHaveAttribute("href",`http://preview.test${object}`);
    revision = "refreshed";
    await page.getByRole("button",{name:"刷新页面"}).click();
    await expect(frame.getByText("refreshed",{exact:true})).toBeVisible();
    await expect(page.getByRole("status")).toContainText("已加载");
    await expect(page.getByRole("link",{name:"独立打开"})).toHaveAttribute("href",`http://preview.test${object}`);
    expect(unexpected).toEqual([]);
  } finally {
    await page.unrouteAll({behavior:"wait"});
  }
});
