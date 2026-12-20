import { JSDOM } from "jsdom";
import { describe, expect, it, vi } from "vitest";
import { consoleClientPath, consoleVersionedClientResponse, consoleStylesheetPath, consoleStylesheetResponse, dashboardAppResponse, dashboardAppWorkerSource } from "../../src/console/app";
import { consoleStyles } from "../../src/console/generated/console-styles";

function workerFixture(fetcher: (request: unknown) => Promise<Response>) {
  const listeners = new Map<string, (event: unknown) => void>();
  const scope = {
    location: { origin: "https://admin.example.test" },
    clients: { claim: vi.fn(async () => undefined) },
    addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener)
  };
  new Function("self", "fetch", "URL", "Response", dashboardAppWorkerSource())(scope, fetcher, URL, Response);
  return (overrides: Partial<{ method: string; mode: string; url: string }> = {}) => {
    let result: Promise<Response> | undefined;
    const request = {
      method: "GET", mode: "navigate", url: "https://admin.example.test/?view=people",
      ...overrides
    };
    listeners.get("fetch")!({ request, respondWith: (response: Promise<Response>) => { result = response; } });
    return { request, result };
  };
}

describe("dashboard application resources", () => {
  it("serves public code only at its immutable content digest", async () => {
    const {createHash} = await import("node:crypto");
    const {consoleClientSource} = await import("../../src/console/generated/console-client");
    expect(consoleClientPath()).toBe(`/admin/console-${createHash("sha256").update(consoleClientSource).digest("hex")}.js`);
    const response = consoleVersionedClientResponse(consoleClientPath())!;
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(response.headers.get("Content-Type")).toBe("text/javascript; charset=utf-8");
    expect(await response.text()).toBe(consoleClientSource);
    expect(consoleVersionedClientResponse("/admin/console-unknown.js")).toBeNull();
  });
  it("serves only its content-addressed CSS with browser caching and no private data", async () => {
    const path = consoleStylesheetPath();
    expect(path).toMatch(/^\/admin\/console-[a-f0-9]{64}\.css$/);
    const response = consoleStylesheetResponse(path)!;
    expect(response.headers.get("Content-Type")).toBe("text/css; charset=utf-8");
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");
    expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(await response.text()).toBe(consoleStyles);
    expect(consoleStylesheetResponse("/admin/console-other.css")).toBeNull();
    expect(consoleStylesheetResponse("/admin/app-worker.js")).toBeNull();
  });

  it("provides a stable standalone entry and real maskable PNG icons", async () => {
    const response = dashboardAppResponse("/admin/app.webmanifest")!;
    expect(response.headers.get("Content-Type")).toBe("application/manifest+json");
    const manifest = await response.json() as { icons: { src: string; sizes: string }[] };
    expect(manifest).toMatchObject({ id: "/", start_url: "/", scope: "/", display: "standalone" });
    for (const icon of manifest.icons) {
      const resource = dashboardAppResponse(icon.src)!;
      expect(resource.headers.get("Content-Type")).toBe("image/png");
      const bytes = new Uint8Array(await resource.arrayBuffer());
      expect([...bytes.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
      const dimensions = new DataView(bytes.buffer);
      expect(`${dimensions.getUint32(16)}x${dimensions.getUint32(20)}`).toBe(icon.sizes);
    }
    expect(dashboardAppResponse("/admin/unknown")).toBeNull();
    const worker = dashboardAppResponse("/admin/app-worker.js")!;
    expect(worker.headers.get("Service-Worker-Allowed")).toBe("/");
    expect(worker.headers.get("Cache-Control")).toBe("no-store");
  });

  it.each([200, 302, 401, 403, 500])("preserves the actual network response (%s)", async (status) => {
    const network = new Response("network response", { status });
    const fetcher = vi.fn(async () => network);
    const dispatch = workerFixture(fetcher);
    const { request, result } = dispatch();
    expect(await result).toBe(network);
    expect(fetcher).toHaveBeenCalledWith(request);
  });

  it("uses a generic recovery page only on navigation transport failure", async () => {
    const dispatch = workerFixture(async () => { throw new TypeError("network failure"); });
    const { result } = dispatch({ url: "https://admin.example.test/admin/?view=people&private-value=fixture-private" });
    const response = (await result)!;
    expect(response.status).toBe(503);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const html = await response.text();
    const page = new JSDOM(html).window.document;
    expect(page.querySelector("main")?.getAttribute("data-offline-page")).toBe("transport");
    // The offline page only offers navigation: a same-page retry and home, never a queued form.
    expect([...page.querySelectorAll("main a")].map(link => link.getAttribute("href"))).toEqual(["", "/"]);
    expect(page.querySelector("form")).toBeNull();
    expect(html).not.toContain("fixture-private");
  });

  it.each([
    { method: "POST" },
    { method: "POST", url: "https://admin.example.test/admin/ui/users" },
    { url: "https://admin.example.test/admin/usage" },
    { url: "https://admin.example.test/cdn-cgi/access/login" },
    { url: "https://admin.example.test/admin/app-icon-192.png", mode: "no-cors" },
    { mode: "cors" },
    { url: "https://api.trustedtunnel.app/admin" }
  ])("leaves non-dashboard navigation and mutations to the browser: %j", (request) => {
    const fetcher = vi.fn(async () => new Response());
    expect(workerFixture(fetcher)(request).result).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
