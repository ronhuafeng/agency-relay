import type { Subject } from "../auth/changes";
import type { SubjectType } from "../auth/types";
import { REQUEST_RETENTION_DAYS } from "../usage/queries";
import { readTimeline, type TimelineEntry, type TimelineViewer, type Timeline } from "../timeline/timeline";
import type { TimelineKind, TimelineWindow } from "./timeline-location";
import { changeValues, describeActor, describeChange, describeProbe, labelSubjects, readSubjects, requestRecordsLink, subjectLabel, timelineDays, type SubjectLabels, type SubjectLinks, type TimelineDay } from "./timeline-rows";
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

interface FactValue { text: string; href?: string | null; tone?: "bad" | "warn"; technical?: true }
/** One recorded fact; the objects of one kind that a record names are one fact. */
export interface TimelineFact { label: string; values: FactValue[] }

interface TimelineSelection { id: string; title: string; facts: TimelineFact[] }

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

export async function loadTimelinePage(env: Env, viewer: TimelineViewer, input: {
  subject?: Subject; kind?: TimelineKind; window?: TimelineWindow; entry?: string; limit?: number;
  /** The subject's own page reads its records without naming it; the timeline page names it. */
  ownPage?: boolean;
  /** Where one day's requests are listed; the administrator's request list by default. */
  requestsLink?: (day: string) => { label: string; href: string };
}, now: Date): Promise<TimelinePageModel> {
  const window = input.window ?? DEFAULT_TIMELINE_WINDOW;
  // Only changes are kept for all time: the other ledgers keep the request window.
  const kind = window === "all" ? "change" : input.kind ?? null;
  const timeline = await readTimeline(env, viewer, {
    subject: input.subject, kinds: kind ? new Set([kind]) : undefined,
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
  // A member reads their own space, or one service account's: its records do not name it.
  const scope: Subject | undefined = input.ownPage ? input.subject : member ? ["user", viewer.userIds[0]!] : undefined;
  const { labels, links } = await readSubjects(env, subjects, member);
  return {
    subject: input.subject ?? null,
    subjectLabel: input.subject ? labels.get(`${input.subject[0]}:${input.subject[1]}`) ?? null : null,
    kind,
    window,
    days: timelineDays(timeline.entries, { labels, now, member, scope, requestsLink: input.requestsLink ?? (day => requestRecordsLink(input.subject, day)) }),
    totals: timeline.totals,
    more: timeline.more,
    entry: input.entry ?? null,
    selection: input.entry ? selection(timeline.entries, input.entry, { labels, links, member, scope, now }) : null,
    retentionDays: REQUEST_RETENTION_DAYS
  };
}

const SUBJECT_KIND: Record<SubjectType, string> = {
  user: "账号", api_key: "密钥", credential: "上游连接", upstream: "上游来源", operation: "操作", tool: "工具服务", policy: "组织设置"
};

function selection(entries: readonly TimelineEntry[], id: string,
  { labels, links, member, scope, now }: { labels: SubjectLabels; links: SubjectLinks; member: boolean; scope: Subject | undefined; now: Date }): TimelineSelection | null {
  const entry = entries.find(candidate => (candidate.kind === "change" || candidate.kind === "probe") && candidate.id === id);
  if (entry?.kind !== "change" && entry?.kind !== "probe") return null;
  const fact = (label: string, text: string, value: Omit<FactValue, "text"> = {}): TimelineFact => ({ label, values: [{ text, ...value }] });
  const time = fact("时间", formatOperatorInstant(entry.at, "second")), record = fact("记录 ID", entry.id, { technical: true });
  /** Every object the record names, by kind, with its page. */
  const objects = (subjects: readonly Subject[]): TimelineFact[] => {
    const kinds = new Map<string, FactValue[]>();
    for (const subject of subjects) {
      const kind = SUBJECT_KIND[subject[0]], value = { text: subjectLabel(labels, subject) ?? kind, href: links.get(`${subject[0]}:${subject[1]}`) ?? null };
      kinds.set(kind, [...(kinds.get(kind) ?? []), value]);
    }
    return [...kinds].map(([label, values]) => ({ label, values }));
  };
  if (entry.kind === "change") {
    const values = changeValues(entry, labels, member);
    return { id: entry.id, title: describeChange(entry, labels, scope), facts: [
      ...(entry.result === "ok" ? [] : [fact("结果", "未生效", { tone: "bad" })]),
      ...values.filter(([label]) => label !== "权限版本").map(([label, text]) => fact(label, text)),
      fact("发起", describeActor(entry, labels, scope)), time,
      // A member has no administrator pages to open, and the sentence names what is theirs.
      ...(member ? [] : objects(entry.subjects)), ...values.filter(([label]) => label === "权限版本").map(([label, text]) => fact(label, text)), record
    ] };
  }
  const { title, tone, reason } = describeProbe(entry, labels, now);
  return { id: entry.id, title, facts: [
    ...(reason && tone ? [fact("原因", reason, { tone })] : []), ...(entry.status === null ? [] : [fact("上游状态", String(entry.status))]),
    fact("出口", entry.egress === "proxy" ? "代理" : "直连"), fact("发起", subjectLabel(labels, ["user", entry.actor])!), time,
    ...(entry.operation === "L1" ? [] : objects([["credential", entry.connection]])), record
  ] };
}
