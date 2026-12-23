/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { initializeCredentialWorkspace } from "../../src/console/client/credential-workspace";

// The connection page's test button: it sends the test service exactly the binding the service
// offers for this connection, and reads the page again afterwards. The service's read is a
// synthetic fixture; the POST body is the contract under test.

const page = `<div data-credential-detail="grok:team">
  <button type="button" hidden id="connection-test" data-connection-test data-connection="team">测试连接</button>
  <p data-connection-test-status hidden></p>
  <a data-credential-read-current hidden href="/admin?view=credentials&amp;credential=grok%3Ateam">查看当前连接</a>
</div>`;
const read = {
  items: [
    { id: "grok.responses", upstream: "grok_cli", egress: "proxy", grant: "surface:grok", connectionTest: false },
    { id: "grok.models", upstream: "grok_cli", egress: "proxy", grant: "surface:grok", connectionTest: true },
    { id: "xai.models", upstream: "xai", egress: "direct", grant: "surface:xai", connectionTest: true }
  ],
  choices: [
    { connection: "other", grant: "surface:grok", generation: "g-other" },
    { connection: "team", grant: "surface:grok", generation: "g-team" }
  ]
};

const button = () => document.querySelector<HTMLButtonElement>("button[data-connection-test]")!;
const status = () => document.querySelector<HTMLElement>("[data-connection-test-status]")!;
const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); await new Promise(resolve => setTimeout(resolve, 0)); };

let fetchMock: ReturnType<typeof vi.fn>;
let reads: number;
beforeEach(() => {
  document.body.innerHTML = page;
  reads = 0;
  document.querySelector("a[data-credential-read-current]")!.addEventListener("click", event => { event.preventDefault(); reads++; });
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); document.body.innerHTML = ""; });

it("stays hidden without script and, once enhanced, runs the offered binding's model read and rereads the page", async () => {
  expect(button().hidden).toBe(true);
  initializeCredentialWorkspace(document);
  expect(button().hidden).toBe(false);
  fetchMock.mockResolvedValueOnce(Response.json(read)).mockResolvedValueOnce(Response.json({ ok: true }));
  button().click(); await settle();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(fetchMock.mock.calls[0]![0]).toBe("/me/verification");
  expect(fetchMock.mock.calls[0]![1].method).toBeUndefined();
  const [url, init] = fetchMock.mock.calls[1]!;
  expect([url, init.method]).toEqual(["/me/verification", "POST"]);
  expect(JSON.parse(init.body)).toEqual({ action: "L2", upstream: "grok_cli", egress: "proxy", operation: "grok.models", connection: "team", generation: "g-team", confirm: true });
  expect(reads).toBe(1);
  // The fresh page is opened at the test's button, so the keyboard stays where the test was started.
  expect(document.querySelector<HTMLAnchorElement>("a[data-credential-read-current]")!.hash).toBe("#connection-test");
  expect(button().disabled).toBe(false);
});

it("sends nothing when the service no longer offers a binding for this connection, and says so", async () => {
  initializeCredentialWorkspace(document);
  fetchMock.mockResolvedValueOnce(Response.json({ ...read, choices: read.choices.filter(choice => choice.connection !== "team") }));
  button().click(); await settle();
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(status().hidden).toBe(false);
  expect(status().textContent).toMatch(/\S/);
  expect(reads).toBe(0);
});

it("keeps the old result when the test is refused, without rereading", async () => {
  initializeCredentialWorkspace(document);
  fetchMock.mockResolvedValueOnce(Response.json(read)).mockResolvedValueOnce(new Response(null, { status: 429 }));
  button().click(); await settle();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(status().textContent).toMatch(/\S/);
  expect(reads).toBe(0);
  expect(button().disabled).toBe(false);
});
