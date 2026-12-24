import type { ReactNode } from "react";
import { MEMBER_SECTIONS, memberSectionViews, type MemberSection, type MemberView } from "../member-href";
import { useMemberScope } from "../member-scope";
import { Crumb } from "./crumb";
import { PageHead } from "./page-parts";
import { PageTabs } from "./page-tabs";

/** A member page's heading and, in a section of several pages, its tabs. In a service account's
 * space the heading says whose page it is and the way back stands above it. */
export function MemberPageHead({ section, view, action }: { readonly section: MemberSection; readonly view: MemberView; readonly action?: ReactNode }) {
  const scope = useMemberScope(), { service } = scope;
  const tabs = memberSectionViews(section, Boolean(service)), several = tabs.length > 1;
  const label = MEMBER_SECTIONS[section].label;
  return <>
    {service ? <Crumb /> : null}
    <PageHead title={scope.title(service && !several ? scope.view(view) : label)} identity={service ? "服务账号" : null} actions={action} />
    {several ? <PageTabs label={label} current={view} tabs={tabs.map(tab => ({ id: tab, label: scope.view(tab), href: scope.href(tab) }))} /> : null}
  </>;
}
