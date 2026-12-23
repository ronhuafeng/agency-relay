import { JSDOM } from "jsdom";
import { expect, it, onTestFinished } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { handleRequest } from "../../src/router";
import { seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

const now = new Date("2026-10-06T12:00:00.000Z");
const HOST = "admin.example.test";

async function fixture() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const env = {DB: db.binding, CONSOLE_HOST: HOST, CONSOLE_EMAIL_DOMAIN: "example.test", API_KEY_HASH_PEPPER: "synthetic-pepper", ADMIN_SECRET: "synthetic-operator"} as unknown as Env;
  seedUser(db, {id: "member", email: "member@example.test", role: "user", at: now.toISOString()});
  const session = await createConsoleSession(env, {id: "member", email: "member@example.test", sessionEpoch: 0}, now);
  return (path: string, {destination, signedIn = true, host = HOST}: {destination: "document" | "empty"; signedIn?: boolean; host?: string}) =>
    handleRequest(new Request(`https://${host}${path}`, {headers: {Accept: "text/html", "Sec-Fetch-Dest": destination,
      ...(signedIn ? {Cookie: `__Host-agency-console=${session}`} : {})}}), env, {waitUntil: () => {}},
    {now: () => now, fetch: async () => { throw new Error("A missing page reads no provider"); }});
}

it.each([
  ["an unknown address", "/admin/nope", true, 404],
  ["an unknown address before sign-in", "/admin/nope", false, 404],
  ["a service the member does not manage", "/me/service-accounts/absent", true, 404],
  ["an unknown view before sign-in", "/admin?view=nope", false, 400]
])("opens one page with the way back for %s", async (_case, path, signedIn, status) => {
  const open = await fixture();
  const response = await open(path, {destination: "document", signedIn});
  expect(response.status).toBe(status);
  expect(response.headers.get("Content-Type")).toContain("text/html");
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  const page = new JSDOM(await response.text()).window.document.querySelector('[data-error-code="not_found"]');
  expect(page?.querySelector("a")?.getAttribute("href")).toBe("/");
  // The page never repeats the address: it may name an object this reader cannot see.
  expect(page?.textContent).not.toMatch(/absent|nope/);
});

it("keeps the JSON error for a script's read and for a host that is not the console", async () => {
  const open = await fixture();
  for (const request of [{destination: "empty"}, {destination: "document", host: "unknown.example.test"}] as const) {
    const response = await open("/admin/nope", request);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({error: {code: "not_found"}});
  }
});
