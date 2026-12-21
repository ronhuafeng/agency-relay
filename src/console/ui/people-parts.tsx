import type { TimelinePageModel } from "../timeline-data";
import { adminHref } from "./href";
import { Icon } from "./icon";
import { TimelineList } from "./timeline-list";

/** Pieces the account and key pages of Members and services share. */

type Account = { readonly id: string; readonly email?: string | null; readonly role?: string; readonly account_kind?: string; readonly display_name?: string | null };

/** The name a reader knows an account by: a service's name, a member's name or mailbox. */
export function accountName(user: Account): string {
  return user.display_name?.trim() || user.email?.trim() || user.id;
}
export function accountRole(user: Account): string {
  return user.account_kind === "service" ? "服务账号" : user.role === "admin" ? "管理员" : "成员";
}

export function PeopleCrumb({ trail }: { readonly trail: ReadonlyArray<{ readonly label: string; readonly href?: string }> }) {
  return <nav className="people-crumb" aria-label="位置"><a href={adminHref("people")} data-dashboard-link="">成员与服务</a>
    {trail.map(step => <span key={step.label}><Icon name="arrow" />{step.href ? <a href={step.href} data-dashboard-link="">{step.label}</a> : <span aria-current="page">{step.label}</span>}</span>)}</nav>;
}

/** The latest records about one object, with the way into its full timeline. */
export function ObjectTimeline({ timeline, subject, retryHref }: { readonly timeline: TimelinePageModel | null; readonly subject: string; readonly retryHref: string }) {
  const entryHref = (id: string) => adminHref("timeline", { subject, window: "30d", entry: id });
  return <section className="sheet object-timeline" aria-labelledby="object-timeline">
    <div className="sheet-head"><h2 id="object-timeline">时间线</h2>
      <a className="text-link" href={adminHref("timeline", { subject, window: "30d" })} data-dashboard-link="">完整时间线<Icon name="arrow" /></a></div>
    {timeline ? <TimelineList days={timeline.days} entryHref={entryHref} empty="最近 30 天没有记录。" />
      : <p className="sheet-pad" role="alert" data-read-state="unknown">时间线暂时无法读取。<a href={retryHref}>重新读取</a></p>}
    <div className="sheet-foot"><span className="caption">变更长期保留{timeline?.retentionDays ? `；请求与被拒保留 ${timeline.retentionDays} 天` : ""}。{timeline?.more ? "这里只列最近几条。" : ""}</span></div>
  </section>;
}

