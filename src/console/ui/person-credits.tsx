import type { ConsolePeopleModel } from "../dashboard-data";
import { SURFACE_IDS, surfaceGrant, type SurfaceId } from "../../plans/execution-plans";
import { personLabel } from "../format";
import { PRODUCT_ACCESS } from "../client-setup";
import { clientAccess } from "./person-access";
import { CreditTableIsland } from "./islands";
import type { CreditTableRow } from "./credit-table";

/** One account's allowance per service, with the connections its keys use and today's outcome. */
export function PersonCredits({model, person, returnHref, today}: {
  readonly model: ConsolePeopleModel; readonly person: NonNullable<ConsolePeopleModel["selectedUser"]>; readonly returnHref: string;
  readonly today: (surface: SurfaceId) => Pick<CreditTableRow, "connections" | "word">;
}) {
  const personId = person.id;
  return <>{model.creditStates === null ? <p className="sheet-pad" role="alert">无法读取这个账号的额度。<a href={model.canonicalUrl}>重新读取额度</a></p> : null}<CreditTableIsland rows={SURFACE_IDS.map(surface => {
    const state = model.creditStates?.find(state => state.user_id === personId && state.surface_grant === surfaceGrant(surface)) ?? null;
    return {state, ...today(surface), keyAccess: clientAccess(model, person).find(access => access.client === surface)!.state,
      control: {id: `credit-policy-${encodeURIComponent(personId)}-${surface}`, action: `/admin/ui/users/${encodeURIComponent(personId)}/credits/${surface}`, clientLabel: PRODUCT_ACCESS[surface].label, personId, returnHref, personLabel: personLabel(person), source: state?.source ?? "organization", mode: state?.mode ?? "disabled", monthlyAllowance: state?.mode === "limited" && state.monthly_allowance !== null ? String(state.monthly_allowance) : ""}};
  })}/></>;
}
