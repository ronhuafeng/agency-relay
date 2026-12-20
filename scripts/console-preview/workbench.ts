import { DASHBOARD_VIEW_DEFINITIONS } from "../../src/console/admin-location";
import { MEMBER_VIEWS, type MemberView } from "../../src/console/member-href";

/** The workbench offers exactly the console's own pages, named as the console names them. */
export const WORKBENCH_PAGES = {
  admin: DASHBOARD_VIEW_DEFINITIONS.map(view => [view.key, view.title] as const),
  member: (Object.keys(MEMBER_VIEWS) as MemberView[]).map(view => [view, MEMBER_VIEWS[view].title] as const)
};

/** The workbench document with the console theme and page lists filled in. */
export function workbenchDocument(html: string, theme: string): string {
  return html.replace("<style>", `<style>${theme}</style><style>`).replace("/*PAGES*/null", JSON.stringify(WORKBENCH_PAGES));
}
