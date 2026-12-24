/**
 * The timeline's address vocabulary, shared by the organization and member pages and their
 * client scripts: the windows and record kinds a timeline address names, and their labels.
 */

/** The timeline's windows: a number of days back from now, or all time, which only changes are kept for. */
export const TIMELINE_WINDOWS = ["1d", "7d", "30d", "all"] as const;
export type TimelineWindow = typeof TIMELINE_WINDOWS[number];
/** A member reads within the request window only. */
export const MEMBER_TIMELINE_WINDOWS = ["1d", "7d", "30d"] as const satisfies readonly TimelineWindow[];
export type MemberTimelineWindow = typeof MEMBER_TIMELINE_WINDOWS[number];
/** The record kinds a timeline filters by, in display order; a member has no connection tests. */
export const TIMELINE_KINDS = ["change", "probe", "requests", "denials"] as const;
export type TimelineKind = typeof TIMELINE_KINDS[number];
export const MEMBER_TIMELINE_KINDS = ["requests", "denials", "change"] as const satisfies readonly TimelineKind[];
export type MemberTimelineKind = typeof MEMBER_TIMELINE_KINDS[number];
export const TIMELINE_WINDOW_LABEL: Readonly<Record<TimelineWindow, string>> = { "1d": "1 天", "7d": "7 天", "30d": "30 天", all: "全部时间" };
export const TIMELINE_KIND_LABEL: Readonly<Record<TimelineKind, string>> = { change: "变更", requests: "请求", denials: "被拒", probe: "连接测试" };
/** The next wider window, for reading further back. */
export const WIDER_TIMELINE_WINDOW: Readonly<Partial<Record<TimelineWindow, TimelineWindow>>> = { "1d": "7d", "7d": "30d", "30d": "all" };
