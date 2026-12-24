import type { ReactNode } from "react";
import type { CodexAccountSnapshot, CodexRateLimitWindow } from "../../codex/account";
import { formatNumber, formatRecentInstant } from "../format";
import { DashLink } from "./chrome";
import { Progress } from "./components/progress";
import { StateWord } from "./state-word";
import { duration, limitName, percent, planName, reported, windowName } from "./upstream-limit";

/**
 * What the provider reports about one ChatGPT connection's account. Only reported values are
 * shown: a field the provider leaves out is absent, never listed as unknown.
 */

interface DossierRead { readonly snapshot: CodexAccountSnapshot; readonly retryHref: string; readonly now: Date }

/** The provider sends up to a year of days; the page shows the latest two weeks. */
const TOKEN_DAYS = 14;

function Unread({ what = "", retryHref }: { readonly what?: string; readonly retryHref: string }) {
  return <p role="alert">{what}暂时无法读取。<DashLink className="link" href={retryHref}>重新读取</DashLink></p>;
}

function instantOf(value: string | number | null | undefined): string | null {
  if (value == null) return null;
  const date = new Date(typeof value === "number" ? value * 1000 : value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

/** "1 小时 30 分钟后，07:21 UTC", with only the reported parts. */
function Reset({ after, at, now }: { readonly after: number | null | undefined; readonly at: string | number | null | undefined; readonly now: Date }) {
  const wait = duration(after), instant = instantOf(at);
  return <>{wait ? `${wait}后` : null}{wait && instant ? "，" : null}{instant ? <time dateTime={instant}>{formatRecentInstant(instant, now)}</time> : null}</>;
}

interface LimitRow {
  readonly hook: string;
  readonly name: string;
  readonly source?: string | null;
  /** What is used, in the provider's own unit when it is not a share. */
  readonly amount: string | null;
  readonly used: number | null;
  readonly reached: boolean;
  readonly after: number | null | undefined;
  readonly at: string | number | null | undefined;
}

function limitRows(usage: Extract<CodexAccountSnapshot["usage"], { status: "available" }>["data"]): LimitRow[] {
  const limit = usage.rateLimit;
  const window = (value: CodexRateLimitWindow, name: string, hook: string, reached: boolean): LimitRow =>
    ({ hook, name, amount: null, used: value.usedPercent, reached: reached || (value.usedPercent ?? 0) >= 100, after: value.resetAfterSeconds, at: value.resetsAt });
  const primary = limit?.primaryWindow, secondary = limit?.secondaryWindow;
  // The provider says that the plan's limit is reached, not in which window: the fuller one is it.
  const first = !secondary || (primary?.usedPercent ?? 0) >= (secondary.usedPercent ?? 0);
  const reached = limit?.limitReached === true;
  const individual = usage.spendControl?.individualLimit;
  const amount = !individual ? null : individual.used !== null && individual.limit !== null ? `${individual.used} / ${individual.limit}` : individual.limit ?? individual.used;
  return [
    ...(primary ? [window(primary, windowName(primary.windowSeconds, "主窗口"), "primary", reached && first)] : []),
    ...(secondary ? [window(secondary, windowName(secondary.windowSeconds, "次窗口"), "secondary", reached && !(primary && first))] : []),
    ...usage.additionalRateLimits.map(model => {
      const value = model.rateLimit?.primaryWindow;
      return { hook: "model", name: limitName(model.name), amount: null, used: value?.usedPercent ?? null, reached: model.rateLimit?.limitReached === true, after: value?.resetAfterSeconds, at: value?.resetsAt };
    }),
    ...(individual && (amount !== null || individual.usedPercent !== null) ? [{ hook: "spend", name: "消费限额", source: reported(individual.source, { workspace: "由工作区设置", individual: "为这个账号单独设置" }),
      amount, used: individual.usedPercent, reached: usage.spendControl?.reached === true, after: individual.resetAfterSeconds, at: individual.resetsAt }] : [])
  ];
}

/** Every reported limit, then the plan and its balance. */
function Limits({ snapshot, retryHref, now }: DossierRead) {
  if (snapshot.usage.status === "unavailable") return <section className="sheet" aria-label="上游限额" data-upstream-read="unavailable"><div className="sheet-body"><Unread what="上游限额" retryHref={retryHref} /></div></section>;
  const usage = snapshot.usage.data, credits = usage.credits, plan = planName(usage.planType);
  const rows = limitRows(usage);
  const balance = credits?.unlimited ? "余额不限" : credits?.balance != null ? `余额 ${credits.balance}` : credits?.hasCredits === false ? "没有余额" : null;
  const messages = [credits?.approxLocalMessagesReported === undefined ? "" : `本地消息 ${formatNumber(credits.approxLocalMessagesReported)} 条`,
    credits?.approxCloudMessagesReported === undefined ? "" : `云端消息 ${formatNumber(credits.approxCloudMessagesReported)} 条`].filter(Boolean).join("、");
  const summary = [plan ? `上游计划为${/^[\x20-\x7e]/.test(plan) ? " " : ""}${plan}` : "", balance ?? "", messages ? `约合${messages}` : ""].filter(Boolean).join("，");
  const reason = reported(usage.rateLimitReachedType, { workspace_member_usage_limit_reached: "工作区成员用量达到上限" });
  // The provider also stops allowing use while a limit is reached: that is the limit, not a refusal of its own.
  const reached = reason ?? (usage.rateLimit?.limitReached && !rows.some(row => row.reached) ? "已达限额" : null);
  const refused = usage.rateLimit?.allowed === false && !usage.rateLimit.limitReached;
  return <section className="sheet" aria-label="上游限额" data-upstream-limits="">
    {rows.length ? <table className="ledger upstream-ledger">
      <thead><tr><th scope="col">限额</th><th scope="col">已用</th><th scope="col">重置</th></tr></thead>
      <tbody>{rows.map(row => <tr key={`${row.hook}:${row.name}`} data-upstream-window={row.hook} data-reached={row.reached ? "" : undefined}>
        <th scope="row"><span className="name">{row.name}</span>{row.source ? <p className="sub">{row.source}</p> : null}</th>
        <td data-phone="wide">{row.reached ? <StateWord tone="warn" label={`${row.amount ?? (row.used === null ? "" : percent(row.used))}${row.amount !== null || row.used !== null ? "，" : ""}已达限额`} /> : <p>{row.amount ?? (row.used === null ? "" : percent(row.used))}</p>}
          {row.used === null ? null : <Progress value={Math.min(100, Math.max(0, row.used))} data-level={row.reached ? "warn" : undefined} aria-label={`${row.name}已用 ${percent(row.used)}`} />}</td>
        <td data-phone="wide" data-label={duration(row.after) || instantOf(row.at) ? "重置" : undefined}><Reset after={row.after} at={row.at} now={now} /></td>
      </tr>)}</tbody>
    </table> : <p className="sheet-body">上游没有报告限额。</p>}
    {reached || refused ? <p className="sheet-foot" data-upstream-refused="">{reached ? <StateWord tone="warn" label={reached} /> : <StateWord tone="bad" label="上游现在不允许使用" />}</p> : null}
    {summary ? <p className="sheet-foot" data-upstream-plan="">{summary}。</p> : null}
  </section>;
}

/** Tokens per reported day, newest first, each against the busiest day shown. */
function DailyTokens({ snapshot, retryHref, now }: DossierRead) {
  const sheet = (hooks: Readonly<Record<string, string>>, children: ReactNode) => <section className="sheet" aria-labelledby="upstream-tokens-title" {...hooks}><div className="sheet-head"><h2 id="upstream-tokens-title">每日令牌</h2></div>{children}</section>;
  if (snapshot.profile.status === "unavailable") return sheet({ "data-upstream-read": "unavailable" }, <div className="sheet-body"><Unread retryHref={retryHref} /></div>);
  const profile = snapshot.profile.data;
  const reportedDays = [...profile.dailyUsage].sort((a, b) => b.date.localeCompare(a.date)), days = reportedDays.slice(0, TOKEN_DAYS);
  const busiest = Math.max(1, ...days.map(day => day.tokens));
  const year = now.toISOString().slice(0, 5);
  const sentence = (clauses: ReadonlyArray<string | null>) => { const said = clauses.filter(Boolean).join("，"); return said ? `${said}。` : ""; };
  const longest = duration(profile.longestRunningTurnSeconds);
  const totals = (reportedDays.length > days.length ? `只列出最近 ${TOKEN_DAYS} 天。` : "") + sentence([
    profile.lifetimeTokens === null ? null : `累计 ${formatNumber(profile.lifetimeTokens)} 令牌`, profile.peakDailyTokens === null ? null : `单日最多 ${formatNumber(profile.peakDailyTokens)}`
  ]) + sentence([
    profile.currentStreakDays === null ? null : `已连续使用 ${formatNumber(profile.currentStreakDays)} 天`, profile.longestStreakDays === null ? null : `最长连续 ${formatNumber(profile.longestStreakDays)} 天`, longest ? `最长的一轮用了 ${longest}` : null
  ]);
  return sheet({ "data-upstream-tokens": "" }, <>
    {days.length === 0 ? <p className="sheet-body quiet">上游没有按日报告令牌用量。</p>
      : <ol className="sheet-body upstream-days" aria-label="每日令牌用量">{days.map(day => <li key={day.date}>
        <time dateTime={day.date}>{day.date.startsWith(year) ? day.date.slice(5) : day.date}</time><span>{formatNumber(day.tokens)}</span>
        <span className="upstream-day" aria-hidden="true"><span style={{ width: `${Math.max(1, Math.round(day.tokens / busiest * 100))}%` }} /></span>
      </li>)}</ol>}
    {totals ? <p className="sheet-foot">{totals}</p> : null}
  </>);
}

/** The credits that reset a used-up limit: usable ones first, each with its deadline. */
function ResetCredits({ snapshot, retryHref, now }: DossierRead) {
  const sheet = (available: number | null, hooks: Readonly<Record<string, string>>, children: ReactNode) => <section className="sheet" aria-labelledby="reset-credits-title" {...hooks}>
    <div className="sheet-head"><h2 id="reset-credits-title">{available === null ? "重置额度" : available ? `${formatNumber(available)} 个重置额度可用` : "没有可用的重置额度"}</h2></div>{children}</section>;
  if (snapshot.resetCredits.status === "unavailable") {
    const count = snapshot.usage.status === "available" ? snapshot.usage.data.resetCreditAvailableCount : null;
    return sheet(count, { "data-upstream-read": "unavailable" }, <div className="sheet-body"><Unread what={count === null ? undefined : "明细"} retryHref={retryHref} /></div>);
  }
  const { availableCount, credits } = snapshot.resetCredits.data;
  const usable = (status: string) => status === "available";
  const day = (value: string) => value.slice(0, 10);
  return sheet(availableCount, { "data-upstream-resets": "" }, credits.length === 0 ? null : <ul className="rows">
    {[...credits].sort((a, b) => Number(usable(b.status)) - Number(usable(a.status))).map(credit => {
      const effect = reported(credit.description, { "Weekly + 5 hr": "重置每周和 5 小时限额" });
      const expiry = instantOf(credit.expiresAt);
      const kind = credit.resetType === "codexRateLimits" ? null : credit.resetType;
      const granted = `${day(credit.grantedAt)} 授予`;
      return <li key={credit.id} data-reset-status={credit.status}><div className="grow">
        <p className={usable(credit.status) ? "name" : "name quiet"}>{reported(credit.title, { "Full reset": "完全重置" }) ?? "重置额度"}</p>
        {usable(credit.status) ? <><p>{expiry ? <><time dateTime={expiry}>{formatRecentInstant(expiry, now)}</time> 到期</> : "不过期"}</p><p className="sub">{[effect, kind, granted].filter(Boolean).join("，")}</p></>
          : <p className="sub">{[reported(credit.status, { expired: "已过期", redeemed: "已使用" }), kind, granted].filter(Boolean).join("，")}</p>}
      </div></li>;
    })}
  </ul>);
}

/** The connection's 上游用量 tab: the limits beside the credits that reset them, then daily tokens. */
export function AccountDossier({ credentialId, ...read }: DossierRead & { readonly credentialId: string }) {
  const { snapshot, retryHref } = read;
  if ([snapshot.usage, snapshot.profile, snapshot.resetCredits].every(part => part.status === "unavailable")) return <section className="sheet" aria-label="上游用量" data-chatgpt-upstream="true" data-chatgpt-dossier="true" data-upstream-read="unavailable" data-credential-id={credentialId}>
    <p className="sheet-body" role="alert"><span>上游用量与限制暂时无法读取，不代表连接已断开或额度为零。<DashLink className="link" href={retryHref}>重新读取</DashLink></span></p>
  </section>;
  return <div className="connections" role="group" aria-label="上游用量" data-chatgpt-upstream="true" data-chatgpt-dossier="true" data-credential-id={credentialId}>
    <div className="pair" data-lead=""><Limits {...read} /><ResetCredits {...read} /></div>
    <DailyTokens {...read} />
  </div>;
}
