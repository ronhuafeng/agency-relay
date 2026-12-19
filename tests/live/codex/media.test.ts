import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { modelFor } from "./model";
import { completedSseText } from "../oracles";
import { fetchLive, isRecord, providerUrl } from "../runtime";
import { HOST, call, env, expectJson, imageType } from "../support";

const base = HOST.codex + "/backend-api";
const wav = readFileSync(new URL("./fixtures/probe.wav", import.meta.url));
const key = () => env("MINI_ONLY_CODEX_SURFACE_API_KEY");
const words = /agency relay/i;

async function json(path: string, body?: object) {
  const result = expectJson(await call(base + path, key(), body ? {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
  } : {}, 180_000));
  if (!isRecord(result)) throw new Error("Missing response object");
  return result;
}

async function recognize(content: { type: string; audio_url?: string; file_id?: string; image_url?: string }, prompt: string, expected: RegExp) {
  const response = await call(base + "/codex/responses", key(), {
    method: "POST", headers: { Accept: "text/event-stream", "Content-Type": "application/json" },
    body: JSON.stringify({
      model: await modelFor(content.type === "input_image" ? "image" : "audio"), stream: true, store: false, instructions: "Answer concisely.",
      input: [{ role: "user", content: [{ type: "input_text", text: prompt }, content] }]
    })
  }, 120_000);
  expect(response.status).toBe(200);
  expect(expected.test(completedSseText(response.text))).toBe(true);
}

// Signed storage requests never use the Relay bearer or follow redirects.
async function storage(value: unknown, preview = false, init: RequestInit = {}) {
  if (typeof value !== "string") throw new Error("Missing storage URL");
  const url = providerUrl(value);
  const allowed = preview ? url.hostname === "persistent.oaistatic.com"
    : /\.(oaiusercontent\.com|blob\.core\.windows\.net)$/.test(url.hostname);
  if (!allowed || url.protocol !== "https:" || url.port || url.username || url.password) {
    throw new Error("Unexpected storage destination");
  }
  const response = await fetchLive(url, { ...init, redirect: "error", signal: AbortSignal.timeout(45_000) });
  expect(response.ok).toBe(true);
  return Buffer.from(await response.arrayBuffer());
}

function ffmpeg(args: string[], input?: Buffer) {
  const result = spawnSync("ffmpeg", ["-v", "error", "-xerror", "-nostdin", "-protocol_whitelist", "cache,pipe",
    ...args, "pipe:1"], { input, timeout: 15_000, maxBuffer: 8_000_000 });
  if (result.status !== 0 || !result.stdout.length) throw new Error("Media encode/decode failed");
  return result.stdout;
}

it("transcribes the multipart recording", async () => {
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "probe.wav");
  const result = expectJson(await call(base + "/transcribe", key(), { method: "POST", body: form }));
  expect(isRecord(result) && typeof result.text === "string" && words.test(result.text)).toBe(true);
});

it("recognizes inline audio", () => recognize(
  { type: "input_audio", audio_url: "data:audio/wav;base64," + wav.toString("base64") }, "Transcribe.", words));

it("creates, uploads, finalizes, downloads and recognizes one recording", async () => {
  const file = await json("/files", { file_name: "probe.wav", file_size: wav.length, use_case: "codex" });
  if (typeof file.file_id !== "string" || !/^[\w-]{1,200}$/.test(file.file_id)) throw new Error("Missing file ID");
  const headers = new Headers({ "x-ms-blob-type": "BlockBlob", "x-ms-client-request-id": randomUUID() });
  for (const [name, value] of Object.entries(file.upload_headers ?? {})) {
    if (!/^(x-ms-[\w-]+|content-type)$/i.test(name) || typeof value !== "string") throw new Error("Unexpected upload header");
    headers.set(name, value);
  }
  await storage(file.upload_url, false, { method: "PUT", headers, body: new Uint8Array(wav) });
  const result = await json("/files/" + file.file_id + "/uploaded", {});
  expect(result.status === "success").toBe(true);
  expect((await storage(result.download_url)).equals(wav)).toBe(true);
  await recognize({ type: "input_audio", file_id: file.file_id }, "Transcribe.", words);
}, 240_000);

it("decodes a preview from the voice catalog", async () => {
  const { voices } = await json("/settings/voices?voice_mode=wingman&spoken_language=en");
  const voice = Array.isArray(voices) && voices.find(v => v.voice && v.preview_url);
  const audio = await storage(voice?.preview_url, true);
  // The preview container may put its seek index after the audio data.
  const pcm = ffmpeg(["-read_ahead_limit", "-1", "-i", "cache:pipe:0", "-map", "0:a:0", "-ac", "1", "-ar", "8000", "-f", "s16le"], audio);
  expect(pcm.length > 1600 && pcm.some(b => b !== 0)).toBe(true);
});

it("retrieves relevant image links", async () => {
  const { output } = await json("/codex/alpha/search", {
    id: randomUUID(), model: await modelFor("image"), commands: { image_query: [{ q: "Mount Fuji Japan" }] }
  });
  expect(typeof output === "string" && /mount fuji/i.test(output) && /https:\/\/[^\s]+\.(jpg|png|webp)/i.test(output)).toBe(true);
});

it("generates an image and edits the returned pixels", async () => {
  async function image(operation: string, input: object) {
    const { data } = await json("/codex/images/" + operation, {
      model: "gpt-image-2", n: 1, quality: "low", size: "1024x1024", ...input
    });
    if (!Array.isArray(data) || typeof data[0]?.b64_json !== "string") throw new Error("No image");
    const bytes = Buffer.from(data[0].b64_json, "base64");
    const rgb = ffmpeg(["-i", "pipe:0", "-frames:v", "1", "-vf", "scale=1:1", "-pix_fmt", "rgb24", "-f", "rawvideo"], bytes);
    return { rgb, image_url: "data:" + imageType(bytes) + ";base64," + data[0].b64_json };
  }
  const source = await image("generations", { prompt: "Solid bright blue background filling the entire image. No text." });
  expect(source.rgb[2] > source.rgb[0]).toBe(true);
  const edit = await image("edits", { images: [{ image_url: source.image_url }], prompt: "Replace all blue with solid bright red." });
  expect(edit.rgb[0] > edit.rgb[2]).toBe(true);
}, 390_000);

it("recognizes an inline image", async () => {
  const png = ffmpeg(["-f", "lavfi", "-i", "color=c=blue:s=256x256", "-frames:v", "1", "-c:v", "png", "-f", "image2pipe"]);
  await recognize({ type: "input_image", image_url: "data:image/png;base64," + png.toString("base64") },
    "Name the color in English.", /blue/i);
});
