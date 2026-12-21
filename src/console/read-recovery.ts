import { HttpError, errorKind, type ErrorKind } from "../errors";
import type { DashboardViewKey } from "./admin-location";
import type { MemberView } from "./member-href";

type ReadStage = "dispatch" | "initial_session" | "view" | "render" | "final_authority";
/** An organization view, a personal page (`me:<view>` once its location is parsed) or neither. */
export type ConsoleReadView = DashboardViewKey | "personal" | `me:${MemberView}` | "unknown";

const CATEGORIES: Readonly<Record<ErrorKind, "schema_unavailable" | "transient_storage" | "database_error" | "read_failed">> = {
  d1_schema: "schema_unavailable",
  // A rejected queue, a reset object and a lost connection leave a read safe to repeat.
  d1_overloaded: "transient_storage", d1_storage_reset: "transient_storage", connection_lost: "transient_storage", sqlite_busy: "transient_storage",
  d1_error: "database_error", sqlite_constraint: "database_error", d1_resource_limit: "database_error",
  durable_object_error: "read_failed", timeout: "read_failed", program_error: "read_failed", unknown: "read_failed"
};

/** One bounded retry shared by the session, local read and final check of a
 * single document. Never retry dispatch, rendering, provider calls or writes. */
export class ConsoleRead {
  readonly id = crypto.randomUUID();
  stage: ReadStage = "dispatch";
  private retried = false;
  private readonly degradedReads = new Set<string>();

  constructor(private readonly signal: AbortSignal | undefined, public view: ConsoleReadView) {}

  /** `retry: false` attributes a failure to its stage without repeating the read:
   * the read includes a provider or Durable Object call, or follows a write. */
  async readOnly<T>(stage: "initial_session" | "view" | "final_authority", read: () => Promise<T>, retry = true): Promise<T> {
    this.stage = stage;
    try {
      return await read();
    } catch (error) {
      const kind = errorKind(error);
      if (!retry || this.retried || this.signal?.aborted || error instanceof HttpError || CATEGORIES[kind] !== "transient_storage") throw error;
      // D1 can already retry individual SELECTs. Space the one additional
      // attempt across concurrent document reads without amplifying overload.
      this.retried = true;
      await new Promise<void>(resolve => setTimeout(resolve, 40 + Math.random() * 40));
      if (this.signal?.aborted) throw error;
      console.warn(JSON.stringify({ event: "console_read_retry", request_id: this.id, stage, view: this.view, error_category: "transient_storage", error_kind: kind }));
      return read();
    }
  }

  /** An optional read failed and the document shows it as unknown: one line per read name, with
   * no message, so an overload behind an "unknown" is visible without repeating per fan-out. */
  degraded(read: string, error: unknown): void {
    if (this.degradedReads.has(read)) return;
    this.degradedReads.add(read);
    console.warn(JSON.stringify({ event: "console_read_degraded", request_id: this.id, view: this.view, read, error_kind: errorKind(error) }));
  }

  failure(event: "console_read_failed" | "admin_dashboard_read_failed", error: unknown): void {
    const kind = errorKind(error);
    console.error(JSON.stringify({ event, request_id: this.id, view: this.view, stage: this.stage,
      error_category: this.signal?.aborted ? "cancelled" : CATEGORIES[kind], error_kind: kind, retried: this.retried }));
  }
}
