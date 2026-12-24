import { JSDOM } from "jsdom";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { commitProviderAttemptAccounting } from "../../src/usage/accounting";
import { handleRequest } from "../../src/router";
import {
  admin,
  adminForm,
  consoleCookie,
  createKey,
  createUser,
  importSharedCredential,
  makeFixture,
  seedDashboardAdmin,
  SHARED_CREDENTIAL_ID,
  type Fixture
} from "../router/fixture";
import { seedCreditUsage, seedUser } from "../support/rows";
import type { ReadFailure } from "../support/sqlite-d1";

describe("admin pages, credentials, and audit", () => {
  it.each(["https://admin.example.test", "https://api.trustedtunnel.app"])("returns the usage query guide on %s without touching usage_daily", async (origin) => {
    const fixture = makeFixture();
    const usageReads = [fixture.db.failReads("usage_daily"), fixture.db.failReads("media_usage_daily")];

    const response = await admin(fixture, `${origin}/admin/usage`, { method: "GET" });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      kind: "usage_query_guide",
      source: ["usage_daily", "media_usage_daily"],
      timezone: "UTC",
      granularity: "user_plan_model",
      query_required: true,
      params: {
        plan_id: "optional exact execution plan id",
        response_model: "optional string",
        limit: "required integer, 1..1000"
      }
    });
    expect(usageReads.map(failure => failure.fired)).toEqual([0, 0]);
  });

  it("server-renders primary navigation and exposes organization administration", async () => {
    const fixture = makeFixture();

    const response = await admin(fixture, "https://admin.example.test/admin", { method: "GET" });

    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/html");
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("Referrer-Policy")).toBe("same-origin");
    expect(response.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    const contentSecurityPolicy = response.headers.get("Content-Security-Policy") ?? "";
    expect(contentSecurityPolicy).toMatch(/(?:^|;\s*)script-src 'nonce-[A-Za-z0-9_-]+'(?:;|$)/);
    expect(contentSecurityPolicy).toContain("form-action 'self'");
    expect(contentSecurityPolicy).not.toContain("form-action 'none'");
    expect(contentSecurityPolicy).toContain("connect-src 'self' wss://admin.example.test/admin/events/credentials;");
    const styles = contentSecurityPolicy.match(/(?:^|;\s*)style-src ([^;]+)/)?.[1];
    expect(styles?.split(/\s+/).sort()).toEqual(["'self'", "'unsafe-inline'"]);
    const body = await response.text();
    const document = new JSDOM(body).window.document;
    const views = (group: string) => [...document.querySelectorAll(`[data-nav-group="${group}"] a`)].map(link => new URL(link.getAttribute("href") ?? "", "https://admin.example.test").searchParams.get("view"));
    expect(views("inbox")).toEqual(["inbox"]);
    expect(views("accounts")).toEqual(["people"]);
    expect(views("upstream")).toEqual(["credentials", "catalog", "runtime"]);
    expect(views("records")).toEqual(["timeline", "requests", "usage"]);
    expect(document.querySelector('[data-nav-group="inbox"] [data-slot=sidebar-group-label]')).toBeNull();
    expect(body).toContain('data-dashboard-nav="grouped"');
    expect(body).toContain('data-dashboard-view="inbox"');
    expect(document.querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe("/admin?view=inbox&range=7d");
    expect((body.match(/data-dashboard-link/g) ?? []).length).toBeGreaterThanOrEqual(6);
  });

  it("rejects an unknown dashboard view", async () => {
    const fixture = makeFixture();
    const response = await admin(fixture, "https://admin.example.test/admin?view=not-a-view", { method: "GET" });
    expect(response.status).toBe(400);
    await expect(response.text()).resolves.toContain('data-error-code="invalid_query"');
  });

  it("returns HTML 503 when selected dashboard reads fail", async () => {
    const logSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      // Credentials loads all accounts; a failed credentials read must surface 503 HTML.
      const authFail = makeFixture();
      const failure = authFail.db.failReads("credentials");
      const authResponse = await admin(authFail, "https://admin.example.test/admin?view=credentials", {
        method: "GET"
      });
      expect(failure.fired).toBeGreaterThan(0);
      expect(authResponse.status).toBe(503);
      const body = await authResponse.text();
      expect(body).toContain("data-dashboard-unavailable");
      expect(body).toContain(authResponse.headers.get("x-request-id")!);
      expect(body).not.toContain(failure.message);
    } finally {
      logSpy.mockRestore();
    }
  });

  it("keeps credential status meaningful on Credentials and in access-task choices", async () => {
    const missingFixture = makeFixture();
    const missing = await admin(missingFixture, "https://admin.example.test/admin?view=credentials", { method: "GET" });
    await expect(missing.text()).resolves.toContain('data-empty="none"');

    const configuredFixture = makeFixture();
    setSharedCredential(configuredFixture, {
      status: "reauth_required",
      upstream_email: null,
      upstream_account_id: null,
      expires_at: "2026-06-23T23:59:59.000Z",
      last_refresh_at: null
    });
    const configured = await admin(configuredFixture, "https://admin.example.test/admin?view=credentials&credential=chatgpt%3Ashared_default", { method: "GET" });
    const body = await configured.text();
    const status = new JSDOM(body).window.document.querySelector<HTMLElement>('[data-credential-detail="chatgpt:shared_default"] [data-credential-status]');
    expect(status?.closest<HTMLElement>("[data-mgmt-state]")?.dataset.mgmtState).toBe("reauth_required");
    expect(status?.textContent?.trim()).not.toBe("");
    // An authorization that no longer works has no expiry worth stating; the page asks for a new sign-in.
    expect(new JSDOM(body).window.document.querySelector('.page-head form[data-action="oauth-chatgpt-start"]')).not.toBeNull();
    expect(body).toContain("ChatGPT");
    expect(body).toContain('data-mgmt-state="reauth_required"');
    expect(body).toContain('data-capability-source="chatgpt"');
    expect(body).not.toContain('id="usage-trends"');
    expect(body).not.toContain("ADMIN_SECRET");

    const person = await createUser(configuredFixture, "account-choice@example.com");
    const access = await admin(configuredFixture, `https://admin.example.test/admin?view=people&person=${person.user.id}&section=keys&task=give-access`, { method: "GET" });
    const accessBody = await access.text();
    expect(accessBody).toContain('data-view-role="people"');
    const choice = new JSDOM(accessBody).window.document.querySelector<HTMLOptionElement>(`select[name="codex_credential_id"] option[value="${SHARED_CREDENTIAL_ID}"]`);
    expect(choice?.dataset.optionState).toBe("reauth_required");
    expect(choice?.disabled).toBe(false);
  });

  it("rejects ADMIN_SECRET on the dashboard hostname", async () => {
    const fixture = makeFixture();

    const dashboard = await handleRequest(new Request("https://admin.example.test/", {
      headers: { Authorization: "Bearer admin-secret" }
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(dashboard.status).toBe(403);
    await expect(dashboard.json()).resolves.toMatchObject({
      error: { code: "admin_auth_required" }
    });
  });

  it("board gives access, replaces with overlap, and revokes only on a separate action", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "board-keys@example.com");
    fixture.db.ensureCredentialsForScopes([
      "surface:codex",
      "surface:grok"
    ]);
    // Replacement requires usable metadata; an unconnected credential is not enough.
    await importSharedCredential(fixture);
    fixture.db.updateCredentialStatus("sub_grok_test", "active", "2020-01-01T00:00:00.000Z");

    const keyForm = new URLSearchParams({
      user_id: user.user.id,
      name: "Board key",
      codex_credential_id: SHARED_CREDENTIAL_ID,
      grok_credential_id: "sub_grok_test"
    });
    keyForm.append("clients", "codex");
    keyForm.append("clients", "grok");
    const browserForm = { "Content-Type": "application/x-www-form-urlencoded", Accept: "text/html", Origin: "https://admin.example.test" };
    const denied = await handleRequest(new Request("https://admin.example.test/admin/ui/keys", {
      method: "POST",
      headers: browserForm,
      body: keyForm.toString()
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(denied.status).toBe(403);
    await expect(denied.json()).resolves.toMatchObject({ error: { code: "admin_auth_required" } });

    const secretAttempt = await handleRequest(new Request("https://admin.example.test/admin/ui/keys", {
      method: "POST",
      headers: { ...browserForm, Authorization: "Bearer admin-secret" },
      body: keyForm.toString()
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(secretAttempt.status).toBe(403);
    await expect(secretAttempt.json()).resolves.toMatchObject({ error: { code: "admin_auth_required" } });
    expect(fixture.db.apiKeys.size).toBe(0);

    const created = await adminForm(fixture, "https://admin.example.test/admin/ui/keys", keyForm);
    expect(created.status).toBe(200);
    const createdDoc = new JSDOM(await created.text()).window.document;
    expect(createdDoc.querySelector("main")?.getAttribute("data-dashboard-mutation")).toBe("key_created");
    const createdRow = [...fixture.db.apiKeys.values()].find((row) => row.user_id === user.user.id)!;
    const createdBody = {
      id: String(createdRow.id),
      token: createdDoc.querySelector("[data-created-token]")?.textContent ?? "",
      key_prefix: String(createdRow.key_prefix),
      grants: fixture.db.keyGrants(String(createdRow.id))
    };
    expect(createdBody.token.startsWith("cfwd_")).toBe(true);
    expect(createdBody.token.startsWith(createdBody.key_prefix)).toBe(true);
    expect(fixture.db.apiKeys.size).toBe(1);
    expect(createdBody.grants).toEqual(["surface:codex", "surface:grok"]);
    expect(createdRow.status).toBe("active");

    const auditCreate = fixture.db.controlChanges.find((row) => row.action === "key.create");
    expect(auditCreate).toMatchObject({
      actor_kind: "console",
      actor_email: "operator@example.com",
      subjects: expect.arrayContaining([`api_key:${createdBody.id}`, `user:${user.user.id}`]),
      result: "ok"
    });
    const createMeta = JSON.parse(String(auditCreate?.meta ?? "{}")) as Record<string, unknown>;
    expect(createMeta.key_prefix).toBe(createdBody.key_prefix);
    expect(JSON.stringify(createMeta)).not.toContain(createdBody.token);
    expect(JSON.stringify(fixture.db.controlChanges)).not.toContain("admin-secret");

    const unconfirmedReplace = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${createdBody.id}/replace`, new URLSearchParams());
    expect(unconfirmedReplace.status).toBe(400);
    await expect(unconfirmedReplace.json()).resolves.toMatchObject({ error: { code: "confirm_required" } });
    expect(fixture.db.apiKeys.size).toBe(1);

    const replaced = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${createdBody.id}/replace`, new URLSearchParams({ confirm: "1" }));
    expect(replaced.status).toBe(200);
    const replacedDoc = new JSDOM(await replaced.text()).window.document;
    expect(replacedDoc.querySelector("main")?.getAttribute("data-dashboard-mutation")).toBe("key_replacement_created");
    expect(replacedDoc.querySelector("[data-replacement-overlap]")?.getAttribute("data-replacement-overlap")).toBe("true");
    expect(fixture.db.apiKeys.size).toBe(2);
    const replacementRow = [...fixture.db.apiKeys.values()].find((row) => row.id !== createdBody.id)!;
    const replacementBody = { replacement: {
      id: String(replacementRow.id),
      token: replacedDoc.querySelector("[data-created-token]")?.textContent ?? "",
      grants: fixture.db.keyGrants(String(replacementRow.id))
    } };
    expect(replacementBody.replacement.token.startsWith(String(replacementRow.key_prefix))).toBe(true);
    expect(replacementRow.user_id).toBe(user.user.id);
    expect(replacementBody.replacement.grants).toEqual(createdBody.grants);
    expect(fixture.db.apiKeys.get(createdBody.id)?.status).toBe("active");
    expect(fixture.db.apiKeys.get(replacementBody.replacement.id)?.status).toBe("active");
    await importSharedCredential(fixture);
    for (const token of [createdBody.token, replacementBody.replacement.token]) {
      const models = await handleRequest(new Request("https://api.trustedtunnel.app/v1/models", {
        headers: { Authorization: `Bearer ${token}` }
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(models.status).toBe(200);
    }
    const replaceAudit = fixture.db.controlChanges.find((row) => row.action === "key.replace.create");
    expect(replaceAudit).toMatchObject({
      subjects: expect.arrayContaining([`api_key:${replacementBody.replacement.id}`]),
      result: "ok"
    });
    const replaceMeta = JSON.parse(String(replaceAudit?.meta ?? "{}")) as Record<string, unknown>;
    expect(replaceMeta.old_key_remains_active).toBe(true);
    expect(JSON.stringify(replaceMeta)).not.toContain(replacementBody.replacement.token);

    const unconfirmed = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${createdBody.id}/revoke`, new URLSearchParams());
    expect(unconfirmed.status).toBe(400);
    await expect(unconfirmed.json()).resolves.toMatchObject({ error: { code: "confirm_required" } });
    expect(fixture.db.apiKeys.get(createdBody.id)?.status).toBe("active");

    const revoked = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${createdBody.id}/revoke`, new URLSearchParams({ confirm: "1" }));
    expect(revoked.status).toBe(200);
    expect(await revoked.text()).toContain('data-dashboard-mutation="key_revoked"');
    expect(fixture.db.apiKeys.get(createdBody.id)?.status).toBe("revoked");
    expect(fixture.db.apiKeys.get(replacementBody.replacement.id)?.status).toBe("active");
    const revokedAt = fixture.db.apiKeys.get(createdBody.id)?.revoked_at;
    expect(revokedAt).toBeTruthy();
    expect(fixture.db.controlChanges.filter((row) => row.action === "key.revoke")).toHaveLength(1);

    // A repeated revocation reports the same outcome without a second mutation or audit row.
    const again = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${createdBody.id}/revoke`, new URLSearchParams({ confirm: "1" }));
    expect(again.status).toBe(200);
    expect(await again.text()).toContain('data-dashboard-mutation="key_revoked"');
    expect(fixture.db.apiKeys.get(createdBody.id)).toMatchObject({ status: "revoked", revoked_at: revokedAt });
    expect(fixture.db.controlChanges.filter((row) => row.action === "key.revoke")).toHaveLength(1);

    const keysPage = await admin(fixture, `https://admin.example.test/admin?view=people&person=${user.user.id}`, { method: "GET" });
    expect(keysPage.status).toBe(200);
    const keysHtml = await keysPage.text();
    expect(keysHtml).toContain('data-keys-admin="true"');
    expect(keysHtml).toContain('data-access-client="codex"');
    expect(keysHtml).toContain('data-credit-allowances="true"');
    const keysDoc = new JSDOM(keysHtml).window.document;
    expect(keysDoc.querySelector('[data-credit-user][data-credit-surface="codex"] [data-credit-source]')?.getAttribute("data-credit-source")).toBe("organization");
    expect(keysHtml).toContain('task=give-access');
    expect(keysHtml).not.toContain('action="/admin/ui/keys"');
    // The revoked key is listed on the account's keys tab.
    const keysTab = await (await admin(fixture, `https://admin.example.test/admin?view=people&person=${user.user.id}&section=keys`, { method: "GET" })).text();
    expect(keysTab).toMatch(/revoked|Revoke|已撤销/i);
    for (const body of [keysHtml, keysTab]) {
      expect(body).not.toContain("ADMIN_SECRET");
      expect(body).not.toContain(createdBody.token);
    }
  });

  it.each([
    ["", "2026-09-22T00:00:00.000Z"],
    ["2027-04-15T14:35", "2027-04-15T14:35:00.000Z"],
    ["2027-03-14T02:30:17", "2027-03-14T02:30:17.000Z"],
    ["2027-05-01T18:45:12.25", "2027-05-01T18:45:12.250Z"]
  ])("stores native UTC expiry %s through a normal HTML form", async (value, expected) => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "native-expiry@example.com");
    fixture.db.ensureCredentialsForScopes(["surface:codex"]);
    const form = new URLSearchParams({
      user_id: user.user.id, name: "Board key", clients: "codex", codex_credential_id: SHARED_CREDENTIAL_ID,
      expires_at_utc: value!
    });
    const response = await adminForm(fixture, "https://admin.example.test/admin/ui/keys", form);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('data-one-time-key="true"');
    const key = [...fixture.db.apiKeys.values()].find(row => row.user_id === user.user.id)!;
    expect(key.expires_at).toBe(expected);
    expect(fixture.db.keyGrants(String(key.id))).toEqual(["surface:codex"]);
  });

  it.each([
    { expires_at_utc: "2027-02-29T12:00" },
    { expires_at_utc: "2027-04-31T12:00" },
    { expires_at_utc: "2027-01-01T24:00" },
    { expires_at_utc: "0000-01-01T00:00" },
    { expires_at_utc: "2027-01-01T12:00+08:00" },
    { expires_at_utc: "2027-01-01" }
  ])("rejects invalid dashboard expiry before creating a key: %j", async (expiry) => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "invalid-expiry@example.com");
    fixture.db.ensureCredentialsForScopes(["surface:codex"]);
    const response = await adminForm(fixture, "https://admin.example.test/admin/ui/keys", new URLSearchParams({
      user_id: user.user.id, name: "Board key", clients: "codex",
      codex_credential_id: SHARED_CREDENTIAL_ID, ...(expiry as Record<string, string>)
    }));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ error: { code: "invalid_expires_at_utc" } });
    expect(fixture.db.apiKeys.size).toBe(0);
    expect(fixture.db.controlChanges.some(row => row.action === "key.create")).toBe(false);
  });

  it("renders three one-time client setup files without persisting the plaintext key", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "setup-package@example.com");
    fixture.db.ensureCredentialsForScopes([
      "surface:codex",
      "surface:grok",
      "surface:xai"
    ]);
    await fixture.env.DB.batch([
      fixture.env.DB.prepare("UPDATE credentials SET status='active' WHERE id = ?").bind(SHARED_CREDENTIAL_ID),
      fixture.env.DB.prepare("UPDATE credentials SET status='active' WHERE id='sub_grok_test'"),
      fixture.env.DB.prepare("UPDATE organization_surface_credit_defaults SET monthly_allowance=12")
    ]);
    await fixture.env.DB.prepare("INSERT INTO xai_connection_access (user_id,credential_id,updated_at) VALUES (?, 'sub_grok_test', ?)").bind(user.user.id, fixture.deps.now().toISOString()).run();
    const form = new URLSearchParams({ user_id: user.user.id, name: "Board key" });
    form.append("clients", "codex");
    form.append("clients", "grok");
    form.append("clients", "xai");
    form.set("codex_credential_id", SHARED_CREDENTIAL_ID);
    form.set("grok_credential_id", "sub_grok_test");
    form.set("xai_credential_id", "sub_grok_test");

    const created = await adminForm(fixture, "https://admin.example.test/admin/ui/keys", form);
    expect(created.status).toBe(200);
    const html = await created.text();
    expect(html).toContain('data-dashboard-view="people"');
    expect(html).toContain('data-one-time-key="true"');
    expect(html).not.toContain('data-action="create-setup-package"');
    expect(html).toContain('data-client-setup="codex"');
    expect(html).toContain('data-client-setup="grok"');
    expect(html).toContain('data-client-setup="xai"');
    expect(html).toContain("codex-config.toml");
    expect(html).toContain("grok-config.toml");
    expect(html).toContain("xai-api.env");
    expect(new JSDOM(html).window.document.querySelector('[data-client-setup="codex"] [data-install-target]')?.textContent).toBe("~/.codex/config.toml");
    const issued = [...fixture.db.apiKeys.values()].find((row) => row.user_id === user.user.id);
    expect(issued).toBeDefined();
    expect(html).toContain(`data-dashboard-url="/admin?view=people&amp;person=${user.user.id}&amp;key=${issued!.id}"`);
    expect(html).not.toContain(String(issued?.key_hash));

    const modelOnlyUser = await createUser(fixture, "setup-model-only@example.com");
    const modelOnlyKey = await createKey(fixture, modelOnlyUser.user.id, ["surface:grok"]);
    await commitProviderAttemptAccounting(fixture.env, {
      audit_id: "audit_setup_grok_models_only",
      key_id: modelOnlyKey.key.id,
      credential_id: "sub_grok_test",
      plan_id: "grok.models",
      user_id: modelOnlyUser.user.id,
      status: "ok",
      upstream_status: 200,
      usage_observer: "none",
      usage_capture: null
    }, new Date("2026-06-24T00:00:30.000Z"));
    await commitProviderAttemptAccounting(fixture.env, {
      audit_id: "audit_setup_grok_works",
      key_id: String(issued!.id),
      credential_id: "sub_grok_test",
      plan_id: "grok.responses",
      user_id: user.user.id,
      status: "ok",
      upstream_status: 200,
      usage_observer: "responses",
      usage_capture: null
    }, new Date("2026-06-24T00:01:00.000Z"));
    const nextPage = await admin(fixture, `https://admin.example.test/admin?view=people&person=${user.user.id}&key=${issued!.id}&task=configure-client`, { method: "GET" });
    const nextHtml = await nextPage.text();
    expect(nextHtml).not.toContain('data-one-time-key="true"');
    expect(nextHtml).not.toContain('data-created-token="true"');
    expect(nextHtml).toContain('data-action="create-setup-package"');
    const heldPage = await admin(fixture, `https://admin.example.test/admin?view=people&person=${user.user.id}&key=${issued!.id}&task=configure-held-key`, { method: "GET" });
    expect(await heldPage.text()).toContain('data-client-verification="grok" data-result="works"');
    const modelOnly = await admin(fixture, `https://admin.example.test/admin?view=people&person=${modelOnlyUser.user.id}&key=${modelOnlyKey.key.id}&task=configure-held-key`, { method: "GET" });
    expect(await modelOnly.text()).toContain('data-client-verification="grok" data-result="not-verified"');
  });

  it("adds a canonical organization member with a server ID and no implicit key or admin role", async () => {
    const fixture = makeFixture();
    const empty = await admin(fixture, "https://admin.example.test/admin?view=people&task=add-person", { method: "GET" });
    const emptyDoc = new JSDOM(await empty.text()).window.document;
    expect(emptyDoc.querySelector('input[name="id"]')).toBeNull();
    expect(emptyDoc.querySelector('input[name="email"]')?.hasAttribute("required")).toBe(true);
    const response = await adminForm(fixture, "https://admin.example.test/admin/ui/users", new URLSearchParams({ id: "attacker-chosen-id", email: " Alex+Work@Example.com " }));
    expect(response.status).toBe(200);
    const html = await response.text();
    const created = [...fixture.db.users.values()].find(user => user.email === "alex+work@example.com")!;
    expect(created).toMatchObject({ role: "user", status: "active", account_kind: "human" });
    expect(created.id).toMatch(/^usr_/);
    expect(fixture.db.users.has("attacker-chosen-id")).toBe(false);
    expect(new JSDOM(html).window.document.querySelector('[data-mutation-flash="user_created"]')?.textContent).toContain("alex+work@example.com");
    expect(html).toContain(`data-dashboard-url="/admin?view=people&amp;person=${created.id}"`);
    expect(fixture.db.apiKeys.size).toBe(0);
    expect(fixture.db.controlChanges).toContainEqual(expect.objectContaining({ action: "user.create", subjects: [`user:${created.id}`], actor_kind: "console" }));
    expect(html).not.toContain('data-one-time-key="true"');
    expect(html).not.toContain('action="/admin/ui/keys"');
    for (const client of ["codex", "grok", "xai"]) expect(html).toContain(`data-access-client="${client}" data-access-state="none"`);
  });
  it("issues access from the actual rendered native form, including its required key name", async () => {
    const fixture = makeFixture(); const person = await createUser(fixture, "rendered-form@example.com"); await importSharedCredential(fixture);
    const response = await admin(fixture, `https://admin.example.test/admin?view=people&person=${encodeURIComponent(person.user.id)}&section=keys&task=give-access`, {method: "GET"});
    const page = new JSDOM(await response.text());
    const form = page.window.document.querySelector('form[action="/admin/ui/keys"]');
    const client = page.window.document.querySelector('input[name="clients"][value="codex"]');
    const account = page.window.document.querySelector('select[name="codex_credential_id"]');
    if (!(form instanceof page.window.HTMLFormElement) || !(client instanceof page.window.HTMLInputElement) || !(account instanceof page.window.HTMLSelectElement)) throw new Error("Missing access form controls");
    client.checked = true; account.value = SHARED_CREDENTIAL_ID;
    const body = new URLSearchParams(); for (const [name, value] of new page.window.FormData(form)) {if (typeof value === "string") body.append(name, value);}
    expect(body.get("name")).toBe("客户端访问");
    const result = await adminForm(fixture, "https://admin.example.test/admin/ui/keys", body); expect(result.status).toBe(200); expect(fixture.db.apiKeys.size).toBe(1);
    expect(Array.from(fixture.db.apiKeys.values())[0]).toMatchObject({name: "客户端访问", user_id: person.user.id});
  });

  it("preserves invalid organization email and rejects collision or untrusted creation", async () => {
    const fixture = makeFixture();
    const url = "https://admin.example.test/admin/ui/users";
    for (const email of ["", "invalid email", "alex@example.test", "alex@notexample.com"]) {
      const response = await adminForm(fixture, url, new URLSearchParams({ email }));
      expect(response.status).toBe(400);
      const doc = new JSDOM(await response.text()).window.document;
      expect(doc.querySelector('[role="alert"]')).not.toBeNull();
      expect(doc.querySelector('input[name="email"]')?.getAttribute("value")).toBe(email);
      expect([...fixture.db.users.values()].filter(user => user.id !== "usr_dashboard_admin")).toHaveLength(0);
    }
    await adminForm(fixture, url, new URLSearchParams({ email: "alex@example.com" }));
    // A refused creation keeps the list it was opened from; the defaults tab has no creation of its own.
    for (const [from, list] of [["kind=service&q=build", "kind=service&q=build"], ["tab=defaults", ""]] as const) {
      const kept = await adminForm(fixture, url, new URLSearchParams({ email: "alex@example.com", return: `/admin?view=people&${from}` }));
      const page = new URL(new JSDOM(await kept.text()).window.document.querySelector("main")!.getAttribute("data-dashboard-url")!, url);
      expect(page.searchParams.get("task")).toBe("add-person");
      expect(page.searchParams.get("tab")).toBeNull();
      for (const [field, value] of new URLSearchParams(list)) expect(page.searchParams.get(field)).toBe(value);
    }
    const duplicate = await adminForm(fixture, url, new URLSearchParams({ email: " ALEX@Example.com " }));
    expect(duplicate.status).toBe(409);
    const html = await duplicate.text();
    expect(new JSDOM(html).window.document.querySelector('[role=alert][data-error-code="email_conflict"]')?.textContent).toBeTruthy();
    expect(fixture.db.controlChanges.filter(row => row.action === "user.create")).toHaveLength(1);
    const crossOrigin = await adminForm(fixture, url, new URLSearchParams({ email: "untrusted@example.com" }), { Origin: "https://untrusted.example.test" });
    expect(crossOrigin.status).toBe(403);
    const denied = await handleRequest(new Request(url, { method: "POST", headers: { Authorization: "Bearer admin-secret", "Content-Type": "application/x-www-form-urlencoded" }, body: "email=untrusted@example.com" }), fixture.env, fixture.ctx, fixture.deps);
    expect(denied.status).toBe(403);
    expect([...fixture.db.users.values()].some(user => user.email === "untrusted@example.com")).toBe(false);
  });

  it("returns binding and revocation to the exact key with fresh state and preserved list context", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "key-detail@example.com");
    const key = await createKey(fixture, user.user.id, ["surface:codex"]);
    const person = encodeURIComponent(user.user.id);
    const returnTo = `/admin?view=people&person=${person}&key=${key.key.id}&q=missing`;
    const binding = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${key.key.id}/credential-bindings/codex`, new URLSearchParams({ credential_id: SHARED_CREDENTIAL_ID, return: returnTo }));
    expect(binding.status).toBe(200);
    const boundHtml = await binding.text();
    expect(boundHtml).toContain(`data-key-detail="${key.key.id}"`);
    expect(boundHtml).toContain('data-dashboard-mutation="credential_binding"');
    const bindingNotice = new JSDOM(boundHtml).window.document.querySelector('[data-mutation-flash="credential_binding"]');
    expect(bindingNotice?.getAttribute("data-surface-grant")).toBe("surface:codex");
    expect(boundHtml).not.toContain('data-mutation-flash="credential_refreshed"');
    expect(boundHtml).not.toContain('range=30d');
    expect(boundHtml).toContain('q=missing');
    expect(new JSDOM(boundHtml).window.document.querySelector('select[name="credential_id"] option[selected]')?.getAttribute("value")).toBe(SHARED_CREDENTIAL_ID);
    const revoked = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${key.key.id}/revoke`, new URLSearchParams({ confirm: "1", return: returnTo }));
    expect(revoked.status).toBe(200);
    const revokedHtml = await revoked.text();
    expect(revokedHtml).toContain(`data-key-detail="${key.key.id}"`);
    expect(new JSDOM(revokedHtml).window.document.querySelector<HTMLElement>('[data-key-detail]')?.dataset.keyState).toBe('revoked');
    expect(revokedHtml).not.toContain('data-action="replace-key"');
    expect(revokedHtml).not.toContain('data-action="revoke-key"');
    expect(fixture.db.apiKeys.get(key.key.id)?.status).toBe("revoked");
  });

  it("returns a replacement package to the original person's Keys context without revoking the old key", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "replacement-context@example.com");
    const key = await createKey(fixture, user.user.id, ["surface:codex"]);
    await importSharedCredential(fixture);
    const person = encodeURIComponent(user.user.id);
    const returnTo = `/admin?view=people&person=${person}&task=configure-client&key=${key.key.id}&q=person`;
    const result = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${key.key.id}/replace`, new URLSearchParams({ confirm: "1", return: returnTo }));
    expect(result.status).toBe(200);
    const html = await result.text();
    expect(html).toContain('data-dashboard-mutation="key_replacement_created"');
    expect(html).toContain('data-one-time-key');
    // The old key's account opens on its keys tab, keeping the list context.
    expect(html).toContain(`href="/admin?view=people&amp;person=${person}&amp;section=keys&amp;q=person"`);
    const replacement = [...fixture.db.apiKeys.values()].find(candidate => candidate.user_id === user.user.id && candidate.id !== key.key.id)!;
    expect(html).toContain(`data-dashboard-url="/admin?view=people&amp;person=${person}&amp;key=${replacement.id}"`);
    expect(fixture.db.apiKeys.get(key.key.id)?.status).toBe("active");
    expect([...fixture.db.apiKeys.values()].filter(candidate => candidate.user_id === user.user.id && candidate.status === "active")).toHaveLength(2);
  });

  it("returns an expired-source native replacement without claiming the old secret is live", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "expired-replacement@example.com");
    const key = await createKey(fixture, user.user.id, ["surface:codex"]);
    await importSharedCredential(fixture);
    await fixture.env.DB.prepare("UPDATE api_keys SET expires_at = ? WHERE id = ?").bind("2020-01-01T00:00:00.000Z", key.key.id).run();
    const response = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${key.key.id}/replace`, new URLSearchParams({confirm:"1"}));
    expect(response.status).toBe(200);
    const html=await response.text();
    expect(html.includes('data-replacement-overlap="false"')).toBe(true);
    expect(html.includes("不会因为这次更换恢复有效")).toBe(true);
    expect(html.includes("在到期或撤销前仍然有效")).toBe(false);
    expect(fixture.db.apiKeys.get(key.key.id)?.expires_at).toBe("2020-01-01T00:00:00.000Z");
    expect([...fixture.db.apiKeys.values()].filter(candidate=>candidate.user_id===user.user.id)).toHaveLength(2);
  });

  it("reads the result page after the write, so it lists the change just made", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "slow-replacement@example.com");
    const key = await createKey(fixture, user.user.id, ["surface:codex"]);
    await importSharedCredential(fixture);
    let tick = fixture.deps.now().getTime();
    fixture.deps.now = () => new Date(tick += 10);
    const response = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${key.key.id}/replace`, new URLSearchParams({confirm:"1"}));
    expect(response.status).toBe(200);
    expect((await response.text()).includes('data-action="key.replace.create"')).toBe(true);
  });

  it("keeps a rejected replacement on the configure task it was submitted from", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "rejected-replacement@example.com");
    const key = await createKey(fixture, user.user.id, ["surface:codex"]);
    await importSharedCredential(fixture);
    const person = encodeURIComponent(user.user.id);
    const task = `/admin?view=people&person=${person}&task=configure-client&key=${key.key.id}`;
    const page = await (await admin(fixture, `https://admin.example.test${task}`, { method: "GET" })).text();
    const keyReturn = new JSDOM(page).window.document.querySelector<HTMLInputElement>('form[data-action="create-setup-package"] input[name="return"]')?.value;
    expect(keyReturn).toBe(task);
    const response = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${key.key.id}/replace`,
      new URLSearchParams({confirm: "1", return: keyReturn!, expires_at_utc: "2020-01-01T00:00"}));
    expect(response.status).toBe(400);
    const html = await response.text();
    expect(html).toContain(`data-dashboard-url="${task.replaceAll("&", "&amp;")}"`);
    expect(html).toContain('data-action="create-setup-package"');
    expect([...fixture.db.apiKeys.values()].filter(candidate => candidate.user_id === user.user.id)).toHaveLength(1);
  });

  it.each(["valid", "external", "foreign-key", "foreign-person", "no-task", "page", "path"])("opens the replacement key and validates the old key's return context: %s", async variant => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "setup-return@example.com");
    const key = await createKey(fixture, user.user.id, ["surface:codex"]);
    await importSharedCredential(fixture);
    await importSharedCredential(fixture);
    const person = encodeURIComponent(user.user.id);
    // The replacement form submits the configure-client task address of the old key.
    const context = new URL(`https://admin.example.test/admin?view=people&person=${person}&task=configure-client&key=${key.key.id}&q=absent&page=3`);
    if (variant === "external") context.hostname = "other.example.test";
    if (variant === "foreign-key") context.searchParams.set("key", "other");
    if (variant === "foreign-person") context.searchParams.set("person", "other");
    if (variant === "no-task") context.searchParams.delete("task");
    if (variant === "page") context.searchParams.set("page", "0");
    if (variant === "path") context.pathname = "/admin/ui/keys";
    const response = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${key.key.id}/replace`, new URLSearchParams({confirm:"1",return:variant === "external" ? context.href : `${context.pathname}${context.search}`}));
    expect(response.status).toBe(200);
    const html = await response.text();
    const canonical = new URL(html.match(/data-dashboard-url="([^"]+)"/)![1]!.replaceAll("&amp;", "&"), "https://admin.example.test");
    const replacement = [...fixture.db.apiKeys.values()].find(candidate => candidate.user_id === user.user.id && candidate.id !== key.key.id)!;
    // The new key opens on its own page; the old key's address keeps a valid list context only.
    expect(Object.fromEntries(canonical.searchParams)).toEqual({ view: "people", person: user.user.id, key: replacement.id });
    const accepted = variant === "valid";
    expect(html).toContain(`data-key-detail="${replacement.id}"`);
    expect(html).not.toContain('data-action="create-setup-package"');
    expect(html).not.toContain('data-result="works"');
    const overlap = html.match(/data-replacement-overlap="true"[\s\S]*?<\/p>/)![0];
    const previous = new URL(overlap.match(/href="([^"]+)"/)![1]!.replaceAll("&amp;", "&"), "https://admin.example.test");
    expect(previous.pathname).toBe("/admin");
    expect(previous.searchParams.get("view")).toBe("people");
    expect(previous.searchParams.get("person")).toBe(user.user.id);
    expect(previous.searchParams.get("key")).toBe(key.key.id);
    expect(previous.searchParams.get("q")).toBe(accepted ? "absent" : null);
    expect(previous.searchParams.get("page")).toBe(accepted ? "3" : null);
    expect(fixture.db.apiKeys.get(key.key.id)?.status).toBe("active");
    expect(replacement.status).toBe("active");
  });

  it("ignores a forged key return address without losing a confirmed binding result", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "key-return@example.com");
    const key = await createKey(fixture, user.user.id, ["surface:codex"]);
    const person = encodeURIComponent(user.user.id);
    const good = `/admin?view=people&person=${person}&key=${key.key.id}`;
    for (const forged of [`https://other.example.test${good}`, good.replace(`key=${key.key.id}`, "key=another"), good.replace(`person=${person}`, "person=another"), `${good}&task=give-access`, `${good}&page=0`, good.replace("/admin?", "/admin/ui/keys?")]) {
      const result = await adminForm(fixture, `https://admin.example.test/admin/ui/keys/${key.key.id}/credential-bindings/codex`, new URLSearchParams({ credential_id: SHARED_CREDENTIAL_ID, return: forged }));
      expect(result.status).toBe(200);
      const html = await result.text();
      expect(html).toContain('data-dashboard-mutation="credential_binding"');
      // A forged return falls back to the bound key's own page, never another object's.
      expect(html).toContain(`data-dashboard-url="/admin?view=people&amp;person=${person}&amp;key=${key.key.id}"`);
      expect(html).toContain(`data-key-detail="${key.key.id}"`);
    }
  });

  it("returns person and key mutations to the same selected object and refreshes by GET", async () => {
    const fixture = makeFixture();
    const id = "Alex & Morgan / 团队";
    seedUser(fixture.db, { id, email: "alex.morgan@example.com" });
    const encoded = encodeURIComponent(id);
    fixture.db.ensureCredentialsForScopes(["surface:codex"]);
    const issued = await adminForm(fixture, "https://admin.example.test/admin/ui/keys", new URLSearchParams({ user_id: id, name: "Board key", clients: "codex", codex_credential_id: SHARED_CREDENTIAL_ID }));
    expect(issued.status).toBe(200);
    const key = { key: { id: String([...fixture.db.apiKeys.values()].find(row => row.user_id === id)!.id) } };
    const canonical = `/admin?view=people&amp;person=${encoded}`;
    // A person's result opens the person; a key's result opens that key of the same person.
    const keyPage = `${canonical}&amp;key=${key.key.id}`;
    const mutations = [
      [`users/${encoded}/status`, { status: "disabled", confirm: "1" }, canonical, 'data-person-detail="Alex &amp; Morgan / 团队"'],
      [`users/${encoded}/credits/codex`, { monthly_allowance: "10", expected_source: "organization", expected_mode: "limited", expected_monthly_allowance: "1000000", confirm: "1" }, canonical, 'data-person-detail="Alex &amp; Morgan / 团队"'],
      [`keys/${key.key.id}/credential-bindings/codex`, { credential_id: SHARED_CREDENTIAL_ID }, keyPage, `data-key-detail="${key.key.id}"`],
      [`keys/${key.key.id}/revoke`, { confirm: "1" }, keyPage, `data-key-detail="${key.key.id}"`]
    ] as const;
    // The console refuses an allowance change that does not say which policy it was opened with, or names an outdated one.
    const allowance = (expected: Record<string, string>) => adminForm(fixture, `https://admin.example.test/admin/ui/users/${encoded}/credits/codex`, new URLSearchParams({ monthly_allowance: "10", confirm: "1", ...expected }));
    expect((await allowance({})).status).toBe(400);
    expect((await allowance({ expected_source: "organization", expected_mode: "limited", expected_monthly_allowance: "7" })).status).toBe(409);
    for (const [path, values, page, detail] of mutations) {
      const result = await adminForm(fixture, `https://admin.example.test/admin/ui/${path}`, new URLSearchParams(values));
      expect(result.status, path).toBe(200);
      const html = await result.text();
      expect(html).toContain(`data-dashboard-url="${page}"`);
      expect(html).toContain(detail);
      const refreshed = await admin(fixture, `https://admin.example.test/admin?view=people&person=${encoded}`, { method: "GET" });
      expect(refreshed.status).toBe(200);
      expect(await refreshed.text()).not.toContain('data-dashboard-mutation="');
    }
    expect(fixture.db.apiKeys.get(key.key.id)?.status).toBe("revoked");
    expect(fixture.db.users.get(id)?.status).toBe("disabled");
  });

  it("board can disable and enable users with audit", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "board-user@example.com");

    expect(fixture.db.users.get(user.user.id)?.status).toBe("active");

    const unconfirmed = await adminForm(fixture, `https://admin.example.test/admin/ui/users/${user.user.id}/status`, new URLSearchParams({ status: "disabled" }));
    expect(unconfirmed.status).toBe(400);
    await expect(unconfirmed.json()).resolves.toMatchObject({ error: { code: "confirm_required" } });
    expect(fixture.db.users.get(user.user.id)?.status).toBe("active");

    const disabled = await adminForm(fixture, `https://admin.example.test/admin/ui/users/${user.user.id}/status`, new URLSearchParams({ status: "disabled", confirm: "1" }));
    expect(disabled.status).toBe(200);
    expect(await disabled.text()).toContain('data-dashboard-mutation="user_status"');
    expect(fixture.db.users.get(user.user.id)?.status).toBe("disabled");
    const disableAudit = fixture.db.controlChanges.find((row) => row.action === "user.disable");
    expect(disableAudit).toMatchObject({ subjects: [`user:${user.user.id}`], actor_kind: "console", result: "ok" });
    expect(JSON.parse(String(disableAudit?.meta))).toMatchObject({ previous_status: "active", status: "disabled" });

    const enabled = await adminForm(fixture, `https://admin.example.test/admin/ui/users/${user.user.id}/status`, new URLSearchParams({ status: "active", confirm: "1" }));
    expect(enabled.status).toBe(200);
    expect(await enabled.text()).toContain('data-dashboard-mutation="user_status"');
    expect(fixture.db.users.get(user.user.id)?.status).toBe("active");
    expect(fixture.db.controlChanges.some((row) => row.action === "user.enable")).toBe(true);
  });

  it("sets, reads, renders, and removes one user Surface Credit allowance", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "credit-policy@example.com");

    const set = await admin(
      fixture,
      `https://api.trustedtunnel.app/admin/users/${user.user.id}/credits/grok`,
      { method: "PUT", body: { monthly_allowance: 2 } }
    );
    expect(set.status).toBe(200);
    await expect(set.json()).resolves.toMatchObject({
      state: {
        user_id: user.user.id,
        surface_grant: "surface:grok",
        monthly_allowance: 2,
        consumed_credits: 0,
        remaining_credits: 2
      }
    });

    const read = await admin(
      fixture,
      `https://api.trustedtunnel.app/admin/users/${user.user.id}/credits`,
      { method: "GET" }
    );
    const readBody = await read.json() as { states: Array<{ surface_grant: string; monthly_allowance: number; source: string }> };
    expect(readBody.states).toHaveLength(3);
    expect(readBody.states).toEqual(expect.arrayContaining([
      expect.objectContaining({ surface_grant: "surface:grok", monthly_allowance: 2, source: "personal" })
    ]));

    const access = await admin(fixture, `https://admin.example.test/admin?view=people&person=${user.user.id}`, { method: "GET" });
    const html = await access.text();
    const grokCredit = (page: string) => [...new JSDOM(page).window.document.querySelectorAll('[data-credit-surface="grok"] [data-credit-source] > p:first-child')].map(node=>node.textContent);
    expect(grokCredit(html)).toEqual(['0 / 2']);

    seedCreditUsage(fixture.db, { user_id: user.user.id, surface_grant: "surface:grok", period_start: "2026-06-01", consumed_credits: 1 });
    const usedAccess = await admin(
      fixture,
      `https://admin.example.test/admin?view=people&person=${user.user.id}`,
      { method: "GET" }
    );
    const usedHtml = await usedAccess.text();
    expect(grokCredit(usedHtml)).toEqual(['1 / 2']);

    const removed = await admin(
      fixture,
      `https://api.trustedtunnel.app/admin/users/${user.user.id}/credits/grok`,
      { method: "DELETE" }
    );
    const removedBody = await removed.json();
    expect(removedBody).toMatchObject({
      deleted: true,
      state: { source: "organization", monthly_allowance: 1000000, consumed_credits: 1 }
    });
    expect(JSON.stringify(removedBody)).not.toContain("unlimited");
    expect(fixture.db.controlChanges.map((row) => row.action)).toEqual(expect.arrayContaining([
      "credit_policy.set",
      "credit_policy.delete"
    ]));
  });

  it("board ChatGPT Auth lifecycle: absent Connect, authorizing strip, forbidden chrome", async () => {
    const fixture = makeFixture();
    fixture.db.ensureCredentialsForScopes(["surface:codex"]);

    const blockedImport = await adminForm(fixture, "https://admin.example.test/admin/ui/credentials/shared_default/import",
      new URLSearchParams({ confirm: "1", access_token: "should-not-work" }));
    expect([404, 405]).toContain(blockedImport.status);

    const accountsPage = await admin(fixture, "https://admin.example.test/admin?view=credentials&credential=chatgpt%3Ashared_default", { method: "GET" });
    const html = await accountsPage.text();
    expect(html).toContain('data-auth-management="lifecycle"');
    expect(html).toContain('data-mgmt-state="absent"');
    expect(html).toContain('data-action="oauth-chatgpt-start"');
    expect(html).toContain(">连接<");
    // Limits belong to the exact selected ChatGPT credential, on its 上游用量与限制 tab.
    expect(html).toContain('data-capability-source="chatgpt"');
    const limits = await (await admin(fixture, "https://admin.example.test/admin?view=credentials&credential=chatgpt%3Ashared_default&section=limits", { method: "GET" })).text();
    expect(new JSDOM(limits).window.document.querySelector('[data-credential-detail="chatgpt:shared_default"] [data-chatgpt-upstream="true"]')?.getAttribute("data-credential-id")).toBe(SHARED_CREDENTIAL_ID);
    expect(html).not.toMatch(/sk-[a-zA-Z0-9]{10,}/);
    expect(html).not.toMatch(/eyJ[a-zA-Z0-9_-]{20,}\./);

    const formStart = await adminForm(
      fixture,
      "https://admin.example.test/admin/ui/credentials/shared_default/oauth/start",
      new URLSearchParams()
    );
    expect(formStart.status).toBe(200);
    expect(formStart.headers.get("Content-Type")).toContain("text/html");
    expect(formStart.headers.get("Content-Security-Policy") ?? "").toContain("form-action 'self'");
    const formHtml = await formStart.text();
    expect(formHtml).toContain('data-mgmt-state="authorizing"');
    expect(formHtml).toContain('data-oauth-pending="true"');
    expect(formHtml).toContain('data-authorizing="true"');
    expect(formHtml).toContain(">打开登录<");
    expect(formHtml).toContain(">保存回调地址<");
    expect(formHtml).toContain(">取消<");
    expect(formHtml).toContain('data-action="oauth-cancel"');
    expect(formHtml).toContain("auth.openai.com/oauth/authorize");
    // Guidance sits in the authorizing strip beside the callout form.
    expect(new JSDOM(formHtml).window.document.querySelector('[data-authorizing="true"] [role="status"]')?.textContent?.trim()).toBeTruthy();
    expect(fixture.db.controlChanges.some((row) => row.action === "credential.chatgpt_oauth_start")).toBe(true);
  });

  it("does not complete a ChatGPT OAuth session into another credential", async () => {
    const fixture = makeFixture();
    fixture.db.ensureCredentialsForScopes(["surface:codex"]);
    const created = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials", {
      method: "POST",
      body: { capability_source: "chatgpt", label: "Second ChatGPT" }
    });
    const second = await created.json() as { credential: { id: string } };
    const started = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials/shared_default/oauth/start", {
      method: "POST",
      body: {}
    });
    const pending = await started.json() as { session_id: string; authorize_url: string };
    const state = new URL(pending.authorize_url).searchParams.get("state");

    const wrongAccount = await admin(
      fixture,
      `https://api.trustedtunnel.app/admin/credentials/${second.credential.id}/oauth/complete`,
      {
        method: "POST",
        body: { session_id: pending.session_id, state, code: "test-code" }
      }
    );
    expect(wrongAccount.status).toBe(400);
    await expect(wrongAccount.json()).resolves.toMatchObject({ error: { code: "oauth_credential_mismatch" } });
  });

  it("board ChatGPT active: Refresh, Reconnect, Disconnect", async () => {
    const fixture = makeFixture();
    setSharedCredential(fixture, {
      status: "active",
      upstream_email: "op@example.com",
      upstream_account_id: "acct_test",
      expires_at: "2026-08-01T06:08:02.000Z",
      last_refresh_at: "2026-07-22T06:08:00.000Z"
    });

    const page = await admin(fixture, "https://admin.example.test/admin?view=credentials&credential=chatgpt%3Ashared_default", { method: "GET" });
    const html = await page.text();
    expect(html).toContain('data-mgmt-state="active"');
    expect(html).toContain('data-action="refresh-chatgpt"');
    expect(html).toContain('data-action="oauth-chatgpt-start"');
    expect(html).toContain('data-action="logout-chatgpt"');
    expect(html).toContain(">刷新连接<");
    expect(html).toContain(">重新连接<");
    expect(html).toContain(">断开<");
    // The upstream account identifies the connection beside its name, on every tab.
    expect(new JSDOM(html).window.document.querySelector(".page-head .identity")?.textContent).toContain("op@example.com");
    const state = new JSDOM(html).window.document.querySelector('[data-credential-detail="chatgpt:shared_default"] [data-credential-status]');
    expect(state?.textContent).toBe("已连接");
    // Identity and status are shown together once per credential, beside its own actions.
    expect(state?.closest("[data-tone]")?.getAttribute("data-tone")).toBe("ok");
    expect(html).toContain('data-capability-source="chatgpt"');
    expect(html).toContain('data-credential-detail="chatgpt:shared_default"');
    // Limits are a tab of the selected credential.
    expect(html).toContain('href="/admin?view=credentials&amp;credential=chatgpt%3Ashared_default&amp;section=usage"');

    const logout = await adminForm(
      fixture,
      "https://admin.example.test/admin/ui/credentials/shared_default/logout",
      new URLSearchParams({ confirm: "1" })
    );
    expect(logout.status).toBe(200);
    const logoutHtml = await logout.text();
    expect(logoutHtml).toContain('data-mutation-flash="credential_disconnected"');
    expect(logoutHtml).toContain('data-token-cleanup="cleared"');
    expect(fixture.db.credentials.get("shared_default")?.status).toBe("revoked");
    expect(fixture.db.controlChanges.some((row) => row.action === "credential.disconnect")).toBe(true);
  });

  it("board can add an independent Grok credential", async () => {
    const fixture = makeFixture();
    const response = await adminForm(
      fixture,
      "https://admin.example.test/admin/ui/credentials",
      new URLSearchParams({
        capability_source: "grok",
        label: "Second Grok credential"
      })
    );

    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('data-mutation-flash="credential_created"');
    expect(html).toContain("Second Grok credential");
    expect([...fixture.db.credentials.values()]).toHaveLength(1);
  });

  it.each(["chatgpt", "grok"])("keeps every %s credential form result on its exact credential and linked-key page", async source => {
    const fixture = makeFixture();
    const originalFetch = fixture.deps.fetch;
    fixture.deps.fetch = (async (input, init) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/token")) return Response.json({ access_token: "synthetic-access", refresh_token: "synthetic-refresh", token_type: "Bearer", expires_in: 3600 });
      return originalFetch(input, init);
    }) as typeof fetch;
    const base = "https://admin.example.test/admin/ui/credentials";
    const created = await adminForm(fixture, base, new URLSearchParams({ label: "Exact credential", capability_source: source, return: "/admin?view=credentials&task=add-credential" }));
    expect(created.status).toBe(200);
    const createdHtml = await created.text();
    const selected = createdHtml.match(/data-credential-detail="([^"]+)"/)?.[1];
    expect(selected).toMatch(new RegExp(`^${source}:`));
    const id = selected!.slice(source.length + 1);
    // A new connection opens on its own page; later forms return to the linked-key page they name.
    expect(createdHtml).toContain(`data-dashboard-url="/admin?view=credentials&amp;credential=${encodeURIComponent(selected!)}"`);
    const canonical = `/admin?view=credentials&amp;credential=${encodeURIComponent(selected!)}&amp;page=2`;
    const returnTo = canonical.replaceAll("&amp;", "&");
    expect(createdHtml).toContain('data-mgmt-state="absent"');

    const started = await adminForm(fixture, `${base}/${id}/oauth/start`, new URLSearchParams({ return: returnTo }));
    expect(started.status).toBe(200);
    const pending = await started.text();
    expect(pending).toContain(`data-dashboard-url="${canonical}"`);
    const session = pending.match(/name="session_id" value="([^"]+)"/)?.[1];
    const open = pending.match(/<a\b[^>]*data-oauth-open="true"[^>]*>/)?.[0] ?? "";
    const loginUrl = open.match(/href="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&");
    expect(session).toBeDefined();
    expect(loginUrl).toBeDefined();
    const cancel = pending.match(/<a\b[^>]*data-action="oauth-cancel"[^>]*>/)?.[0] ?? "";
    const cancelPath = cancel.match(/href="([^"]+)"/)?.[1]?.replace(/&amp;/g, "&");
    expect(cancelPath).toBeDefined();
    expect([...new URL(cancelPath!, base).searchParams]).toEqual([...new URL(canonical.replace(/&amp;/g, "&"), base).searchParams]);
    const completed = await adminForm(fixture, `${base}/${id}/oauth/complete`, new URLSearchParams({ confirm: "1", session_id: session!, state: new URL(loginUrl!).searchParams.get("state")!, code: "synthetic-code", return: returnTo }));
    expect(completed.status).toBe(200);
    const completeHtml = await completed.text();
    expect(completeHtml).toContain(`data-dashboard-url="${canonical}"`);
    expect(completeHtml).toContain('data-mutation-flash="credential_imported"');
    expect(completeHtml).toContain(`data-capability-source="${source}"`);
    expect(completeHtml).not.toContain('data-oauth-pending="true"');

    for (const operation of ["refresh", "logout"]) {
      const result = await adminForm(fixture, `${base}/${id}/${operation}`, new URLSearchParams({ confirm: "1", return: returnTo }));
      expect(result.status).toBe(200);
      const html = await result.text();
      expect(html).toContain(`data-dashboard-url="${canonical}"`);
      expect(html).toContain(`data-credential-detail="${selected}"`);
      if (operation === "logout") expect(html).toContain('data-mgmt-state="revoked"');
    }
  });

  it.each(["chatgpt", "grok"])("shows a refused %s sign-in on its connection as not connected", async source => {
    const fixture = makeFixture();
    const base = "https://admin.example.test/admin/ui/credentials";
    const created = await (await adminForm(fixture, base, new URLSearchParams({ label: "Refused", capability_source: source }))).text();
    const selected = created.match(/data-credential-detail="([^"]+)"/)![1]!;
    const id = selected.slice(source.length + 1);
    const pending = new JSDOM(await (await adminForm(fixture, `${base}/${id}/oauth/start`, new URLSearchParams())).text()).window.document;
    const session = pending.querySelector('input[name="session_id"]')!.getAttribute("value")!;
    const state = new URL(pending.querySelector('[data-oauth-open="true"]')!.getAttribute("href")!).searchParams.get("state")!;
    fixture.deps.fetch = (async () => new Response("synthetic provider detail", { status: 400 })) as typeof fetch;
    const refused = await adminForm(fixture, `${base}/${id}/oauth/complete`, new URLSearchParams({ confirm: "1", session_id: session, state, code: "synthetic-code" }));
    expect(refused.status).toBe(502);
    const html = await refused.text();
    const page = new JSDOM(html).window.document;
    expect(page.querySelector('[data-dashboard-mutation="credential_task_error"]')).not.toBeNull();
    expect(page.querySelector("[data-error-code]")?.getAttribute("data-error-code")).toBe(`${source}_oauth_exchange_failed`);
    expect(page.querySelector(`[data-credential-detail="${selected}"]`)).not.toBeNull();
    // The sign-in on screen is still open, and a link to the current state would end it.
    expect(page.querySelector("[data-rejected-read]")).toBeNull();
    expect(html).not.toMatch(/synthetic-code|synthetic provider detail/);
    expect(fixture.db.controlChanges.some(row => String(row.action).endsWith("oauth_complete"))).toBe(false);
  });

  it("keeps a completed credential creation visible when subsequent credential-list reads fail", async () => {
    // The creation's own audit write is its last step; every credentials read after it fails.
    let failure: ReadFailure | undefined;
    const fixture = makeFixture({
      beforeRun: sql => {
        if (sql.includes("INSERT INTO control_changes")) failure ??= fixture.db.failReads("credentials");
      }
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());
    const result = await adminForm(fixture, "https://admin.example.test/admin/ui/credentials", new URLSearchParams({
      label: "Created before read failure", capability_source: "grok", return: "/admin?view=credentials&task=add-credential"
    }));
    expect(failure?.fired).toBeGreaterThan(0);
    expect(result.status).toBe(503);
    const html = await result.text();
    const credential = [...fixture.db.credentials.values()][0];
    expect(credential).toBeDefined();
    expect(html).toContain('data-mutation-flash="credential_created"');
    expect(html).toContain("data-dashboard-unavailable");
    expect(html).toContain(`data-dashboard-url="/admin?view=credentials&amp;credential=grok%3A${credential.id}"`);
  });

  it.each(["/admin?view=credentials&credential=chatgpt%3Aanother&page=2", "/admin?view=credentials&page=0", "https://evil.test/admin?view=credentials", "/admin?view=people"])("ignores a return that is not the new connection's page after a confirmed creation: %s", async returnTo => {
    const fixture = makeFixture();
    const result = await adminForm(fixture, "https://admin.example.test/admin/ui/credentials", new URLSearchParams({
      label: "Range check", capability_source: "chatgpt", return: returnTo
    }));
    expect(result.status).toBe(200);
    const html = await result.text();
    expect(html).toContain('data-mutation-flash="credential_created"');
    // The result opens on the new connection's own page.
    const returned = new URL(html.match(/data-dashboard-url="([^"]+)"/)![1]!.replaceAll("&amp;", "&"), "https://admin.example.test");
    expect([...returned.searchParams.keys()]).toEqual(["view", "credential"]);
    expect(returned.searchParams.get("credential")).toMatch(/^chatgpt:/);
    expect(html).not.toContain("data-error-code=");
    expect(html).toContain(`name="return" value="/admin?view=credentials&amp;credential=${encodeURIComponent(returned.searchParams.get("credential")!)}"`);
    expect(html).not.toContain('name="return_q"');
  });

  it("refreshes a credential without changing or revoking any end-user key", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "refresh-is-safe@example.com");
    const key = await createKey(fixture, user.user.id, ["surface:codex"]);
    await importSharedCredential(fixture);
    fixture.tokenAuthority.savedToken!.refresh_token = "refresh_token";
    const before = structuredClone(fixture.db.apiKeys.get(key.key.id));

    const refreshed = await adminForm(fixture, "https://admin.example.test/admin/ui/credentials/shared_default/refresh", new URLSearchParams({ confirm: "1" }));

    expect(refreshed.status).toBe(200);
    expect(await refreshed.text()).toContain('data-mutation-flash="credential_refreshed"');
    expect(fixture.db.apiKeys.size).toBe(1);
    expect(fixture.db.apiKeys.get(key.key.id)).toEqual(before);
    const models = await handleRequest(new Request("https://api.trustedtunnel.app/v1/models", {
      headers: { Authorization: `Bearer ${key.api_key}` }
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(models.status).toBe(200);
  });

  it("renders a Grok refresh failure on its connection like a ChatGPT one", async () => {
    const fixture = makeFixture();
    fixture.db.ensureCredentialsForScopes(["surface:grok"]);
    fixture.db.updateCredentialStatus("sub_grok_test", "active", "2020-01-01T00:00:00.000Z");

    const refreshed = await adminForm(fixture, "https://admin.example.test/admin/ui/credentials/sub_grok_test/refresh", new URLSearchParams({ confirm: "1" }));

    expect(refreshed.status).toBe(401);
    const html = await refreshed.text();
    expect(html).toContain('data-mutation-flash="credential_refresh_error"');
    expect(html).toContain('data-error-code="missing_credential_token"');
  });

  it("board ChatGPT reauth_required shows Reconnect primary", async () => {
    const fixture = makeFixture();
    setSharedCredential(fixture, {
      status: "reauth_required",
      upstream_email: "stale@example.com",
      upstream_account_id: null,
      expires_at: null,
      last_refresh_at: null
    });
    const page = await admin(fixture, "https://admin.example.test/admin?view=credentials&credential=chatgpt%3Ashared_default", { method: "GET" });
    const html = await page.text();
    expect(html).toContain('data-mgmt-state="reauth_required"');
    expect(html).toContain('data-mgmt-actions="reauth logout"');
    expect(html).toContain(">重新连接<");
    expect(html).toContain(">断开<");
    expect(html).not.toContain('data-action="refresh-chatgpt"');
  });

  it("board Grok confirmations preserve quoted labels without inline code", async () => {
    const fixture = makeFixture();
    const created = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials", {
      method: "POST",
      body: {
        capability_source: "grok",
        label: `prod "mirror" x"><img src=x onerror=alert(1)>`
      }
    });
    expect(created.status).toBe(201);
    const { credential } = await created.json() as { credential: { id: string } };
    fixture.db.updateCredentialStatus(credential.id, "active", "2026-08-01T00:00:00.000Z");
    const page = await admin(fixture, `https://admin.example.test/admin?view=credentials&credential=${encodeURIComponent("grok:"+credential.id)}`, { method: "GET" });
    const html = await page.text();
    expect(html).toContain('data-action="logout-grok"');
    // Confirmation data stays text, with no inline event handler or HTML injection.
    expect(html).not.toContain(" onsubmit=");
    expect(html).not.toContain("<img src=x");
    expect(html).toContain('data-confirmation="断开 Grok');
    const fallback = html.match(/data-confirmation-fallback[\s\S]{0,180}/)?.[0] ?? "";
    expect(fallback).toContain('type="checkbox"');
    expect(fallback).toContain("required");
    expect(html).toContain("&quot;");
    // Label still visible as text (escaped).
    expect(html).toContain("prod &quot;mirror&quot;");
  });

  it("board Grok Auth lifecycle: Connect, authorizing, logout", async () => {
    const fixture = makeFixture();
    const created = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials", {
      method: "POST",
      body: { capability_source: "grok", label: "grok-prod" }
    });
    expect(created.status).toBe(201);
    const { credential } = await created.json() as { credential: { id: string } };

    const blockedImport = await adminForm(fixture, `https://admin.example.test/admin/ui/credentials/${credential.id}/import`,
      new URLSearchParams({ confirm: "1", session: "{}" }));
    expect([404, 405]).toContain(blockedImport.status);

    const page = await admin(fixture, `https://admin.example.test/admin?view=credentials&credential=${encodeURIComponent("grok:"+credential.id)}`, { method: "GET" });
    const html = await page.text();
    expect(html).toContain('data-capability-source="grok"');
    expect(html).toContain('data-action="oauth-grok-start"');
    expect(html).toContain(">连接<");

    const formStart = await adminForm(
      fixture,
      `https://admin.example.test/admin/ui/credentials/${credential.id}/oauth/start`,
      new URLSearchParams()
    );
    expect(formStart.status).toBe(200);
    const formHtml = await formStart.text();
    expect(formHtml).toContain('data-oauth-pending="true"');
    expect(formHtml).toContain(">打开登录<");
    expect(formHtml).toContain('data-action="oauth-grok-complete"');
    expect(formHtml).toContain(">保存回调地址<");
    expect(fixture.db.controlChanges.some((row) => row.action === "credential.grok_oauth_start")).toBe(true);

    // Mark the credential active then logout
    fixture.db.updateCredentialStatus(credential.id, "active", "2026-08-01T00:00:00.000Z");
    const activePage = await admin(fixture, `https://admin.example.test/admin?view=credentials&credential=${encodeURIComponent("grok:"+credential.id)}`, { method: "GET" });
    const activeHtml = await activePage.text();
    expect(activeHtml).toContain('data-mgmt-state="active"');
    expect(activeHtml).toContain('data-action="logout-grok"');
    expect(activeHtml).toContain(">刷新连接<");
    expect(activeHtml).toContain(">重新连接<");
    // The connection's name and kind are its head; its state is kept beside them for the status push.
    const card = new JSDOM(activeHtml).window.document.querySelector(`[data-credential-detail="grok:${credential.id}"]`);
    expect(card?.querySelector(".page-head h1")?.textContent).toBe("grok-prod");
    expect(card?.querySelector(".page-head .identity")?.textContent).toBe("Grok 连接");
    const connection = card?.querySelector("[data-credential-status]");
    expect(connection?.textContent).toBe("已连接");
    expect(connection?.closest("[data-tone]")?.getAttribute("data-tone")).toBe("ok");
    expect(activeHtml).toContain(`data-credential-detail="grok:${credential.id}"`);
    expect(activeHtml).not.toContain('data-chatgpt-upstream="true"');

    const logout = await adminForm(
      fixture,
      `https://admin.example.test/admin/ui/credentials/${credential.id}/logout`,
      new URLSearchParams({ confirm: "1" })
    );
    expect(logout.status).toBe(200);
    const logoutHtml = await logout.text();
    expect(logoutHtml).toContain('data-mutation-flash="credential_disconnected"');
    expect(logoutHtml).toContain('data-token-cleanup="cleared"');
    expect(fixture.db.credentials.get(credential.id)?.status).toBe("revoked");
    expect(fixture.db.controlChanges.some((row) => row.action === "credential.disconnect")).toBe(true);
  });

  it("does not complete a Grok OAuth session into another credential", async () => {
    const fixture = makeFixture();
    const firstResponse = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials", {
      method: "POST",
      body: { capability_source: "grok", label: "Grok A" }
    });
    const secondResponse = await admin(fixture, "https://api.trustedtunnel.app/admin/credentials", {
      method: "POST",
      body: { capability_source: "grok", label: "Grok B" }
    });
    const first = await firstResponse.json() as { credential: { id: string } };
    const second = await secondResponse.json() as { credential: { id: string } };
    const started = await admin(
      fixture,
      `https://api.trustedtunnel.app/admin/credentials/${first.credential.id}/oauth/start`,
      { method: "POST", body: {} }
    );
    const pending = await started.json() as { session_id: string; authorize_url: string };
    const state = new URL(pending.authorize_url).searchParams.get("state");

    const wrongAccount = await admin(
      fixture,
      `https://api.trustedtunnel.app/admin/credentials/${second.credential.id}/oauth/complete`,
      {
        method: "POST",
        body: { session_id: pending.session_id, state, code: "test-code" }
      }
    );
    expect(wrongAccount.status).toBe(400);
    await expect(wrongAccount.json()).resolves.toMatchObject({ error: { code: "oauth_credential_mismatch" } });
  });

  it("CLI key create and revoke write operator mutation audit as admin_secret", async () => {
    const fixture = makeFixture();
    const user = await createUser(fixture, "cli-audit@example.com");
    const key = await createKey(fixture, user.user.id, ["surface:codex"]);
    expect(fixture.db.controlChanges.some((row) =>
      row.action === "key.create" && row.actor_kind === "admin_secret" && row.subjects.includes(`api_key:${key.key.id}`)
    )).toBe(true);

    const revoked = await admin(fixture, `https://api.trustedtunnel.app/admin/keys/${key.key.id}`, {
      method: "DELETE"
    });
    expect(revoked.status).toBe(200);
    expect(fixture.db.controlChanges.some((row) =>
      row.action === "key.revoke" && row.actor_kind === "admin_secret" && row.subjects.includes(`api_key:${key.key.id}`)
    )).toBe(true);
  });

  it("accepts a console session only on the dashboard host", async () => {
    const fixture = makeFixture();
    seedDashboardAdmin(fixture);
    const headers = { Cookie: `__Host-agency-console=${await consoleCookie(fixture, "operator@example.com")}` };

    const dashboard = await handleRequest(new Request("https://admin.example.test/", { headers }), fixture.env, fixture.ctx, fixture.deps);
    expect(dashboard.status).toBe(200);
    await expect(dashboard.text()).resolves.toContain("operator@example.com");

    for (const path of ["app.webmanifest", "app-worker.js", "app-icon-192.png", "app-icon-512.png"]) {
      const resource = await handleRequest(new Request(`https://admin.example.test/admin/${path}`, { headers }), fixture.env, fixture.ctx, fixture.deps);
      expect(resource.status).toBe(200);
      const denied = await handleRequest(new Request(`https://admin.example.test/admin/${path}`, {
        headers: { Authorization: `Bearer ${fixture.env.ADMIN_SECRET}` }
      }), fixture.env, fixture.ctx, fixture.deps);
      expect(denied.status).toBe(403);
      const wrongHost = await admin(fixture, `https://api.trustedtunnel.app/admin/${path}`, { method: "GET" });
      expect(wrongHost.status).toBe(404);
    }

    const usage = await handleRequest(new Request("https://admin.example.test/admin/usage?scope=all&limit=10", { headers }), fixture.env, fixture.ctx, fixture.deps);
    expect(usage.status).toBe(200);
    expect(usage.headers.get("Cache-Control")).toBe("no-store");

    const credentials = await handleRequest(new Request("https://admin.example.test/admin/credentials", { headers }), fixture.env, fixture.ctx, fixture.deps);
    expect(credentials.status).toBe(200);
    expect(credentials.headers.get("Cache-Control")).toBe("no-store");

    const apiAdmin = await handleRequest(new Request("https://api.trustedtunnel.app/admin/usage", { headers }), fixture.env, fixture.ctx, fixture.deps);
    expect(apiAdmin.status).toBe(403);
    await expect(apiAdmin.json()).resolves.toMatchObject({ error: { code: "admin_auth_required" } });

    const rejected = await handleRequest(new Request("https://admin.example.test/", {
      headers: { Cookie: "__Host-agency-console=not-a-session" }
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(rejected.status).toBe(403);
    await expect(rejected.json()).resolves.toMatchObject({ error: { code: "admin_auth_required" } });
  });

});

function setSharedCredential(fixture: Fixture, input: {
  status: string;
  upstream_email: string | null;
  upstream_account_id: string | null;
  expires_at: string | null;
  last_refresh_at: string | null;
}): void {
  fixture.db.seedChatGptCredential({
    id: SHARED_CREDENTIAL_ID,
    kind: "shared",
    ...input,
    created_at: "2026-06-23T00:00:00.000Z",
    updated_at: "2026-06-24T00:00:00.000Z"
  });
}
