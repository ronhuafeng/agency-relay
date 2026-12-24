import { describe, expect, it, onTestFinished } from "vitest";
import { JSDOM } from "jsdom";
import { handleRequest } from "../../src/router";
import { admin, consoleCookie, createUser, makeFixture } from "../router/fixture";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedCreditUsage, seedKey, setAllowance } from "../support/rows";

describe("role-aware console", () => {
  it("keeps local configuration available when key, quota, binding and task metadata cannot be read", async () => {
    const db = createTestD1(); onTestFinished(() => db.close());
    const fixture = makeFixture({env:{DB:db.binding}});
    await createUser(fixture, "configuration-only@example.com");
    const cookie = await consoleCookie(fixture, "configuration-only@example.com");
    db.sqlite.exec(`DROP TABLE request_audit;
      DROP TABLE api_key_surface_credentials;
      DROP TABLE organization_surface_credential_defaults;
      DROP TABLE api_keys;
      DROP TABLE user_surface_credit_usage;
      DROP TABLE user_surface_credit_policies;
      DROP TABLE organization_surface_credit_defaults;
      DROP TABLE credentials;`);
    const response = await handleRequest(new Request("https://admin.example.test/admin?area=me&view=keys&task=setup", {
      headers:{Cookie:`__Host-agency-console=${cookie}`}
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const doc = new JSDOM(await response.text()).window.document;
    const setup = doc.querySelector('[data-member-view="keys"]')!;
    expect(setup.querySelector('form[data-local-config-sync] input[name="existing_key"]')).not.toBeNull();
    // Where the first request shows up, whether it was served or refused.
    expect([...setup.querySelectorAll('.setup-check a')].map(link=>link.getAttribute('href'))).toEqual(['/admin?area=me&view=requests','/admin?area=me&view=timeline']);
    expect(setup.querySelector('[role="alert"]')).toBeNull();
    expect(doc.querySelector('main')?.getAttribute('data-console-read-url')).toBe('/admin?area=me&view=keys&task=setup');
  });

  // Personal pages display one-time keys. Wrong: serving them without the framing, script
  // and sniffing policy that organization pages carry, or with a script the policy would refuse.
  it("serves personal pages under the console document policy with a matching script nonce", async () => {
    const db = createTestD1(); onTestFinished(() => db.close());
    const fixture = makeFixture({env:{DB:db.binding}});
    await createUser(fixture, "policy@example.com");
    const cookie = await consoleCookie(fixture, "policy@example.com");
    for (const path of ["/admin?area=me&view=keys", "/admin?area=me&view=absent"]) {
      const response = await handleRequest(new Request(`https://admin.example.test${path}`, {headers:{Cookie:`__Host-agency-console=${cookie}`}}), fixture.env, fixture.ctx, fixture.deps);
      const policy = response.headers.get("Content-Security-Policy") ?? "";
      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(policy).toContain("base-uri 'none'");
      expect(policy).toContain("form-action 'self'");
      expect(policy).not.toContain("unsafe-eval");
      expect(response.headers.get("X-Frame-Options")).toBe("DENY");
      expect(response.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(response.headers.get("Cache-Control")).toBe("no-store");
      const nonce = /(?:^|;\s*)script-src 'nonce-([A-Za-z0-9_-]+)'(?:;|$)/.exec(policy)?.[1];
      expect(nonce).toBeTruthy();
      const html = await response.text();
      const scripts = [...new JSDOM(html).window.document.querySelectorAll("script:not([type='application/json'])")];
      expect(scripts.length).toBeGreaterThan(0);
      expect(scripts.every(script => script.getAttribute("nonce") === nonce)).toBe(true);
    }
  });

  it("does not present a missing personal page as the workspace", async () => {
    const db = createTestD1(); onTestFinished(() => db.close());
    const fixture = makeFixture({env:{DB:db.binding}});
    await createUser(fixture, "missing-page@example.com");
    const cookie = await consoleCookie(fixture, "missing-page@example.com");
    const response = await handleRequest(new Request("https://admin.example.test/admin?area=me&view=absent", {headers:{Cookie:`__Host-agency-console=${cookie}`}}), fixture.env, fixture.ctx, fixture.deps);
    expect(response.status).toBe(404);
    const doc = new JSDOM(await response.text()).window.document;
    expect(doc.querySelectorAll('[aria-current="page"]')).toHaveLength(0);
    expect(doc.querySelectorAll('[data-member-nav] a[href]').length).toBeGreaterThan(0);
  });

  it("keeps task observations attached to the exact key in key management", async () => {
    const db = createTestD1(); onTestFinished(() => db.close());
    const fixture = makeFixture({env:{DB:db.binding}});
    const owner = await createUser(fixture, "exact-task@example.com");
    const cookie = await consoleCookie(fixture, "exact-task@example.com");
    const at = fixture.deps.now().toISOString();
    seedCredential(db,{id:'exact-task-codex',at});
    setAllowance(db,10,{user_id:owner.user.id,surface_grant:'surface:codex',at});
    for (const id of ['selected-key','other-key']) seedKey(db,{id,user_id:owner.user.id,key_prefix:`display-${id}`,key_hash:`invalid-${id}`,name:id,family_id:`family:${id}`,at,bindings:{'surface:codex':'exact-task-codex'}});
    const insertTask = db.sqlite.prepare(`INSERT INTO request_audit
      (id,request_id,plan_id,user_id,key_id,status,upstream_status,created_at)
      VALUES (?,?,'codex.responses',?,?,?,?,?)`);
    insertTask.run('selected-task','selected-correlation',owner.user.id,'selected-key','error',500,at);
    insertTask.run('other-task','other-correlation',owner.user.id,'other-key','ok',200,new Date(Date.parse(at)-3600000).toISOString());
    const response = await handleRequest(new Request('https://admin.example.test/admin?area=me&view=keys&key=selected-key', {
      headers:{Cookie:`__Host-agency-console=${cookie}`}
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(response.status).toBe(200);
    const doc = new JSDOM(await response.text()).window.document;
    const evidence = doc.querySelector('[data-key-detail="selected-key"] [data-key-task="codex"]')!;
    expect(evidence.getAttribute("data-task-success")).toBe("none");
    // Only the failure is recorded for Codex: one dated failure and no success instant.
    expect([...evidence.querySelectorAll("time")].map(time => [time.dateTime, time.closest("[data-tone]")?.getAttribute("data-tone")])).toEqual([[at, "bad"]]);
    const home = await handleRequest(new Request('https://admin.example.test/admin?area=me&view=home', {
      headers:{Cookie:`__Host-agency-console=${cookie}`}
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(home.status).toBe(200);
    const homeDoc = new JSDOM(await home.text()).window.document;
    // The service row states the latest own result: here the failure, never a success.
    expect(homeDoc.querySelector('[data-surface="codex"]')?.getAttribute('data-latest-result')).toBe('failure');
    expect(homeDoc.querySelector('[data-surface="grok"]')?.hasAttribute('data-latest-result')).toBe(false);
    db.sqlite.exec('DROP TABLE request_audit');
    const unread=await handleRequest(new Request('https://admin.example.test/admin?area=me&view=home',{
      headers:{Cookie:`__Host-agency-console=${cookie}`}
    }),fixture.env,fixture.ctx,fixture.deps);
    expect(unread.status).toBe(200);
    const unreadDoc=new JSDOM(await unread.text()).window.document;
    expect(unreadDoc.querySelector('[data-surface="codex"]')?.getAttribute('data-latest-result')).toBe('unknown');
    expect(unreadDoc.querySelector('[data-surface="codex"]')?.textContent).not.toContain('最近失败');
  });

  it("lets an exhausted member create a key without refilling their allowance", async () => {
    const fixture = makeFixture();
    const owner = await createUser(fixture, "exhausted-member@example.com");
    fixture.db.ensureCredentialsForScopes(["surface:codex"]);
    await fixture.tokenAuthority.save("chatgpt", "shared_default", {access_token: "synthetic-access", expires_at: "2026-07-01T00:00:00.000Z", status: "active"});
    expect((await admin(fixture, "https://api.trustedtunnel.app/admin/credential-defaults/codex", {method: "PUT", body: {credential_id: "shared_default"}})).status).toBe(200);
    expect((await admin(fixture, `https://api.trustedtunnel.app/admin/users/${owner.user.id}/credits/codex`, {method: "PUT", body: {monthly_allowance: 1}})).status).toBe(200);
    seedCreditUsage(fixture.db, { user_id: owner.user.id, surface_grant: "surface:codex", period_start: "2026-06-01", consumed_credits: 1});
    const cookie = await consoleCookie(fixture, "exhausted-member@example.com");
    const open = (path: string) => handleRequest(new Request(`https://admin.example.test${path}`, {headers: {Cookie: `__Host-agency-console=${cookie}`}}), fixture.env, fixture.ctx, fixture.deps);
    const home = new JSDOM(await (await open("/admin")).text()).window.document;
    expect(home.querySelector('[data-surface="codex"]')?.getAttribute("data-service-reason")).toBe("exhausted");
    const keys = new JSDOM(await (await open("/admin?area=me&view=keys")).text()).window.document;
    expect(keys.querySelector('input[name="surfaces"][value="codex"]')?.hasAttribute("disabled")).toBe(false);
    const created = await handleRequest(new Request("https://admin.example.test/me/keys", {
      method: "POST",
      headers: {Cookie: `__Host-agency-console=${cookie}`, Origin: "https://admin.example.test", "Content-Type": "application/x-www-form-urlencoded"},
      body: new URLSearchParams({name: "Next month", surfaces: "codex", submission_id: keys.querySelector<HTMLInputElement>('input[name="submission_id"]')!.value})
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(created.status).toBe(200);
    // Creating the key did not refill the allowance: 用量与额度 still shows it used up.
    const quota = new JSDOM(await (await open("/admin?area=me&view=usage")).text()).window.document;
    const codex = quota.querySelector('[data-member-quota] [data-surface="codex"]')!;
    expect(codex.getAttribute("data-credit-mode")).toBe("limited");
    expect(codex.querySelector('[data-credit-remaining]')).toBeNull();
    expect(codex.textContent).toContain('1 / 1');
    expect(codex.querySelector('[data-credit-detail]')?.getAttribute('data-credit-detail')).toBe('exhausted');
    expect(quota.querySelector('[data-member-quota]')?.closest('section')?.textContent).toContain('2026-07-01');
  });

  it("shows a member only their own pages and usage", async () => {
    const fixture = makeFixture();
    const owner = await createUser(fixture, "member@example.com");
    const other = await createUser(fixture, "hidden-person@example.com");
    fixture.db.ensureCredentialsForScopes(["surface:codex"]);
    expect((await admin(fixture, `https://api.trustedtunnel.app/admin/users/${other.user.id}/keys`, {
      method: "POST",
      body: {
        name: "Hidden key",
        grants: ["surface:codex"],
        credential_bindings: [{ surface_grant: "surface:codex", credential_id: "shared_default" }]
      }
    })).status).toBe(201);
    const open = async (path: string) => handleRequest(new Request(`https://admin.example.test${path}`, {
      headers: { Cookie: `__Host-agency-console=${await consoleCookie(fixture, "member@example.com")}` }
    }), fixture.env, fixture.ctx, fixture.deps);

    const home = await open("/admin");
    expect(home.status).toBe(200);
    const homeHtml = await home.text();
    expect([...new JSDOM(homeHtml).window.document.querySelectorAll('[data-member-nav] .primary-nav a')].map(link => link.textContent)).toEqual(["首页", "接口", "记录", "设置"]);
    expect(homeHtml).toContain('data-sign-out="true"');
    expect(homeHtml).toContain('id="console-dialog-root"');
    expect(homeHtml).toContain('data-console-bootstrap=""');
    expect(homeHtml).not.toContain("hidden-person@example.com");
    expect(homeHtml).not.toContain("shared_default");
    expect(homeHtml).not.toContain("Accounts");

    // A member's credentials view is their own personal connections, never the shared ones.
    const own = await open("/admin?area=me&view=credentials");
    expect(own.status).toBe(200);
    const ownHtml = await own.text();
    expect(ownHtml).toContain('data-member-view="credentials"');
    expect(ownHtml).not.toContain("shared_default");

    const quota = await open("/admin?area=me&view=usage");
    const quotaHtml = await quota.text();
    expect(quotaHtml).toContain('data-member-quota="true"');
    expect(quotaHtml).toContain("codex");
    expect(quotaHtml).toContain("xai");
    expect(quotaHtml).not.toContain("hidden-person@example.com");

    const keys = await open("/admin?area=me&view=keys");
    const keysHtml = await keys.text();
    // Without a default connection no service can be put on a key, so there is no form to fill.
    const creation = new JSDOM(keysHtml).window.document;
    expect(creation.querySelector("#member-key-form")?.getAttribute("data-key-creation")).toBe("no-service");
    expect(creation.querySelector("[data-member-key-create]")).toBeNull();
    expect(keysHtml).not.toContain("credential_account");
    await fixture.tokenAuthority.save("chatgpt", "shared_default", {
      access_token: "shared_access",
      expires_at: "2026-07-01T00:00:00.000Z",
      status: "active"
    });
    expect((await admin(fixture, "https://api.trustedtunnel.app/admin/credential-defaults/codex", {
      method: "PUT",
      body: { credential_id: "shared_default" }
    })).status).toBe(200);
    const created = await handleRequest(new Request("https://admin.example.test/me/keys", {
      method: "POST",
      headers: {
        Cookie: `__Host-agency-console=${await consoleCookie(fixture, "member@example.com")}`,
        Origin: "https://admin.example.test",
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: new URLSearchParams({ name: "Desk", surfaces: "codex", submission_id: `submit_${crypto.randomUUID()}` })
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(created.status).toBe(200);
    const createdHtml = await created.text();
    const token = createdHtml.match(/data-created-token="true">([^<]+)/)?.[1] ?? "";
    expect(token.startsWith("cfwd_")).toBe(true);
    const reread = await open("/admin?area=me&view=keys");
    const rereadHtml = await reread.text();
    expect(rereadHtml).not.toContain(token);
    expect(new JSDOM(rereadHtml).window.document.querySelector('button[aria-label="撤销我的全部密钥"]')).not.toBeNull();

    fixture.db.seedUsage({
      user_id: owner.user.id,
      day: "2026-06-24",
      plan_id: "codex.responses",
      response_model: "gpt-5",
      requests: 2,
      ok_requests: 2,
      error_requests: 0,
      input_tokens: 4,
      cached_input_tokens: 0,
      output_tokens: 6,
      reasoning_tokens: 0,
      total_tokens: 10,
      token_measurements: 1,
      provider_cost_usd_ticks: 0,
      cost_measurements: 0
    });
    fixture.db.seedUsage({
      user_id: other.user.id,
      day: "2026-06-24",
      plan_id: "codex.responses",
      response_model: "gpt-5",
      requests: 9,
      ok_requests: 9,
      error_requests: 0,
      input_tokens: 9,
      cached_input_tokens: 0,
      output_tokens: 9,
      reasoning_tokens: 0,
      total_tokens: 18,
      token_measurements: 1,
      provider_cost_usd_ticks: 0,
      cost_measurements: 0
    });
    const usage = await open(`/me/usage?user_id=${other.user.id}&scope=all`);
    expect(usage.status).toBe(200);
    const usageBody: unknown = await usage.json();
    expect(usageBody).toMatchObject({scope: "self", usage: {totals: {requests: 2}}});
    expect(JSON.stringify(usageBody)).not.toContain(other.user.id);
    // The personal page has no owner field: a foreign one is malformed state, not a filter.
    const foreign = await open(`/admin?area=me&view=usage&user_id=${other.user.id}&range=7d`);
    expect(foreign.status).toBe(400);
    expect(await foreign.text()).not.toContain(other.user.id);
    const report = await open(`/admin?area=me&view=usage&range=7d`);
    expect(report.status).toBe(200);
    const reportHtml = await report.text();
    const reportDoc = new JSDOM(reportHtml).window.document;
    expect(reportDoc.querySelectorAll('[data-usage-record]')).toHaveLength(1);
    const total = (metric: string) => reportDoc.querySelector(`[aria-label="范围合计"] [data-metric="${metric}"] strong`)?.textContent;
    expect([total('requests'), total('tokens')]).toEqual(['2', '10']);
    expect(reportDoc.querySelector('[data-usage-record]')?.textContent).toContain('gpt-5');
    expect(reportDoc.querySelector('[data-usage-record] [data-cost-basis="api_equivalent"]')).not.toBeNull();
    expect(reportDoc.querySelector('a[download]')?.getAttribute('href')).toBe('/me/usage?from=2026-06-18&to=2026-06-24');
    // A model's own row narrows the page to it, in place of a search field.
    const narrow = reportDoc.querySelector('[data-usage-detail] a')?.getAttribute('href');
    expect(narrow).toBe('/admin?area=me&view=usage&range=7d&q=gpt-5#usage-trends');
    const narrowed = new JSDOM(await (await open(narrow!)).text()).window.document;
    expect(narrowed.querySelector('[data-usage-filter] a')?.getAttribute('href')).toBe('/admin?area=me&view=usage&range=7d#usage-trends');
    expect(reportHtml).not.toContain(other.user.id);
    expect(reportHtml).not.toContain('hidden-person@example.com');
  });

  it("shows a bounded personal usage list and keeps the export limit truthful", async () => {
    const fixture = makeFixture();
    const owner = await createUser(fixture, "bounded-usage@example.com");
    for (let i = 0; i < 101; i++) fixture.db.seedUsage({user_id: owner.user.id, day: "2026-06-24", plan_id: "codex.responses", response_model: `model-${i}`, requests: 1, ok_requests: 1, error_requests: 0, input_tokens: 1, output_tokens: 0, total_tokens: 1, token_measurements: 1, provider_cost_usd_ticks: 0, cost_measurements: 0});
    const cookie = await consoleCookie(fixture, "bounded-usage@example.com");
    const open = (path: string) => handleRequest(new Request(`https://admin.example.test${path}`, {headers: {Cookie: `__Host-agency-console=${cookie}`}}), fixture.env, fixture.ctx, fixture.deps);
    const html = await (await open('/admin?area=me&view=usage')).text();
    const document = new JSDOM(html).window.document;
    expect(document.querySelectorAll('[data-usage-record]')).toHaveLength(100);
    expect(document.querySelector('[data-usage-truncated]')).not.toBeNull();
    // The export link is described by what it holds.
    const scopeId = document.querySelector("a[download]")?.getAttribute("aria-describedby");
    const limitNote = scopeId ? document.getElementById(scopeId) : null;
    expect(limitNote).not.toBeNull();
    expect(limitNote?.textContent).toContain("100");
    const exported: unknown = await (await open('/me/usage')).json();
    if (typeof exported !== 'object' || exported === null || !('usage' in exported) || typeof exported.usage !== 'object' || exported.usage === null || !('rows' in exported.usage)) throw new Error('Usage export missing');
    expect(exported.usage.rows).toHaveLength(100);
  });

  it("lets an administrator open the organization default allowance and a timeline that does not count requests as changes", async () => {
    const fixture = makeFixture();
    const quotas = await admin(fixture, "https://admin.example.test/admin?view=people&tab=defaults", { method: "GET" });
    expect(quotas.status).toBe(200);
    const quotaDoc = new JSDOM(await quotas.text()).window.document;
    const amount = quotaDoc.querySelector('form[action="/admin/ui/credit-defaults"] [data-quota-default="codex"] input[name="codex"]');
    expect(amount?.getAttribute("min")).toBe("0");
    expect(amount?.hasAttribute("required")).toBe(true);
    expect(quotaDoc.querySelector('form[action="/admin/ui/credit-defaults"]')?.getAttribute("data-confirmation-details")).toBeTruthy();
    // A retained request is activity on the timeline, never a recorded change.
    fixture.db.seedAudits({ id: "activity-only", user_id: "activity-member", plan_id: "codex.responses", status: "ok", created_at: new Date(fixture.deps.now().getTime() - 3_600_000).toISOString() });
    const timeline = async (search: string) => {
      const response = await admin(fixture, `https://admin.example.test/admin?view=timeline${search}`, { method: "GET" });
      expect(response.status).toBe(200);
      return new JSDOM(await response.text()).window.document;
    };
    const changes = await timeline("&kind_filter=change");
    const nav = changes.querySelector('[role="navigation"][aria-label="控制台页面"]');
    expect(nav?.querySelector('a[href*="view=timeline"]')?.textContent).toBe("时间线");
    expect(nav?.querySelector('a[href*="view=requests"]')?.textContent).toBe("请求记录");
    expect(changes.querySelectorAll('section[aria-label="记录"] :is([data-record-kind],[data-day-requests])')).toHaveLength(0);
    expect(changes.querySelector('section[aria-label="记录"] [data-empty]')).not.toBeNull();
    expect((await timeline("&kind_filter=requests")).querySelectorAll("[data-day-requests]").length).toBeGreaterThan(0);
    const accounts = await admin(fixture, "https://admin.example.test/admin?view=credentials", { method: "GET" });
    // New-key defaults stay one section of the connections page, one row per service.
    const defaults = new JSDOM(await accounts.text()).window.document.querySelector("#issuance-defaults [data-issuance-defaults]")!;
    expect([...defaults.querySelectorAll<HTMLElement>("[data-default-surface]")].map(row => row.dataset.defaultSurface)).toEqual(["chatgpt", "grok", "xai"]);
  });
});
