import { describe, expect, it } from "vitest";
import {
  CATALOG,
  CATALOG_OPERATIONS,
  operationById,
  operationOfPlan
} from "../../src/catalog/catalog";
import { EXECUTION_PLANS, executionPlanById } from "../../src/plans/execution-plans";

describe("operation catalog", () => {
  it("places every Execution Plan in exactly one operation", () => {
    for (const plan of EXECUTION_PLANS) {
      const holders = CATALOG_OPERATIONS.filter((entry) => entry.planIds.includes(plan.id));
      expect(holders.map((entry) => entry.id), plan.id).toHaveLength(1);
      expect(operationOfPlan(plan.id)).toBe(holders[0]);
    }
  });

  it("names only plans that exist, on the surface the plan belongs to", () => {
    for (const entry of CATALOG_OPERATIONS) {
      for (const planId of entry.planIds) {
        const plan = executionPlanById(planId);
        expect(plan, `${entry.id} → ${planId}`).toBeDefined();
        expect(plan?.surfaceGrant).toBe(`surface:${entry.surface}`);
      }
    }
    expect(operationOfPlan("codex.not_a_plan")).toBeUndefined();
  });

  it("derives route facts from the plans", () => {
    // A WebSocket relay of a GET, charging the default Credit.
    expect(operationOfPlan("codex.responses_websocket")).toMatchObject({
      id: "codex.responses_websocket", surface: "codex", protocol: "websocket", chargesCredit: true,
      personalOnly: false, upstream: "chatgpt",
      routes: [{ planId: "codex.responses_websocket", method: "GET", path: "/backend-api/codex/responses", aliases: ["/v1/responses"] }]
    });
    // A credit-free models list read by a connection test.
    expect(operationOfPlan("xai.models")).toMatchObject({
      surface: "xai", protocol: "http", chargesCredit: false, personalOnly: false, upstream: "xai", scenario: "models",
      routes: [{ method: "GET", path: "/v1/models" }]
    });
    // The Grok CLI's own catalog goes to a different upstream than the rest of the Grok surface.
    expect(operationOfPlan("grok.models")).toMatchObject({ upstream: "grok_cli", chargesCredit: false });
    expect(operationOfPlan("grok.language_models")).toMatchObject({ upstream: "xai", chargesCredit: false });
    // A personal-only account write.
    expect(operationOfPlan("codex.set_voice")).toMatchObject({
      personalOnly: true, chargesCredit: true, protocol: "http",
      routes: [{ method: "PATCH", path: "/backend-api/settings/account_user_setting" }]
    });
    // The relay path is not the upstream path; the reference names the upstream one.
    expect(operationOfPlan("codex.realtime_websocket")).toMatchObject({
      upstream: "openai", protocol: "websocket", routes: [{ path: "/backend-api/codex/realtime" }],
      references: [{ id: "codex.realtime_websocket", text: "openai/codex websocket /v1/realtime" }]
    });
    // One MCP session spans three plans of one endpoint.
    const mcp = operationOfPlan("codex.personal_mcp_get");
    expect(mcp).toBe(operationOfPlan("codex.personal_mcp_post"));
    expect(mcp).toBe(operationOfPlan("codex.personal_mcp_delete"));
    expect(mcp).toMatchObject({ protocol: "mcp", personalOnly: true, chargesCredit: true });
    expect(new Set(mcp?.routes.map((route) => `${route.method} ${route.path}`)))
      .toEqual(new Set(["POST /backend-api/ps/mcp", "GET /backend-api/ps/mcp", "DELETE /backend-api/ps/mcp"]));
  });

  it("gives an operation without a plan no plan facts", () => {
    const live = operationById("openai.live_multipart");
    expect(live).toMatchObject({ connected: false, surface: "codex", upstream: "openai", planIds: [], routes: [] });
    for (const fact of ["protocol", "chargesCredit", "personalOnly", "evidence", "scenario"] as const) {
      expect(live?.[fact], fact).toBeUndefined();
    }
  });

  it("states the evidence of tested, untested and exploring operations", () => {
    expect(operationOfPlan("codex.audio_transcriptions")?.evidence).toBe("tested");
    expect(operationOfPlan("codex.set_voice")?.evidence).toBe("untested");
    expect(operationOfPlan("codex.hangup")?.evidence).toBe("exploring");
  });

  it("has unique group, capability and operation ids", () => {
    const groups = CATALOG.map((group) => group.id);
    const capabilities = CATALOG.flatMap((group) => group.capabilities.map((entry) => entry.id));
    const operations = CATALOG_OPERATIONS.map((entry) => entry.id);
    expect(new Set(groups).size).toBe(groups.length);
    expect(new Set(capabilities).size).toBe(capabilities.length);
    expect(new Set(operations).size).toBe(operations.length);
    for (const group of CATALOG) {
      for (const entry of group.capabilities) {
        expect(entry.operations.length, entry.id).toBeGreaterThan(0);
        for (const member of entry.operations) expect([member.groupId, member.capabilityId]).toEqual([group.id, entry.id]);
      }
    }
  });
});
