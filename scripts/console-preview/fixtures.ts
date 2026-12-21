import { readSnapshot, importSnapshot } from "./snapshot";
import { createTestD1 } from "../../tests/support/sqlite-d1";
import { createConsoleSession, CONSOLE_COOKIE } from "../../src/auth/console-session";
import { catalog as probeCatalog } from "../../src/verification/catalog";

export const PREVIEW_ORIGIN = "https://console.preview.test";
export const scenarios = ["populated", "empty", "long", "runtime", "snapshot"] as const;
export type Scenario = typeof scenarios[number];
export interface PreviewFixture {env:Env;cookies:Map<string,string>;dispatchRequest?:(request:Request)=>Promise<Response>;close:()=>void|Promise<void>}

/** Synthetic SQL rows, real migrations and production routes. No remote credentials. */
export async function createPreviewFixture(scenario: Scenario, preferredEmail?: string):Promise<PreviewFixture> {
  if(scenario==="runtime") {
    // Miniflare/Wrangler load only for the integrated Runtime scenario.
    const {oauthFixture,authorizedTokens,resourceRequest}=await import("../../tests/runtime/oauth-fixture");
    const f=await oauthFixture(undefined,{issuer:PREVIEW_ORIGIN,unconfigured:true});
    try {
      const credentials = {
        "google-stitch": {material:"synthetic-preview-key"},
        "lark-doc": {appId:"cli_previewfixture",appSecret:"synthetic-preview-app"}
      };
      for (const [id, material] of Object.entries(credentials)) {
        for (const body of [
          {action:"configure"},
          {action:"supply",expectedRevision:1,operationId:"preview-bind",authority:"rebind",...material},
          {action:"enable",expectedRevision:2,operationId:"preview-enable"},
        ]) {
          const response = await f.admin(id, body);
          await response.body?.cancel();
          if (!response.ok) throw new Error("Runtime preview setup failed");
        }
        const access = await f.runtime.dispatchFetch(`${PREVIEW_ORIGIN}/admin/ui/runtime-installations/${id}`,{
          method:"POST",headers:{Cookie:f.cookies.get("admin")!,Origin:PREVIEW_ORIGIN,Accept:"text/html","Content-Type":"application/x-www-form-urlencoded"},
          body:new URLSearchParams({action:"access",confirm:"1",subject:"member",state:"granted",expectedRevision:"0",expiresAt:""}).toString()
        });
        await access.body?.cancel();
        if (!access.ok) throw new Error("Runtime preview access setup failed");
      }
      const client=await authorizedTokens(f);
      const response=await resourceRequest(f,client.tokens.access_token);await response.body?.cancel();
      return {env:f.env,cookies:f.cookies,dispatchRequest:async request=>f.runtime.dispatchFetch(request.url,{method:request.method,headers:Object.fromEntries(request.headers),...(request.body?{body:await request.arrayBuffer()}:{}),redirect:"manual"}),close:f.dispose};
    } catch(error){await f.dispose();throw error;}
  }
  const db = createTestD1();
  const now = new Date();
  const stamp = now.toISOString();
  const env: Env = {
    DB: db.binding, ADMIN_DASHBOARD_HOST: new URL(PREVIEW_ORIGIN).hostname,
    CONSOLE_EMAIL_DOMAIN: "example.test", API_KEY_HASH_PEPPER: "local-preview-only",
    RUNTIME_MCP_ORIGIN: "",
    RUNTIME_CREDENTIALS: undefined as unknown as Env["RUNTIME_CREDENTIALS"],
    RUNTIME_OAUTH: undefined as unknown as Env["RUNTIME_OAUTH"],
    TOKEN_ENCRYPTION_KEY_V1: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    ADMIN_SECRET: "local-preview-only", EGRESS_PROXY_SECRET: "local-preview-only",
    FEISHU_APP_ID: "local-preview", FEISHU_APP_SECRET: "local-preview",
    REQUEST_AUDIT_RETENTION_DAYS: "7",
    CREDENTIAL_EVENTS: undefined as unknown as Env["CREDENTIAL_EVENTS"],
    TOKEN_AUTHORITY: {
      idFromName: (name: string) => name,
      get: (id: string) => id === "preview-codex" && (scenario === "populated" || scenario === "long")
        ? { fresh: async () => ({ ok: true, value: { access_token: "synthetic-preview-placeholder" } }) }
        : new Proxy({}, { get: () => async () => { throw new Error("Provider connection is not part of the local scenario"); } })
    } as unknown as Env["TOKEN_AUTHORITY"]
  };
  if (scenario === "snapshot") {
    try {
      const snapshot = readSnapshot();
      if (!snapshot) throw new Error("Download the preview snapshot first");
      importSnapshot(db.sqlite, snapshot);
      env.CONSOLE_EMAIL_DOMAIN = snapshot.domain;
      const cookies = new Map<string, string>();
      for (const role of ["admin", "member"]) {
        const row = db.sqlite.prepare("SELECT id, email, console_session_epoch AS sessionEpoch FROM users WHERE role=? AND status='active' AND account_kind='human' ORDER BY CASE WHEN email=? THEN 0 ELSE 1 END, id LIMIT 1").get(role === "admin" ? "admin" : "user", preferredEmail?.trim().toLowerCase() ?? null) as {id: string; email: string; sessionEpoch: number} | undefined;
        if (row) cookies.set(role, `${CONSOLE_COOKIE}=${await createConsoleSession(env, row, now)}`);
      }
      return { env, cookies, close: () => db.close() };
    } catch (error) { db.close(); throw error; }
  }
  if (scenario === "populated" || scenario === "long") {
    const resetAt = (Date.parse(stamp.slice(0, 10)) + 2 * 86_400_000) / 1000;
    env.EGRESS_PROXY = {
      fetch: async (input: RequestInfo | URL) => {
        if (String(input) !== "http://egress-proxy.internal/backend-api/wham/usage") return new Response(null, { status: 503 });
        return Response.json({ plan_type: "synthetic", rate_limit: { secondary_window: {
          used_percent: 70, limit_window_seconds: 604_800, reset_at: resetAt
        } } });
      }
    } as unknown as Fetcher;
  }
  const insert = db.sqlite.prepare(`INSERT INTO users (id,email,role,status,account_kind,display_name,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?)`);
  for (const role of ["admin", "member"] as const) {
    insert.run(role, `${role}@example.test`, role === "admin" ? "admin" : "user", "active", "human", null, stamp, stamp);
  }
  if (scenario !== "empty") {
    const people = scenario === "long" ? 48 : 8;
    for (let index = 0; index < people; index++) {
      const id = `person-${String(index + 1).padStart(2, "0")}`;
      const email = scenario === "long" && index === 0 ? "long.department.and.project.name@example.test" : `${["lin", "chen", "wang", "zhou"][index % 4]}.${index + 1}@example.test`;
      insert.run(id, email, "user", index === 3 ? "disabled" : "active", "human", null, stamp, stamp);
    }
    for (const [id, name, status] of [["service-build", "每日构建", "active"], ["service-report", "用量周报", "disabled"]]) {
      insert.run(id, null, "user", status, "service", name, stamp, stamp);
    }
    // One service has a manager; the active one still needs one, so both list states and the attention item show.
    db.sqlite.prepare(`INSERT INTO service_account_owners (service_user_id,owner_user_id,revision,updated_at) VALUES ('service-report','member',1,?)`).run(stamp);
    db.sqlite.prepare(`INSERT INTO credentials (id,capability_source,label,status,created_at,updated_at) VALUES ('preview-codex','chatgpt','团队 Codex','active',?,?)`).run(stamp, stamp);
    db.sqlite.prepare(`INSERT INTO credentials (id,capability_source,label,status,created_at,updated_at)
      VALUES ('preview-xai','grok','共享团队连接','active',?,?)`).run(stamp,stamp);
    db.sqlite.prepare(`INSERT INTO organization_surface_credential_defaults (surface_grant,credential_id,created_at,updated_at)
      VALUES ('surface:xai','preview-xai',?,?)`).run(stamp,stamp);
    db.sqlite.prepare(`INSERT INTO organization_surface_credential_defaults (surface_grant,credential_id,created_at,updated_at) VALUES ('surface:codex','preview-codex',?,?)`).run(stamp, stamp);
    db.sqlite.exec("UPDATE organization_surface_credit_defaults SET monthly_allowance=100 WHERE surface_grant='surface:codex'");
    for (const id of ["member", "person-01", "person-02", "service-build"]) {
      db.sqlite.prepare(`INSERT INTO api_keys (id,user_id,key_prefix,key_hash,name,family_id,expires_at,created_at) VALUES (?,?,?,'invalid-preview-hash',?,?,?,?)`).run(`${id}-key`, id, `display_${id}`, "工作电脑", `${id}-family`, new Date(now.getTime()+30*86400000).toISOString(), stamp);
      db.sqlite.prepare(`INSERT INTO api_key_surface_credentials (api_key_id,surface_grant,credential_id,created_at,updated_at) VALUES (?,'surface:codex','preview-codex',?,?)`).run(`${id}-key`,stamp,stamp);
    }
    if (scenario === "long") {
      // Exercise date comparison, admission and a migration destination in the same detail.
      db.sqlite.prepare(`UPDATE credentials SET upstream_email='operations.team@example.test',
        admission_state='paused', expires_at=?, last_refresh_at=? WHERE id='preview-codex'`)
        .run(new Date(now.getTime()+7*86400000).toISOString(), stamp);
      db.sqlite.prepare(`INSERT INTO credentials (id,capability_source,label,status,created_at,updated_at)
        VALUES ('preview-alternate','chatgpt','备用 Codex','active',?,?)`).run(stamp, stamp);
    }
    // Display-only metadata exercises records, exact-key evidence and coverage.
    // It contains no traffic body, prompt, provider token or usable key material.
    const request = db.sqlite.prepare(`INSERT INTO request_audit
      (id,request_id,plan_id,user_id,key_id,credential_id,usage_observer,status,
       upstream_status,error_code,latency_ms,total_tokens,created_at,response_model,api_equivalent_usd_ticks)
      VALUES (?,?,'codex.responses',?,?,?,'responses',?,?,?,?,?,?,'gpt-5.5',?)`);
    for (let index = 0; index < (scenario === "long" ? 32 : 12); index++) {
      const owner = ["member", "person-01", "person-02", "service-build"][index % 4]!;
      const at = new Date(now.getTime() - (index * 3 + 1) * 3_600_000).toISOString();
      const failed = index % 5 === 0;
      const tokens = failed || index % 3 === 0 ? null : (index + 1) * 120;
      request.run(`preview-request-${String(index).padStart(2,"0")}`,`preview-correlation-${index}`,owner,`${owner}-key`,scenario === "long" && index % 3 === 1 ? "preview-alternate" : "preview-codex",failed ? "error" : "ok",failed ? null : 200,failed ? "provider_upstream_transport_error" : null,failed ? null : 350 + index * 80,tokens,at,tokens === null ? null : tokens * 50000);
      db.sqlite.prepare("UPDATE api_keys SET last_used_at=? WHERE id=? AND (last_used_at IS NULL OR last_used_at<?)").run(at,`${owner}-key`,at);
    }
    seedLedgers(db.sqlite, now);
    seedCatalog(db.sqlite, now);
    seedMemberSpace(db.sqlite, now);
    db.sqlite.prepare(`INSERT INTO usage_daily (user_id,day,plan_id,response_model,requests,ok_requests,total_tokens,token_measurements,provider_cost_usd_ticks,cost_measurements,last_seen_at)
      VALUES ('member',?,'grok.responses','grok-4.6',3,3,800,2,5944000,2,?)`).run(stamp.slice(0,10),stamp);
  }
  const cookies = new Map<string, string>();
  for (const id of ["admin", "member"]) cookies.set(id, `${CONSOLE_COOKIE}=${await createConsoleSession(env, { id, email: `${id}@example.test`, sessionEpoch: 0 }, now)}`);
  return { env, cookies, close: () => db.close() };
}

