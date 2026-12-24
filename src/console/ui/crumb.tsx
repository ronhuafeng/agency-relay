import { memberHref } from "../member-href";
import { useMemberScope } from "../member-scope";
import { DashLink } from "./chrome";

/** An ancestor of the page. `closes`: the link returns to where the list was left. */
export interface CrumbStep { readonly label: string; readonly href: string; readonly closes?: boolean }

/** The pages above this one. The h1 below names the page itself, so the crumb does not. A step that
 * closes the page returns the reader to the row that opened it. In a service account's space the first
 * step leads back to the member's own. */
export function Crumb({ steps = [] }: { readonly steps?: readonly CrumbStep[] }) {
  const { service } = useMemberScope();
  return <nav className="crumb" aria-label="位置">
    {service ? <DashLink href={memberHref("home")} data-leaves-service="">返回我的空间</DashLink> : null}
    {steps.map(({ label, href, closes }) => <DashLink key={href} href={href} data-task-link={closes ? "" : undefined} data-task-close={closes ? "" : undefined}>{label}</DashLink>)}
  </nav>;
}
