import { describe, expect, it, onTestFinished } from "vitest";
import { JSDOM } from "jsdom";
import { handleRequest } from "../../src/router";
import { admin, consoleCookie, createUser, makeFixture } from "../router/fixture";
import { createTestD1 } from "../support/sqlite-d1";
import { seedCredential, seedCreditUsage, seedKey } from "../support/rows";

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
    const response = await handleRequest(new Request("https://admin.example.test/admin?area=me&view=setup", {
      headers:{Cookie:`__Host-agency-console=${cookie}`}
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const doc = new JSDOM(await response.text()).window.document;
    const setup = doc.querySelector('[data-member-view="setup"]')!;
    expect(setup.querySelector('form[data-local-config-sync] input[name="existing_key"]')).not.toBeNull();
    expect(setup.querySelectorAll('[popover]')).toHaveLength(1);
    expect(setup.querySelector('[popover]')?.getAttribute('aria-label')).toBe('安装与排错');
    expect([...setup.querySelectorAll('[popover] a')].map(link=>link.getAttribute('href'))).toEqual(['/admin?area=me&view=keys','/admin?area=me&view=credits']);
    expect(setup.querySelector('.member-setup-evidence,[data-setup-key],[role="alert"]')).toBeNull();
    expect(doc.querySelector('main')?.getAttribute('data-console-read-url')).toBe('/admin?area=me&view=setup');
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
    expect(doc.title).not.toContain("工作台");
    expect(doc.querySelectorAll('[data-member-nav] a[href]').length).toBeGreaterThan(0);
  });

  it("keeps task observations attached to the exact key in key management", async () => {
    const db = createTestD1(); onTestFinished(() => db.close());
    const fixture = makeFixture({env:{DB:db.binding}});
    const owner = await createUser(fixture, "exact-task@example.com");
    const cookie = await consoleCookie(fixture, "exact-task@example.com");
    const at = fixture.deps.now().toISOString();
    seedCredential(db,{id:'exact-task-codex',at});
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
    const evidence = doc.querySelector('[data-key-detail="selected-key"] .key-task-evidence')!;
    expect(evidence).not.toBeNull();
    // Only the failure is recorded for Codex: one dated failure and no success instant.
    const codexTimes = [...evidence.querySelectorAll<HTMLTimeElement>('[data-key-task="codex"] time')];
    expect(codexTimes.map(time => [time.dateTime, time.dataset.tone])).toEqual([[at, "bad"]]);
    const home = await handleRequest(new Request('https://admin.example.test/admin?area=me&view=home', {
      headers:{Cookie:`__Host-agency-console=${cookie}`}
    }), fixture.env, fixture.ctx, fixture.deps);
    expect(home.status).toBe(200);
    const homeDoc = new JSDOM(await home.text()).window.document;
    expect(homeDoc.querySelector('[data-surface="codex"] .service-activity a')?.getAttribute('href')).toBe('/admin?area=me&view=keys&key=selected-key');
    const result=homeDoc.querySelector('[data-surface="codex"] .service-activity')!;
    expect(result.querySelector('[data-request-result="failed"]')?.getAttribute('data-tone')).toBe('bad');
    expect(result.querySelector('time')?.getAttribute('datetime')).toBe(at);
    expect([...result.querySelectorAll('[data-request-result]')].map(node => node.getAttribute('data-request-result'))).toEqual(['failed']);
    expect(homeDoc.querySelector('[data-surface="grok"] .service-activity')).toBeNull();
    expect(homeDoc.querySelector('[data-surface="grok"] .service-activity time')).toBeNull();
    db.sqlite.exec('DROP TABLE request_audit');
    const unread=await handleRequest(new Request('https://admin.example.test/admin?area=me&view=home',{
      headers:{Cookie:`__Host-agency-console=${cookie}`}
    }),fixture.env,fixture.ctx,fixture.deps);
    expect(unread.status).toBe(200);
    const unreadDoc=new JSDOM(await unread.text()).window.document;
    expect(unreadDoc.querySelector('[data-surface="codex"] .service-activity [data-read-state="unknown"]')).not.toBeNull();
    expect(unreadDoc.querySelector('[data-surface="codex"] .service-activity [data-request-result]')).toBeNull();
  });

  it("lets an exhausted member create a key without refilling their allowance", async () => {
    const fixture = makeFixture();
    const owner = await createUser(fixture, "exhausted-member@example.com");
    fixture.db.ensureCredentialsForScopes(["surface:codex"]);
    await fixture.tokenAuthority.save("chatgpt", "shared_default", {access_token: "synthetic-access", expires_at: "2026-07-01T00:00:00.000Z", status: "active"});
    expect((await admin(fixture, "https://api.trustedtunnel.app/admin/credential-defaults/codex", {method: "PUT", body: {credential_id: "shared_default"}})).status).toBe(200);
    expect((await admin(fixture, `https://api.trustedtunnel.app/admin/users/${owner.user.id}/credits/codex`, {method: "PUT", body: {monthly_allowance: 1}})).status).toBe(200);
    seedCreditUsage(fixture.db, { user_id: owner.user.id, surface_grant: "surface:codex", period_start: "2026-06-01", consumed_credits: 1, admitted_attempts: 1, last_seen_at: "2026-06-24T00:00:00.000Z"});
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
    const quota = new JSDOM(await (await open("/admin?area=me&view=credits")).text()).window.document;
    expect(quota.querySelector('[data-surface="codex"]')?.getAttribute("data-credit-mode")).toBe("limited");
    const codex = quota.querySelector('[data-surface="codex"]')!;
    expect(codex.querySelector('[data-credit-remaining] strong')?.textContent).toBe("0");
    expect(codex.querySelector('[data-credit-remaining] [data-credit-detail]')?.getAttribute("data-credit-detail")).toBe("exhausted");
    expect(codex.querySelector('time')?.dateTime).toBe('2026-07-01T00:00:00.000Z');
    expect(codex.querySelector('.credit-used')?.textContent).toContain('1 / 1');
    expect(quota.querySelector('main a[href="/admin?area=me&view=usage"]')?.textContent).toContain('用量');
    const remainingBar = codex.querySelector('[data-credit-remaining] [role="progressbar"]');
    expect(remainingBar?.getAttribute('aria-valuenow')).toBe('0');
    expect(remainingBar?.getAttribute('aria-valuetext')).toBe('0 / 1 credits');
    expect(codex.querySelector('.credit-used [role="progressbar"]')).toBeNull();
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
        scopes: ["surface:codex"],
        credential_bindings: [{ surface_grant: "surface:codex", credential_id: "shared_default" }]
      }
    })).status).toBe(201);
    const open = async (path: string) => handleRequest(new Request(`https://admin.example.test${path}`, {
      headers: { Cookie: `__Host-agency-console=${await consoleCookie(fixture, "member@example.com")}` }
    }), fixture.env, fixture.ctx, fixture.deps);

    const home = await open("/admin");
    expect(home.status).toBe(200);
    const homeHtml = await home.text();
    expect(homeHtml).toContain("设置");
    expect(homeHtml).toContain("使用分析");
    expect(homeHtml).toContain("我的额度");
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

    const quota = await open("/admin?area=me&view=credits");
    const quotaHtml = await quota.text();
    expect(quotaHtml).toContain('data-member-quota="true"');
    expect(quotaHtml).toContain("codex");
    expect(quotaHtml).toContain("xai");
    expect(quotaHtml).not.toContain("hidden-person@example.com");

    const keys = await open("/admin?area=me&view=keys");
    const keysHtml = await keys.text();
    expect(keysHtml).toContain('data-member-key-create="true"');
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
    expect(reportDoc.querySelectorAll('.usage-record')).toHaveLength(1);
    expect(reportDoc.querySelector('.usage-metrics')?.textContent).toContain('请求2');
    expect(reportDoc.querySelector('.usage-metrics')?.textContent).toContain('令牌10');
    expect(reportDoc.querySelector('.usage-record')?.textContent).toContain('gpt-5');
    expect(reportDoc.querySelector('.usage-record [data-cost-basis="api_equivalent"]')).not.toBeNull();
    expect(reportDoc.querySelector('a[download]')?.getAttribute('href')).toBe('/me/usage?from=2026-06-18&to=2026-06-24');
    expect(reportDoc.querySelector('input[type="search"]')?.getAttribute('placeholder')).toBe('搜索模型');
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
    expect(document.querySelectorAll('.usage-record')).toHaveLength(100);
    expect(document.querySelector('.usage-report [data-usage-truncated]')).not.toBeNull();
    // The export link is described by the same visible limit note that explains the truncated list.
    const scopeId = document.querySelector("a[download]")?.getAttribute("aria-describedby");
    const limitNote = scopeId ? document.getElementById(scopeId) : null;
    expect(limitNote).not.toBeNull();
    expect(limitNote).toBe(document.querySelector('.usage-report>.caption'));
    expect(limitNote?.textContent?.trim()).not.toBe("");
    const exported: unknown = await (await open('/me/usage')).json();
    if (typeof exported !== 'object' || exported === null || !('usage' in exported) || typeof exported.usage !== 'object' || exported.usage === null || !('rows' in exported.usage)) throw new Error('Usage export missing');
    expect(exported.usage.rows).toHaveLength(100);
  });

  it("lets an administrator open quotas and the control-plane audit without treating activity as audit", async () => {
    const fixture = makeFixture();
    const quotas = await admin(fixture, "https://admin.example.test/admin?view=credit-policy", { method: "GET" });
    expect(quotas.status).toBe(200);
    const quotasHtml = await quotas.text();
    expect(quotasHtml).toContain('data-view-role="credit-policy"');
    const quotaDoc = new JSDOM(quotasHtml).window.document;
    const amount = quotaDoc.querySelector('[data-quota-default="codex"] input[name="codex"]');
    expect(amount?.getAttribute("min")).toBe("0");
    expect(amount?.hasAttribute("required")).toBe(true);
    expect(quotaDoc.querySelector('.organization-policy-form')?.getAttribute("data-confirmation-details")).toBeTruthy();
    const audit = await admin(fixture, "https://admin.example.test/admin?view=control-audit", { method: "GET" });
    expect(audit.status).toBe(200);
    const auditHtml = await audit.text();
    expect(auditHtml).toContain('data-view-role="control-audit"');
    const auditDoc = new JSDOM(auditHtml).window.document;
    const nav = auditDoc.querySelector('[role="navigation"][aria-label="控制台页面"]');
    expect(nav?.querySelector('a[href*="view=control-audit"]')?.textContent).toBe("管理记录");
    expect(nav?.querySelector('a[href*="view=requests"]')?.textContent).toBe("请求记录");
    expect(auditDoc.querySelector('table[aria-label="管理操作记录"] [data-empty="none"]')).not.toBeNull();
    expect(auditDoc.querySelectorAll('table[aria-label="管理操作记录"] .control-record')).toHaveLength(0);
    const accounts = await admin(fixture, "https://admin.example.test/admin?view=credentials", { method: "GET" });
    const accountsHtml = await accounts.text();
    expect(accountsHtml).toContain("data-default-boundary=\"true\"");
    const defaults = new JSDOM(accountsHtml).window.document.querySelector("[data-default-boundary]");
    expect(defaults?.getAttribute("aria-label")).toBe("新密钥默认连接");
    expect(defaults?.querySelectorAll('form[action^="/admin/ui/credential-defaults/"]')).toHaveLength(3);
  });
});
