import type { ConsolePeopleModel } from "../dashboard-data";
import { SURFACE_IDS, surfaceGrant } from "../../plans/execution-plans";
import { keyIsExpired } from "../../auth/key-state";
import { personLabel } from "../format";
import { PRODUCT_ACCESS } from "../client-setup";
import { CreditTableIsland } from "./islands";
import { adminHref } from "./href";
import type { CreditTableRow } from "./credit-table";
import { serviceExceptions, servicesToday, type ServiceConnection } from "./people-parts";

/** The connections as one phrase; several of the member's own are counted, because nothing here tells them apart. */
function connectionLinks(connections: readonly ServiceConnection[]): CreditTableRow["connections"] {
  const own = connections.filter(connection => connection.href === null).length;
  return [...(own ? [{ label: own > 1 ? `${own} 个个人连接` : "个人连接", href: null }] : []),
    ...connections.filter(connection => connection.href !== null).map(({ label, href }) => ({ label, href }))];
}

/** One account's allowance per service, with the connections its keys use and today's outcome. */
export function PersonCredits({ model, person, returnHref }: {
  readonly model: ConsolePeopleModel; readonly person: NonNullable<ConsolePeopleModel["selectedUser"]>; readonly returnHref: string;
}) {
  const services = servicesToday(model), today = model.dataAsOf.slice(0, 10);
  return <CreditTableIsland rows={SURFACE_IDS.map((surface): CreditTableRow => {
    const grant = surfaceGrant(surface), label = PRODUCT_ACCESS[surface].label;
    const state = model.creditStates?.find(state => state.surface_grant === grant) ?? null;
    const service = services?.find(service => service.surface === surface);
    const keys = model.accessKeys.filter(key => key.grants.includes(grant));
    return { state, connections: connectionLinks(service?.connections ?? []),
      keyAccess: keys.some(key => !keyIsExpired(key, model.nowMs)) ? person.status === "active" ? "granted" : "paused" : keys.length ? "expired" : "none",
      today: service ? { requests: service.requests, failed: service.failed, href: adminHref("requests", { audit_from: today, audit_to: today, audit_user: person.id }, "request-history"),
        exceptions: serviceExceptions(service, person.status === "active", count => count) } : null,
      control: { id: `credit-policy-${encodeURIComponent(person.id)}-${surface}`, action: `/admin/ui/users/${encodeURIComponent(person.id)}/credits/${surface}`, clientLabel: label,
        personId: person.id, returnHref, personLabel: personLabel(person), source: state?.source ?? "organization", mode: state?.mode ?? "disabled",
        monthlyAllowance: state?.mode === "limited" && state.monthly_allowance !== null ? String(state.monthly_allowance) : "" } };
  })} />;
}
