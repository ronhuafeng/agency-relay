import { expect, it } from "vitest";
import { HOST, call, env, expectJson, isRecord } from "../support";

it("lists Codex models on both paths with a common selectable model", async () => {
  const key = env("MINI_ONLY_CODEX_SURFACE_API_KEY");
  const clientBase = await call(`${HOST.codex}/backend-api/codex/models`, key);
  const publicBase = await call(`${HOST.codex}/v1/models`, key);
  expect(clientBase.status).toBe(200);
  expect(publicBase.status).toBe(200);
  expect(clientBase.headers.get("etag")).toBeTruthy();
  const slugs = [clientBase, publicBase].map(response => {
    const body = expectJson(response);
    if (!isRecord(body) || !Array.isArray(body.models)) throw new Error("Missing model catalog");
    return new Set(body.models.filter(m => isRecord(m) && (m.visibility ?? "list") === "list"
      && typeof m.slug === "string" && m.slug.trim()).map(m => m.slug));
  });
  expect([...slugs[0]].some(id => slugs[1].has(id))).toBe(true);
});
