import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, expect, it, vi } from "vitest";
import { workbenchDocument } from "../../scripts/console-preview/workbench";

const html = workbenchDocument(readFileSync(new URL("../../scripts/console-preview/workbench.html", import.meta.url), "utf8"), "");
let dom: JSDOM | undefined;
afterEach(() => {dom?.window.close(); dom = undefined;});

async function workbench() {
  dom = new JSDOM(html, {url:"http://localhost/__preview?role=admin&scene=populated&page=credit-policy&width=768&theme=light", runScripts:"outside-only"});
  const window = dom.window;
  const requests: {input: Record<string, unknown>; finish: (ok?: boolean) => void}[] = [];
  window.setInterval = (() => 1) as typeof window.setInterval;
  window.fetch = vi.fn((url: string, options?: RequestInit) => {
    if (url === "/__preview/data") return Promise.resolve({json: async () => ({snapshot:false})});
    return new Promise(resolve => requests.push({input:JSON.parse(String(options?.body)), finish:(ok = true) => resolve({ok})}));
  }) as unknown as typeof window.fetch;
  window.eval(window.document.querySelector("script")!.textContent!);
  await vi.waitFor(() => expect(requests).toHaveLength(1));
  requests[0]!.finish();
  const frame = window.document.querySelector<HTMLIFrameElement>("#preview")!;
  await vi.waitFor(() => expect(frame.src).toContain("view=credit-policy"));
  frame.dispatchEvent(new window.Event("load"));
  const select = (id: string, value: string) => {
    const radio = window.document.querySelector<HTMLInputElement>(`input[name="${id}"][value="${value}"]`);
    if (radio) {radio.click(); return;}
    const element = window.document.querySelector<HTMLInputElement | HTMLSelectElement>(`#${id}`)!;
    element.value = value; element.dispatchEvent(new window.Event("change"));
  };
  return {window, requests, frame, select};
}

it("keeps the latest page while a previous configuration or frame is still loading", async () => {
  const {window, requests, frame, select} = await workbench();
  select("page", "routes");
  select("theme", "dark");
  frame.dispatchEvent(new window.Event("load"));
  expect(window.document.querySelector<HTMLSelectElement>("#page")!.value).toBe("routes");
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[1]!.input.theme).toBe("light");
  requests[1]!.finish();
  await vi.waitFor(() => expect(requests).toHaveLength(3));
  expect(requests[2]!.input.theme).toBe("dark");
  // The superseded result cannot navigate the iframe or change the selected page.
  expect(frame.src).toContain("view=credit-policy");
  requests[2]!.finish();
  await vi.waitFor(() => expect(frame.src).toContain("view=routes"));
  frame.dispatchEvent(new window.Event("load"));
  expect(window.document.querySelector<HTMLSelectElement>("#page")!.value).toBe("routes");
  expect(window.location.search).toContain("page=routes");
  expect(window.location.search).toContain("theme=dark");
});

it("retains a failed configuration choice and lets the next load recover", async () => {
  const {window, requests, frame, select} = await workbench();
  select("page", "control-audit");
  await vi.waitFor(() => expect(requests).toHaveLength(2));
  requests[1]!.finish(false);
  await vi.waitFor(() => expect(window.document.getElementById("status")!.textContent).toContain("加载失败"));
  expect(frame.src).toContain("view=credit-policy");
  expect(window.document.querySelector<HTMLSelectElement>("#page")!.value).toBe("control-audit");
  (window.document.getElementById("reload") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(requests).toHaveLength(3));
  requests[2]!.finish();
  await vi.waitFor(() => expect(frame.src).toContain("view=control-audit"));
});

// Geometry choices must keep the same document and its unfinished task. A full
// navigation with the same URL is still wrong; a different toolbar layout is valid.
it("resizes the current preview without reloading its unfinished form", async () => {
  const {window, requests, frame, select} = await workbench();
  const document = frame.contentDocument!;
  document.open(); document.write("<!doctype html><html><body></body></html>"); document.close();
  const draft = document.createElement("input");
  draft.value = "unfinished label";
  document.body.append(draft);
  (window.document.querySelector('[data-width="390"]') as HTMLButtonElement).click();
  expect(frame.style.width).toBe("390px");
  select("width", "1024");
  expect(frame.style.width).toBe("1024px");
  (window.document.querySelector('[data-width="fluid"]') as HTMLButtonElement).click();
  expect(frame.style.width).toBe("100%");
  expect(frame.contentDocument).toBe(document);
  expect(draft.isConnected).toBe(true);
  expect(draft.value).toBe("unfinished label");
  expect(requests).toHaveLength(1);
  expect(window.location.search).toContain("width=fluid");
});
