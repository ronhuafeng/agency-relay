import { JSDOM } from "jsdom";
import { expect, it, onTestFinished, vi } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { handleRequest } from "../../src/router";
import { seedCredential, seedUser } from "../support/rows";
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

it.each([
  ["a console page with a filter", "/admin?view=people&person=member"],
  ["the console root", "/"]
])("sends a signed-out reader of %s to sign in and back", async (_case, path) => {
  const open = await fixture();
  const response = await open(path, {destination: "document", signedIn: false});
  expect(response.status).toBe(302);
  const login = new URL(response.headers.get("Location")!);
  expect(login.origin + login.pathname).toBe(`https://${HOST}/login`);
  expect(login.searchParams.get("return") ?? "/").toBe(path);
});

const PEOPLE = "/admin?view=people&person=member&section=keys&task=give-access";

async function forms() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const env = {DB: db.binding, CONSOLE_HOST: HOST, CONSOLE_EMAIL_DOMAIN: "example.test", API_KEY_HASH_PEPPER: "synthetic-pepper", ADMIN_SECRET: "synthetic-operator"} as unknown as Env;
  seedUser(db, {id: "admin", email: "admin@example.test", role: "admin", at: now.toISOString()});
  seedUser(db, {id: "member", email: "member@example.test", role: "user", at: now.toISOString()});
  seedCredential(db, {id: "team"});
  const session = await createConsoleSession(env, {id: "admin", email: "admin@example.test", sessionEpoch: 0}, now);
  /** The body arrives in pieces, as from a browser. `fetchDest` null sends no Fetch Metadata, as an API client would. */
  const submit = (path: string, {fetchDest = "document", referer = `https://${HOST}${PEOPLE}`, origin = `https://${HOST}`, host = HOST, body = {}}: {fetchDest?: string | null; referer?: string; origin?: string; host?: string; body?: Record<string, string>} = {}) =>
    handleRequest(new Request(`https://${host}${path}`, {method: "POST", duplex: "half", body: new Blob([String(new URLSearchParams({confirm: "1", ...body}))]).stream(), headers: {
      Accept: "text/html", Origin: origin, Referer: referer, Cookie: `__Host-agency-console=${session}`, "Content-Type": "application/x-www-form-urlencoded",
      ...(fetchDest ? {"Sec-Fetch-Dest": fetchDest} : {})}} as RequestInit), env, {waitUntil: () => {}},
    {now: () => now, fetch: async () => { throw new Error("A refused form reads no provider"); }});
  const outcome = async (response: Response) => {
    expect(response.headers.get("Content-Type")).toContain("text/html");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    const text = await response.text();
    const page = new JSDOM(text).window.document.querySelector("[data-console-terminal-result]");
    // One next step, and it is the address the page declares.
    expect([...page!.querySelectorAll("a")].map(link => link.getAttribute("href"))).toEqual([page!.getAttribute("data-console-next")]);
    return {text, result: page!.getAttribute("data-console-terminal-result"), next: page!.getAttribute("data-console-next"),
      code: page!.querySelector("[data-error-code]")?.getAttribute("data-error-code") ?? null};
  };
  return {db, submit, outcome};
}

it.each([
  ["an expired session", "/admin/ui/credentials/team/refresh", "UPDATE users SET console_session_epoch = 1 WHERE id = 'admin'", {result: "rejected", code: "admin_auth_required", next: `/login?return=${encodeURIComponent(PEOPLE)}`}],
  ["an expired session on a key", "/me/keys", "UPDATE users SET console_session_epoch = 1 WHERE id = 'admin'", {result: "rejected", code: "admin_auth_required", next: `/login?return=${encodeURIComponent(PEOPLE)}`}],
  ["a lost administrator role", "/admin/ui/credit-defaults", "UPDATE users SET role = 'user' WHERE id = 'admin'", {result: "rejected", code: "admin_required", next: "/"}]
])("refuses a native form from %s with the way on", async (_case, path, change, expected) => {
  const {db, submit, outcome} = await forms();
  db.sqlite.exec(change);
  const response = await submit(path, {body: {name: "Work", surfaces: "codex"}});
  expect(response.status).toBe(403);
  const {text: _text, ...page} = await outcome(response);
  expect(page).toEqual(expected);
  expect(response.headers.get("Set-Cookie")?.includes("Max-Age=0") ?? false).toBe(expected.code === "admin_auth_required");
  expect(db.sqlite.prepare("SELECT COUNT(*) AS count FROM control_changes").get()).toEqual({count: 0});
});

it("answers a native form's known rejection with its reason and the page it came from", async () => {
  const {submit, outcome} = await forms();
  const response = await submit("/admin/ui/keys", {body: {user_id: "member", name: "Work"}});
  expect(response.status).toBe(400);
  expect(await outcome(response)).toMatchObject({result: "rejected", code: "missing_surface_grants", next: PEOPLE});
});

