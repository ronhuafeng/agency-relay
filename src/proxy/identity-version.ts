import { HttpError } from "../errors";
import { cancelUnreadBody } from "./byte-stream";
import type { UpstreamClientIdentity } from "../plans/execution-plans";
import type { AppDependencies } from "../types";
import {
  projectUpstreamClientIdentity,
  type ProjectedUpstreamClientIdentity
} from "./client-identity";

const STABLE_VERSION = /^\d+\.\d+\.\d+$/;
const CODEX_STABLE_RELEASE_URL = "https://api.github.com/repos/openai/codex/releases/latest";
const GROK_STABLE_CHANNEL_URL = "https://storage.googleapis.com/grok-build-public-artifacts/cli/stable";

export const IDENTITY_VERSION_CRON = "17 * * * *";

type ChannelIdentity = "codex_cli" | "grok_build";
/** Why a channel's version could not be read; a closed set, never upstream text. */
type ReadFailure = { kind: "http_error"; status: number } | { kind: "invalid_response" } | { kind: "fetch_failed" };
type ChannelRead = { version: string } | ReadFailure;
/** `adopted` stored a new version, `unchanged` read the stored one, `read_failed` kept it without a reading. */
type ChannelAdoption = { result: "adopted" | "unchanged" } | ({ result: "read_failed" } & ReadFailure);

/** A plan's Provider client identity and the fallback version this request needs: null when native or none. */
export interface ClientIdentity {
  readonly kind: UpstreamClientIdentity;
  readonly fallbackVersion: string | null;
}

/** Reads the stored fallback version only when the request's own bundle is incomplete. Fails before credit admission. */
export async function resolveClientIdentity(
  env: Env,
  kind: UpstreamClientIdentity,
  request: Request
): Promise<ClientIdentity> {
  if (projectUpstreamClientIdentity(kind, request, request.headers, null)) return { kind, fallbackVersion: null };
  const fallbackVersion = await readIdentityVersion(env, channelIdentity(kind));
  if (!fallbackVersion) throw unavailable();
  return { kind, fallbackVersion };
}

/** Project a resolved identity. Does not read D1. */
export function projectRequiredUpstreamClientIdentity(
  identity: ClientIdentity,
  request: Request,
  sanitizedHeaders: Headers
): ProjectedUpstreamClientIdentity {
  const projected = projectUpstreamClientIdentity(identity.kind, request, sanitizedHeaders, identity.fallbackVersion);
  if (!projected) throw unavailable();
  return projected;
}

export async function adoptIdentityVersions(
  env: Env,
  fetchImpl: AppDependencies["fetch"]
): Promise<Record<ChannelIdentity, ChannelAdoption>> {
  return {
    codex_cli: await adoptChannel(env, "codex_cli", () => readCodexStableVersion(fetchImpl)),
    grok_build: await adoptChannel(env, "grok_build", () => readGrokStableVersion(fetchImpl))
  };
}

async function readIdentityVersion(env: Env, identity: ChannelIdentity): Promise<string | null> {
  const row = await env.DB.prepare(
    "SELECT version FROM upstream_identity_version WHERE identity = ?"
  ).bind(identity).first<{ version: string }>();
  return row?.version ?? null;
}

async function adoptChannel(
  env: Env,
  identity: ChannelIdentity,
  read: () => Promise<ChannelRead>
): Promise<ChannelAdoption> {
  let reading: ChannelRead;
  try {
    reading = await read();
  } catch {
    reading = { kind: "fetch_failed" };
  }
  if (!("version" in reading)) return { result: "read_failed", ...reading };
  const write = await env.DB.prepare(
    `INSERT INTO upstream_identity_version (identity, version) VALUES (?, ?)
     ON CONFLICT(identity) DO UPDATE SET version = excluded.version WHERE version IS NOT excluded.version`
  ).bind(identity, reading.version).run();
  return { result: write.meta.changes ? "adopted" : "unchanged" };
}

async function readCodexStableVersion(fetchImpl: AppDependencies["fetch"]): Promise<ChannelRead> {
  const response = await fetchImpl(CODEX_STABLE_RELEASE_URL, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "agency-relay",
      "X-GitHub-Api-Version": "2022-11-28"
    }
  });
  if (!response.ok) return rejected(response);
  const release = await response.json().catch(() => null) as {
    draft?: unknown;
    prerelease?: unknown;
    tag_name?: unknown;
  } | null;
  if (!release || release.draft !== false || release.prerelease !== false || typeof release.tag_name !== "string") {
    return { kind: "invalid_response" };
  }
  const version = /^rust-v(\d+\.\d+\.\d+)$/.exec(release.tag_name)?.[1];
  return version ? { version } : { kind: "invalid_response" };
}

async function readGrokStableVersion(fetchImpl: AppDependencies["fetch"]): Promise<ChannelRead> {
  const response = await fetchImpl(GROK_STABLE_CHANNEL_URL);
  if (!response.ok) return rejected(response);
  const version = (await response.text()).trim();
  return STABLE_VERSION.test(version) ? { version } : { kind: "invalid_response" };
}

async function rejected(response: Response): Promise<ReadFailure> {
  await cancelUnreadBody(response);
  return { kind: "http_error", status: response.status };
}

function channelIdentity(identity: UpstreamClientIdentity): ChannelIdentity {
  if (identity === "codex_cli" || identity === "grok_build") return identity;
  throw new Error(`Unsupported upstream client identity: ${identity}`);
}

function unavailable(): HttpError {
  return new HttpError(
    503,
    "Upstream client identity version is unavailable",
    "server_error",
    "upstream_identity_unavailable"
  );
}
