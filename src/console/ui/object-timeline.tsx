import type { TimelinePageModel } from "../timeline-data";
import { TIMELINE_WINDOW_LABEL } from "../timeline-location";
import { DashLink } from "./chrome";
import { adminHref } from "./href";
import { Unread } from "./people-parts";
import { TimelineList } from "./timeline-list";

/** The latest records about one object, with the way into its full timeline. `titled`: no tab names the section. */
export function ObjectTimeline({ timeline, subject, retryHref, titled = false }: { readonly timeline: TimelinePageModel | null; readonly subject: string; readonly retryHref: string; readonly titled?: boolean }) {
  const window = timeline?.window ?? "30d";
  const href = (entry?: string) => adminHref("timeline", { subject, window: window === "7d" ? null : window, entry });
  const complete = <DashLink className="link" href={href()}>完整时间线</DashLink>;
  return <section className="sheet" aria-labelledby="object-timeline">
    {titled ? <div className="sheet-head"><h2 id="object-timeline">时间线</h2>{complete}</div> : <h2 className="sr-only" id="object-timeline">时间线</h2>}
    {timeline ? <TimelineList days={timeline.days} entryHref={href} empty={window === "all" ? "还没有记录到变更。" : `${TIMELINE_WINDOW_LABEL[window]}内没有记录。`} />
      : <Unread href={retryHref}>时间线暂时无法读取。</Unread>}
    <div className="sheet-foot"><p>变更长期保留{timeline && window !== "all" ? `，请求、被拒和连接测试保留 ${timeline.retentionDays} 天` : ""}。</p>{titled ? null : complete}</div>
  </section>;
}
