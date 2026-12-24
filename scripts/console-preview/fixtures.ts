import { readSnapshot, importSnapshot } from "./snapshot";
import { seedCredential, seedPersonalConnection, seedCreditUsage, seedKey, seedRow, seedUser, setAllowance, setDefaultCredential } from "../../tests/support/rows";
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
    DB: db.binding, CONSOLE_HOST: new URL(PREVIEW_ORIGIN).hostname,
    CONSOLE_EMAIL_DOMAIN: "example.test", API_KEY_HASH_PEPPER: "local-preview-only",
    RUNTIME_MCP_ORIGIN: "",
    RUNTIME_CREDENTIALS: undefined as unknown as Env["RUNTIME_CREDENTIALS"],
    RUNTIME_OAUTH: undefined as unknown as Env["RUNTIME_OAUTH"],
    TOKEN_ENCRYPTION_KEY_V1: "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=",
    ADMIN_SECRET: "local-preview-only", EGRESS_PROXY_SECRET: "local-preview-only",
    FEISHU_APP_ID: "local-preview", FEISHU_APP_SECRET: "local-preview",
    CREDENTIAL_EVENTS: undefined as unknown as Env["CREDENTIAL_EVENTS"],
    TOKEN_AUTHORITY: {
      idFromName: (name: string) => name,
      get: (id: string) => (id === "preview-codex" || id.startsWith("personal-codex:")) && (scenario === "populated" || scenario === "long")
        ? Object.fromEntries(["fresh", "getOwnerAccessToken"].map(read => [read, async () => ({ ok: true, value: { access_token: "synthetic-preview-placeholder" } })]))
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
    // The provider's account reads as a synthetic plan reports them: two windows, credits, daily tokens and resets.
    const days = Array.from({ length: 14 }, (_, index) => ({
      start_date: new Date(Date.parse(stamp.slice(0, 10)) - (13 - index) * 86_400_000).toISOString().slice(0, 10),
      tokens: [180_000, 260_000, 220_000, 90_000, 340_000, 210_000, 20_000][index % 7]! * (index < 7 ? 1 : 2)
    }));
    const reads: Record<string, unknown> = {
      "/backend-api/wham/usage": { plan_type: "plus", rate_limit: { allowed: true, limit_reached: false,
        primary_window: { used_percent: 14, limit_window_seconds: 18_000, reset_after_seconds: 9_000 },
        secondary_window: { used_percent: 70, limit_window_seconds: 604_800, reset_at: resetAt } },
        credits: { has_credits: true, unlimited: false, balance: "0", approx_local_messages: [1, 2], approx_cloud_messages: [1, 2] } },
      "/backend-api/wham/profiles/me": { stats: { lifetime_tokens: 4_820_000, peak_daily_tokens: 680_000, daily_usage_buckets: days } },
      "/backend-api/wham/rate-limit-reset-credits": { available_count: 1, credits: [
        { id: "preview-reset-1", reset_type: "codexRateLimits", status: "available", granted_at: stamp, expires_at: new Date(resetAt * 1000 + 5 * 86_400_000).toISOString(), title: "Full reset" },
        { id: "preview-reset-2", reset_type: "codexRateLimits", status: "redeemed", granted_at: stamp, expires_at: null, title: "Full reset" }
      ] }
    };
    env.EGRESS_PROXY = {
      fetch: async (input: RequestInfo | URL) => {
        const path = String(input).replace("http://egress-proxy.internal", "");
        return Object.hasOwn(reads, path) ? Response.json(reads[path]) : new Response(null, { status: 503 });
      }
    } as unknown as Fetcher;
  }
  for (const role of ["admin", "member"] as const) {
    seedUser(db, { id: role, email: `${role}@example.test`, role: role === "admin" ? "admin" : "user", at: stamp });
  }
  if (scenario !== "empty") {
    const people = scenario === "long" ? 48 : 8;
    for (let index = 0; index < people; index++) {
      const id = `person-${String(index + 1).padStart(2, "0")}`;
      const email = scenario === "long" && index === 0 ? "long.department.and.project.name@example.test" : `${["lin", "chen", "wang", "zhou"][index % 4]}.${index + 1}@example.test`;
      seedUser(db, { id, email, role: "user", status: index === 3 ? "disabled" : "active", at: stamp });
    }
    for (const [id, name, status] of [["service-build", "每日构建", "active"], ["service-report", "用量周报", "disabled"]] as const) {
      seedUser(db, { id, role: "user", status, account_kind: "service", display_name: name, at: stamp });
    }
    // One service has a manager; the active one still needs one, so both list states and the attention item show.
    seedRow(db, "service_account_owners", { service_user_id: "service-report", owner_user_id: "member", revision: 1, updated_at: stamp });
    seedCredential(db, { id: "preview-codex", label: "团队 Codex", at: stamp });
    seedCredential(db, { id: "preview-xai", capability_source: "grok", label: "共享团队连接", at: stamp });
    setDefaultCredential(db, "surface:xai", "preview-xai", stamp);
    setDefaultCredential(db, "surface:codex", "preview-codex", stamp);
    setAllowance(db, 100, { surface_grant: "surface:codex" });
    for (const id of ["member", "person-01", "person-02", "service-build"]) {
      seedKey(db, { id: `${id}-key`, user_id: id, key_prefix: `display_${id}`, key_hash: "invalid-preview-hash", name: "工作电脑",
        expires_at: new Date(now.getTime()+30*86400000).toISOString(), at: stamp, bindings: { "surface:codex": "preview-codex" } });
    }
    if (scenario === "long") seedCredential(db, { id: "preview-alternate", label: "备用 Codex", at: stamp });
    // Display-only metadata exercises records, exact-key evidence and coverage.
    // It contains no traffic body, prompt, provider token or usable key material.
    for (let index = 0; index < (scenario === "long" ? 32 : 12); index++) {
      const owner = ["member", "person-01", "person-02", "service-build"][index % 4]!;
      const at = new Date(now.getTime() - (index * 3 + 1) * 3_600_000).toISOString();
      const failed = index % 5 === 0;
      const tokens = failed || index % 3 === 0 ? null : (index + 1) * 120;
      seedRow(db, "request_audit", { id: `preview-request-${String(index).padStart(2,"0")}`, request_id: `preview-correlation-${index}`,
        plan_id: "codex.responses", user_id: owner, key_id: `${owner}-key`,
        credential_id: scenario === "long" && index % 3 === 1 ? "preview-alternate" : "preview-codex", usage_observer: "responses",
        status: failed ? "error" : "ok", upstream_status: failed ? null : 200, error_code: failed ? "provider_upstream_transport_error" : null,
        latency_ms: failed ? null : 350 + index * 80, total_tokens: tokens,
        input_tokens: tokens === null ? null : tokens / 6, output_tokens: tokens === null ? null : tokens * 5 / 6, created_at: at, response_model: "gpt-5.5",
        api_equivalent_usd_ticks: tokens === null ? null : tokens * 50000 });
      db.sqlite.prepare("UPDATE api_keys SET last_used_at=? WHERE id=? AND (last_used_at IS NULL OR last_used_at<?)").run(at,`${owner}-key`,at);
    }
    seedPersonalSubscriptions(db, now, scenario === "long");
    seedLedgers(db.sqlite, now);
    seedCatalog(db.sqlite, now);
    seedMemberSpace(db.sqlite, now);
    seedOlderRecords(db.sqlite, now);
    seedRow(db, "usage_daily", { user_id: "member", day: stamp.slice(0,10), plan_id: "grok.responses", response_model: "grok-4.6", credential_id: "preview-xai", requests: 3,
      ok_requests: 3, input_tokens: 700, cached_input_tokens: 240, output_tokens: 100, total_tokens: 800, token_measurements: 2, provider_cost_usd_ticks: 5944000, cost_measurements: 2, last_seen_at: stamp });
    seedMediaUsage(db, now);
    if (scenario === "long") {
      // Exercise date comparison, admission and a migration destination in the same detail. The connection is
      // paused last: a paused connection accepts no new key binding.
      db.sqlite.prepare(`UPDATE credentials SET upstream_email='operations.team@example.test',
        admission_state='paused', expires_at=?, last_refresh_at=? WHERE id='preview-codex'`)
        .run(new Date(now.getTime()+7*86400000).toISOString(), stamp);
    }
  }
  const cookies = new Map<string, string>();
  for (const id of ["admin", "member"]) cookies.set(id, `${CONSOLE_COOKIE}=${await createConsoleSession(env, { id, email: `${id}@example.test`, sessionEpoch: 0 }, now)}`);
  return { env, cookies, close: () => db.close() };
}

