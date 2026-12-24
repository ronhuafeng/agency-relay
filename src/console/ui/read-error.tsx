import type { ReactNode } from "react";
import { Button } from "./components/button";
import { Gate } from "./gate";
import { PageHead } from "./page-parts";

/** An address with nothing to show. It does not say whether the object exists for someone else. */
export const PAGE_NOT_FOUND = {errorCode: "not_found", title: "打不开这个页面", message: "地址可能有误，内容可能已移除，或者你没有查看权限。", retryLabel: "返回首页"} as const;
/** A page whose required read failed. The request ID is what an administrator needs to find its log line. */
export const READ_UNAVAILABLE = {errorCode: "read_unavailable", title: "暂时无法读取", message: "本次读取没有完成。请重新读取；如果仍然失败，请把请求 ID 提供给管理员。", retryLabel: "重新读取"} as const;

interface ReadErrorProps { readonly title: string; readonly message: string; readonly retryUrl: string; readonly retryLabel: string; readonly requestId?: string; readonly errorCode: string }

/** `errorCode` is the stable `data-error-code` hook; title and message are free copy. */
function parts({message, retryUrl, retryLabel, requestId, errorCode}: ReadErrorProps) {
  return {
    hooks: {"data-error-code": errorCode, ...(errorCode === READ_UNAVAILABLE.errorCode ? {role: "alert", "data-read-state": "unavailable"} : {})},
    message: <p>{message}</p>,
    action: <Button asChild><a href={retryUrl} data-dashboard-link="">{retryLabel}</a></Button>,
    reference: requestId ? <p className="sub">请求 ID <span className="mono">{requestId}</span></p> : null
  };
}

/** Under the navigation. An organization page keeps its own h1, so it names the failure in an h2. */
export function ReadError({heading = "h1", ...error}: ReadErrorProps & {readonly heading?: "h1" | "h2"}) {
  const {hooks, message, action, reference} = parts(error);
  const head: ReactNode = heading === "h1" ? <PageHead title={error.title} /> : <h2>{error.title}</h2>;
  return <section className="read-error" {...hooks} data-dashboard-unavailable={heading === "h2" && "role" in hooks ? "" : undefined}>{head}{message}{action}{reference}</section>;
}

/** Without a workspace around it: the reader is unknown or their navigation could not be read. */
export function ReadErrorGate(error: ReadErrorProps) {
  const {hooks, message, action, reference} = parts(error);
  return <Gate title={error.title} lead={message} {...hooks}><div className="gate-actions">{action}</div>{reference}</Gate>;
}
