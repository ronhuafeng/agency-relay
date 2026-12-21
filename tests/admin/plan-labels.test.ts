import { describe, expect, it } from "vitest";
import { planLabels, planOkEvidence } from "../../src/console/plan-labels";

describe("recorded plan labels", () => {
  it("names a plan by its surface's client and separates Grok and xAI usage kinds", () => {
    expect(planLabels("codex.responses")).toEqual({ profile: "codex", clientLabel: "Codex", usageLabel: "Codex" });
    expect(planLabels("grok.responses").clientLabel).toBe("Grok");
    expect(planLabels("xai.video").clientLabel).toBe("xAI API");
    const kinds = ["grok.responses", "grok.images_generations", "xai.video", "xai.models"].map(id => planLabels(id).usageLabel);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(kinds[0]).toMatch(/^Grok /);
    expect(kinds[2]).toMatch(/^xAI /);
    expect(planLabels("xai.models").usageLabel).toBe("xAI API");
  });

  it("shows an id outside the catalog as itself", () => {
    expect(planLabels("xai.unknown")).toEqual({ profile: null, clientLabel: "Client", usageLabel: "xai.unknown" });
    expect(planOkEvidence("xai.unknown")).toBe("recorded_result");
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
