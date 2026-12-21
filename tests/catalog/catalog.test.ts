import { describe, expect, it } from "vitest";
import {
  CATALOG,
  CATALOG_OPERATIONS,
  catalogFor,
  operationById,
  operationOfPlan,
  operationsByUpstream,
  type CatalogOperation
} from "../../src/catalog/catalog";
import { EXECUTION_PLANS, executionPlanById } from "../../src/plans/execution-plans";
// Independent oracles while the two classifications this catalog replaces still exist.
import { external, references } from "../../src/verification/references";
import { capabilityEvidenceByPlan, projectSurfaceCapabilityView } from "../../src/console/capabilities";
import { scenarioFor } from "../../src/verification/catalog";

const capabilityById = new Map(CATALOG.flatMap((group) => group.capabilities).map((entry) => [entry.id, entry]));

/** Operations that hold a reference, found by scanning every operation rather than through an index. */
function holdersOfReference(referenceId: string): CatalogOperation[] {
  return CATALOG_OPERATIONS.filter((entry) => entry.references.some((reference) => reference.id === referenceId));
}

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

  it("keeps every upstream reference of references.ts reachable with its text and family", () => {
    for (const [id, family, source, text] of references) {
      const holders = holdersOfReference(id);
      expect(holders, id).toHaveLength(1);
      const [holder] = holders;
      expect(holder?.references.find((reference) => reference.id === id)?.text).toBe(text);
      expect(holder?.upstream, id).toBe(source);
      // A family is a capability; a family of one unconnected interface is that operation.
      const capabilityName = holder ? capabilityById.get(holder.capabilityId)?.name : undefined;
      expect(holder?.connected ? capabilityName : holder?.name, id).toBe(family);
    }
    for (const [label, text] of external) {
      const id = `${label} ${text}`;
      const holders = holdersOfReference(id);
      expect(holders, id).toHaveLength(1);
      expect(holders[0]?.connected).toBe(false);
      expect(holders[0]?.references[0]?.text).toBe(text);
      expect(holders[0] ? capabilityById.get(holders[0].capabilityId)?.name : undefined).toBe(label);
    }
  });

  it("holds no reference that references.ts lacks", () => {
    const known = new Set([...references.map(([id]) => id), ...external.map(([label, text]) => `${label} ${text}`)]);
    const held = CATALOG_OPERATIONS.flatMap((entry) => entry.references.map((reference) => reference.id));
    expect(held.filter((id) => !known.has(id))).toEqual([]);
    expect(new Set(held).size).toBe(held.length);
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

  it("carries the capability evidence of the capability comparison", () => {
    const old = capabilityEvidenceByPlan(projectSurfaceCapabilityView(EXECUTION_PLANS));
    const renamed = { tested: "tested", unverified: "untested", exploratory: "exploring" } as const;
    for (const plan of EXECUTION_PLANS) {
      const claimed = old.get(plan.id);
      expect(operationOfPlan(plan.id)?.evidence, plan.id).toBe(claimed ? renamed[claimed] : "untested");
    }
  });

  it("carries the probe scenarios of the verification catalog", () => {
    for (const plan of EXECUTION_PLANS) {
      expect(operationOfPlan(plan.id)?.scenario, plan.id).toBe(scenarioFor(plan));
    }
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

  it("scopes the catalog to one surface without losing that surface's plans", () => {
    const grokPlans = EXECUTION_PLANS.filter((plan) => plan.surfaceGrant === "surface:grok").map((plan) => plan.id);
    const scoped = catalogFor("grok").flatMap((group) => group.capabilities.flatMap((entry) => entry.operations));
    expect(scoped.every((entry) => entry.surface === "grok")).toBe(true);
    expect(new Set(scoped.flatMap((entry) => entry.planIds))).toEqual(new Set(grokPlans));
    expect(scoped.some((entry) => entry.planIds.includes("xai.models") || entry.planIds.includes("codex.models"))).toBe(false);
    expect(catalogFor().flatMap((group) => group.capabilities.flatMap((entry) => entry.operations))).toEqual(CATALOG_OPERATIONS);
  });

  it("groups operations by the upstream origin their plans go to", () => {
    const groups = operationsByUpstream();
    expect(groups.flatMap((group) => group.operations)).toHaveLength(CATALOG_OPERATIONS.length);
    for (const plan of EXECUTION_PLANS) {
      const group = groups.find((candidate) => candidate.operations.some((entry) => entry.planIds.includes(plan.id)));
      expect(group?.upstream, plan.id).toBe(plan.upstream.id);
    }
    const unknown = groups.find((group) => group.upstream === null);
    expect(unknown?.operations.every((entry) => !entry.connected)).toBe(true);
    expect(operationsByUpstream("xai").map((group) => group.upstream)).toEqual(["xai"]);
  });
});
