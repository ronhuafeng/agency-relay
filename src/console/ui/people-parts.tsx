import type { TimelinePageModel } from "../timeline-data";
import { adminHref } from "./href";
import { Icon } from "./icon";
import { TimelineList } from "./timeline-list";

/** Pieces the account and key pages of Members and services share. */

type Account = { readonly id: string; readonly email?: string | null; readonly role?: string; readonly account_kind?: string; readonly display_name?: string | null };

export function accountRole(user: Account): string {
  return user.account_kind === "service" ? "服务账号" : user.role === "admin" ? "管理员" : "成员";
}

/** The latest records about one object, with the way into its full timeline. `titled`: no tab names the section. */
export function ObjectTimeline({ timeline, subject, retryHref, titled = false }: { readonly timeline: TimelinePageModel | null; readonly subject: string; readonly retryHref: string; readonly titled?: boolean }) {
  const entryHref = (id: string) => adminHref("timeline", { subject, window: "30d", entry: id });
  return <section className="sheet object-timeline" aria-labelledby="object-timeline">
    {titled ? <div className="sheet-head"><h2 id="object-timeline">时间线</h2></div> : <h2 className="sr-only" id="object-timeline">时间线</h2>}
    {timeline ? <TimelineList days={timeline.days} entryHref={entryHref} empty="最近 30 天没有记录。" />
      : <p className="sheet-pad" role="alert" data-read-state="unknown">时间线暂时无法读取。<a href={retryHref}>重新读取</a></p>}
    <div className="sheet-foot"><span className="caption">变更长期保留{timeline ? `；请求与被拒保留 ${timeline.retentionDays} 天` : ""}。</span>
      <a className="text-link" href={adminHref("timeline", { subject, window: "30d" })} data-dashboard-link="">完整时间线<Icon name="arrow" /></a></div>
  </section>;
}

