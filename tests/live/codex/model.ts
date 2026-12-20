import { isRecord } from "../runtime";
import { HOST, call, env, expectJson } from "../support";

export async function modelFor(modality: "audio" | "image") {
  const catalog = expectJson(await call(HOST.codex + "/backend-api/codex/models", env("LIVE_ONLY_CODEX_SURFACE_API_KEY")));
  const models = isRecord(catalog) && catalog.models;
  const model = Array.isArray(models) && models.find(m => isRecord(m) && m.visibility === "list"
    && Array.isArray(m.input_modalities) && m.input_modalities.includes(modality));
  if (!model || typeof model.slug !== "string") throw new Error("No matching input modality");
  return model.slug as string;
}
