import type { ConsolePeopleModel } from "../dashboard-data";
import { CREDIT_SURFACE_IDS, type CreditSurfaceId } from "../../auth/credits";
import { personLabel } from "../format";
import { PRODUCT_ACCESS } from "../client-setup";
import { clientAccess } from "./person-access";
import { CreditTableIsland } from "./islands";
import type { CreditTableRow } from "./credit-table";

/** One account's allowance per service, with the connections its keys use and today's outcome. */
export function PersonCredits({model, person, personReturn, today}: {
  readonly model: ConsolePeopleModel; readonly person: NonNullable<ConsolePeopleModel["selectedUser"]>; readonly personReturn: string;
  readonly today: (surface: CreditSurfaceId) => Pick<CreditTableRow, "connections" | "word">;
}) {
  const personId = person.id;
  return <>{model.creditStates === null ? <p className="sheet-pad" role="alert">无法读取这个账号的额度。<a href={model.canonicalUrl}>重新读取额度</a></p> : null}<CreditTableIsland rows={CREDIT_SURFACE_IDS.map(surface => {
    const state = model.creditStates?.find(state => state.user_id === personId && state.surface_grant === `surface:${surface}`) ?? null;
    return {state, ...today(surface), keyAccess: clientAccess(model, person).find(access => access.client === surface)!.state,
      control: {id: `credit-policy-${encodeURIComponent(personId)}-${surface}`, action: `/admin/ui/users/${encodeURIComponent(personId)}/credits/${surface}`, clientLabel: PRODUCT_ACCESS[surface].label, personId, personReturn, personLabel: personLabel(person), mode: state?.mode ?? "disabled", monthlyAllowance: state?.mode === "limited" && state.monthly_allowance !== null ? String(state.monthly_allowance) : ""}};
  })}/></>;
}
