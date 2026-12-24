import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { PersonalAllowance } from "../../codex/personal-allowance";
import { formatOperatorInstant } from "../format";
import { Button } from "./components/button";
import { Progress } from "./components/progress";
import { StateWord } from "./state-word";
import { duration, limitName, percent, planName, windowLength } from "./upstream-limit";

/** `generation` tells one authorization of the connection from the next. */
export interface SubscriptionAllowanceControl { readonly id: string; readonly generation: number }
/** The place in the connection's heading that the plan joins once it is read. */
export const subscriptionPlanId = (id: string): string => `${id}-plan`;
interface Read { readonly allowance: PersonalAllowance | null; readonly at: number }

/** Reads of this document, by authorization. A background refresh that replaces the page shows the same read again:
 * only opening the page or 重新读取 asks ChatGPT. */
const reads = new Map<string, { readonly answer: Promise<Read>; settled?: Read }>();

function startRead(id: string, key: string): Promise<Read> {
  const entry: { answer: Promise<Read>; settled?: Read } = { answer: readAllowance(id).then(allowance => entry.settled = { allowance, at: Date.now() }) };
  reads.set(key, entry);
  return entry.answer;
}

async function readAllowance(id: string): Promise<PersonalAllowance | null> {
  try {
    const response = await fetch(`/me/credentials/${encodeURIComponent(id)}/allowance`,
      { headers: { Accept: "application/json" }, credentials: "same-origin", cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20_000) });
    if (!response.ok) return null;
    const { allowance } = await response.json() as { allowance: PersonalAllowance | null };
    return allowance && Array.isArray(allowance.windows) ? allowance : null;
  } catch { return null; }
}

/** What ChatGPT reports is left of one connected plan, read after the page is shown. */
export function SubscriptionAllowanceView({ control: { id, generation } }: { readonly control: SubscriptionAllowanceControl }) {
  const key = `${id}:${generation}`;
  const [read, setRead] = useState<Read | null>(null);
  const [reused, setReused] = useState(false);
  const [retries, setRetries] = useState(0);
  const [now, setNow] = useState(Date.now);
  const [heading, setHeading] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setHeading(document.getElementById(subscriptionPlanId(id))); }, [id]);
  const region = useRef<HTMLDivElement>(null); const retry = useRef<HTMLButtonElement>(null); const refocus = useRef(false);
  useLayoutEffect(() => {
    const known = reads.get(key);
    // Shown before the replaced page is painted, and not announced as a new read.
    if (known?.settled) { setNow(Date.now()); setReused(true); setRead(known.settled); return; }
    let shown = true;
    setReused(false);
    void (known?.answer ?? startRead(id, key)).then(result => {
      if (!shown) return;
      refocus.current = retry.current !== null && retry.current === document.activeElement;
      setNow(Date.now()); setRead(result);
    });
    return () => { shown = false; };
  }, [id, key, retries]);
  // The figures replace the button that asked for them; what holds both keeps the focus, also across a page refresh.
  useLayoutEffect(() => { if (refocus.current) { refocus.current = false; region.current?.focus(); } }, [read]);
  useEffect(() => {
    if (!read?.allowance) return;
    const clock = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(clock);
  }, [read]);

  // Counted from the read on this clock, so a device whose clock is wrong still waits the right time.
  const elapsed = read ? Math.max(0, Math.floor((now - read.at) / 1000)) : 0;
  const allowance = read?.allowance ?? null;
  const passed = allowance?.windows.some(({ resetsInSeconds: wait }) => wait !== null && wait > 0 && elapsed >= wait) ?? false;
  const state = !read ? "pending" : !allowance ? "unread" : passed ? "passed" : "read";
  const again = () => { if (!read) return; reads.delete(key); setRead(null); setRetries(retries + 1); };
  return <div ref={region} id={`${id}-allowance`} tabIndex={-1} role="group" aria-label="剩余额度" className="sheet-body plan-allowance" data-allowance={state}>
    <p className={state === "read" ? "sr-only" : "quiet"} role="status">{state === "read" ? reused ? null : "已读取剩余额度。" : state === "unread" ? "剩余额度暂时无法读取。"
      : state === "passed" ? "已到重置时间，之前读取的剩余额度不再准确。"
      : <><span className="scripted-only">正在读取剩余额度…</span><span className="unscripted-only">剩余额度暂时无法读取。</span><noscript>启用 JavaScript 后可读取剩余额度。</noscript></>}</p>
    {state === "unread" || state === "passed" || (state === "pending" && retries > 0)
      ? <div><Button ref={retry} type="button" variant="outline" aria-disabled={state === "pending"} onClick={again}>重新读取</Button></div> : null}
    {state === "read" && allowance ? <>
      {allowance.state ? <p><StateWord tone="bad" label={allowance.state === "limit_reached" ? "已达限额" : "ChatGPT 不允许此账号使用 Codex"} /></p> : null}
      {allowance.windows.length ? <ul className="plan-windows">{allowance.windows.map((window, index) => {
        const length = windowLength(window.seconds);
        const label = `${[window.name === null ? null : limitName(window.name), length].filter(Boolean).join(" · ")}额度剩余`;
        const wait = window.resetsInSeconds === null ? null : duration(Math.max(0, window.resetsInSeconds - elapsed));
        const reset = new Date((window.resetsAt ?? NaN) * 1000);
        const at = Number.isFinite(reset.getTime()) ? reset.toISOString() : null;
        return <li key={`${index}-${label}`}>
          <p><span className="figure"><strong>{percent(window.remainingPercent)}</strong></span> <span>{label}</span>
            {at ? <time className="quiet" dateTime={at} title={formatOperatorInstant(at)}>{wait ? `${wait}后重置` : `${formatOperatorInstant(at)} 重置`}</time> : wait ? <span className="quiet">{wait}后重置</span> : null}</p>
          <Progress value={window.remainingPercent} aria-label={label} />
        </li>;
      })}</ul> : <p className="quiet">ChatGPT 没有报告剩余额度。</p>}
    </> : null}
    {heading && allowance?.plan ? createPortal(` ${planName(allowance.plan)}`, heading) : null}
  </div>;
}