/**
 * The change, denial and test ledgers as a working day leaves them: the shared Grok connection
 * needed reauthorization an hour ago and keys bound to it were refused since; one member ran out
 * of Codex allowance; an administrator changed an allowance and granted xAI access yesterday.
 * Synthetic identifiers only; no traffic, token or request body.
 */
function seedLedgers(sqlite: ReturnType<typeof createTestD1>["sqlite"], now: Date): void {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const day = now.toISOString().slice(0, 10);
  sqlite.prepare("UPDATE credentials SET status='reauth_required', updated_at=? WHERE id='preview-xai'").run(ago(68));
  sqlite.prepare("INSERT INTO xai_connection_access (user_id,credential_id,updated_at) VALUES ('person-01','preview-xai',?)").run(ago(19 * 60));
  sqlite.prepare(`INSERT INTO api_key_surface_credentials (api_key_id,surface_grant,credential_id,created_at,updated_at) VALUES ('person-01-key','surface:xai','preview-xai',?,?)`).run(ago(3000), ago(3000));
  const change = sqlite.prepare(`INSERT INTO control_changes (id,at,actor_kind,actor_email,actor_user_id,actor_role,action,result,meta,subjects) VALUES (?,?,?,?,?,?,?,'ok',?,?)`);
  const admin = ["console", "admin@example.test", "admin", "admin"] as const;
  change.run("chg_preview_grant", ago(19 * 60), ...admin, "xai_access.grant", JSON.stringify({ credential_id: "preview-xai", granted: true }), JSON.stringify([["user", "person-01"], ["credential", "preview-xai"]]));
  change.run("chg_preview_key", ago(21 * 60), "console", "member@example.test", "member", "user", "key.replace.create", "{}", JSON.stringify([["api_key", "member-key"], ["user", "member"]]));
  change.run("chg_preview_credit", ago(113), ...admin, "credit_policy.set", JSON.stringify({ user_id: "person-02", surface_grant: "surface:grok", monthly_allowance: 50 }), JSON.stringify([["user", "person-02"]]));
  change.run("chg_preview_reauth", ago(68), "system", null, null, null, "credential.reauth_required", JSON.stringify({ capability_source: "grok" }), JSON.stringify([["credential", "preview-xai"]]));
  const denial = sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at) VALUES (?,?,?,?,?,?,?,?,?)`);
  denial.run(day, "person-01-key", "person-01", "surface:xai", "preview-xai", "reauth_required", 23, ago(67), ago(4));
  denial.run(day, "member-key", "member", "surface:codex", "", "surface_credit_exhausted", 41, ago(176), ago(6));
  const probe = sqlite.prepare(`INSERT INTO probes (id,actor,operation,upstream,connection,generation,revision,egress,colo,started,finished,status,outcome) VALUES (?, 'admin', ?, ?, ?, '', '1', ?, 'SJC', ?, ?, ?, ?)`);
  probe.run("probe-preview-codex", "L2", "chatgpt", "preview-codex", "proxy", ago(1), ago(1), 200, "success");
  probe.run("probe-preview-xai", "L2", "grok_cli", "preview-xai", "direct", ago(66), ago(66), 401, "denied");
  probe.run("probe-preview-origin", "L1", "xai", "", "proxy", ago(40 * 60), ago(40 * 60), 200, "reached");
}

/**
 * What the operation catalog reads beyond the ledgers: the administrator's own key on the team
 * Codex connection (so it can be tested), a test that still speaks for that connection, records
 * of a catalog read, a WebSocket and a failure, and an administrator's xAI egress selection.
 */
function seedCatalog(sqlite: ReturnType<typeof createTestD1>["sqlite"], now: Date): void {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const updated = (sqlite.prepare("SELECT updated_at FROM credentials WHERE id='preview-codex'").get() as { updated_at: string }).updated_at;
  sqlite.prepare(`INSERT INTO api_keys (id,user_id,key_prefix,key_hash,name,family_id,expires_at,created_at) VALUES ('admin-key','admin','display_admin','invalid-preview-hash','测试密钥','admin-family',?,?)`)
    .run(new Date(now.getTime() + 30 * 86400000).toISOString(), ago(3000));
  sqlite.prepare(`INSERT INTO api_key_surface_credentials (api_key_id,surface_grant,credential_id,created_at,updated_at) VALUES ('admin-key','surface:codex','preview-codex',?,?)`).run(ago(3000), ago(3000));
  const revision = probeCatalog(new Map()).find(entry => entry.id === "codex.models")?.route?.revision ?? "1";
  sqlite.prepare("UPDATE probes SET generation=?, revision=? WHERE id='probe-preview-codex'").run(updated, revision);
  const request = sqlite.prepare(`INSERT INTO request_audit (id,request_id,plan_id,user_id,key_id,credential_id,usage_observer,status,upstream_status,error_code,latency_ms,created_at)
    VALUES (?,?,?,'member','member-key','preview-codex','none',?,?,?,40,?)`);
  request.run("preview-catalog-models", "preview-catalog-models", "codex.models", "ok", 200, null, ago(9));
  request.run("preview-catalog-socket", "preview-catalog-socket", "codex.responses_websocket", "ok", 101, null, ago(37));
  request.run("preview-catalog-speech", "preview-catalog-speech", "codex.audio_transcriptions", "error", 502, null, ago(60 * 19));
  sqlite.prepare("INSERT INTO egress_selections (upstream,origin,selection,seq,updated_at) VALUES ('xai','https://api.x.ai','proxy',1,?) ON CONFLICT(upstream) DO UPDATE SET selection='proxy', seq=1, updated_at=excluded.updated_at").run(ago(60 * 40));
  sqlite.prepare(`INSERT INTO control_changes (id,at,actor_kind,actor_email,actor_user_id,actor_role,action,result,meta,subjects) VALUES ('chg_preview_egress',?,'console','admin@example.test','admin','admin','egress.set','ok',?,?)`)
    .run(ago(60 * 40), JSON.stringify({ origin: "https://api.x.ai", previous: "direct", selection: "proxy", effective: "proxy" }), JSON.stringify([["upstream", "xai"]]));
}

/**
 * The member's own space as the member console shows it: a second key that expires soon and is
 * bound to the shared xAI connection that needs reauthorization, refusals on it, this month's Codex
 * allowance used up, allowance admissions for two of the member's requests, and a managed service account.
 */
function seedMemberSpace(sqlite: ReturnType<typeof createTestD1>["sqlite"], now: Date): void {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const day = now.toISOString().slice(0, 10);
  const period = `${day.slice(0, 7)}-01`;
  sqlite.prepare(`INSERT INTO api_keys (id,user_id,key_prefix,key_hash,name,family_id,expires_at,last_used_at,created_at) VALUES ('member-ci-key','member','display_member_ci','invalid-preview-hash','CI','member-ci-family',?,?,?)`)
    .run(new Date(now.getTime() + 12 * 86_400_000).toISOString(), ago(40), ago(78 * 24 * 60));
  // The member also manages the active build service account.
  sqlite.prepare("INSERT INTO service_account_owners (service_user_id,owner_user_id,revision,updated_at) VALUES ('service-build','member',1,?)").run(ago(3000));
  sqlite.prepare("INSERT INTO xai_connection_access (user_id,credential_id,updated_at) VALUES ('member','preview-xai',?)").run(ago(3000));
  for (const [grant, credential] of [["surface:codex", "preview-codex"], ["surface:xai", "preview-xai"]]) {
    sqlite.prepare(`INSERT INTO api_key_surface_credentials (api_key_id,surface_grant,credential_id,created_at,updated_at) VALUES ('member-ci-key',?,?,?,?)`).run(grant, credential, ago(3000), ago(3000));
  }
  sqlite.prepare(`INSERT INTO admission_denials (day,key_id,user_id,surface_grant,credential_id,reason,denials,first_at,last_at) VALUES (?,'member-ci-key','member','surface:xai','preview-xai','reauth_required',3,?,?)`).run(day, ago(50), ago(12));
  sqlite.prepare(`INSERT INTO user_surface_credit_usage (user_id,surface_grant,period_start,consumed_credits) VALUES ('member','surface:codex',?,100)`).run(period);
  for (const id of ["preview-request-04", "preview-request-08"]) {
    const at = (sqlite.prepare("SELECT created_at FROM request_audit WHERE id = ?").get(id) as { created_at: string } | undefined)?.created_at;
    if (at) sqlite.prepare(`INSERT INTO credit_admissions (attempt_id,user_id,key_id,surface_grant,period_start,plan_id,credit_charge,admitted_at,terminal_confirmed) VALUES (?,'member','member-key','surface:codex',?,'codex.responses',1,?,1)`).run(id, period, at);
  }
}
