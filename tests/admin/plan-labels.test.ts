import { describe, expect, it } from "vitest";
import { planLabels, planOkEvidence } from "../../src/console/plan-labels";

describe("recorded plan labels", () => {
  it("names a plan by its surface's client", () => {
    expect(planLabels("codex.responses")).toEqual({ profile: "codex", clientLabel: "Codex" });
    expect(planLabels("grok.responses").clientLabel).toBe("Grok");
    expect(planLabels("xai.video").clientLabel).toBe("xAI API");
  });

  it("reads an ok outcome by where the plan settles, whatever its provider", () => {
    for (const id of ["codex.models", "codex.responses_websocket", "xai.models", "xai.responses_compact"]) {
      expect(planOkEvidence(id), id).toBe("http_acceptance");
    }
    for (const id of ["codex.responses", "grok.responses", "grok.models", "xai.responses", "xai.images_generations"]) {
      expect(planOkEvidence(id), id).toBe("recorded_result");
    }
  });
});
