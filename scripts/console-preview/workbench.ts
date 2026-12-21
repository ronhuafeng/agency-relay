import { DASHBOARD_NAV_VIEWS, dashboardViewTitle } from "../../src/console/admin-location";
import { MEMBER_VIEWS, memberHref, type MemberView } from "../../src/console/member-href";
import { viewHref } from "../../src/console/ui/href";

/** The workbench offers exactly the console's own pages, named and addressed as the
 * console's navigation names and addresses them: [view, title, href]. */
export const WORKBENCH_PAGES = {
  admin: DASHBOARD_NAV_VIEWS.map(view => [view, dashboardViewTitle(view), viewHref(view)] as const),
  member: (Object.keys(MEMBER_VIEWS) as MemberView[]).map(view => [view, MEMBER_VIEWS[view].title, memberHref(view)] as const)
};

/** The workbench document with the console theme and page lists filled in. */
export function workbenchDocument(html: string, theme: string): string {
  return html.replace("<style>", `<style>${theme}</style><style>`).replace("/*PAGES*/null", JSON.stringify(WORKBENCH_PAGES));
}
