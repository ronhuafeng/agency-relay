import { executionPlanById, profileForSurfaceGrant, type ExecutionPlan } from "../plans/execution-plans";
import { UPSTREAMS, type UpstreamId } from "../plans/upstreams";
import {
  CONNECTED_GROUPS,
  type CapabilityDeclaration,
  type CapabilityEvidence,
  type CatalogSurface,
  type OperationDeclaration,
  type ProbeScenario
} from "./taxonomy";
import { UNCONNECTED_CAPABILITIES } from "./unconnected";

export type { CapabilityEvidence, CatalogSurface, ProbeScenario } from "./taxonomy";

/**
 * The operation catalog: capability group → capability → operation. It describes operations for
 * people and never takes part in admission; `execution-plans.ts` stays the only admission authority
 * and the only source of every fact a plan holds.
 */

export type OperationProtocol = "http" | "websocket" | "mcp";

/** One accepted ingress of a connected operation, as its plan declares it. */
export interface CatalogRoute {
  readonly planId: string;
  readonly method: ExecutionPlan["method"];
  readonly path: string;
  readonly aliases: readonly string[];
}

/** Where an operation is documented outside Agency Relay. */
export interface UpstreamReference {
  readonly id: string;
  readonly text: string;
}

export interface CatalogOperation {
  readonly id: string;
  readonly name: string;
  readonly surface: CatalogSurface;
  readonly groupId: string;
  readonly capabilityId: string;
  /** Whether Agency Relay has a plan for the operation. */
  readonly connected: boolean;
  readonly planIds: readonly string[];
  readonly routes: readonly CatalogRoute[];
  /** The facts below come from the plans; an operation without a plan has none of them. */
  readonly protocol?: OperationProtocol;
  readonly chargesCredit?: boolean;
  readonly personalOnly?: boolean;
  /** Derived from the plans, or declared for an operation without a plan when known. */
  readonly upstream?: UpstreamId;
  /** Static capability evidence of a connected operation. */
  readonly evidence?: CapabilityEvidence;
  /** The connection-test scenario that reads this operation, when it has one. */
  readonly scenario?: ProbeScenario;
  readonly references: readonly UpstreamReference[];
}

export interface CatalogCapability {
  readonly id: string;
  readonly name: string;
  readonly groupId: string;
  readonly description?: string;
  readonly notes: Partial<Record<CatalogSurface, string>>;
  readonly operations: readonly CatalogOperation[];
}

export interface CatalogGroup {
  readonly id: string;
  readonly name: string;
  readonly capabilities: readonly CatalogCapability[];
}

/** The client source each surface's plan references are read from. */
const REFERENCE_SOURCE: Readonly<Record<CatalogSurface, string>> = {
  codex: "openai/codex",
  grok: "xai/grok",
  xai: "xai/api"
};

/** The interfaces no plan serves are all read from the Codex client. */
const UNCONNECTED_SURFACE: CatalogSurface = "codex";

/** One value every plan of an operation agrees on; disagreeing plans are not one operation. */
function shared<T>(operationId: string, fact: string, values: readonly T[]): T {
  const [first] = values;
  if (values.length === 0 || values.some((value) => value !== first)) {
    throw new Error(`Catalog operation ${operationId} has plans that disagree on ${fact}`);
  }
  return first as T;
}

function connectedOperation(
  declaration: OperationDeclaration,
  groupId: string,
  capabilityId: string
): CatalogOperation {
  const plans = declaration.planIds.map((planId) => {
    const plan = executionPlanById(planId);
    if (!plan) throw new Error(`Catalog operation ${declaration.id} names unknown plan ${planId}`);
    return plan;
  });
  const id = declaration.id;
  const surface = shared(id, "surface", plans.map((plan) => profileForSurfaceGrant(plan.surfaceGrant)?.id));
  if (surface === undefined) throw new Error(`Catalog operation ${id} has no surface`);
  const transport = shared(id, "transport", plans.map((plan) => plan.upgrade === "websocket" ? "websocket" : "http"));
  if (declaration.protocol === "mcp" && transport !== "http") {
    throw new Error(`Catalog operation ${id} declares MCP over a WebSocket plan`);
  }
  if (declaration.scenario !== undefined) {
    const [plan] = plans;
    if (plans.length !== 1 || !plan || plan.method !== "GET" || plan.upgrade || plan.pattern || plan.creditCharge !== 0) {
      throw new Error(`Catalog operation ${id} probes a plan that is not one credit-free literal read`);
    }
  }
  return {
    id,
    name: declaration.name,
    surface,
    groupId,
    capabilityId,
    connected: true,
    planIds: plans.map((plan) => plan.id),
    routes: plans.map((plan) => ({ planId: plan.id, method: plan.method, path: plan.path, aliases: plan.aliases ?? [] })),
    protocol: declaration.protocol ?? transport,
    chargesCredit: shared(id, "credit charge", plans.map((plan) => plan.creditCharge > 0)),
    personalOnly: shared(id, "personal-only", plans.map((plan) => plan.personalOnly === true)),
    upstream: shared(id, "upstream", plans.map((plan) => plan.upstream.id)),
    evidence: declaration.evidence ?? "untested",
    ...(declaration.scenario ? { scenario: declaration.scenario } : {}),
    references: plans.map((plan) => ({
      id: plan.id,
      text: `${REFERENCE_SOURCE[surface]} ${plan.upgrade === "websocket" ? "websocket" : plan.method} ${plan.upstream.path}`
    }))
  };
}

