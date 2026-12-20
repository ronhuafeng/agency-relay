/** Each ledger carries the upstream connection as a dimension. The plain
 * report sums over it; the upstream report groups by the shared connection it
 * names. An empty, personal or unrecognized id has no public identity. */
export function detailSource(alias: "ud" | "mu", byUpstream?: boolean) {
  if (!byUpstream) return { fields: "", joins: "", grouping: "" };
  const id = "COALESCE(c.id, s.id)";
  return {
    fields: `users.account_kind, users.display_name, ${id} AS upstream_id, COALESCE(c.label, s.label) AS upstream_label,`,
    joins: `LEFT JOIN codex_auths c ON ${alias}.plan_id LIKE 'codex.%' AND c.kind = 'shared'
              AND c.id = ${alias}.upstream_id
            LEFT JOIN subscription_accounts s ON (${alias}.plan_id LIKE 'grok.%' OR ${alias}.plan_id LIKE 'xai.%')
              AND s.capability_source = 'grok' AND s.id = ${alias}.upstream_id`,
    grouping: `, ${id}`
  };
}
