import { Button } from "./components/button";
/** `errorCode` is the stable `data-error-code` hook; title and message are free copy. */
export function ReadError({title, message, retryUrl, retryLabel, requestId, errorCode}: {readonly title: string; readonly message: string; readonly retryUrl: string; readonly retryLabel: string; readonly requestId?: string; readonly errorCode: string}) {
  return <section className="gate" data-error-code={errorCode}><h1>{title}</h1><p className="lede">{message}</p><Button asChild><a href={retryUrl}>{retryLabel}</a></Button>{requestId ? <p className="note">请求 ID：<code>{requestId}</code></p> : null}</section>;
}
