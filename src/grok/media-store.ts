import { d1ChangeCount, utcDay } from "../records";
import { nowIso } from "../crypto";

export interface VideoJobRow {
  request_id_hash: string;
  user_id: string;
  plan_id: string;
  capability: "video_generation" | "video_edit" | "video_extension";
  status: "pending" | "done" | "failed" | "expired";
  video_seconds: number | null;
  outputs: number | null;
  provider_cost_usd_ticks: number | null;
  created_at: string;
  updated_at: string;
  terminal_at: string | null;
  usage_finalized_at: string | null;
}

interface MediaStart {
  user_id: string;
  plan_id: string;
  credential_id: string;
}

export async function createVideoJob(
  env: Env,
  input: MediaStart & {
    request_id_hash: string;
    capability: VideoJobRow["capability"];
  },
  now = new Date()
): Promise<void> {
  const timestamp = nowIso(now);
  await env.DB.prepare(
    `INSERT INTO video_jobs
     (request_id_hash, user_id, plan_id, capability, status, video_seconds, outputs,
      provider_cost_usd_ticks, created_at,
      updated_at, terminal_at, usage_finalized_at, start_credential_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    input.request_id_hash,
    input.user_id,
    input.plan_id,
    input.capability,
    "pending",
    null,
    null,
    null,
    timestamp,
    timestamp,
    null,
    null,
    input.credential_id
  ).run();
}

export async function recordUntrackedVideoStart(
  env: Env,
  input: MediaStart & { capability: VideoJobRow["capability"] },
  now = new Date()
): Promise<void> {
  await recordMediaStart(env, input, now);
}

export async function findVideoJobForUser(
  env: Env,
  requestIdHash: string,
  userId: string
): Promise<VideoJobRow | null> {
  return await env.DB.prepare(
    "SELECT * FROM video_jobs WHERE request_id_hash = ? AND user_id = ?"
  ).bind(requestIdHash, userId).first<VideoJobRow>();
}

export async function observeVideoJob(
  env: Env,
  input: {
    request_id_hash: string;
    user_id: string;
    status: VideoJobRow["status"];
    video_seconds: number | null;
    outputs: number | null;
    provider_cost_usd_ticks: number | null;
  },
  now = new Date()
): Promise<boolean> {
  const timestamp = nowIso(now);
  const terminal = input.status === "done" || input.status === "failed" || input.status === "expired";
  const result = await env.DB.prepare(
    `UPDATE video_jobs
     SET status = ?, video_seconds = ?, outputs = ?, provider_cost_usd_ticks = ?, updated_at = ?,
         terminal_at = ?, usage_finalized_at = ?
     WHERE request_id_hash = ? AND user_id = ? AND usage_finalized_at IS NULL`
  ).bind(
    input.status,
    input.status === "done" ? input.video_seconds : null,
    input.status === "done" ? input.outputs : null,
    input.status === "done" ? input.provider_cost_usd_ticks : null,
    timestamp,
    terminal ? timestamp : null,
    terminal ? timestamp : null,
    input.request_id_hash,
    input.user_id
  ).run();
  return d1ChangeCount(result) > 0;
}

export async function cleanupVideoJobs(env: Env, cutoffIso: string): Promise<number> {
  const result = await env.DB.prepare(
    "DELETE FROM video_jobs WHERE updated_at < ?"
  ).bind(cutoffIso).run();
  return d1ChangeCount(result);
}

export interface XaiFileOwnerRow {
  file_id_hash: string;
  user_id: string;
  source: "upload" | "image_output" | "video_output";
  expires_at: string | null;
  created_at: string;
  updated_at: string;
}

export async function bindXaiFileOwner(
  env: Env,
  input: {
    file_id_hash: string;
    user_id: string;
    source: XaiFileOwnerRow["source"];
    expires_at: string | null;
  },
  now = new Date()
): Promise<boolean> {
  const timestamp = nowIso(now);
  await env.DB.prepare(
    "DELETE FROM xai_file_owners WHERE expires_at IS NOT NULL AND expires_at <= ?"
  ).bind(timestamp).run();
  await env.DB.prepare(
    `INSERT OR IGNORE INTO xai_file_owners
     (file_id_hash, user_id, source, expires_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).bind(
    input.file_id_hash,
    input.user_id,
    input.source,
    input.expires_at,
    timestamp,
    timestamp
  ).run();
  return await findXaiFileOwner(env, input.file_id_hash, input.user_id, now) !== null;
}

export async function findXaiFileOwner(
  env: Env,
  fileIdHash: string,
  userId: string,
  now = new Date()
): Promise<XaiFileOwnerRow | null> {
  return await env.DB.prepare(
    `SELECT * FROM xai_file_owners
     WHERE file_id_hash = ? AND user_id = ?
       AND (expires_at IS NULL OR expires_at > ?)`
  ).bind(fileIdHash, userId, nowIso(now)).first<XaiFileOwnerRow>();
}

export async function deleteXaiFileOwner(
  env: Env,
  fileIdHash: string,
  userId: string
): Promise<boolean> {
  const result = await env.DB.prepare(
    "DELETE FROM xai_file_owners WHERE file_id_hash = ? AND user_id = ?"
  ).bind(fileIdHash, userId).run();
  return d1ChangeCount(result) > 0;
}

interface ImageStart extends MediaStart {
  capability: "image_generation" | "image_edit";
  status: "ok" | "error";
  outputs: number | null;
  provider_cost_usd_ticks: number | null;
}

export async function recordImageMediaUsage(env: Env, input: ImageStart, now = new Date()): Promise<void> {
  await recordMediaStart(env, input, now);
}

/** Record a single image outcome or a video start with no pollable ID.
 * Tracked videos reach the ledger through the job triggers instead. */
async function recordMediaStart(
  env: Env,
  input: ImageStart | (MediaStart & { capability: VideoJobRow["capability"] }),
  now: Date
): Promise<void> {
  const timestamp = nowIso(now);
  const image = "status" in input ? input : null;
  await env.DB.prepare(
    `INSERT INTO media_usage_daily
       (user_id, day, plan_id, capability, credential_id, started_jobs, completed_jobs, failed_jobs,
        outputs, output_measurements, provider_cost_usd_ticks, cost_measurements, last_seen_at)
     VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO UPDATE SET
       started_jobs = started_jobs + 1,
       completed_jobs = completed_jobs + excluded.completed_jobs,
       failed_jobs = failed_jobs + excluded.failed_jobs,
       outputs = outputs + excluded.outputs,
       output_measurements = output_measurements + excluded.output_measurements,
       provider_cost_usd_ticks = provider_cost_usd_ticks + excluded.provider_cost_usd_ticks,
       cost_measurements = cost_measurements + excluded.cost_measurements,
       last_seen_at = max(last_seen_at, excluded.last_seen_at)`
  ).bind(
    input.user_id, utcDay(now), input.plan_id, input.capability, input.credential_id,
    image?.status === "ok" ? 1 : 0, image?.status === "error" ? 1 : 0,
    image?.outputs ?? 0, image?.outputs != null ? 1 : 0,
    image?.provider_cost_usd_ticks ?? 0, image?.provider_cost_usd_ticks != null ? 1 : 0,
    timestamp
  ).run();
}
