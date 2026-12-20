import { pixels } from "./media";
import { expect } from "vitest";
import {
  assertJsonShape,
  call,
  fetchLive,
  isRecord,
  newestModel,
  parseJson,
  providerUrl,
  requireEnv,
  sleep,
  type LiveResponse
} from "./runtime";

const MODEL_ID = /^[A-Za-z0-9._~-]{1,200}$/;

export const HOST = {
  codex: "https://api.trustedtunnel.app",
  grok: "https://grok.trustedtunnel.app",
  xai: "https://xai.trustedtunnel.app"
} as const;

/** The two surfaces that serve the same xAI capabilities under different hosts and keys. */
export interface Surface {
  label: string;
  origin: string;
  keyName: string;
}

export const SURFACE = {
  grok: { label: "Grok", origin: HOST.grok, keyName: "LIVE_ONLY_GROK_SURFACE_API_KEY" },
  xai: { label: "xAI", origin: HOST.xai, keyName: "LIVE_ONLY_XAI_SURFACE_API_KEY" }
} as const satisfies Record<string, Surface>;

export interface Price {
  id: string;
  input: number | null;
  output: number | null;
}

export function env(name: string): string {
  return requireEnv(name);
}

export function expectJson(response: LiveResponse, status = 200): unknown {
  expect(response.status).toBe(status);
  expect(response.contentType.toLowerCase()).toContain("application/json");
  return parseJson(response.text);
}

export function expectErrorCode(body: unknown, code: string): void {
  expect(isRecord(body) && isRecord(body.error) && body.error.code === code).toBe(true);
}

export function assertModelId(id: string): void {
  expect(MODEL_ID.test(id)).toBe(true);
}

export async function standardPrices(): Promise<Price[]> {
  const response = await fetch("https://developers.openai.com/api/docs/pricing.md", {
    signal: AbortSignal.timeout(60_000)
  });
  expect(response.ok).toBe(true);
  const lines = (await response.text()).split("\n");
  let grab = false;
  let header = false;
  const prices: Price[] = [];
  for (const line of lines) {
    if (line === "### Standard pricing data") {
      grab = true;
      continue;
    }
    if (!grab) {
      continue;
    }
    if (line.startsWith("| Model |")) {
      header = true;
      continue;
    }
    if (header && line.startsWith("| ---")) {
      continue;
    }
    if (header && line.startsWith("| ")) {
      const cells = line.replace(/^\| /, "").replace(/ \|$/, "").split(" | ");
      if (cells.length >= 5) {
        const number = (value: string): number | null => {
          const cleaned = value.replaceAll("$", "");
          if (cleaned === "" || cleaned === "-") {
            return null;
          }
          const parsed = Number(cleaned);
          return Number.isFinite(parsed) ? parsed : null;
        };
        prices.push({
          id: (cells[0] ?? "").replace(/ \(.*\)$/, ""),
          input: number(cells[1] ?? ""),
          output: number(cells[4] ?? "")
        });
      }
      continue;
    }
    if (header) {
      break;
    }
  }
  expect(prices.length).toBeGreaterThan(0);
  return prices;
}

function matchingPrice(prices: Price[], id: string): Price | undefined {
  return prices.find((price) => price.id === id)
    ?? prices
      .filter((price) => id === price.id || id.startsWith(`${price.id}-`))
      .sort((left, right) => right.id.length - left.id.length)[0];
}

export function cheapestCodexModel(body: unknown, prices: Price[]): string {
  if (!isRecord(body) || !Array.isArray(body.models)) {
    throw new Error("catalog shape rejected");
  }
  let selected: { slug: string; score: number } | undefined;
  for (const model of body.models) {
    if (!isRecord(model) || typeof model.slug !== "string" || !MODEL_ID.test(model.slug)) {
      continue;
    }
    const visibility = typeof model.visibility === "string" ? model.visibility : "list";
    if (visibility !== "list" || /audio|realtime|transcribe|tts|whisper|image|dall|embedding|moderation/i.test(model.slug)) {
      continue;
    }
    const price = matchingPrice(prices, model.slug);
    if (!price || price.input === null || price.output === null) {
      continue;
    }
    const score = price.input + price.output;
    if (!selected || score < selected.score) {
      selected = { slug: model.slug, score };
    }
  }
  if (!selected) {
    throw new Error("catalog model missing");
  }
  return selected.slug;
}

export async function codexLanguageModel(apiKey: string): Promise<string> {
  const response = await call(`${HOST.codex}/v1/models`, apiKey);
  expect(response.status).toBe(200);
  expect(response.contentType.toLowerCase()).toContain("application/json");
  expect(response.headers.get("etag")).toBeTruthy();
  const id = cheapestCodexModel(parseJson(response.text), await standardPrices());
  assertModelId(id);
  return id;
}

export function assertDetail(body: unknown, id: string, field: "id" | "voice_id" = "id") {
  if (!isRecord(body) || body[field] !== id) throw new Error("Wrong catalog detail");
}

export async function catalogModel(origin: string, apiKey: string, path: string, reject: RegExp): Promise<string> {
  const response = await call(`${origin}${path}`, apiKey);
  const id = newestModel(expectJson(response), reject);
  assertModelId(id);
  assertDetail(expectJson(await call(`${origin}${path}/${encodeURIComponent(id)}`, apiKey)), id);
  return id;
}

export function firstVoice(body: unknown): string {
  if (!isRecord(body) || !Array.isArray(body.voices) || !isRecord(body.voices[0]) || typeof body.voices[0].voice_id !== "string") {
    throw new Error("voice catalog rejected");
  }
  const id = body.voices[0].voice_id;
  assertModelId(id);
  return id;
}

