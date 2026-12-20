/** Each ledger carries the upstream connection as a dimension. The plain
 * report sums over it; the upstream report groups by the shared connection it
 * names. An empty, personal or unrecognized id has no public identity. */
export function detailSource(alias: "ud" | "mu", byUpstream?: boolean) {
  if (!byUpstream) return { fields: "", joins: "", grouping: "" };
  return {
    fields: `users.account_kind, users.display_name, c.id AS upstream_id, c.label AS upstream_label,`,
    joins: `LEFT JOIN credentials c ON c.id = ${alias}.upstream_id AND c.kind = 'shared'`,
    grouping: ", c.id"
  };
}
