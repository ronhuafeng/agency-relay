import { describe, expect, it } from "vitest";
import { ISSUABLE_SURFACE_GRANTS, listExecutionPlans } from "../../src/plans/execution-plans";
import { capabilityEvidenceByPlan, projectSurfaceCapabilityView } from "../../src/console/capabilities";

describe("surface capability catalog", () => {
  it("projects the three access cards from one product catalog", () => {
    const view = projectSurfaceCapabilityView(listExecutionPlans());

    expect(view.surfaces.map((surface) => ({
      id: surface.id,
      label: surface.label,
      grant: surface.grant,
      accessLevel: surface.accessLevel
    }))).toEqual([
      { id: "codex", label: "Codex", grant: "surface:codex", accessLevel: "everyday" },
      { id: "grok", label: "Grok", grant: "surface:grok", accessLevel: "everyday" },
      { id: "xai", label: "xAI API", grant: "surface:xai", accessLevel: "selected" }
    ]);
    for (const surface of view.surfaces) {
      expect(surface.badge.trim(), surface.id).not.toBe("");
      expect(surface.summaryCapabilities.length, surface.id).toBeGreaterThan(0);
      expect(surface.authorityLabel.trim(), surface.id).not.toBe("");
      expect(surface.authorityNote.trim(), surface.id).not.toBe("");
    }
  });

  it("separates supported features from retained unverified transports", () => {
    const plans = listExecutionPlans();
    const view = projectSurfaceCapabilityView(plans);
    const rows = new Map(view.groups.flatMap((group) => group.rows).map((row) => [row.id, row]));
    const classifiedPlanIds = view.groups
      .flatMap((group) => group.rows)
      .flatMap((row) => Object.values(row.cells))
      .flatMap((cell) => cell.routes)
      .map((route) => route.sourcePlanId);

    expect(classifiedPlanIds.sort()).toEqual(plans.map(plan => plan.id).sort());
    expect(rows.get("live")?.cells.codex.state).toBe("unverified");
    const roomFiles = rows.get("room_files")?.cells.codex.routes ?? [];
    expect(roomFiles.length).toBeGreaterThan(0);
    expect(roomFiles.filter(route => !route.personalOnly)).toEqual([]);
    expect(rows.get("text_to_speech")?.cells.codex).toMatchObject({ state: "unverified", evidence: "exploratory" });
    expect(rows.get("live_sideband")?.cells.codex).toMatchObject({ state: "included", routes: [{ sourcePlanId: "codex.live_sideband" }] });
    expect(rows.get("speech_to_text")?.cells.codex.state).toBe("included");
    expect(rows.get("realtime_voice")?.cells.codex).toMatchObject({state:"included",routes:[{sourcePlanId:"codex.realtime_calls"}]});
    expect(new Set(classifiedPlanIds).size).toBe(classifiedPlanIds.length);
    expect(view.groups.flatMap((group) => group.rows).flatMap((row) =>
      Object.values(row.cells).flatMap((cell) => cell.routes)
    ).every((route) => !/[\^$\[\]]/.test(route.path))).toBe(true);

    expect(rows.get("context_compaction")?.cells).toMatchObject({
      codex: { state: "included" },
      grok: { state: "in_client" },
      xai: { state: "team_access" }
    });
    expect(rows.get("video")?.cells).toMatchObject({
      codex: { state: "unverified" },
      grok: { state: "owner_bound" },
      xai: { state: "team_access" }
    });
    expect(rows.get("files_core")?.cells).toMatchObject({
      codex: { state: "included" },
      grok: { state: "owner_bound" },
      xai: { state: "team_access" }
    });
    expect(rows.get("custom_voices")?.cells.xai.state).toBe("list_only");
    expect(rows.get("responses_websocket")?.cells).toMatchObject({
      codex: { state: "included" },
      grok: { state: "not_available" },
      xai: { state: "team_access" }
    });
    expect(view.surfaces.map((surface) => surface.grant).sort()).toEqual(
      [...ISSUABLE_SURFACE_GRANTS].sort()
    );
  });

  it("states evidence for every Codex route", () => {
    const plans = listExecutionPlans();
    const evidence = capabilityEvidenceByPlan(projectSurfaceCapabilityView(plans));
    const missing = plans.filter(candidate => candidate.surfaceGrant === "surface:codex" && !evidence.has(candidate.id)).map(candidate => candidate.id);
    expect(missing).toEqual([]);
    expect(evidence.get("codex.hangup")).toBe("exploratory");
    expect(evidence.get("codex.set_voice")).toBe("unverified");
    expect(evidence.get("codex.audio_transcriptions")).toBe("tested");
  });

  it("fails closed when runtime plans and the product catalog drift", () => {
    const plans = listExecutionPlans();
    const extraPlan = { ...plans[0]!, id: "codex.future_unclassified" };
    expect(projectSurfaceCapabilityView([...plans, extraPlan])).toEqual(projectSurfaceCapabilityView(plans));

    expect(() => projectSurfaceCapabilityView(
      plans.filter((plan) => plan.id !== "xai.documents_search")
    )).not.toThrow();
  });
});