/** Image and video tasks through both xAI services, and a model whose requests recorded no tokens. */
function seedMediaUsage(db: ReturnType<typeof createTestD1>, now: Date): void {
  const at = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  const tasks = (user_id: string, days: number, plan_id: string, capability: string, row: Record<string, number>) => seedRow(db, "media_usage_daily", {
    user_id, day: at(days).slice(0, 10), plan_id, capability, credential_id: "preview-xai", last_seen_at: at(days), ...row });
  tasks("member", 5, "grok.images_generations", "image_generation", { started_jobs: 3, completed_jobs: 3, outputs: 3, output_measurements: 3, provider_cost_usd_ticks: 600_000_000, cost_measurements: 3 });
  tasks("member", 2, "grok.images_generations", "image_generation", { started_jobs: 2, completed_jobs: 2, outputs: 2, output_measurements: 2, provider_cost_usd_ticks: 400_000_000, cost_measurements: 2 });
  tasks("member", 2, "grok.videos_generations", "video_generation", { started_jobs: 2, completed_jobs: 1, expired_jobs: 1, outputs: 1, output_measurements: 1, video_seconds: 8, duration_measurements: 1, provider_cost_usd_ticks: 800_000_000, cost_measurements: 1 });
  tasks("member", 0, "grok.videos_generations", "video_generation", { started_jobs: 1, completed_jobs: 1, outputs: 1, output_measurements: 1, video_seconds: 8, duration_measurements: 1, provider_cost_usd_ticks: 800_000_000, cost_measurements: 1 });
  tasks("member", 1, "grok.images_edits", "image_edit", { started_jobs: 1, completed_jobs: 1, outputs: 1, output_measurements: 1, provider_cost_usd_ticks: 200_000_000, cost_measurements: 1 });
  tasks("person-01", 4, "xai.images_generations", "image_generation", { started_jobs: 2, completed_jobs: 2, outputs: 2, output_measurements: 2, provider_cost_usd_ticks: 400_000_000, cost_measurements: 2 });
  seedRow(db, "usage_daily", { user_id: "person-02", day: at(4).slice(0, 10), plan_id: "xai.responses", response_model: "grok-4.6-fast", credential_id: "preview-xai",
    requests: 2, ok_requests: 2, last_seen_at: at(4) });
}

