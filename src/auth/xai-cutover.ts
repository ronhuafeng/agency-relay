import { HttpError } from "../errors";

// This old Worker stays closed after migration 0045 even when the temporary fence is removed.
export const XAI_CUTOVER_CLOSED_SQL = `EXISTS (
  SELECT 1 FROM sqlite_schema
  WHERE (type = 'trigger' AND name = 'relay_cutover_0045_user_status')
     OR (type = 'table' AND name = 'xai_connection_access')
)`;

export function xaiCutoverUnavailable(): HttpError {
  return new HttpError(503, "xAI is temporarily unavailable.", "server_error", "xai_cutover_maintenance", {
    headers: new Headers({"Retry-After": "60", "Cache-Control": "no-store"})
  });
}

export async function checkXaiIngress(db: D1Database): Promise<void> {
  try {
    const closed = await db.withSession("first-primary").prepare(
      `SELECT ${XAI_CUTOVER_CLOSED_SQL} AS closed`
    ).first<number>("closed");
    if (closed === 0) return;
  } catch {
    // An unreadable primary cannot establish that ingress is open.
  }
  throw xaiCutoverUnavailable();
}