export async function voiceId(origin: string, apiKey: string): Promise<string> {
  const response = await call(`${origin}/v1/tts/voices`, apiKey);
  const id = firstVoice(expectJson(response));
  assertDetail(expectJson(await call(`${origin}/v1/tts/voices/${encodeURIComponent(id)}`, apiKey)), id, "voice_id");
  return id;
}

export function firstDataId(body: unknown): string {
  if (!isRecord(body) || !Array.isArray(body.data) || !isRecord(body.data[0]) || typeof body.data[0].id !== "string") {
    throw new Error("catalog model missing");
  }
  const id = body.data[0].id;
  assertModelId(id);
  return id;
}

export function grokGatewayModel(body: unknown): string {
  const rows = isRecord(body) && Array.isArray(body.data)
    ? body.data
    : isRecord(body) && Array.isArray(body.models)
      ? body.models
      : [];
  const ids = rows.flatMap((row) => {
    const id = typeof row === "string" ? row : isRecord(row) && typeof row.id === "string" ? row.id : "";
    return MODEL_ID.test(id) ? [id] : [];
  });
  const selected = ids.find((id) => !/fast|voice|imagine|image|video|latest/i.test(id)) ?? ids[0];
  if (!selected) {
    throw new Error("catalog model missing");
  }
  return selected;
}

export function bytesToHex(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let hex = "";
  for (const byte of bytes.subarray(start, end)) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export function bytesToAscii(bytes: Uint8Array, start = 0, end = bytes.length): string {
  let text = "";
  for (const byte of bytes.subarray(start, end)) {
    text += String.fromCharCode(byte);
  }
  return text;
}

export function bytesToUtf8(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

export function bytesEqual(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) {
    return false;
  }
  for (let index = 0; index < left.byteLength; index += 1) {
    if (left[index] !== right[index]) {
      return false;
    }
  }
  return true;
}

export function imageType(bytes: Buffer): string {
  expect(bytes.length).toBeGreaterThanOrEqual(32);
  const signature = bytesToHex(bytes, 0, 12);
  if (signature.startsWith("ffd8ff")) {
    return "image/jpeg";
  }
  if (signature.startsWith("89504e470d0a1a0a")) {
    return "image/png";
  }
  if (signature.startsWith("52494646") && signature.slice(16, 24) === "57454250") {
    return "image/webp";
  }
  throw new Error("image magic rejected");
}

export function assertImage(bytes: Buffer): void {
  imageType(bytes);
  pixels(bytes);
}

export function assertVideo(bytes: Buffer): void {
  expect(bytes.length).toBeGreaterThanOrEqual(32);
  expect(bytesToAscii(bytes, 4, 8)).toBe("ftyp");
  pixels(bytes, true);
}

export async function pollVideo(origin: string, apiKey: string, jobId: string): Promise<unknown> {
  const deadline = Date.now() + 1_800_000;
  while (Date.now() < deadline) {
    const response = await call(`${origin}/v1/videos/${jobId}`, apiKey);
    expect(response.status).toBeGreaterThanOrEqual(200);
    expect(response.status).toBeLessThan(300);
    const body = parseJson(response.text);
    const state = isRecord(body) && typeof body.status === "string"
      ? body.status
      : response.status === 202
        ? "pending"
        : "";
    if (state === "done") {
      return body;
    }
    expect(["pending", "queued", "processing", "in_progress"].includes(state)).toBe(true);
    await sleep(15_000);
  }
  throw new Error("terminal not reached");
}

/** Verify the two distinct provider video transformations against a real completed source. */
export async function verifyVideoTransformations(origin: string, apiKey: string, sourceUrl: string): Promise<void> {
  const videoUrl = providerUrl(sourceUrl);
  expect(videoUrl.protocol).toBe("https:");
  // The source is the actual result of a preceding successful generation.
  // Edit and extension must each finish successfully and return video media.
  for (const operation of ["edits", "extensions"] as const) {
    const started = expectJson(await call(`${origin}/v1/videos/${operation}`, apiKey, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "grok-imagine-video",
        prompt: operation === "edits" ? "Add a blue rim. Keep the circle and background." : "Continue the red circle shot with a slow zoom out.",
        video: { url: videoUrl.href },
        ...(operation === "extensions" ? { duration: 6 } : {})
      })
    }, 180_000));
    const requestId = isRecord(started) && typeof started.request_id === "string" ? started.request_id : "";
    expect(/^[A-Za-z0-9_-]{1,200}$/.test(requestId)).toBe(true);
    const result = await pollVideo(origin, apiKey, requestId);
    if (!isRecord(result) || !isRecord(result.video) || typeof result.video.url !== "string") {
      throw new Error("transformed video reference missing");
    }
    const mediaUrl = providerUrl(result.video.url);
    expect(mediaUrl.protocol).toBe("https:");
    const response = await fetchLive(mediaUrl, { signal: AbortSignal.timeout(180_000) });
    expect(response.ok).toBe(true);
    expect(response.headers.get("content-type") ?? "").toMatch(/^video\/mp4/i);
    assertVideo(Buffer.from(await response.arrayBuffer()));
  }
}

export async function generatedImage(response: LiveResponse): Promise<Buffer> {
  const body = expectJson(response);
  expect(isRecord(body) && Array.isArray(body.data) && body.data.length === 1).toBe(true);
  const row = isRecord(body) && Array.isArray(body.data) ? body.data[0] : undefined;
  if (!isRecord(row) || typeof row.b64_json !== "string") {
    throw new Error("image payload rejected");
  }
  const bytes = Buffer.from(row.b64_json, "base64");
  imageType(bytes);
  return bytes;
}

export { assertJsonShape, call, isRecord, parseJson, type LiveResponse };