/**
 * The member's own ChatGPT connections: one serving, with some requests that recorded no tokens. The long
 * scenario adds one to authorize again, whose name is long, and one the member disconnected.
 */
function seedPersonalSubscriptions(db: ReturnType<typeof createTestD1>, now: Date, long: boolean): void {
  const at = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
  const connect = (id: string, email: string | null, key: string | null) => {
    seedCredential(db, { id, kind: "personal", label: `ChatGPT · ${id.slice(-8)}`, upstream_email: email, at: at(200) });
    seedPersonalConnection(db, { credential_id: id, owner_user_id: "member" });
    if (key) seedKey(db, { id: `${id}-key`, user_id: "member", name: key, key_prefix: `display_${id.slice(-4)}`, key_hash: `invalid-${id}`,
      expires_at: at(-720), at: at(200), bindings: { "surface:codex": id } });
  };
  connect("personal_00000000-0000-4000-8000-00001a2b3c4d", null, "个人电脑");
  for (let index = 0; index < 9; index++) seedRow(db, "request_audit", { id: `preview-personal-${index}`, plan_id: "codex.responses", user_id: "member",
    key_id: "personal_00000000-0000-4000-8000-00001a2b3c4d-key", credential_id: "personal_00000000-0000-4000-8000-00001a2b3c4d", usage_observer: "responses", status: "ok", upstream_status: 200, latency_ms: 900,
    total_tokens: index % 4 === 0 ? null : 1_234_567 * (index + 1), created_at: at(index * 20 + 2), response_model: "gpt-5.5" });
  if (!long) return;
  connect("personal_00000000-0000-4000-8000-00005e6f7a8b", "long.personal.account.name@example.test", "用于每日构建和发布检查的 Codex 密钥");
  connect("personal_00000000-0000-4000-8000-00009c0d1e2f", "old@example.test", null);
  db.sqlite.exec("UPDATE credentials SET status='reauth_required' WHERE id='personal_00000000-0000-4000-8000-00005e6f7a8b'; UPDATE personal_codex_connections SET vault_id=NULL WHERE credential_id='personal_00000000-0000-4000-8000-00009c0d1e2f'");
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
  seedRow(sqlite, "xai_connection_access", { user_id: "person-01", credential_id: "preview-xai", updated_at: ago(19 * 60) });
  seedRow(sqlite, "api_key_surface_credentials", { api_key_id: "person-01-key", surface_grant: "surface:xai", credential_id: "preview-xai",
    created_at: ago(3000), updated_at: ago(3000) });
  const admin = { actor_kind: "console", actor_email: "admin@example.test", actor_user_id: "admin", actor_role: "admin" };
  for (const change of [
    { id: "chg_preview_grant", at: ago(19 * 60), ...admin, action: "xai_access.grant", meta: JSON.stringify({ credential_id: "preview-xai", previous_granted: false, granted: true, revision: 1 }), subjects: JSON.stringify([["user", "person-01"], ["credential", "preview-xai"]]) },
    { id: "chg_preview_key", at: ago(21 * 60), actor_kind: "console", actor_email: "member@example.test", actor_user_id: "member", actor_role: "user", action: "key.replace.create", meta: "{}", subjects: JSON.stringify([["api_key", "member-key"], ["user", "member"]]) },
    { id: "chg_preview_credit", at: ago(113), ...admin, action: "credit_policy.set", meta: JSON.stringify({ user_id: "person-02", surface_grant: "surface:grok", mode: "limited", monthly_allowance: 50, previous_mode: null, previous_monthly_allowance: null }), subjects: JSON.stringify([["user", "person-02"]]) },
    { id: "chg_preview_reauth", at: ago(68), actor_kind: "system", actor_email: null, actor_user_id: null, actor_role: null, action: "credential.reauth_required", meta: JSON.stringify({ capability_source: "grok" }), subjects: JSON.stringify([["credential", "preview-xai"]]) }
  ]) seedRow(sqlite, "control_changes", { ...change, result: "ok" });
  seedRow(sqlite, "admission_denials", { day, key_id: "person-01-key", user_id: "person-01", surface_grant: "surface:xai", credential_id: "preview-xai", reason: "reauth_required", denials: 23, first_at: ago(67), last_at: ago(4) });
  seedRow(sqlite, "admission_denials", { day, key_id: "member-key", user_id: "member", surface_grant: "surface:codex", credential_id: "", reason: "surface_credit_exhausted", denials: 41, first_at: ago(176), last_at: ago(6) });
  for (const probe of [
    { id: "probe-preview-codex", operation: "L2", upstream: "chatgpt", connection: "preview-codex", egress: "proxy", started: ago(1), finished: ago(1), status: 200, outcome: "success" },
    { id: "probe-preview-xai", operation: "L2", upstream: "grok_cli", connection: "preview-xai", egress: "direct", started: ago(66), finished: ago(66), status: 401, outcome: "denied" },
    { id: "probe-preview-origin", operation: "L1", upstream: "xai", connection: "", egress: "proxy", started: ago(40 * 60), finished: ago(40 * 60), status: 200, outcome: "reached" }
  ]) seedRow(sqlite, "probes", { ...probe, actor: "admin", generation: "", revision: "1" });
}