it.each([
  ["the page the form names, from a page that is itself a form's answer", `https://${HOST}/admin/ui/keys`, PEOPLE, PEOPLE],
  ["the page the form names, not the one it was sent from", undefined, "/admin?view=credentials", "/admin?view=credentials"],
  ["the page it was sent from when it names another site", undefined, "https://attacker.example.test/admin?view=people", PEOPLE],
  ["the page it was sent from when it names a page that is not a console page", undefined, "/admin/ui/keys", PEOPLE],
  ["the home page from another site", "https://attacker.example.test/admin?view=people", undefined, "/"],
  ["the home page from a page that is not a console page", `https://${HOST}/admin/ui/keys`, undefined, "/"]
])("returns a refused native form to %s", async (_case, referer, named, next) => {
  const {db, submit, outcome} = await forms();
  const body = {user_id: "member", name: "Work", ...(named ? {return: named} : {})};
  // Refused after its body was read, and before.
  expect(await outcome(await submit("/admin/ui/keys", {referer, body}))).toMatchObject({code: "missing_surface_grants", next});
  db.sqlite.exec("UPDATE users SET console_session_epoch = 1 WHERE id = 'admin'");
  expect(await outcome(await submit("/admin/ui/keys", {referer, body}))).toMatchObject({code: "admin_auth_required", next: next === "/" ? "/login" : `/login?${new URLSearchParams({return: next})}`});
});

it("reads no more of a refused form than the largest console form", async () => {
  const {db, submit, outcome} = await forms();
  const body = {user_id: "member", name: "x".repeat(256 * 1024), return: "/admin?view=credentials"};
  expect(await outcome(await submit("/admin/ui/keys", {body}))).toMatchObject({code: "missing_surface_grants", next: PEOPLE});
  // Refused before the form itself was read, so only the copy was read, up to its limit.
  db.sqlite.exec("UPDATE users SET console_session_epoch = 1 WHERE id = 'admin'");
  expect(await outcome(await submit("/admin/ui/keys", {body}))).toMatchObject({code: "admin_auth_required", next: `/login?${new URLSearchParams({return: PEOPLE})}`});
});

it("sends the manager of a service account they just lost home, not to its closed page", async () => {
  const {submit, outcome} = await forms();
  const response = await submit("/me/service-accounts/member/keys/revoke-all", {body: {return: "/me/service-accounts/member?view=keys"}});
  expect(response.status).toBe(404);
  expect(await outcome(response)).toMatchObject({result: "rejected", code: "service_not_found", next: "/"});
});

it("says an unexpected failure is unconfirmed and names only its reference", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  onTestFinished(() => log.mockRestore());
  const {db, submit, outcome} = await forms();
  const failure = db.failReads(/^\s*UPDATE users/i);
  const response = await submit("/admin/ui/users/member/status", {body: {status: "disabled"}});
  expect(failure.fired).toBeGreaterThan(0);
  expect(response.status).toBe(500);
  const page = await outcome(response);
  // The account, not the form's own task, is where its current state is read.
  expect(page).toMatchObject({result: "unknown", next: "/admin?view=people&person=member&section=keys"});
  const reference = JSON.parse(String(log.mock.calls[0]![0])).error_id as string;
  expect(reference).toMatch(/^[0-9a-f-]{36}$/);
  expect(page.text).toContain(reference);
  expect(page.text).not.toContain(failure.message);
});

it("still refuses a form from another origin before anything is read from it, and keeps the session", async () => {
  const {db, submit, outcome} = await forms();
  const response = await submit("/admin/ui/users/member/status", {origin: "https://attacker.example.test", body: {status: "disabled", return: "/admin?view=credentials"}});
  expect(response.status).toBe(403);
  expect(response.headers.has("Set-Cookie")).toBe(false);
  expect(await outcome(response)).toMatchObject({result: "rejected", code: "browser_write_rejected", next: PEOPLE});
  expect(db.sqlite.prepare("SELECT status FROM users WHERE id = 'member'").get()).toEqual({status: "active"});
});

it.each([["a script", "empty"], ["an API client", null]])("keeps the JSON errors of %s for every console write", async (_case, fetchDest) => {
  const {db, submit} = await forms();
  const json = async (path: string, body: Record<string, string> = {}) => {
    const response = await submit(path, {fetchDest, body});
    return {status: response.status, code: (await response.json() as {error: {code: string}}).error.code};
  };
  expect(await json("/admin/ui/keys", {user_id: "member", name: "Work"})).toEqual({status: 400, code: "missing_surface_grants"});
  db.sqlite.exec("UPDATE users SET role = 'user' WHERE id = 'admin'");
  expect(await json("/admin/ui/users/member/status", {status: "disabled"})).toEqual({status: 403, code: "admin_required"});
  db.sqlite.exec("UPDATE users SET console_session_epoch = 1 WHERE id = 'admin'");
  for (const path of ["/admin/ui/users/member/status", "/me/keys", "/me/credentials/connect"]) expect(await json(path)).toEqual({status: 403, code: "admin_auth_required"});
});

it.each([
  ["/v1/responses", 401], ["/v1/no-such-path", 401], ["/admin/credentials", 403]
])("keeps the API host's exact error for %s whatever Fetch Metadata says", async (path, status) => {
  const {submit} = await forms();
  const answers = await Promise.all(["document", null].map(fetchDest => submit(path, {fetchDest, host: "api.trustedtunnel.app"})));
  const [page, client] = await Promise.all(answers.map(async response => {
    const {error} = await response.json() as {error: Record<string, unknown>};
    return {status: response.status, type: response.headers.get("Content-Type"), error: {...error, request_id: typeof error.request_id}};
  }));
  expect(page).toMatchObject({status, type: "application/json; charset=utf-8", error: {code: expect.any(String)}});
  expect(page).toEqual(client);
});

it("keeps the JSON error for a script's read and for a host that is not the console", async () => {
  const open = await fixture();
  for (const request of [{destination: "empty"}, {destination: "document", host: "unknown.example.test"}] as const) {
    const response = await open("/admin/nope", request);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({error: {code: "not_found"}});
  }
});
