import { describe, expect, it } from "vitest";
import { listExecutionPlans } from "../../src/plans/execution-plans";
import { planLabels, planOkEvidence } from "../../src/console/plan-labels";

describe("recorded plan labels", () => {
  it("names a plan by its surface's client and separates Grok and xAI usage kinds", () => {
    expect(planLabels("codex.responses")).toEqual({ clientLabel: "Codex", usageLabel: "Codex" });
    expect(planLabels("grok.responses").clientLabel).toBe("Grok");
    expect(planLabels("xai.video").clientLabel).toBe("xAI API");
    const kinds = ["grok.responses", "grok.images_generations", "xai.video", "xai.models"].map(id => planLabels(id).usageLabel);
    expect(new Set(kinds).size).toBe(kinds.length);
    expect(kinds[0]).toMatch(/^Grok /);
    expect(kinds[2]).toMatch(/^xAI /);
    expect(planLabels("xai.models").usageLabel).toBe("xAI API");
  });

  it("shows an id outside the catalog as itself", () => {
    expect(planLabels("xai.unknown")).toEqual({ clientLabel: "Client", usageLabel: "xai.unknown" });
    expect(planOkEvidence("xai.unknown")).toBe("recorded_result");
  });

  it("reads a Codex ok outcome as HTTP acceptance and a Grok or xAI one as a recorded result", () => {
    for (const plan of listExecutionPlans()) {
      expect(planOkEvidence(plan.id), plan.id).toBe(plan.surfaceGrant === "surface:codex" ? "http_acceptance" : "recorded_result");
    }
  });
});
