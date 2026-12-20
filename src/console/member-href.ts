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

/** The personal pages, in display order: the section that contains each, its title for
 * the member and for a delegated service, and the tab wording where it differs. A
 * personal-only page does not exist in a service scope. */
export const MEMBER_VIEWS = {
  home: { section: "home", title: "首页", serviceTitle: "首页" },
  keys: { section: "keys", title: "我的密钥", serviceTitle: "密钥" },
  usage: { section: "usage", title: "我的用量", serviceTitle: "用量" },
  credits: { section: "usage", title: "我的额度", serviceTitle: "额度" },
  setup: { section: "keys", title: "客户端配置", serviceTitle: "客户端配置" },
  credentials: { section: "keys", title: "我的订阅", tab: "个人订阅", personalOnly: true },
  integrations: { section: "keys", title: "我的工具", personalOnly: true }
} as const satisfies Record<string, { section: MemberSection; title: string; serviceTitle?: string; tab?: string; personalOnly?: true }>;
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

/** Stable personal HTML locations, including for administrators. /me remains JSON. */
export function memberHref(view: MemberView, key?: string, serviceId?: string): string {
  const query = new URLSearchParams({ area: "me", view });
  if (key !== undefined) query.set("key", key);
  if (serviceId) { query.delete("area"); return `/me/service-accounts/${encodeURIComponent(serviceId)}?${query}`; }
  return `/admin?${query}`;
}

export function memberReceiptsHref(keyId: string, serviceId?: string, match = "recent", before?: string): string {
  const query = new URLSearchParams({ receipts: match });
  if (before) query.set("before", before);
  return memberHref("keys", keyId, serviceId) + "&" + query;
}
