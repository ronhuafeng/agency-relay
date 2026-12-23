import type { Subject } from "../auth/changes";
import type { SubjectType } from "../auth/types";
import { REQUEST_RETENTION_DAYS } from "../usage/queries";
import { readTimeline, type TimelineEntry, type TimelineViewer, type Timeline } from "../timeline/timeline";
import type { TimelineKind, TimelineWindow } from "./timeline-location";
import { changeValues, describeActor, describeChange, labelSubjects, probeResult, readSubjects, subjectLabel, timelineDays, type SubjectLabels, type SubjectLinks, type TimelineDay } from "./timeline-rows";
import { formatOperatorInstant } from "./format";

/**
 * The timeline page and the timeline section of every object page read through here: one window
 * of the four ledgers about one object (or everything), labelled and grouped for display.
 */

const DAY_MS = 86_400_000;
const WINDOW_DAYS: Record<Exclude<TimelineWindow, "all">, number> = { "1d": 1, "7d": 7, "30d": 30 };
/** The default window of the timeline page. */
const DEFAULT_TIMELINE_WINDOW: TimelineWindow = "7d";
/** How many records an object page shows before its link to the full timeline. */
export const OBJECT_TIMELINE_LIMIT = 8;

export function parseSubject(value: string | undefined): Subject | undefined {
  if (!value) return undefined;
  const colon = value.indexOf(":");
  return [value.slice(0, colon) as SubjectType, value.slice(colon + 1)];
}

function timelineWindowSince(window: TimelineWindow, now: Date): string {
  return window === "all" ? "0000-01-01T00:00:00.000Z" : new Date(now.getTime() - WINDOW_DAYS[window] * DAY_MS).toISOString();
}

interface TimelineSelection {
  id: string; at: string; title: string; kind: "change" | "probe";
  facts: Array<[string, string]>;
  /** Every object the record names, with its page. */
  objects: Array<{ type: SubjectType; label: string; href: string | null }>;
}

export interface TimelinePageModel {
  subject: Subject | null;
  subjectLabel: string | null;
  kind: TimelineKind | null;
  window: TimelineWindow;
  days: TimelineDay[];
  totals: Timeline["totals"];
  more: Timeline["more"];
  /** The requested entry; without a selection, the window does not hold it. */
  entry: string | null;
  selection: TimelineSelection | null;
  /** How long requests, denials and connection tests are kept: the request window. */
  retentionDays: number;
}

/** "全部变更" reads every change ever recorded and nothing else: the other ledgers keep the request window. */
function kindsFor(kind: TimelineKind | null, window: TimelineWindow): ReadonlySet<TimelineKind> | undefined {
  if (window === "all") return new Set(["change"]);
  return kind ? new Set([kind]) : undefined;
}

export async function loadTimelinePage(env: Env, viewer: TimelineViewer, input: {
  subject?: Subject; kind?: TimelineKind; window?: TimelineWindow; entry?: string; limit?: number;
  /** The subject's own page reads its records without naming it; the timeline page names it. */
  ownPage?: boolean;
}, now: Date): Promise<TimelinePageModel> {
  const window = input.window ?? DEFAULT_TIMELINE_WINDOW;
  const timeline = await readTimeline(env, viewer, {
    subject: input.subject, kinds: kindsFor(input.kind ?? null, window),
    // Through now: a change committed in the reading millisecond is shown.
    since: timelineWindowSince(window, now), until: new Date(now.getTime() + 1).toISOString(), limit: input.limit
  });
  const changes = timeline.entries.flatMap(entry => entry.kind === "change" ? [entry] : []);
  const subjects: Subject[] = [
    ...labelSubjects(changes),
    ...timeline.entries.flatMap((entry): Subject[] => entry.kind === "probe" ? [["user", entry.actor], ["credential", entry.connection]]
      : entry.kind === "denials" && entry.credentialId ? [["credential", entry.credentialId]] : []),
    ...(input.subject ? [input.subject] : [])
  ];
  const member = viewer.role === "member";
  const { labels, links } = await readSubjects(env, subjects, member);
  return {
    subject: input.subject ?? null,
    subjectLabel: input.subject ? labels.get(`${input.subject[0]}:${input.subject[1]}`) ?? null : null,
    kind: input.kind ?? null,
    window,
    days: timelineDays(timeline.entries, { labels, now, member, subject: input.subject, scope: input.ownPage ? input.subject : undefined }),
    totals: timeline.totals,
    more: timeline.more,
    entry: input.entry ?? null,
    selection: input.entry ? selection(timeline.entries, input.entry, { labels, links, member, now }) : null,
    retentionDays: REQUEST_RETENTION_DAYS
  };
}

const SUBJECT_KIND: Record<SubjectType, string> = {
  user: "账号", api_key: "密钥", credential: "上游连接", upstream: "上游来源", operation: "操作", tool: "工具服务", policy: "组织设置"
};
export const subjectKindLabel = (type: SubjectType) => SUBJECT_KIND[type];

function selection(entries: readonly TimelineEntry[], id: string,
  { labels, links, member, now }: { labels: SubjectLabels; links: SubjectLinks; member: boolean; now: Date }): TimelineSelection | null {
  const entry = entries.find(candidate => (candidate.kind === "change" || candidate.kind === "probe") && candidate.id === id);
  if (!entry) return null;
  const object = (subject: Subject) => ({ type: subject[0], label: subjectLabel(labels, subject) ?? subjectKindLabel(subject[0]), href: links.get(`${subject[0]}:${subject[1]}`) ?? null });
  if (entry.kind === "change") {
    const title = describeChange(entry, labels);
    return {
      id: entry.id, at: entry.at, title, kind: "change",
      facts: [["时间", formatOperatorInstant(entry.at, "second")], ["发起", describeActor(entry, labels)],
        ["结果", entry.result === "ok" ? "已生效" : "未生效"], ...changeValues(entry, labels, member), ["记录 ID", entry.id]],
      objects: entry.subjects.map(object)
    };
  }
  if (entry.kind !== "probe") return null;
  return {
    id: entry.id, at: entry.at, title: entry.operation === "L1" ? "出口测试" : "连接测试", kind: "probe",
    facts: [["时间", formatOperatorInstant(entry.at, "second")], ["发起", subjectLabel(labels, ["user", entry.actor])!],
      ["出口", entry.egress === "proxy" ? "代理" : "直连"], ["结果", probeResult(entry, now)], ...(entry.status === null ? [] : [["上游状态", String(entry.status)] as [string, string]]), ["记录 ID", entry.id]],
    objects: entry.operation === "L1" ? [] : [object(["credential", entry.connection])]
  };
}
