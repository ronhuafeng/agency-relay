/** A split is evidence for exactly one complete daily group. In particular a
 * partially retained day must not assign the entire ledger to the last ID
 * seen in request_audit. Keep unmatched days intact under an unknown owner. */
const responseMeasures = [
  "requests", "ok_requests", "error_requests", "terminal_measurements", "confirmed_completions",
  "input_tokens", "cached_input_tokens", "output_tokens", "reasoning_tokens", "total_tokens",
  "token_measurements", "provider_cost_usd_ticks", "cost_measurements",
  "api_equivalent_usd_ticks", "api_equivalent_measurements"
];
const mediaMeasures = [
  "started_jobs", "completed_jobs", "failed_jobs", "expired_jobs", "outputs", "video_seconds",
  "output_measurements", "duration_measurements", "provider_cost_usd_ticks", "cost_measurements"
];

export function detailSource(alias: "ud" | "mu", where: string, byUpstream?: boolean) {
  const media = alias === "mu";
  const ledger = media ? "media_usage_daily" : "usage_daily";
  if (!byUpstream) return { cte: "", source: ledger, fields: "", joins: "", grouping: "", where };

  const detail = media ? "media_usage_upstream_daily" : "usage_upstream_daily";
  const keys = ["day", "user_id", "route_profile_id", media ? "capability" : "response_model"];
  const measures = media ? mediaMeasures : responseMeasures;
  const dailyKeys = keys.map(key => `b.${key}`).join(", ");
  const match = keys.map(key => `v.${key} = d.${key}`).join(" AND ");
  const reconciled = measures.map(field => field === "video_seconds"
    ? "ABS(SUM(d.video_seconds) - b.video_seconds) < 0.000001"
    : `SUM(d.${field}) = b.${field}`).join(" AND ");
  const projection = [...measures, "last_seen_at"].map(field =>
    `COALESCE(d.${field}, b.${field}) AS ${field}`).join(", ");
  const id = "COALESCE(c.id, s.id)";
  return {
    cte: `WITH scoped AS (
      SELECT * FROM ${ledger} AS ${alias} ${where}
    ), verified AS (
      SELECT ${dailyKeys} FROM scoped b JOIN ${detail} d USING (${keys.join(", ")})
      GROUP BY ${dailyKeys} HAVING ${reconciled}
    ), attributed AS (
      SELECT ${dailyKeys}, ${projection}, d.upstream_id
      FROM scoped b LEFT JOIN verified v USING (${keys.join(", ")})
      LEFT JOIN ${detail} d ON ${match}
    )`,
    source: "attributed",
    fields: `users.account_kind, users.display_name, ${id} AS upstream_id, COALESCE(c.label, s.label) AS upstream_label,`,
    joins: `LEFT JOIN codex_auths c ON ${alias}.route_profile_id LIKE 'codex.%' AND c.kind = 'shared'
              AND c.id = ${alias}.upstream_id
            LEFT JOIN subscription_accounts s ON (${alias}.route_profile_id LIKE 'grok.%' OR ${alias}.route_profile_id LIKE 'xai.%')
              AND s.capability_source = 'grok' AND s.id = ${alias}.upstream_id`,
    grouping: `, ${id}`,
    where: ""
  };
}
