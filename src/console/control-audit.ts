import { isSafePublicId } from "./return-target";
import { personLabel } from "./format";
import { inventoryUrl } from "./ui/href";

export interface ControlAuditRow {
  readonly at: string;
  readonly actor_kind: string;
  readonly actor_email: string | null;
  readonly actor_role: string | null;
  readonly action: string;
  readonly target_type: string;
  readonly target_id: string;
  readonly result: string;
  readonly target_label: string | null;
  readonly target_href: string | null;
  readonly xai?: { accountId: string | null; currentLabel: string | null; before: boolean | null; after: boolean | null; revision: number | null };
  readonly cleanup?: "cleared" | "failed" | null;
}

interface JoinedAuditRow extends Omit<ControlAuditRow, "target_label" | "target_href"> {
  readonly person_id: string | null;
  readonly email: string | null;
  readonly account_kind: string | null;
  readonly display_name: string | null;
  readonly key_id: string | null;
  readonly key_owner: string | null;
  readonly key_prefix: string | null;
  readonly codex_id: string | null;
  readonly codex_label: string | null;
  readonly grok_id: string | null;
  readonly grok_label: string | null;
  readonly access_id: string | null;
  readonly access_label: string | null;
  readonly before_grant: string | null;
  readonly after_grant: string | null;
  readonly access_revision: number | null;
  readonly token_cleanup: string | null;
}

/** Current object labels aid navigation; historical actor snapshots stay untouched.
 * Resolve only the bounded audit window. Never read credentials or probe providers. */
export async function readControlAudit(env: Env, canonicalUrl: string, person: string | null = null): Promise<{ rows: ControlAuditRow[]; truncated: boolean }> {
  const result = await env.DB.prepare(`
    WITH recent AS (
      SELECT rowid AS insertion_order, at, actor_kind, actor_email, actor_role, action, target_type, target_id, result,
        CASE WHEN json_valid(meta) THEN meta ELSE '{}' END AS metadata
      FROM operator_mutation_audit ${person ? "WHERE target_type = 'user' AND target_id = ?" : ""}
      ORDER BY at DESC, rowid DESC LIMIT 101
    ), events AS (
      SELECT r.*,
        CASE WHEN action IN ('xai_access.grant','xai_access.revoke') AND json_type(metadata,'$.account_id') = 'text'
          THEN json_extract(metadata,'$.account_id') END AS access_id,
        CASE WHEN action IN ('xai_access.grant','xai_access.revoke') THEN json_type(metadata,'$.previous_granted') END AS before_grant,
        CASE WHEN action IN ('xai_access.grant','xai_access.revoke') THEN json_type(metadata,'$.granted') END AS after_grant,
        CASE WHEN action IN ('xai_access.grant','xai_access.revoke') AND json_type(metadata,'$.revision') = 'integer'
          THEN json_extract(metadata,'$.revision') END AS access_revision,
        CASE WHEN target_type = 'credential' THEN json_extract(metadata,'$.kind') END AS credential_kind,
        CASE WHEN action IN ('credential.cleanup','credential.cleanup_retry') THEN json_extract(metadata,'$.token_cleanup') END AS token_cleanup
      FROM recent r
    )
    SELECT a.at, a.actor_kind, a.actor_email, a.actor_role, a.action, a.target_type, a.target_id, a.result,
      u.id AS person_id, u.email, u.account_kind, u.display_name,
      k.id AS key_id, k.user_id AS key_owner, k.key_prefix,
      c.id AS codex_id, c.label AS codex_label, g.id AS grok_id, g.label AS grok_label,
      a.access_id, x.label AS access_label, a.before_grant, a.after_grant, a.access_revision, a.token_cleanup
    FROM events a
    LEFT JOIN users u ON a.target_type = 'user' AND u.id = a.target_id
    LEFT JOIN api_keys k ON a.target_type = 'api_key' AND k.id = a.target_id
    LEFT JOIN codex_auths c ON (a.target_type = 'codex_auth' OR a.credential_kind = 'codex') AND c.id = a.target_id AND c.kind = 'shared' AND c.environment = 'production'
    LEFT JOIN subscription_accounts g ON (a.target_type = 'subscription_account' OR a.credential_kind = 'grok') AND g.id = a.target_id AND g.capability_source = 'grok'
    LEFT JOIN subscription_accounts x ON x.id = a.access_id AND x.capability_source = 'grok'
    ORDER BY a.at DESC, a.insertion_order DESC
  `).bind(...(person ? [person] : [])).all<JoinedAuditRow>();
  const grant = (type: string | null) => type === "true" ? true : type === "false" ? false : null;
  return {
    truncated: result.results.length > 100,
    rows: result.results.slice(0, 100).map((row) => {
      let target_label: string | null = null;
      let target_href: string | null = null;
      if (row.target_type === "personal_codex_connection") {
        target_label = "个人 ChatGPT 连接";
      } else if (row.person_id) {
        target_label = personLabel({ id: row.person_id, email: row.email, account_kind: row.account_kind ?? undefined, display_name: row.display_name });
        target_href = inventoryUrl(canonicalUrl, { view: "access", person: row.person_id });
      } else if (row.key_id && row.key_owner) {
        target_label = row.key_prefix;
        target_href = inventoryUrl(canonicalUrl, { view: "access", person: row.key_owner, key: row.key_id });
      } else if (row.codex_id || row.grok_id) {
        target_label = row.codex_id ? row.codex_label : row.grok_label;
        target_href = inventoryUrl(canonicalUrl, { view: "credentials", account: row.codex_id ? `codex:${row.codex_id}` : `grok:${row.grok_id}` });
      }
      const accountId = row.access_id && isSafePublicId(row.access_id) ? row.access_id : null;
      return {
        ...(row.action === "xai_access.grant" || row.action === "xai_access.revoke" ? { xai: {
          accountId, currentLabel: accountId ? row.access_label : null, before: grant(row.before_grant), after: grant(row.after_grant),
          revision: Number.isSafeInteger(row.access_revision) && row.access_revision! > 0 ? row.access_revision : null
        } } : {}),
        ...(row.action === "credential.cleanup" || row.action === "credential.cleanup_retry"
          ? { cleanup: row.token_cleanup === "cleared" || row.token_cleanup === "failed" ? row.token_cleanup : null } : {}),
        at: row.at, actor_kind: row.actor_kind, actor_email: row.actor_email, actor_role: row.actor_role,
        action: row.action, target_type: row.target_type, target_id: row.target_type === "personal_codex_connection" ? "" : row.target_id, result: row.result, target_label, target_href };
    })
  };
}
