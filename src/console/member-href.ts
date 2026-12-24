import { bytesToHex } from "../crypto";
import type { IconName } from "./ui/icon";

/** The public key id also locates the metadata-only result of this one-time issuance. */
export async function memberSubmissionKeyId(actorId: string, submissionId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${actorId}\0${submissionId}`));
  return "key_ui_" + bytesToHex(new Uint8Array(digest));
}

/** The personal navigation: one entry per section, in display order, and the page it opens.
 * A delegated service account has the same four. */
export const MEMBER_SECTIONS = {
  home: { icon: "overview", label: "首页", view: "home" },
  catalog: { icon: "catalog", label: "接口", view: "catalog" },
  records: { icon: "timeline", label: "记录", view: "timeline" },
  settings: { icon: "settings", label: "设置", view: "keys" }
} as const satisfies Record<string, { icon: IconName; label: string; view: string }>;
export type MemberSection = keyof typeof MEMBER_SECTIONS;

/** Every personal page field, in the order a location is written after `view`. */
const MEMBER_FIELDS = ["key", "task", "client", "connection", "kind", "window", "entry", "result", "day", "request", "record", "before", "range", "surface", "q", "show", "op", "installation", "section"] as const;
export type MemberField = typeof MEMBER_FIELDS[number];

/** What the keys page does besides showing keys: write a client's configuration, or change the
 * key named by `key`. */
export const MEMBER_KEY_TASKS = ["setup", "rename", "replace"] as const;
export type MemberKeyTask = typeof MEMBER_KEY_TASKS[number];

/** The personal pages, in display order: the section that contains each, its title (also its tab
 * within the section), the fields it accepts besides `view` (and `area` outside a service scope)
 * and its page stylesheet. A personal-only page does not exist in a service scope. */
export const MEMBER_VIEWS = {
  home: { section: "home", title: "首页", fields: [] },
  catalog: { section: "catalog", title: "接口", fields: ["surface", "q", "show", "op"] },
  timeline: { section: "records", title: "时间线", fields: ["key", "kind", "window", "entry"] },
  requests: { section: "records", title: "我的请求", fields: ["key", "result", "day", "request", "record", "before", "op"], styles: ["requests"] },
  usage: { section: "records", title: "用量与额度", fields: ["range", "q"], styles: ["usage"] },
  keys: { section: "settings", title: "密钥与客户端", fields: ["key", "task", "client", "connection"] },
  credentials: { section: "settings", title: "个人订阅", personalOnly: true, fields: [] },
  integrations: { section: "settings", title: "工具", personalOnly: true, fields: ["installation", "section"] }
} as const satisfies Record<string, { section: MemberSection; title: string; personalOnly?: true; fields: readonly MemberField[]; styles?: readonly ["usage" | "requests"] }>;
export type MemberView = keyof typeof MEMBER_VIEWS;

/** The page title; within a section of several pages it is also the page's tab. A delegated service account's requests are not the reader's own. */
export function memberViewTitle(view: MemberView, service: boolean): string {
  return service && view === "requests" ? "请求记录" : MEMBER_VIEWS[view].title;
}
export function memberViewExists(view: MemberView, service: boolean): boolean {
  return !service || !("personalOnly" in MEMBER_VIEWS[view]);
}
export function isMemberView(value: string): value is MemberView { return Object.hasOwn(MEMBER_VIEWS, value); }
export function memberViewStyles(view: MemberView): readonly ("usage" | "requests")[] {
  const entry = MEMBER_VIEWS[view];
  return "styles" in entry ? entry.styles : [];
}
/** The pages of a section that exist in this scope, in tab order. */
export function memberSectionViews(section: MemberSection, service: boolean): MemberView[] {
  return (Object.keys(MEMBER_VIEWS) as MemberView[]).filter(view => MEMBER_VIEWS[view].section === section && memberViewExists(view, service));
}

/** A delegated service account's own path: its pages add `?view=`, its key commands `/keys`. */
export function servicePath(serviceId: string): string {
  return `/me/service-accounts/${encodeURIComponent(serviceId)}`;
}

/** A personal page as the page grammar (member-location.ts) reads it back: the organization
 * console path with `area=me`, or the delegated service's own path. Absent fields are omitted. */
export function memberLocationHref<V extends MemberView>(view: V, fields: { readonly [F in typeof MEMBER_VIEWS[V]["fields"][number]]?: string | null } = {}, serviceId?: string): string {
  const values: Partial<Record<MemberField, string | null>> = fields;
  const query = MEMBER_FIELDS.flatMap(field => values[field] === null || values[field] === undefined ? [] : [`&${field}=${encodeURIComponent(values[field]!)}`]).join("");
  return serviceId ? `${servicePath(serviceId)}?view=${view}${query}` : `/admin?area=me&view=${view}${query}`;
}

/** Stable personal HTML locations, including for administrators. /me remains JSON. A key is
 * kept only by the pages that accept one. */
export function memberHref(view: MemberView, key?: string, serviceId?: string): string {
  const fields: readonly string[] = MEMBER_VIEWS[view].fields;
  return memberLocationHref(view, (fields.includes("key") ? {key} : {}) as never, serviceId);
}
