import { assertEdited } from "../media";
import { it } from "vitest";
import { bytesToBase64, call, catalogModel, env, generatedImage, imageType, type Surface } from "../support";

const NONE = /$^/;

export function imagesScenario({ label, origin, keyName }: Surface): void {
  it(`generates and edits one ${label} image`, async () => {
    const key = env(keyName);
    const model = await catalogModel(origin, key, "/v1/image-generation-models", NONE);
    const created = await generatedImage(await call(`${origin}/v1/images/generations`, key, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt: "A red circle on a white background.", response_format: "b64_json", n: 1 })
    }, 180_000));
    const edited = await generatedImage(await call(`${origin}/v1/images/edits`, key, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        prompt: "Add a thin blue border.",
        response_format: "b64_json",
        n: 1,
        image: { url: `data:${imageType(created)};base64,${bytesToBase64(created)}` }
      })
    }, 180_000));
    assertEdited(created, edited);
  });
}
