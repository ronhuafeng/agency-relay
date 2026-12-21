import { bytesToHex } from "../crypto";
import type { IconName } from "./ui/icon";

/** The public key id also locates the metadata-only result of this one-time issuance. */
export async function memberSubmissionKeyId(actorId: string, submissionId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${actorId}\0${submissionId}`));
  return "key_ui_" + bytesToHex(new Uint8Array(digest));
}

/** The personal navigation: one entry per section, in display order. */
export const MEMBER_SECTIONS = {
  home: { icon: "overview", label: "首页", serviceLabel: "服务概况" },
  usage: { icon: "usage", label: "使用分析", serviceLabel: "使用分析" },
  keys: { icon: "people", label: "设置", serviceLabel: "服务设置" }
} as const satisfies Record<string, { icon: IconName; label: string; serviceLabel: string }>;
export type MemberSection = keyof typeof MEMBER_SECTIONS;

/** Every personal page field, in the order a location is written after `view`. */
export const MEMBER_FIELDS = ["key", "client", "connection", "receipts", "before", "range", "q", "installation", "section", "consent"] as const;
export type MemberField = typeof MEMBER_FIELDS[number];

/** The personal pages, in display order: the section that contains each, its title for
 * the member and for a delegated service, the tab wording where it differs, the fields
 * it accepts besides `view` (and `area` outside a service scope) and its page stylesheet.
 * A personal-only page does not exist in a service scope. */
export const MEMBER_VIEWS = {
  home: { section: "home", title: "首页", serviceTitle: "首页", fields: [] },
  keys: { section: "keys", title: "我的密钥", serviceTitle: "密钥", fields: ["key", "client", "connection", "receipts", "before"] },
  usage: { section: "usage", title: "我的用量", serviceTitle: "用量", fields: ["range", "q"], styles: ["usage"] },
  credits: { section: "usage", title: "我的额度", serviceTitle: "额度", fields: [] },
  setup: { section: "keys", title: "客户端配置", serviceTitle: "客户端配置", fields: ["key", "client"] },
  credentials: { section: "keys", title: "我的订阅", tab: "个人订阅", personalOnly: true, fields: [] },
  integrations: { section: "keys", title: "我的工具", personalOnly: true, fields: ["installation", "section", "consent"] }
} as const satisfies Record<string, { section: MemberSection; title: string; serviceTitle?: string; tab?: string; personalOnly?: true; fields: readonly MemberField[]; styles?: readonly ["usage"] }>;
export type MemberView = keyof typeof MEMBER_VIEWS;

/** The page title within the member's own space or a delegated service. */
export function memberViewTitle(view: MemberView, service: boolean): string {
  const entry: { title: string; serviceTitle?: string } = MEMBER_VIEWS[view];
  return service ? entry.serviceTitle ?? entry.title : entry.title;
}
export function memberViewExists(view: MemberView, service: boolean): boolean {
  return !service || !("personalOnly" in MEMBER_VIEWS[view]);
}
export function isMemberView(value: string): value is MemberView { return Object.hasOwn(MEMBER_VIEWS, value); }
export function memberViewStyles(view: MemberView): readonly "usage"[] {
  const entry = MEMBER_VIEWS[view];
  return "styles" in entry ? entry.styles : [];
}

/** A personal page as the page grammar (member-location.ts) reads it back: the organization
 * console path with `area=me`, or the delegated service's own path. Absent fields are omitted. */
export function memberLocationHref<V extends MemberView>(view: V, fields: { readonly [F in typeof MEMBER_VIEWS[V]["fields"][number]]?: string | null } = {}, serviceId?: string): string {
  const values: Partial<Record<MemberField, string | null>> = fields;
  const query = MEMBER_FIELDS.flatMap(field => values[field] === null || values[field] === undefined ? [] : [`&${field}=${encodeURIComponent(values[field]!)}`]).join("");
  return serviceId ? `/me/service-accounts/${encodeURIComponent(serviceId)}?view=${view}${query}` : `/admin?area=me&view=${view}${query}`;
}

/** Stable personal HTML locations, including for administrators. /me remains JSON. */
export function memberHref(view: MemberView, key?: string, serviceId?: string): string {
  return memberLocationHref(view, {key}, serviceId);
}

export function memberReceiptsHref(keyId: string, serviceId?: string, match = "recent", before?: string): string {
  return memberLocationHref("keys", {key: keyId, receipts: match, before}, serviceId);
}
