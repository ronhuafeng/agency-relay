import { it } from "vitest";
import { HOST, assertJsonShape, call, expectJson } from "./support";

it("reports Relay liveness", async () => {
  for (const origin of [HOST.codex, HOST.grok, HOST.xai]) {
    assertJsonShape(expectJson(await call(`${origin}/healthz`, undefined)), { ok: true, kind: "liveness" });
  }
});
