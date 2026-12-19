import { expect } from "vitest";
import { HOST, call, expectJson, isRecord } from "../support";

// A synthetic PNG. No camera, personal files or room message is needed.
const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
export function attachment() {
  const form = new FormData();
  form.set("file", new Blob([new Uint8Array(bytes)], { type: "image/png" }), "probe.png");
  return form;
}

export async function uploadAndRead(key: string, room: string) {
  const base = HOST.codex + "/backend-api/messaging/rooms/" + room + "/files";
  const created = await call(base, key, { method: "POST", body: attachment(), redirect: "error" });
  if (![200, 201].includes(created.status)) throw new Error(`Upload HTTP ${created.status}`);
  const file = expectJson(created, created.status);
  if (!isRecord(file) || typeof file.id !== "string" || !/^[\w-]{1,200}$/.test(file.id)) throw new Error("Missing attachment ID");
  const metadata = expectJson(await call(base + "/" + file.id, key));
  if (!isRecord(metadata) || metadata.id !== file.id || metadata.mime_type !== "image/png"
    || typeof metadata.download_url !== "string") throw new Error("Wrong attachment metadata");
  let target: URL;
  try { target = new URL(metadata.download_url, "https://chatgpt.com/backend-api/"); }
  catch { throw new Error("Invalid attachment URL"); }
  const match = /^\/(?:backend-api\/)?(estuary\/(?:content\/?|decryption_proxy|public_content\/enc\/[\w-]{1,200}))$/.exec(target.pathname);
  if (!match || !["https://chatgpt.com", HOST.codex].includes(target.origin) || target.username || target.password) {
    throw new Error("No recognized first-party content path");
  }
  const result = await call(HOST.codex + "/backend-api/" + match[1] + target.search, key, { redirect: "error" });
  expect(result.status).toBe(200);
  expect(result.bytes.equals(bytes)).toBe(true);
  return file.id;
}
