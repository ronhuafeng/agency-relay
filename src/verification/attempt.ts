import { HttpError } from "../errors";
import type { UpstreamEgress, UpstreamId } from "../plans/upstreams";

export interface Scope {
  actor: string;
  operation: string;
  upstream: UpstreamId;
  connection: string;
  generation: string;
  revision: string;
  egress: UpstreamEgress;
}
const iso = (ms: number) => new Date(ms).toISOString();

/** A probe aborts at 8 seconds; one still unfinished after this long never will, and reads as timed out. */
export const PROBE_RUNNING_MS = 15_000;

/** A probe's outcome as of now: `running` while it can still finish, `timeout` once it cannot. */
export function probeOutcomeAt(probe: { at: string; finished: string | null; outcome: string }, now: Date): string {
  if (probe.finished !== null) return probe.outcome;
  return Date.parse(probe.at) > now.getTime() - PROBE_RUNNING_MS ? "running" : "timeout";
}

export async function reserve(db: D1Database, s: Scope, now: number) {
  const id = crypto.randomUUID();
  const result = await db
    .prepare(
      `INSERT INTO probes
    (id,actor,operation,upstream,connection,generation,revision,egress,started)
    SELECT ?,?,?,?,?,?,?,?,?
    WHERE (SELECT COUNT(*) FROM probes WHERE actor=? AND started>?)<12
    AND (SELECT COUNT(*) FROM probes WHERE finished IS NULL AND started>?)<8
    AND NOT EXISTS (SELECT 1 FROM probes WHERE operation=? AND upstream=? AND connection=? AND egress=?
      AND finished IS NULL AND started>?)`,
    )
    .bind(
      id,
      s.actor,
      s.operation,
      s.upstream,
      s.connection,
      s.generation,
      s.revision,
      s.egress,
      iso(now),
      s.actor,
      iso(now - 60000),
      iso(now - PROBE_RUNNING_MS),
      s.operation,
      s.upstream,
      s.connection,
      s.egress,
      iso(now - PROBE_RUNNING_MS),
    )
    .run();
  if (!result.meta.changes) throw new HttpError(429, "Probe busy", "invalid_request_error", "verification_busy");
  return id;
}

export async function classify(response: Response, scenario: string) {
  const status = response.status;
  if (
    response.headers.has("cf-mitigated") ||
    response.headers.get("content-type")?.includes("text/html") ||
    (scenario === "L1" && status === 403)
  )
    return "edge";
  if (scenario === "L1") return status < 500 ? "reached" : "transport";
  if (status === 401 || status === 403) return "denied";
  if (status === 429 || status === 404 || status === 400) return "conditions";
  if (!response.ok) return "transport";
  const reader = response.body?.getReader();
  if (!reader) return "invalid";
  let data = "";
  const decoder = new TextDecoder();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      data += decoder.decode(value, { stream: true });
      if (data.length > 2097152) return "invalid";
    }
  } finally {
    reader.releaseLock();
  }
  try {
    const body = JSON.parse(data + decoder.decode());
    const list = scenario === "voices" ? body.voices : (body.models ?? body.data);
    const field = scenario === "voices" ? "voice" : scenario === "codex.models" ? "slug" : "id";
    return Array.isArray(list) &&
      list.some((item) =>
        scenario === "models" && typeof item === "string"
          ? item.trim()
          : typeof item?.[field] === "string" && item[field].trim(),
      )
      ? "success"
      : "invalid";
  } catch {
    return "invalid";
  }
}

export async function attempt(
  db: D1Database,
  s: Scope,
  scenario: string,
  now: () => Date,
  run: (signal: AbortSignal) => Promise<Response>,
) {
  const id = await reserve(db, s, now().getTime());
  const controller = new AbortController();
  let status: number | null = null;
  let outcome = "transport";
  const work = async () => {
    const response = await run(controller.signal);
    try {
      if (controller.signal.aborted) return "timeout";
      status = response.status;
      return await classify(response, scenario);
    } finally {
      void response.body?.cancel().catch(() => {});
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    outcome = await Promise.race([
      work(),
      new Promise<string>((resolve) => {
        timer = setTimeout(() => {
          controller.abort();
          resolve("timeout");
        }, 8000);
      }),
    ]);
  } catch (error) {
    if (error instanceof HttpError && error.status < 500) outcome = "conditions";
  } finally {
    clearTimeout(timer);
    await db
      .prepare("UPDATE probes SET finished=?,status=?,outcome=? WHERE id=?")
      .bind(now().toISOString(), status, outcome, id)
      .run();
  }
}