function operation(declaration: OperationDeclaration, groupId: string, capabilityId: string): CatalogOperation {
  const unconnected = declaration.unconnected;
  if (!unconnected) return connectedOperation(declaration, groupId, capabilityId);
  if (declaration.planIds.length > 0 || declaration.evidence || declaration.scenario || declaration.protocol) {
    throw new Error(`Catalog operation ${declaration.id} has no plan but declares plan facts`);
  }
  return {
    id: declaration.id,
    name: declaration.name,
    surface: unconnected.surface,
    groupId,
    capabilityId,
    connected: false,
    planIds: [],
    routes: [],
    ...(unconnected.upstream ? { upstream: unconnected.upstream } : {}),
    references: [{ id: declaration.id, text: unconnected.reference }]
  };
}

function capability(groupId: string, declaration: CapabilityDeclaration): CatalogCapability {
  return {
    id: declaration.id,
    name: declaration.name,
    groupId,
    ...(declaration.description ? { description: declaration.description } : {}),
    notes: declaration.notes ?? {},
    operations: declaration.operations.map((entry) => operation(entry, groupId, declaration.id))
  };
}

const NOT_CONNECTED_GROUP = "not_connected";

/** The whole catalog, every surface, connected and not. */
export const CATALOG: readonly CatalogGroup[] = [
  ...CONNECTED_GROUPS.map((group) => ({
    id: group.id,
    name: group.name,
    capabilities: group.capabilities.map((entry) => capability(group.id, entry))
  })),
  {
    id: NOT_CONNECTED_GROUP,
    name: "尚未接入的接口",
    capabilities: UNCONNECTED_CAPABILITIES.map((entry) => capability(NOT_CONNECTED_GROUP, {
      id: entry.id,
      name: entry.name,
      // An unconnected interface is identified by its capability name and reference, as before.
      operations: entry.references.map((reference) => ({
        id: `${entry.name} ${reference}`,
        name: reference,
        planIds: [],
        unconnected: { surface: UNCONNECTED_SURFACE, reference }
      }))
    }))
  }
];

/** Every operation, in catalog order. */
export const CATALOG_OPERATIONS: readonly CatalogOperation[] =
  CATALOG.flatMap((group) => group.capabilities.flatMap((entry) => entry.operations));

const OPERATION_BY_ID = new Map(CATALOG_OPERATIONS.map((entry) => [entry.id, entry]));
const OPERATION_BY_PLAN = new Map(CATALOG_OPERATIONS.flatMap((entry) => entry.planIds.map((planId) => [planId, entry] as const)));

/** The catalog of one surface, or of all; capabilities and groups left empty are dropped. */
export function catalogFor(surface?: CatalogSurface): readonly CatalogGroup[] {
  if (surface === undefined) return CATALOG;
  return CATALOG.flatMap((group) => {
    const capabilities = group.capabilities.flatMap((entry) => {
      const operations = entry.operations.filter((candidate) => candidate.surface === surface);
      return operations.length ? [{ ...entry, operations }] : [];
    });
    return capabilities.length ? [{ ...group, capabilities }] : [];
  });
}

/** The operation a plan performs; undefined for an id outside the plan catalog. */
export function operationOfPlan(planId: string): CatalogOperation | undefined {
  return OPERATION_BY_PLAN.get(planId);
}

export function operationById(operationId: string): CatalogOperation | undefined {
  return OPERATION_BY_ID.get(operationId);
}

/**
 * Operations grouped by upstream origin, in `UPSTREAMS` order; operations whose upstream is not
 * known come last under `null`. Empty groups are dropped.
 */
export function operationsByUpstream(surface?: CatalogSurface): readonly {
  readonly upstream: UpstreamId | null;
  readonly operations: readonly CatalogOperation[];
}[] {
  const scoped = surface === undefined
    ? CATALOG_OPERATIONS
    : CATALOG_OPERATIONS.filter((entry) => entry.surface === surface);
  const keys: (UpstreamId | null)[] = [...(Object.keys(UPSTREAMS) as UpstreamId[]), null];
  return keys.flatMap((upstream) => {
    const operations = scoped.filter((entry) => (entry.upstream ?? null) === upstream);
    return operations.length ? [{ upstream, operations }] : [];
  });
}
