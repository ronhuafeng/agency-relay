/**
 * A key's surface grants are its api_key_surface_credentials rows: one binding per grant,
 * written with the key and kept after revocation. This projects them as a JSON array in
 * grant order, for a reader that selects keys; `keyId` is the SQL expression of the key id.
 */
export function keyGrantsSql(keyId: string): string {
  return `(SELECT json_group_array(surface_grant) FROM (
    SELECT surface_grant FROM api_key_surface_credentials WHERE api_key_id = ${keyId} ORDER BY surface_grant))`;
}

/** The grants `keyGrantsSql` projected. */
export function decodeKeyGrants(projection: string): string[] {
  return JSON.parse(projection) as string[];
}

/** A selected row with its projected grants decoded. */
export function withKeyGrants<T extends { scopes: string }>(row: T): Omit<T, "scopes"> & { scopes: string[] } {
  return { ...row, scopes: decodeKeyGrants(row.scopes) };
}
