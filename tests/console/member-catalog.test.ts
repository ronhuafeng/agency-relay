import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished } from "vitest";
import { createConsoleSession } from "../../src/auth/console-session";
import { commitServiceAccount } from "../../src/auth/service-accounts";
import { commitServiceOwner } from "../../src/auth/service-delegation";
import { CATALOG_OPERATIONS } from "../../src/catalog/catalog";
import { handleRequest } from "../../src/router";
import { makeFixture } from "../router/fixture";
import { seedCredential, seedCreditUsage, seedKey, seedPersonalConnection, seedUser, setAllowance, setDefaultCredential } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";

// The member's 接口 page: the operations of the services their own live keys reach, what each lets
// them do now, and their own latest records. Every counterexample below is planted where a leak or a
// wrong scope would show: another person's requests and refusals, a service the keys do not reach,
// another account's allowance.

const at = "2026-06-24T12:00:00.000Z";
const hour = (h: number) => `2026-06-24T${String(h).padStart(2, "0")}:00:00.000Z`;
const operator = { actorKind: "admin_secret" as const, userId: null, email: null, role: null, requestId: "setup" };
const personalOnly = CATALOG_OPERATIONS.find(operation => operation.connected && operation.personalOnly && operation.surface === "codex")!.id;

/** Two members share one team Codex connection; only "member" is the reader. */
function fixture() {
  const db = createTestD1(); onTestFinished(() => db.close());
  const f = makeFixture({ env: { DB: db.binding } });
  for (const id of ["member", "other"]) seedUser(db, { id, email: `${id}@example.com`, at });
  setAllowance(db, 100);
  seedCredential(db, { id: "team-codex", label: "Team connection label", at: "t" });
  seedCredential(db, { id: "team-grok", capability_source: "grok", label: "Team grok label", at: "t" });
  setDefaultCredential(db, "surface:codex", "team-codex", "t");
  setDefaultCredential(db, "surface:grok", "team-grok", "t");
  seedKey(db, { id: "mine", user_id: "member", name: "Desk", family_id: "family:mine", expires_at: "2026-09-01T00:00:00.000Z", at, bindings: { "surface:codex": "team-codex" } });
  seedKey(db, { id: "theirs", user_id: "other", name: "Their laptop", family_id: "family:theirs", expires_at: "2026-09-01T00:00:00.000Z", at,
    bindings: { "surface:codex": "team-codex", "surface:grok": "team-grok" } });
  const request = db.sqlite.prepare(`INSERT INTO request_audit (id,request_id,plan_id,user_id,key_id,credential_id,status,upstream_status,latency_ms,created_at)
    VALUES (?,NULL,?,?,?,?,?,200,5,?)`);
  const deny = db.sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at)
    VALUES ('2026-06-24',?,?,?,?,'surface_credit_exhausted',?,?,?)`);
  const open = async (path: string, identity = "member", status = 200) => {
    const session = await createConsoleSession(f.env, { id: identity, email: `${identity}@example.com`, sessionEpoch: 0 }, new Date(at));
    const response = await handleRequest(new Request(`https://admin.example.test${path}`, { headers: { Cookie: `__Host-agency-console=${session}`, Accept: "text/html" } }),
      f.env, f.ctx, { ...f.deps, now: () => new Date(at) });
    expect(response.status).toBe(status);
    const html = await response.text();
    return { html, doc: new JSDOM(html).window.document };
  };
  return { db, f, request, deny, open };
}

const tabs = (doc: Document) => [...doc.querySelectorAll("[data-page-tab]")].map(tab => tab.getAttribute("data-page-tab"));
const operations = (doc: Document) => [...doc.querySelectorAll("[data-operation]")].map(row => row.getAttribute("data-operation"));
const record = (doc: Document, id: string) => doc.querySelector(`[data-operation="${id}"] [data-record-state]`)?.getAttribute("data-record-state");
const access = (doc: Document, id: string) => doc.querySelector(`[data-operation="${id}"][data-access]`)?.getAttribute("data-access");