/**
 * What the operation catalog reads beyond the ledgers: the administrator's own key on the team
 * Codex connection (so it can be tested), a test that still speaks for that connection, records
 * of a catalog read, a WebSocket and a failure, and an administrator's xAI egress selection.
 */
function seedCatalog(sqlite: ReturnType<typeof createTestD1>["sqlite"], now: Date): void {
  const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const updated = (sqlite.prepare("SELECT updated_at FROM credentials WHERE id='preview-codex'").get() as { updated_at: string }).updated_at;
  seedKey(sqlite, { id: "admin-key", user_id: "admin", key_prefix: "display_admin", key_hash: "invalid-preview-hash", name: "测试密钥",
    expires_at: new Date(now.getTime() + 30 * 86400000).toISOString(), at: ago(3000), bindings: { "surface:codex": "preview-codex" } });
  const revision = probeCatalog(new Map()).find(entry => entry.id === "codex.models")?.revision ?? "1";
  sqlite.prepare("UPDATE probes SET generation=?, revision=? WHERE id='probe-preview-codex'").run(updated, revision);
  for (const [id, plan_id, status, upstream_status, at] of [
    ["preview-catalog-models", "codex.models", "ok", 200, ago(9)],
    ["preview-catalog-socket", "codex.responses_websocket", "ok", 101, ago(37)],
    ["preview-catalog-speech", "codex.audio_transcriptions", "error", 502, ago(60 * 19)]
  ] as const) {
    seedRow(sqlite, "request_audit", { id, request_id: id, plan_id, user_id: "member", key_id: "member-key", credential_id: "preview-codex",
      usage_observer: "none", status, upstream_status, error_code: null, latency_ms: 40, created_at: at });
  }
  seedRow(sqlite, "egress_selections", { upstream: "xai", selection: "proxy", seq: 1, updated_at: ago(60 * 40) });
  seedRow(sqlite, "control_changes", { id: "chg_preview_egress", at: ago(60 * 40), actor_kind: "console", actor_email: "admin@example.test",
    actor_user_id: "admin", actor_role: "admin", action: "egress.set", result: "ok",
    meta: JSON.stringify({ origin: "https://api.x.ai", previous: "direct", selection: "proxy", effective: "proxy" }), subjects: JSON.stringify([["upstream", "xai"]]) });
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
  // The member also manages the active build service account.
  seedRow(sqlite, "service_account_owners", { service_user_id: "service-build", owner_user_id: "member", revision: 1, updated_at: ago(3000) });
  // xAI access comes first: a key binds to the xAI connection only for a member who has access.
  seedRow(sqlite, "xai_connection_access", { user_id: "member", credential_id: "preview-xai", updated_at: ago(3000) });
  seedKey(sqlite, { id: "member-ci-key", user_id: "member", key_prefix: "display_member_ci", key_hash: "invalid-preview-hash", name: "CI",
    expires_at: new Date(now.getTime() + 12 * 86_400_000).toISOString(), last_used_at: ago(40), at: ago(78 * 24 * 60),
    bindings: { "surface:codex": "preview-codex", "surface:xai": "preview-xai" }, bound_at: ago(3000) });
  seedRow(sqlite, "admission_denials", { day, key_id: "member-ci-key", user_id: "member", surface_grant: "surface:xai", credential_id: "preview-xai",
    reason: "reauth_required", denials: 3, first_at: ago(50), last_at: ago(12) });
  seedCreditUsage(sqlite, { user_id: "member", surface_grant: "surface:codex", period_start: period, consumed_credits: 100 });
  for (const id of ["preview-request-04", "preview-request-08"]) {
    const at = (sqlite.prepare("SELECT created_at FROM request_audit WHERE id = ?").get(id) as { created_at: string } | undefined)?.created_at;
    if (at) seedRow(sqlite, "credit_admissions", { attempt_id: id, user_id: "member", key_id: "member-key", surface_grant: "surface:codex",
      period_start: period, plan_id: "codex.responses", credit_charge: 1, admitted_at: at, terminal_confirmed: 1 });
  }
}

