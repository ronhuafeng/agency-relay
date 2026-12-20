import { bytesToHex } from "../crypto";
import type { IconName } from "./ui/icon";

/** The public key id also locates the metadata-only result of this one-time issuance. */
export async function memberSubmissionKeyId(actorId: string, submissionId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${actorId}\0${submissionId}`));
  return "key_ui_" + bytesToHex(new Uint8Array(digest));
}

/** The personal pages: navigation icon, title, and the tab wording where it differs from the title. */
export const MEMBER_VIEWS = {
  home: { icon: "overview", label: "首页" },
  keys: { icon: "keys", label: "我的密钥" },
  usage: { icon: "usage", label: "我的用量" },
  quota: { icon: "quotas", label: "我的额度" },
  setup: { icon: "setup", label: "客户端配置" },
  integrations: { icon: "surfaces", label: "我的工具" },
  subscriptions: { icon: "credentials", label: "我的订阅", tab: "个人订阅" }
} as const satisfies Record<string, { icon: IconName; label: string; tab?: string }>;
export type MemberView = keyof typeof MEMBER_VIEWS;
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
