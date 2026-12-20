import { expect, it } from "vitest";
import { bytesEqual, call, env, expectJson, isRecord, type Surface } from "../support";
import { withCleanup } from "../runtime";

export function filesScenario({ label, origin, keyName }: Surface): void {
  it(`round-trips one ${label} file with its real user key`, async () => {
    const apiKey = env(keyName);
    const sample = Buffer.from("relay-live-file\\n");
    const form = new FormData();
    form.append("file", new Blob([Uint8Array.from(sample)], { type: "text/plain" }), "relay-live.txt");
    const uploaded = expectJson(await call(`${origin}/v1/files`, apiKey, { method: "POST", body: form }, 120_000));
    const fileId = isRecord(uploaded) && typeof uploaded.id === "string" ? uploaded.id : "";
    expect(/^file_[A-Za-z0-9_-]{1,200}$/.test(fileId)).toBe(true);
    await withCleanup(async () => {
      const metadata = expectJson(await call(`${origin}/v1/files/${fileId}`, apiKey));
      expect(isRecord(metadata) && metadata.id === fileId).toBe(true);
      const content = await call(`${origin}/v1/files/${fileId}/content`, apiKey);
      expect(content.status).toBe(200);
      expect(bytesEqual(content.bytes, sample)).toBe(true);
    }, [{ message: `owned ${label} file deletion failed`, run: async () => {
      const removed = await call(`${origin}/v1/files/${fileId}`, apiKey, { method: "DELETE" });
      expect(removed.status).toBe(200);
      expect((await call(`${origin}/v1/files/${fileId}`, apiKey)).status).toBe(404);
    } }]);
  }, 300_000);
}
