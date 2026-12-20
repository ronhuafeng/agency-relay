import { HttpError } from "../errors";
import type { DashboardViewKey } from "./admin-location";

type ReadStage = "dispatch" | "initial_session" | "view" | "render" | "final_authority";

function errorCategory(error: unknown) {
  if (!(error instanceof Error)) return "read_failed";
  const message = error.message + (error.cause instanceof Error ? " " + error.cause.message : "");
  if (/no such (?:table|column)/iu.test(message)) return "schema_unavailable";
  if (/network connection lost|storage caused object to be reset|reset because its code was updated|\bSQLITE_BUSY\b/iu.test(message)) return "transient_storage";
  if (/\bD1_ERROR\b|\bSQLITE_ERROR\b/u.test(message)) return "database_error";
  return "read_failed";
}

/** One bounded retry shared by the session, local read and final check of a
 * single document. Never retry dispatch, rendering, provider calls or writes. */
export class ConsoleRead {
  readonly id = crypto.randomUUID();
  stage: ReadStage = "dispatch";
  private retried = false;

  constructor(private readonly signal: AbortSignal | undefined, readonly view: DashboardViewKey | "personal" | "unknown") {}

  async readOnly<T>(stage: "initial_session" | "view" | "final_authority", read: () => Promise<T>): Promise<T> {
    this.stage = stage;
    try {
      return await read();
    } catch (error) {
      if (this.retried || this.signal?.aborted || error instanceof HttpError || errorCategory(error) !== "transient_storage") throw error;
      // D1 can already retry individual SELECTs. Space the one additional
      // attempt across concurrent document reads without amplifying overload.
      this.retried = true;
      await new Promise<void>(resolve => setTimeout(resolve, 40 + Math.random() * 40));
      if (this.signal?.aborted) throw error;
      console.warn(JSON.stringify({ event: "console_read_retry", request_id: this.id, stage, view: this.view, error_category: "transient_storage" }));
      return read();
    }
  }

  failure(event: "console_read_failed" | "admin_dashboard_read_failed", error: unknown): void {
    console.error(JSON.stringify({ event, request_id: this.id, view: this.view, stage: this.stage,
      error_category: this.signal?.aborted ? "cancelled" : errorCategory(error), retried: this.retried }));
  }
}
