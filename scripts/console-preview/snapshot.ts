import { existsSync, readFileSync } from "node:fs";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

// Only display metadata. Never export session material, hashes, provider IDs or payloads.
export const snapshotColumns: Record<string, string[]> = {
  users: "id,email,status,created_at,updated_at,role,canonical_email,login_capable,account_kind,display_name".split(","),
  codex_auths: "id,kind,label,environment,status,admission_state,expires_at,last_refresh_at,created_at,updated_at".split(","),
  personal_codex_connections: ["codex_auth_id","owner_user_id","display_state"],
  subscription_accounts: "id,capability_source,environment,label,status,expires_at,refresh_available,last_refresh_at,reauth_required_at,last_success_at,last_failure_at,last_test_at,last_test_status,created_at,updated_at".split(","),
  api_keys: "id,user_id,status,scopes,expires_at,last_used_at,created_at,revoked_at,name,family_id".split(","),
  api_key_surface_credentials: "api_key_id,surface_grant,codex_auth_id,subscription_account_id,created_at,updated_at".split(","),
  xai_connection_access: "user_id,account_id,updated_at,granted,revision".split(","),
  organization_surface_credential_defaults: "surface_grant,codex_auth_id,subscription_account_id,created_at,updated_at".split(","),
  organization_surface_credit_defaults: "surface_grant,monthly_allowance,created_at,updated_at".split(","),
  user_surface_credit_policies: "user_id,surface_grant,monthly_allowance,created_at,updated_at".split(","),
  user_surface_credit_modes: "user_id,surface_grant,mode,created_at,updated_at".split(","),
  service_account_owners: "service_user_id,owner_user_id,revision,updated_at".split(",")
};
// Reports contain counters and display evidence, never traffic or session IDs.
export const reportSnapshotColumns: Record<string, string[]> = {
  user_surface_credit_usage: "user_id,surface_grant,period_start,consumed_credits,admitted_attempts,last_seen_at".split(","),
  usage_daily: "user_id,day,route_profile_id,response_model,requests,ok_requests,error_requests,input_tokens,cached_input_tokens,output_tokens,reasoning_tokens,total_tokens,token_measurements,provider_cost_usd_ticks,cost_measurements,first_seen_at,last_seen_at,api_equivalent_usd_ticks,api_equivalent_measurements,terminal_measurements,confirmed_completions".split(","),
  media_usage_daily: "user_id,day,route_profile_id,capability,started_jobs,completed_jobs,failed_jobs,expired_jobs,outputs,video_seconds,output_measurements,duration_measurements,first_seen_at,last_seen_at,provider_cost_usd_ticks,cost_measurements".split(","),
  request_audit: "id,route_profile_id,route,user_id,key_id,codex_auth_id,response_model,status,upstream_status,error_code,latency_ms,input_tokens,cached_input_tokens,output_tokens,reasoning_tokens,total_tokens,created_at,ingress_profile_id,ingress_protocol,resolved_model,capability_source,subscription_account_id,egress_profile_id,provider_cost_usd_ticks,cache_write_input_tokens,api_equivalent_usd_ticks,api_price_version".split(",")
};
export interface SnapshotQuery { table: string; columns: string[]; sql: string; countSql?: string }
export function snapshotQueries(email?: string, requestLimit?: number): SnapshotQuery[] {
  if (requestLimit !== undefined && (!Number.isInteger(requestLimit) || requestLimit < 1 || requestLimit > 5000)) throw new Error("Request display limit must be an integer from 1 to 5000");
  const query = (table: string, columns: string[], filter?: string): SnapshotQuery => {
    if (table==="personal_codex_connections") {
      // Only a display state leaves D1. No provider, client, vault or session identifiers.
      return {table,columns,sql:`SELECT codex_auth_id,owner_user_id,
        CASE WHEN vault_id IS NULL THEN 'disconnected'
             WHEN EXISTS (SELECT 1 FROM usable_personal_codex_connections u WHERE u.codex_auth_id=p.codex_auth_id) THEN 'active'
             ELSE 'reauth_required' END AS display_state
        FROM personal_codex_connections p${filter ? " WHERE "+filter : ""} LIMIT 5001`};
    }
    const from = `FROM ${table}${filter ? ` WHERE ${filter}` : ""}`;
    return table === "request_audit" && requestLimit !== undefined
      ? { table, columns, sql: `SELECT ${columns.join(",")} ${from} ORDER BY created_at DESC,id DESC LIMIT ${requestLimit}`, countSql: `SELECT COUNT(*) AS n ${from}` }
      : { table, columns, sql: `SELECT ${columns.join(",")} ${from} LIMIT 5001` };
  };
  if (email === undefined) return Object.entries({ ...snapshotColumns, ...reportSnapshotColumns }).map(([table, columns]) => query(table, columns));
  const canonical = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+$/.test(canonical)) throw new Error("A valid account email is required");
  const literal = `'${canonical.replaceAll("'", "''")}'`;
  const users = `SELECT id FROM users WHERE canonical_email=${literal} AND account_kind='human'`;
  const keys = `SELECT id FROM api_keys WHERE user_id IN (${users})`;
  const credentialReferences = (column: string) => `SELECT ${column} FROM organization_surface_credential_defaults UNION SELECT ${column} FROM api_key_surface_credentials WHERE api_key_id IN (${keys})`;
  const filters: Record<string, string> = {
    users: `id IN (${users})`,
    api_keys: `user_id IN (${users})`,
    api_key_surface_credentials: `api_key_id IN (${keys})`,
    codex_auths: `id IN (${credentialReferences("codex_auth_id")} UNION SELECT codex_auth_id FROM personal_codex_connections WHERE owner_user_id IN (${users}))`,
    personal_codex_connections: `owner_user_id IN (${users})`,
    subscription_accounts: `id IN (${credentialReferences("subscription_account_id")} UNION SELECT account_id FROM xai_connection_access WHERE user_id IN (${users}))`,
    organization_surface_credential_defaults: "1",
    organization_surface_credit_defaults: "1",
    user_surface_credit_policies: `user_id IN (${users})`,
    user_surface_credit_modes: `user_id IN (${users})`,
    service_account_owners: "0"
  };
  return Object.entries({ ...snapshotColumns, ...reportSnapshotColumns }).map(([table, columns]) => query(table, columns, filters[table] ?? `user_id IN (${users})`));
}
export const snapshotPath = "tmp/console-preview/snapshot.json";
export interface PreviewSnapshot { capturedAt: string; domain: string; accountScoped?: boolean; requestHistory?: { imported: number; available: number }; tables: Record<string, Record<string, SQLInputValue>[]> }
export function readSnapshot(): PreviewSnapshot | null {
  return existsSync(snapshotPath) ? JSON.parse(readFileSync(snapshotPath, "utf8")) as PreviewSnapshot : null;
}
export function importSnapshot(sqlite: DatabaseSync, snapshot: PreviewSnapshot) {
  const reportTables = Object.keys(reportSnapshotColumns);
  if (reportTables.some(table => snapshot.tables[table] !== undefined) && reportTables.some(table => !Array.isArray(snapshot.tables[table]))) throw new Error("Incomplete preview reports");
  sqlite.exec("BEGIN");
  try {
    for (const [table, columns] of Object.entries({ ...snapshotColumns, ...reportSnapshotColumns })) {
      const rows = snapshot.tables[table];
      if (rows === undefined && Object.hasOwn(reportSnapshotColumns, table)) continue;
      if (table==="personal_codex_connections") {
        if (!rows && snapshot.tables.codex_auths.some(auth=>auth.kind==="personal")) throw new Error("Refresh the preview snapshot to include personal connections");
        for (const [index,row] of (rows??[]).entries()) {
          // Local-only inert references let SQLite enforce ownership on every binding.
          const local="preview-only-"+index;
          sqlite.prepare(`INSERT INTO personal_codex_connections
            (codex_auth_id,owner_user_id,session_epoch,client_id,subject,upstream_account_id,credential_generation,vault_id)
            SELECT ?,id,console_session_epoch,'local-preview',?,?,1,? FROM users WHERE id=?`)
            .run(row.codex_auth_id!,local,local,local,row.owner_user_id!);
        }
        continue;
      }
      if (table === "xai_connection_access" && rows === undefined) {
        if (snapshot.tables.api_key_surface_credentials?.some(binding => binding.surface_grant === "surface:xai:production")
          || snapshot.tables.organization_surface_credential_defaults?.some(binding => binding.surface_grant === "surface:xai:production")) {
          throw new Error("Refresh the preview snapshot to include xAI connection permissions");
        }
        continue;
      }
      if (!Array.isArray(rows)) throw new Error("Incomplete preview snapshot");
      if (table === "organization_surface_credit_defaults") sqlite.exec(`DELETE FROM ${table}`);
      const extra = table === "api_keys" ? ["key_prefix", "key_hash"] : [];
      const names = [...columns, ...extra];
      const statement = sqlite.prepare(`INSERT INTO ${table} (${names.join(",")}) VALUES (${names.map(()=>"?").join(",")})`);
      rows.forEach((row,index) => {
        // A stored binding survives a subsequent revoke. Replay that sequence inside this
        // isolated import transaction so its final access is exactly the captured grant set.
        const historicXai = table === "api_key_surface_credentials" && row.surface_grant === "surface:xai:production";
        const provisional = historicXai && sqlite.prepare(`INSERT INTO xai_connection_access (user_id,account_id,updated_at)
          SELECT user_id, ?, ? FROM api_keys WHERE id = ? ON CONFLICT DO NOTHING`).run(row.subscription_account_id!, snapshot.capturedAt, row.api_key_id!);
        const personal=table==="codex_auths" && row.kind==="personal";
        const value=(name:string)=>{
          // Import historical bindings before restoring the captured pause/disconnect.
          if(personal && name==="status") return "active";
          if(name==="admission_state") return "enabled";
          return row[name] ?? (name==="terminal_measurements" || name==="confirmed_completions" ? 0 : null);
        };
        statement.run(...columns.map(value), ...(extra.length ? [`preview_${index}`, `invalid-preview-hash-${index}`] : []));
        if (provisional && provisional.changes) sqlite.prepare(`DELETE FROM xai_connection_access WHERE user_id = (SELECT user_id FROM api_keys WHERE id = ?) AND account_id = ?`).run(row.api_key_id!, row.subscription_account_id!);
      });
    }
    for (const auth of snapshot.tables.codex_auths.filter(row=>row.kind==="personal" || row.admission_state==="paused")) {
      sqlite.prepare("UPDATE codex_auths SET status=?,admission_state=? WHERE id=?").run(auth.status!,auth.admission_state??"enabled",auth.id!);
    }
    for (const row of snapshot.tables.personal_codex_connections??[]) {
      if(row.display_state==="disconnected") sqlite.prepare("UPDATE personal_codex_connections SET vault_id=NULL WHERE codex_auth_id=?").run(row.codex_auth_id!);
      else if(row.display_state==="reauth_required") sqlite.prepare("UPDATE personal_codex_connections SET client_id='preview-inactive' WHERE codex_auth_id=?").run(row.codex_auth_id!);
      else if(row.display_state!=="active") throw new Error("Unknown personal connection state");
    }
    sqlite.exec("COMMIT");
  } catch (error) { sqlite.exec("ROLLBACK"); throw error; }
}