/** Records from before today: access granted to three accounts in one step, and refusals in this window and in an earlier month. */
function seedOlderRecords(sqlite: ReturnType<typeof createTestD1>["sqlite"], now: Date): void {
  const ago = (days: number, minutes = 0) => new Date(now.getTime() - days * 86_400_000 - minutes * 60_000).toISOString();
  for (const [index, user] of ["person-01", "person-02", "member"].entries()) {
    seedRow(sqlite, "control_changes", { id: `chg_preview_batch_${index}`, at: ago(6), actor_kind: "console", actor_email: "admin@example.test",
      actor_user_id: "admin", actor_role: "admin", action: "xai_access.grant", result: "ok",
      meta: JSON.stringify({ credential_id: "preview-xai", previous_granted: false, granted: true, revision: 1 }), subjects: JSON.stringify([["user", user], ["credential", "preview-xai"]]) });
  }
  for (const [days, reason, denials, surface_grant] of [[8, "scope_denied", 4, "surface:grok"], [26, "surface_credit_exhausted", 12, "surface:codex"]] as const) {
    seedRow(sqlite, "admission_denials", { day: ago(days).slice(0, 10), key_id: "member-key", user_id: "member", surface_grant, credential_id: "", reason, denials, first_at: ago(days), last_at: ago(days) });
  }
}
