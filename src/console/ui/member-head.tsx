import type { ReactNode } from "react";
import { MEMBER_SECTIONS, memberSectionViews, memberViewTitle, type MemberSection, type MemberView } from "../member-href";
import { useMemberScope } from "../member-scope";
import { PageHead } from "./page-parts";
import { PageTabs } from "./page-tabs";

/** A member page's heading and, in a section of several pages, its tabs. */
export function MemberPageHead({ section, view, action }: { readonly section: MemberSection; readonly view: MemberView; readonly action?: ReactNode }) {
  const scope = useMemberScope();
  const tabs = memberSectionViews(section, Boolean(scope.service));
  return <>
    <PageHead title={MEMBER_SECTIONS[section].label} actions={action} />
    {tabs.length > 1 ? <PageTabs label={MEMBER_SECTIONS[section].label} current={view} tabs={tabs.map(tab => ({ id: tab, label: memberViewTitle(tab), href: scope.href(tab) }))} /> : null}
  </>;
}
