import { Button } from "./components/button";
import { Gate } from "./gate";
import { Icon } from "./icon";

export type RecoveryState = "login" | "authority" | "unavailable" | "reopen";
interface RecoveryPageProps {
  readonly state: RecoveryState;
  readonly description: string;
  readonly href: string;
  readonly actionLabel?: string;
  readonly outcome?: "confirmed" | "rejected" | "unknown";
  /** This is the server's answer to a write, which the console's client also reads. */
  readonly terminal?: boolean;
}
const states = {
  login: {title: "请重新登录", action: "重新登录"},
  authority: {title: "页面访问条件已改变", action: "查看当前页面"},
  unavailable: {title: "暂时无法确认当前账号", action: "查看当前页面"},
  reopen: {title: "请重新打开页面", action: "查看当前页面"}
} as const;
const outcomes = {
  confirmed: "刚才的操作已完成。请查看当前状态，不要重复提交。",
  rejected: "刚才的操作未执行。",
  unknown: "刚才的操作结果尚未确认，可能已经执行。请先查看当前状态，不要重复提交；离开页面不会撤销这次操作。"
} as const;

/** Public recovery presentation only. Its owner must establish the reason,
 * remove private state and validate the GET destination before rendering. */
export function RecoveryPage({state, description, href, actionLabel, outcome, terminal}: RecoveryPageProps) {
  const unknown = outcome === "unknown";
  return <Gate title={states[state].title} lead={<p>{description}</p>} data-console-recovery="" data-recovery-state={state}
    data-console-terminal-result={terminal ? outcome : undefined} data-console-next={terminal ? href : undefined}>
    {outcome ? <p className={unknown ? "note warn" : "note"} data-console-outcome={outcome} role="status">{unknown ? <Icon name="attention" /> : null}<span>{outcomes[outcome]}</span></p> : null}
    <div className="gate-actions"><Button asChild><a href={href}>{actionLabel ?? states[state].action}</a></Button></div>
  </Gate>;
}

/** The answer to a finished or refused command whose own page cannot show it: its result and the one way on. */
export function CommandOutcome({title, message, href, label, rejected}: {
  readonly title: string; readonly message: string; readonly href: string; readonly label: string;
  readonly rejected?: { readonly code?: string };
}) {
  return <Gate title={title} lead={<p data-error-code={rejected?.code}>{message}</p>} role="status"
    data-console-terminal-result={rejected ? "rejected" : "confirmed"} data-console-next={href}>
    <div className="gate-actions"><Button asChild><a href={href}>{label}</a></Button></div>
  </Gate>;
}
