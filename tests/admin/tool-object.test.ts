import { describe, expect, it, onTestFinished } from "vitest";
import { JSDOM } from "jsdom";
import { createConsoleSession } from "../../src/auth/console-session";
import { handleRequest } from "../../src/router";
import { seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";
import { makeFixture } from "../router/fixture";

const now = new Date("2026-06-24T12:00:00.000Z");
const at = now.toISOString();
const origin = "https://tools.example.test";

function setup() {
  const db = createTestD1();
  onTestFinished(() => db.close());
  const fixture = makeFixture({ env: { DB: db.binding, RUNTIME_MCP_ORIGIN: origin } });
  for (const id of ["admin", "member", "other", "former"]) seedUser(db, { id, email: `${id}@example.com`, role: id === "admin" ? "admin" : "user", at });
  db.sqlite.prepare("UPDATE users SET status = 'disabled' WHERE id = 'former'").run();
  // Active, but its mailbox is outside the organization domain (example.com).
  seedUser(db, { id: "outsider", email: "outsider@elsewhere.test", at });
  const install = (id: string, resource: string, profile: string, label: string) => db.sqlite.prepare(`INSERT INTO runtime_installations
    (id,resource,profile,profile_revision,label,state,revision,authority_revision,credential_ref,credential_revision,phase,created_at,updated_at,credential_header)
    VALUES (?,?,?,1,?,'enabled',1,1,'ref',1,'ready',?,?,'x-api-key')`).run(id, `${origin}/${resource}`, profile, label, at, at);
  install("google-stitch", "google-stitch", "google.stitch", "Google Stitch");
  install("lark-doc", "feishu-docs", "lark.doc", "飞书文档");
  const grant = (tool: string, user: string, state = "granted", expires: string | null = null) => db.sqlite.prepare(
    "INSERT INTO runtime_installation_access (installation_id,user_id,revision,state,expires_at,updated_at) VALUES (?,?,1,?,?,?)").run(tool, user, state, expires, at);
  const change = (id: string, minutesAgo: number, action: string, subjects: Array<[string, string]>) => db.sqlite.prepare(
    "INSERT INTO control_changes (id,at,actor_kind,actor_email,actor_user_id,actor_role,action,result,meta,subjects) VALUES (?,?,'console','admin@example.com','admin','admin',?,'ok','{}',?)")
    .run(id, new Date(now.getTime() - minutesAgo * 60_000).toISOString(), action, JSON.stringify(subjects));
  const open = async (path: string) => {
    const session = await createConsoleSession(fixture.env, { id: "admin", email: "admin@example.com", sessionEpoch: 0 }, now);
    const response = await handleRequest(new Request(`https://admin.example.test${path}`, { headers: { Cookie: `__Host-agency-console=${session}`, Accept: "text/html" } }), fixture.env, fixture.ctx, { ...fixture.deps, now: () => now });
    return { response, doc: new JSDOM(await response.text()).window.document };
  };
  return { sqlite: db.sqlite, grant, change, open };
}

describe("tool service object page", () => {
  it("lists only the selected service's changes, newest first, with a link to its full timeline", async () => {
    const f = setup();
    f.change("c-old", 600, "runtime.configure", [["tool", "google-stitch"]]);
    f.change("c-new", 10, "runtime.access.granted", [["tool", "google-stitch"], ["user", "member"]]);
    f.change("c-other", 5, "runtime.configure", [["tool", "lark-doc"]]);
    const { response, doc } = await f.open("/admin?view=runtime&installation=google-stitch&section=timeline");
    expect(response.status).toBe(200);
    expect(doc.querySelector('nav[aria-label="服务管理"] [aria-current="page"]')?.textContent).toBe("时间线");
    const timeline = doc.querySelector('section[aria-labelledby="object-timeline"]');
    expect(timeline).not.toBeNull();
    const rows = [...timeline!.querySelectorAll("[data-record-kind]")];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.textContent).toContain("member@example.com");
    expect(timeline!.textContent).not.toContain("飞书文档");
    const full = new URL(timeline!.querySelector('.sheet-foot a')!.getAttribute("href")!, "https://admin.example.test");
    expect(Object.fromEntries(full.searchParams)).toEqual({ view: "timeline", subject: "tool:google-stitch", window: "all" });
    // The timeline is its own tab.
    const settings = await f.open("/admin?view=runtime&installation=google-stitch");
    expect(settings.doc.querySelector('section[aria-labelledby="object-timeline"]')).toBeNull();
  });

  it("counts only current grants of active organization members as the service's delegated accounts", async () => {
    const f = setup();
    f.grant("google-stitch", "member");
    f.grant("google-stitch", "other", "granted", "2026-06-01T00:00:00.000Z");
    f.grant("google-stitch", "former");
    f.grant("google-stitch", "outsider");
    f.grant("google-stitch", "admin", "revoked");
    f.grant("lark-doc", "admin");
    const { doc } = await f.open("/admin?view=runtime&installation=google-stitch");
    expect(doc.querySelector("[data-tool-delegated]")?.getAttribute("data-tool-delegated")).toBe("1");
    const empty = await f.open("/admin?view=runtime&installation=lark-doc&section=timeline");
    expect(empty.doc.querySelector('section[aria-labelledby="object-timeline"] [data-empty]')).not.toBeNull();
  });

  it("lists every service with its current grants, and no object sections", async () => {
    const f = setup();
    f.grant("google-stitch", "member");
    f.grant("google-stitch", "other", "granted", "2026-06-01T00:00:00.000Z");
    f.grant("google-stitch", "former");
    f.grant("google-stitch", "outsider");
    const { doc } = await f.open("/admin?view=runtime");
    const rows = Object.fromEntries([...doc.querySelectorAll("[data-runtime-installation]")].map(row => [row.getAttribute("data-runtime-installation"), row]));
    expect(Object.keys(rows).sort()).toEqual(["google-stitch", "lark-doc"]);
    expect(rows["google-stitch"]!.querySelector("[data-tool-delegated]")?.getAttribute("data-tool-delegated")).toBe("1");
    expect(rows["lark-doc"]!.querySelector("[data-tool-delegated]")?.getAttribute("data-tool-delegated")).toBe("0");
    expect(doc.querySelector("#runtime-detail")).toBeNull();
    expect(doc.querySelector('section[aria-labelledby="object-timeline"]')).toBeNull();
  });

  // A service that cannot be called leads to the page that ends it; one that can asks for nothing.
  it("sends each exception in the list to the service that has it", async () => {
    const f = setup();
    f.sqlite.prepare("UPDATE runtime_installations SET phase = 'writing' WHERE id = 'google-stitch'").run();
    const { doc } = await f.open("/admin?view=runtime");
    const step = (id: string) => [...doc.querySelectorAll(`[data-runtime-installation="${id}"] td.act a`)].map(link => new URL(link.getAttribute("href")!, "https://admin.example.test").searchParams.get("installation"));
    expect(step("google-stitch")).toEqual(["google-stitch"]);
    expect(step("lark-doc")).toEqual([]);
    const opened = await f.open("/admin?view=runtime&installation=google-stitch");
    expect(opened.doc.querySelector("[data-runtime-recovery]")).not.toBeNull();
    // Nothing can be edited while the outcome of a write is unknown, whatever the address asks for.
    const editing = await f.open("/admin?view=runtime&installation=google-stitch&task=tool-credential");
    expect(editing.doc.querySelector('input[name="material"], a[href*="task="]')).toBeNull();
  });

  it("opens one setting's form at a time, from its own address", async () => {
    const f = setup();
    const fields = async (task: string) => {
      const { response, doc } = await f.open(`/admin?view=runtime&installation=google-stitch${task}`);
      expect(response.status).toBe(200);
      return ["path", "label", "material"].filter(name => doc.querySelector(`main input[name="${name}"]`));
    };
    expect(await fields("")).toEqual([]);
    expect(await fields("&task=tool-path")).toEqual(["path"]);
    expect(await fields("&task=tool-rename")).toEqual(["label"]);
    expect(await fields("&task=tool-credential")).toEqual(["material"]);
    // A task without a service, or on a tab that does not hold it, is not a page.
    expect((await f.open("/admin?view=runtime&task=tool-path")).response.status).toBe(400);
    expect((await f.open("/admin?view=runtime&installation=google-stitch&section=members&task=tool-path")).response.status).toBe(400);
  });
});
