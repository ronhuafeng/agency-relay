import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { HOST, call, env, expectJson, isRecord, type LiveResponse } from "../support";

// Never substitute a team key. A personal key alone does not authorize an attachment destination.
const personalKey = () => env("MINI_PERSONAL_CHATGPT_TEST_KEY");
const room = process.env.MINI_PERSONAL_CHATGPT_TEST_ROOM?.trim();
const enabled = Boolean(process.env.MINI_PERSONAL_CHATGPT_TEST_KEY?.trim());
const personal = it.runIf(enabled);

// A synthetic PNG. No camera, personal files or room message is needed.
const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
function attachment() {
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(bytes)], { type: "image/png" }), "probe.png");
  return form;
}

it.runIf(enabled && process.env.LIVE_REAPPLY_VOICE === "1")("reapplies the current personal voice and reads it back", async () => {
  const settings = HOST.codex + "/backend-api/settings/";
  const read = async () => {
    const data = expectJson(await call(settings + "voices?voice_mode=wingman&spoken_language=en", personalKey()));
    if (!isRecord(data) || typeof data.selected !== "string" || !Array.isArray(data.voices)
      || !data.voices.some(v => v.voice === data.selected)) throw new Error("Missing current voice");
    return data.selected;
  };
  const voice = await read();
  const response = await call(settings + "account_user_setting?feature=voice_name&value=" + encodeURIComponent(voice),
    personalKey(), { method: "PATCH", redirect: "error" });
  check(response, "Voice PATCH");
  expect(await read() === voice).toBe(true);
});

it.runIf(enabled && room)("uploads one private test attachment and reads its issued content path", async () => {
  if (!room || !/^[\w-]{1,200}$/.test(room)) throw new Error("Invalid test room");
  const base = HOST.codex + "/backend-api/messaging/rooms/" + room + "/files";
  const created = await call(base, personalKey(), { method: "POST", body: attachment(), redirect: "error" });
  if (![200, 201].includes(created.status)) throw new Error(`Upload HTTP ${created.status}`);
  const file = expectJson(created, created.status);
  if (!isRecord(file) || typeof file.id !== "string" || !/^[\w-]{1,200}$/.test(file.id)) throw new Error("Missing attachment ID");
  const metadata = expectJson(await call(base + "/" + file.id, personalKey()));
  if (!isRecord(metadata) || metadata.id !== file.id || metadata.mime_type !== "image/png"
    || typeof metadata.download_url !== "string") throw new Error("Wrong attachment metadata");
  let target: URL;
  try { target = new URL(metadata.download_url, "https://chatgpt.com/backend-api/"); }
  catch { throw new Error("Invalid attachment URL"); }
  const match = /^\/(?:backend-api\/)?(estuary\/(?:content\/?|decryption_proxy|public_content\/enc\/[\w-]{1,200}))$/.exec(target.pathname);
  if (!match || !["https://chatgpt.com", HOST.codex].includes(target.origin) || target.username || target.password) {
    throw new Error("No recognized first-party content path");
  }
  const result = await call(HOST.codex + "/backend-api/" + match[1] + target.search, personalKey(), { redirect: "error" });
  expect(result.status).toBe(200);
  expect(result.bytes.equals(bytes)).toBe(true);
});

function check(response: LiveResponse, operation: string) {
  if (response.status >= 200 && response.status < 300) return;
  const code = ["personal_connection_required", "personal_connection_unavailable", "invalid_voice_setting",
    "insufficient_quota", "billing_not_active", "rate_limit_exceeded", "invalid_api_key", "model_not_found",
    "insufficient_permissions", "unsupported_country_region_territory"].find(value => response.text.includes(value));
  throw new Error(operation + " HTTP " + response.status + (code ? " " + code : ""));
}

personal("issues a short-lived Realtime client secret without caching it", async () => {
  const response = await call(HOST.codex + "/v1/realtime/client_secrets", personalKey(), {
    method: "POST", redirect: "error", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ expires_after: { anchor: "created_at", seconds: 60 },
      session: { type: "realtime", model: "gpt-realtime-1.5" } })
  });
  check(response, "Realtime credential");
  const data = expectJson(response, response.status);
  expect(isRecord(data) && typeof data.value === "string" && Boolean(data.value.trim())
    && typeof data.expires_at === "number" && data.expires_at > Date.now() / 1000).toBe(true);
  expect(response.headers.get("cache-control")).toContain("no-store");
});

personal("submits a short video job and retrieves its status by the returned ID", async () => {
  const url = HOST.codex + "/v1/videos";
  const form = new FormData();
  form.set("model", "sora-2");
  form.set("seconds", "4");
  form.set("size", "1280x720");
  form.set("prompt", "A blue ball rolling across a white table.");
  const created = await call(url, personalKey(), { method: "POST", body: form, redirect: "error" });
  check(created, "Video creation");
  const job = expectJson(created, created.status);
  if (!isRecord(job) || typeof job.id !== "string" || !/^[\w-]{1,200}$/.test(job.id)) throw new Error("Missing video job ID");
  const status = await call(url + "/" + job.id, personalKey(), { redirect: "error" });
  check(status, "Video status");
  const result = expectJson(status);
  expect(isRecord(result) && result.id === job.id && typeof result.status === "string" && ["queued", "in_progress", "completed"].includes(result.status)).toBe(true);
});

// These are negative cases, independent of successful reads of issued resources.
const missing = randomUUID();
const files = "/backend-api/messaging/rooms/" + missing + "/files";
const estuary = "/backend-api/estuary/";
for (const [operation, path] of [
  ["room upload", files],
  ["file metadata", files + "/file-" + missing],
  ["content", estuary + "content?id=file-" + missing],
  ["decryption proxy", estuary + "decryption_proxy?token=invalid-" + missing],
  ["encrypted content", estuary + "public_content/enc/" + missing],
  ["video status", "/v1/videos/video_" + missing.replaceAll("-", "")]
]) {
  personal("rejects an unknown resource for " + operation, async () => {
    const response = await call(HOST.codex + path, personalKey(), {
      ...(path === files ? { method: "POST", body: attachment() } : {}), redirect: "manual"
    });
    console.info("personal rejection", operation, response.status);
    expect([400, 404, 422]).toContain(response.status);
    expect(/personal_connection_(required|unavailable)/.test(response.text)).toBe(false);
  });
}
