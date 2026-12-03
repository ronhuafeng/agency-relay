import { JSDOM } from "jsdom";
import { expect, it, onTestFinished, vi } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { commitServiceAccount } from "../../src/auth/service-accounts";
import { commitServiceOwner } from "../../src/auth/service-delegation";
import { handleRequest } from "../../src/router";
import { createTestD1 } from "../support/sqlite-d1";

const now = new Date("2026-10-06T12:00:00.000Z");
const origin = "https://admin.example.test";
async function fixture() {
  let duringRead: (() => void) | undefined;
  const db = createTestD1({onPrepare: sql => {
    if (duringRead && sql.includes("organization_surface_credit_defaults")) { const action = duringRead; duringRead = undefined; action(); }
  }});
  onTestFinished(() => db.close());
  const provider = vi.fn(async () => { throw new Error("Quiet reads cannot probe providers"); });
  const env = {DB: db.binding, ADMIN_DASHBOARD_HOST: "admin.example.test", CONSOLE_EMAIL_DOMAIN: "example.test", API_KEY_HASH_PEPPER: "synthetic-revision", ADMIN_SECRET: "synthetic-operator"} as unknown as Env;
  for (const [id, role] of [["admin-a", "admin"], ["member-a", "user"], ["member-b", "user"]]) {
    db.sqlite.prepare(`INSERT INTO users (id,email,canonical_email,role,status,account_kind,login_capable,created_at,updated_at)
      VALUES (?,?,?,?,'active','human',1,?,?)`).run(id!, `${id}@example.test`, `${id}@example.test`, role!, now.toISOString(), now.toISOString());
  }
  const sessions = new Map<string, string>();
  for (const id of ["admin-a", "member-a", "member-b"]) sessions.set(id, await createConsoleSession(env, {id, email: `${id}@example.test`, sessionEpoch: 0}, now));
  const read = (path: string, actor = "admin-a", revision?: string, at = now) => {
    const headers = new Headers({Accept: "text/html", Cookie: `__Host-mini-console=${sessions.get(actor)}`});
    if (revision) headers.set("X-Console-Revision", revision);
    return handleRequest(new Request(origin + path, {headers}), env, {waitUntil: () => {}}, {now: () => at, fetch: provider});
  };
  return {db, env, read, provider, duringRead: (action: () => void) => {duringRead = action;}};
}
async function model(response: Response) {
  expect(response.status).toBe(200);
  const doc = new JSDOM(await response.text()).window.document;
  const main = doc.querySelector("main")!;
  const revision = main.getAttribute("data-console-revision")!;
  expect(revision).toMatch(/^[a-f0-9]{64}$/);
  return {revision, path: main.getAttribute("data-console-read-url")!, doc};
}
it.each([["/admin?view=quotas", "admin-a"], ["/admin?area=me&view=quota", "member-a"]])("acknowledges unchanged authorized %s without a document payload", async (path, actor) => {
  const f = await fixture(); const initial = await model(await f.read(path!, actor));
  const response = await f.read(initial.path, actor, initial.revision);
  expect(response.status).toBe(204); expect(await response.text()).toBe("");
  expect(response.headers.get("Cache-Control")).toBe("private, no-store");
  expect(response.headers.get("X-Console-Actor-Id")).toBe(actor); expect(response.headers.get("X-Console-Revision")).toBe(initial.revision);
  expect(f.provider).not.toHaveBeenCalled();
});
it("returns changed server data as HTML, and binds the acknowledgement to actor and exact view", async () => {
  const f = await fixture(); const initial = await model(await f.read("/admin?area=me&view=quota", "member-a"));
  const other = await model(await f.read(initial.path, "member-b", initial.revision));
  expect(other.revision).not.toBe(initial.revision);
  const otherView = await model(await f.read("/admin?area=me&view=setup", "member-a", initial.revision));
  expect(otherView.revision).not.toBe(initial.revision);
  f.db.sqlite.prepare("UPDATE organization_surface_credit_defaults SET monthly_allowance=123 WHERE surface_grant='surface:codex:production'").run();
  const changed = await model(await f.read(initial.path, "member-a", initial.revision));
  expect(changed.revision).not.toBe(initial.revision); expect(changed.doc.body.textContent).toContain("123");
});
it.each([
  ["admin-a", "current"], ["admin-a", "stale"], ["admin-a", "none"],
  ["member-a", "current"], ["member-a", "stale"], ["member-a", "none"]
])("checks %s authority after reads with a %s revision before returning any private projection", async (actor, revision) => {
  const f = await fixture(); const initial = await model(await f.read(actor === "admin-a" ? "/admin?view=quotas" : "/admin?area=me&view=quota", actor));
  let betweenReads = false;
  f.duringRead(() => { betweenReads = true; f.db.sqlite.prepare("UPDATE users SET status='disabled' WHERE id=?").run(actor); });
  const response = await f.read(initial.path, actor, revision === "current" ? initial.revision : revision === "stale" ? "stale" : undefined);
  expect(betweenReads).toBe(true);
  expect(response.status).toBe(403); expect(await response.json()).toMatchObject({error: {code: "console_identity_changed"}});
  expect(response.headers.get("X-Console-Revision")).toBeNull();
});
it("rechecks service delegation before returning a fresh owner's page", async () => {
  const f = await fixture();
  const operator = {kind: "admin_secret" as const, userId: null, email: null, role: null, subject: null, requestId: "setup"};
  const service = await commitServiceAccount(f.env,operator,"Transferred",now);
  await commitServiceOwner(f.env,operator,service.id,{owner_user_id:"member-a",expected_revision:0},now);
  f.duringRead(() => f.db.sqlite.prepare("UPDATE service_account_owners SET owner_user_id='member-b',revision=revision+1 WHERE service_user_id=?").run(service.id));
  const path = `/me/service-accounts/${service.id}?view=quota`;
  const denied = await f.read(path,"member-a","force-private-html");
  expect(denied.status).toBe(404);expect(await denied.json()).toMatchObject({error:{code:"service_not_found"}});
  expect(denied.headers.get("X-Console-Revision")).toBeNull();
  await model(await f.read(path,"member-b"));
});
it("does not acknowledge a former delegated owner or conflate same-label service scopes", async () => {
  const f = await fixture();
  const operator = {kind: "admin_secret" as const, userId: null, email: null, role: null, subject: null, requestId: "setup"};
  const first = await commitServiceAccount(f.env, operator, "Same label", now); const second = await commitServiceAccount(f.env, operator, "Same label", now);
  for (const service of [first, second]) await commitServiceOwner(f.env, operator, service.id, {owner_user_id: "member-a", expected_revision: 0}, now);
  const initial = await model(await f.read(`/me/service-accounts/${first.id}?view=setup`, "member-a"));
  const unchanged = await f.read(initial.path, "member-a", initial.revision); expect(unchanged.status).toBe(204);
  const different = await model(await f.read(`/me/service-accounts/${second.id}?view=setup`, "member-a", initial.revision)); expect(different.revision).not.toBe(initial.revision);
  await commitServiceOwner(f.env, operator, first.id, {owner_user_id: "member-b", expected_revision: 1}, now);
  const denied = await f.read(initial.path, "member-a", initial.revision);
  expect(denied.status).toBe(404); expect(await denied.json()).toMatchObject({error: {code: "service_not_found"}});
});
it("returns fresh HTML for a mismatched revision and required-read failure remains unavailable", async () => {
  const f = await fixture(); const initial = await model(await f.read("/admin?view=quotas"));
  const fresh = await model(await f.read(initial.path, "admin-a", "not-the-current-revision")); expect(fresh.revision).toBe(initial.revision);
  const error = vi.spyOn(console, "error").mockImplementation(() => {}); onTestFinished(() => error.mockRestore());
  f.duringRead(() => {throw new Error("Synthetic unavailable quota read");});
  const failed = await f.read(initial.path, "admin-a", initial.revision);
  expect(failed.status).toBe(503); expect(failed.headers.get("X-Console-Revision")).toBeNull();
  expect(await failed.text()).toContain("data-dashboard-unavailable");
});
it("never turns a creation task into an unchanged acknowledgement", async () => {
  const f = await fixture(); const initial = await model(await f.read("/admin?view=access"));
  const response = await f.read("/admin?view=access&task=add-person", "admin-a", initial.revision);
  expect(response.status).toBe(200);
  const doc = new JSDOM(await response.text()).window.document;
  expect(doc.querySelector("main")?.hasAttribute("data-console-revision")).toBe(false);
});
// Pages derive a key's state from its expiry at render time, so the stored rows are
// identical before and after it lapses. Wrong: acknowledging the read as unchanged and
// leaving an expired key displayed as valid. A later clock alone is still not a change.
it("does not acknowledge an administrator page as unchanged once a displayed key has expired", async () => {
  const f = await fixture();
  const expiry = new Date(now.getTime() + 60_000);
  f.db.sqlite.prepare(`INSERT INTO api_keys (id,user_id,key_prefix,key_hash,status,scopes,name,family_id,created_at,expires_at)
    VALUES ('expiring-key','member-a','display-expiring','invalid-expiring','active','["surface:codex:production"]','Expiring','family:expiring',?,?)`).run(now.toISOString(), expiry.toISOString());
  const path = "/admin?view=access&person=member-a";
  const initial = await model(await f.read(path));
  const stillValid = await f.read(initial.path, "admin-a", initial.revision, new Date(expiry.getTime() - 1_000));
  expect(stillValid.status).toBe(204); await stillValid.body?.cancel();
  const lapsed = await model(await f.read(initial.path, "admin-a", initial.revision, new Date(expiry.getTime() + 1_000)));
  expect(lapsed.revision).not.toBe(initial.revision);
  const settled = await f.read(initial.path, "admin-a", lapsed.revision, new Date(expiry.getTime() + 120_000));
  expect(settled.status).toBe(204); await settled.body?.cancel();
});
