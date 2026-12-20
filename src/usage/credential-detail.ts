/** Each ledger carries the credential as a dimension. The plain report sums
 * over it; the credential report groups by the shared credential it names. An
 * empty, personal or unrecognized id has no public identity. */
export function detailSource(alias: "ud" | "mu", byCredential?: boolean) {
  if (!byCredential) return { fields: "", joins: "", grouping: "" };
  return {
    fields: `users.account_kind, users.display_name, c.id AS credential_id, c.label AS credential_label,`,
    joins: `LEFT JOIN credentials c ON c.id = ${alias}.credential_id AND c.kind = 'shared'`,
    grouping: ", c.id"
  };
}