/** Every path has a slash, so this filter lists each operation the page covers. */
const EVERY = "&q=%2F";
const capabilityOf = (id: string) => CATALOG_OPERATIONS.find(operation => operation.id === id)!.capabilityId;
const capability = (doc: Document, operation: string) => doc.querySelector(`[data-capability="${capabilityOf(operation)}"]`);
const selectedAccess = (doc: Document) => doc.querySelector("[data-selected-operation]")?.getAttribute("data-access");

describe("member catalog", () => {
  it("lists only the services the member's own live keys reach", async () => {
    const { db, open } = fixture();
    // Another person's Grok key does not make Grok the member's; a revoked key of the member's reaches nothing.
    seedKey(db, { id: "old-grok", user_id: "member", status: "revoked", at, bindings: { "surface:grok": "team-grok" } });
    const { doc } = await open(`/admin?area=me&view=catalog${EVERY}`);
    expect(tabs(doc)).toEqual(["codex"]);
    expect(operations(doc).every(id => id?.startsWith("codex."))).toBe(true);
    expect(operations(doc)).toContain("codex.responses");
    // An address naming an unreachable service says so and lists the reachable one.
    const grok = (await open("/admin?area=me&view=catalog&surface=grok")).doc;
    expect(grok.querySelector('[data-empty="service"]')).not.toBeNull();
    expect(grok.querySelector("[data-catalog-surface]")?.getAttribute("data-catalog-surface")).toBe("codex");
    // Selecting another service's operation selects nothing.
    expect((await open("/admin?area=me&view=catalog&op=grok.responses")).doc.querySelector('[data-empty="operation"]')).not.toBeNull();
  });

  it("shows the member's own records only, and links an operation to their own requests of it", async () => {
    const { request, deny, open } = fixture();
    request.run("own-error", "codex.responses", "member", "mine", "team-codex", "error", hour(9));
    // The other person succeeds on the model list and is refused after the member's last request.
    request.run("their-ok", "codex.models", "other", "theirs", "team-codex", "ok", hour(10));
    deny.run("theirs", "other", "surface:codex", "team-codex", 40, hour(10), hour(11));
    const page = await open("/admin?area=me&view=catalog&op=codex.responses");
    expect(page.doc.querySelector("[data-selected-operation] [data-record-state]")?.getAttribute("data-record-state")).toBe("failed");
    const found = await open(`/admin?area=me&view=catalog${EVERY}`);
    expect(record(found.doc, "codex.responses")).toBe("failed");
    expect(record(found.doc, "codex.models")).toBe("none");
    const index = await open("/admin?area=me&view=catalog");
    expect(capability(index.doc, "codex.responses")?.querySelector('[data-record-state="failed"]')).not.toBeNull();
    expect(capability(index.doc, "codex.models")?.querySelector("[data-record-state]")).toBeNull();
    for (const hidden of ["Team connection label", "team-codex", "Their laptop", "other@example.com"]) for (const { html } of [page, found, index]) expect(html).not.toContain(hidden);

    const requests = page.doc.querySelector('[data-link="operation-requests"]')!.getAttribute("href")!;
    expect(requests).toBe("/admin?area=me&view=requests&op=codex.responses");
    request.run("own-models", "codex.models", "member", "mine", "team-codex", "ok", hour(8));
    const list = (await open(requests)).doc;
    expect([...list.querySelectorAll("[data-request-record]")].map(row => row.getAttribute("data-request-record"))).toEqual(["own-error"]);
    expect(list.querySelector("[data-request-filter]")?.getAttribute("data-request-filter")).toBe("codex.responses");
  });

  it("hides operations only a personal subscription serves until asked, and offers to connect one", async () => {
    const { open } = fixture();
    const reachable = (await open("/admin?area=me&view=catalog")).doc;
    expect(capability(reachable, "codex.responses")).not.toBeNull();
    expect(capability(reachable, personalOnly)).toBeNull();
    const show = reachable.querySelector("[data-show]")!;
    expect(show.getAttribute("data-show")).toBe("all");
    const all = (await open(show.getAttribute("href")!)).doc;
    expect(capability(all, personalOnly)?.getAttribute("data-access")).toBe("personal-required");
    expect(all.querySelector('[data-link="personal-action"]')?.getAttribute("href")).toBe("/admin?area=me&view=credentials");
    expect(all.querySelector("[data-show]")?.getAttribute("href")).toBe("/admin?area=me&view=catalog");
    // A filter that names one lists it with that state, instead of answering that nothing matches.
    const searched = (await open(`/admin?area=me&view=catalog&q=${encodeURIComponent(personalOnly)}`)).doc;
    expect(access(searched, personalOnly)).toBe("personal-required");
    const selected = (await open(`/admin?area=me&view=catalog&show=all&op=${personalOnly}`)).doc;
    expect(selected.querySelector('[data-link="operation-action"]')?.getAttribute("href")).toBe("/admin?area=me&view=credentials");
  });

  it("lists personal-only operations by default when a live key uses the member's own subscription", async () => {
    const { db, open } = fixture();
    seedCredential(db, { id: "personal-codex", kind: "personal", label: "ChatGPT · own", at });
    seedPersonalConnection(db, { credential_id: "personal-codex", owner_user_id: "member" });
    seedKey(db, { id: "personal-key", user_id: "member", name: "Phone", family_id: "family:personal-key", expires_at: "2026-09-01T00:00:00.000Z", at,
      bindings: { "surface:codex": "personal-codex" } });
    const { doc } = await open(`/admin?area=me&view=catalog&op=${personalOnly}`);
    expect(doc.querySelector("[data-selected-operation]")?.getAttribute("data-selected-operation")).toBe(personalOnly);
    expect(selectedAccess(doc)).toBe("metadata-ready");
    const index = (await open("/admin?area=me&view=catalog")).doc;
    expect(capability(index, personalOnly)?.getAttribute("data-access")).toBe("metadata-ready");
    expect(index.querySelector("[data-show]")).toBeNull();
    expect(doc.querySelector("[data-selected-operation]")?.textContent).toContain("ChatGPT · own");
  });

  it("stops only the personal-only operations while the member's own subscription needs authorizing again", async () => {
    const { db, open } = fixture();
    seedCredential(db, { id: "personal-codex", kind: "personal", label: "ChatGPT · own", at });
    seedPersonalConnection(db, { credential_id: "personal-codex", owner_user_id: "member" });
    seedKey(db, { id: "personal-key", user_id: "member", name: "Phone", family_id: "family:personal-key", expires_at: "2026-09-01T00:00:00.000Z", at,
      bindings: { "surface:codex": "personal-codex" } });
    db.sqlite.exec("UPDATE credentials SET status = 'reauth_required' WHERE id = 'personal-codex'");
    const { doc } = await open(`/admin?area=me&view=catalog&op=${personalOnly}`);
    expect(selectedAccess(doc)).toBe("personal-reauth");
    // The other live key reaches Codex through the team connection.
    const index = (await open("/admin?area=me&view=catalog")).doc;
    expect(capability(index, personalOnly)?.getAttribute("data-access")).toBe("personal-reauth");
    expect(capability(index, "codex.responses")?.getAttribute("data-access")).toBe("metadata-ready");
    expect(doc.querySelector('[data-link="operation-action"]')?.getAttribute("href")).toBe("/admin?area=me&view=credentials");
  });

  it("names an allowance of 0 as the reason an operation cannot be called, and links to what charges nothing", async () => {
    const { db, open } = fixture();
    db.sqlite.prepare("UPDATE organization_surface_credit_defaults SET monthly_allowance = 0 WHERE surface_grant = 'surface:codex'").run();
    const note = (doc: Document) => doc.querySelector('.note[data-access="zero"]');
    const index = (await open("/admin?area=me&view=catalog")).doc;
    expect(note(index)?.textContent).toContain("额度为 0");
    expect([...note(index)!.querySelectorAll("a")].map(link => link.getAttribute("href"))).toContain(capability(index, "codex.models")?.getAttribute("href"));
    const operation = (await open("/admin?area=me&view=catalog&op=codex.responses")).doc;
    expect(selectedAccess(operation)).toBe("zero");
    expect(note(operation)?.textContent).toContain("额度为 0");
  });

  it("states an exhausted allowance for charged operations and keeps free ones usable", async () => {
    const { db, open } = fixture();
    // Another account's spent allowance is not the member's.
    seedCreditUsage(db, { user_id: "other", surface_grant: "surface:codex", period_start: "2026-06-01", consumed_credits: 100 });
    expect(access((await open(`/admin?area=me&view=catalog${EVERY}`)).doc, "codex.responses")).toBe("metadata-ready");
    seedCreditUsage(db, { user_id: "member", surface_grant: "surface:codex", period_start: "2026-06-01", consumed_credits: 100 });
    const { doc } = await open("/admin?area=me&view=catalog&op=codex.responses");
    expect(selectedAccess(doc)).toBe("exhausted");
    const found = (await open(`/admin?area=me&view=catalog${EVERY}`)).doc;
    expect(access(found, "codex.responses")).toBe("exhausted");
    expect(access(found, "codex.models")).toBe("metadata-ready");
    // The page says once what stops the service, and links to what still works.
    const index = (await open("/admin?area=me&view=catalog")).doc;
    expect(capability(index, "codex.responses")?.getAttribute("data-access")).toBe("exhausted");
    expect(capability(index, "codex.models")?.getAttribute("data-access")).toBe("metadata-ready");
    const free = [...index.querySelectorAll('.note[data-access="exhausted"] a')].map(link => link.getAttribute("href"));
    expect(free).toContain(capability(index, "codex.models")?.getAttribute("href"));
    expect(free).not.toContain(capability(index, "codex.responses")?.getAttribute("href"));
    // A team connection is named by its service only.
    expect(doc.querySelector("[data-selected-operation]")?.textContent).not.toContain("Team connection label");
  });

  it("scopes a delegated service account's catalog to that account's keys and records", async () => {
    const { db, f, request, open } = fixture();
    const service = await commitServiceAccount(f.env, operator, "Nightly automation", new Date(at));
    await commitServiceOwner(f.env, operator, service.id, { owner_user_id: "member", expected_revision: 0 }, new Date(at));
    seedKey(db, { id: "service-key", user_id: service.id, name: "Build", family_id: "family:service-key", expires_at: "2026-09-01T00:00:00.000Z", at,
      bindings: { "surface:grok": "team-grok", "surface:codex": "team-codex" } });
    request.run("service-ok", "grok.responses", service.id, "service-key", "team-grok", "ok", hour(10));
    // The owner's own request on a Grok operation is not the service account's.
    request.run("owner-models", "grok.models", "member", "mine", "team-grok", "ok", hour(10));
    const prefix = `/me/service-accounts/${service.id}`;
    const { doc } = await open(`${prefix}?view=catalog&show=all&surface=grok${EVERY}`);
    expect(tabs(doc).sort()).toEqual(["codex", "grok"]);
    expect(record(doc, "grok.responses")).toBe("ok");
    expect(record(doc, "grok.models")).toBe("none");
    expect(doc.querySelector('[data-page-tab="grok"]')?.getAttribute("href")).toBe(`${prefix}?view=catalog&surface=grok&q=%2F`);
    // It can never connect a personal subscription, so what only one serves is neither listed nor selectable.
    const codex = (await open(`${prefix}?view=catalog&show=all&surface=codex${EVERY}&op=${personalOnly}`)).doc;
    expect(operations(codex)).toContain("codex.responses");
    expect(operations(codex)).not.toContain(personalOnly);
    expect(codex.querySelector("[data-selected-operation]")).toBeNull();
    // The account's home opens that service in the same catalog.
    const home = (await open(`${prefix}?view=home`)).doc;
    expect(home.querySelector('[data-surface="codex"] th a')?.getAttribute("href")).toBe(`${prefix}?view=catalog&surface=codex`);
    // Another person cannot open it.
    await open(`${prefix}?view=catalog`, "other", 404);
  });
});
