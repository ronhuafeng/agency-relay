import { Button } from "./components/button";

/** An address with nothing to show. It does not say whether the object exists for someone else. */
export const PAGE_NOT_FOUND = {errorCode: "not_found", title: "打不开这个页面", message: "地址可能有误，内容可能已移除，或者你没有查看权限。", retryLabel: "返回首页"} as const;
/** A page whose required read failed. The request ID is what an administrator needs to find its log line. */
export const READ_UNAVAILABLE = {errorCode: "read_unavailable", title: "暂时无法读取", message: "本次读取没有完成。请重新读取；如果仍然失败，请把请求 ID 提供给管理员。", retryLabel: "重新读取"} as const;

/** `errorCode` is the stable `data-error-code` hook; title and message are free copy. An
 * organization page keeps its own h1 and shell, so it names the failure in an h2. */
export function ReadError({title, message, retryUrl, retryLabel, requestId, errorCode, heading: Heading = "h1"}: {readonly title: string; readonly message: string; readonly retryUrl: string; readonly retryLabel: string; readonly requestId?: string; readonly errorCode: string; readonly heading?: "h1" | "h2"}) {
  const unavailable = errorCode === READ_UNAVAILABLE.errorCode ? {role: "alert", "data-read-state": "unavailable", "data-dashboard-unavailable": Heading === "h2" ? "" : undefined} : {};
  return <section className="gate" data-error-code={errorCode} {...unavailable}><Heading>{title}</Heading><p className="lede">{message}</p><Button asChild><a href={retryUrl} data-dashboard-link="">{retryLabel}</a></Button>{requestId ? <p className="note">请求 ID：<code>{requestId}</code></p> : null}</section>;
}
