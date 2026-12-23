import { Table, TableHeader, TableBody, TableRow, TableHead, TableCell } from "./components/table";
import type { ReactNode } from "react";
import type { CodexAccountSnapshot, CodexRateLimitWindow } from "../../codex/account";
import { formatNumber, formatOperatorInstant } from "../format";
import { Progress } from "./components/progress";
import { StateWord } from "./state-word";

/**
 * What the provider reports about one ChatGPT connection's account. Only reported values are
 * shown: a field the provider leaves out is absent, never listed as unknown.
 */

function reported(value: string | null | undefined, labels: Readonly<Record<string, string>>): string | null {
  if (value == null) return null;
  return Object.hasOwn(labels, value) ? labels[value] ?? value : value;
}
function percent(value: number): string { return `${Math.round(value * 10) / 10}%`; }
function duration(value: number | null | undefined): string | null {
  if (value == null || !Number.isFinite(value)) return null;
  const minutes = Math.max(0, Math.floor(value / 60));
  if (minutes < 1) return `${Math.max(0, Math.floor(value))} 秒`;
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60); const days = Math.floor(hours / 24);
  return days > 0 ? `${days} 天 ${hours % 24} 小时` : `${hours} 小时 ${minutes % 60} 分钟`;
}
function instant(value: string | number | null | undefined): ReactNode {
  if (value == null) return null;
  const date = typeof value === "number" ? new Date(value * 1000) : new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return <time dateTime={date.toISOString()}>{formatOperatorInstant(date.toISOString())}</time>;
}
/** A window named by its length: "5 小时", "7 天"; otherwise by its place. */
function windowName(window: CodexRateLimitWindow, fallback: string): string {
  const seconds = window.windowSeconds;
  if (seconds && seconds % 86_400 === 0) return `${seconds / 86_400} 天窗口`;
  if (seconds && seconds % 3_600 === 0) return `${seconds / 3_600} 小时窗口`;
  return fallback;
}
/** Only the reported parts of a reset: how long until it, and when. */
function Reset({ after, at }: { readonly after: number | null | undefined; readonly at: string | number | null | undefined }) {
  const wait = duration(after); const when = instant(at);
  if (!wait && !when) return null;
  return <span className="caption">{wait ? `${wait}后重置` : "重置"}{when ? <> · {when}</> : null}</span>;
}

function Stat({ label, children, ...attributes }: { readonly label: ReactNode; readonly children: ReactNode; readonly [hook: `data-${string}`]: string }) {
  return <div className="upstream-stat" {...attributes}><span className="caption">{label}</span>{children}</div>;
}
function UsedStat({ label, used, after, at, reached, hook }: { readonly label: string; readonly used: number | null; readonly after: number | null | undefined; readonly at: string | number | null | undefined; readonly reached?: boolean | null; readonly hook: string }) {
  return <Stat label={label} data-upstream-window={hook}>
    {used === null ? null : <><span className="upstream-figure"><strong>{percent(used)}</strong><span className="caption">已用</span></span>
      <Progress value={Math.min(100, Math.max(0, used))} aria-label={`${label}已用 ${percent(used)}`} /></>}
    {reached ? <StateWord tone="bad" label="已达限额" /> : null}
    <Reset after={after} at={at} />
  </Stat>;
}

interface DossierRead { readonly snapshot: CodexAccountSnapshot; readonly retryHref: string }

function Unread({ what = "", retryHref }: { readonly what?: string; readonly retryHref: string }) {
  return <p className="caption" role="alert">{what}暂时无法读取。<a href={retryHref}>重新读取</a></p>;
}

/** The plan, its windows, credits and spend limit in one strip. */
function Limits({ snapshot, retryHref }: DossierRead) {
  if (snapshot.usage.status === "unavailable") return <section className="sheet" aria-labelledby="upstream-limits-title" data-upstream-read="unavailable"><div className="sheet-head"><h2 id="upstream-limits-title">限额与额度</h2><Unread retryHref={retryHref} /></div></section>;
  const usage = snapshot.usage.data; const limit = usage.rateLimit;
  const plan = reported(usage.planType, { business: "商业版", free: "免费版", team: "团队版" });
  const reason = reported(usage.rateLimitReachedType, { workspace_member_usage_limit_reached: "工作区成员用量达到上限" });
  const state = limit?.limitReached ? <StateWord tone="bad" label={reason ? `已达限额 · ${reason}` : "已达限额"} />
    : limit?.allowed === false ? <StateWord tone="bad" label="不允许使用" />
    : limit?.limitReached === false ? <StateWord tone="ok" label="未达限额" /> : null;
  const credits = usage.credits;
  const balance = credits?.unlimited ? "不限" : credits?.balance ?? (credits?.hasCredits === false ? "无额度" : null);
  const messages = [credits?.approxLocalMessagesReported === undefined ? null : `本地 ${formatNumber(credits.approxLocalMessagesReported)}`,
    credits?.approxCloudMessagesReported === undefined ? null : `云端 ${formatNumber(credits.approxCloudMessagesReported)}`].filter(Boolean);
  const spend = usage.spendControl; const individual = spend?.individualLimit;
  const spent = individual ? [individual.used, individual.limit].every(value => value !== null) ? `${individual.used} / ${individual.limit}` : individual.limit ?? individual.used : null;
  const source = reported(individual?.source, { workspace: "工作区", individual: "个人" });
  return <section className="sheet upstream-stats" aria-label="限额与额度" data-upstream-limits="">
    <Stat label="计划" data-upstream-plan=""><strong className="upstream-value">{plan ?? "—"}</strong>{state}</Stat>
    {limit?.primaryWindow ? <UsedStat label={windowName(limit.primaryWindow, "主窗口")} used={limit.primaryWindow.usedPercent} after={limit.primaryWindow.resetAfterSeconds} at={limit.primaryWindow.resetsAt} hook="primary" /> : null}
    {limit?.secondaryWindow ? <UsedStat label={windowName(limit.secondaryWindow, "次窗口")} used={limit.secondaryWindow.usedPercent} after={limit.secondaryWindow.resetAfterSeconds} at={limit.secondaryWindow.resetsAt} hook="secondary" /> : null}
    {balance !== null || messages.length ? <Stat label="余额" data-upstream-credits="">{balance !== null ? <strong className="upstream-value">{balance}</strong> : null}{messages.length ? <span className="caption">消息 {messages.join(" · ")}</span> : null}</Stat> : null}
    {individual && (spent !== null || individual.usedPercent !== null) ? <Stat label={source ? `消费限额 · ${source}` : "消费限额"} data-upstream-spend="">
      {spent !== null ? <strong className="upstream-value">{spent}</strong> : null}
      {individual.usedPercent !== null ? <Progress value={Math.min(100, Math.max(0, individual.usedPercent))} aria-label={`消费限额已用 ${percent(individual.usedPercent)}`} /> : null}
      {spend?.reached ? <StateWord tone="bad" label="已达消费限额" /> : null}
      <Reset after={individual.resetAfterSeconds} at={individual.resetsAt} />
    </Stat> : null}
    {usage.additionalRateLimits.map(model => {
      const window = model.rateLimit?.primaryWindow;
      return <UsedStat key={model.name} label={reported(model.name, { "Code review": "代码审查" }) ?? model.name} used={window?.usedPercent ?? null} after={window?.resetAfterSeconds} at={window?.resetsAt} reached={model.rateLimit?.limitReached} hook="model" />;
    })}
  </section>;
}

/** Tokens per reported day, newest first, each against the busiest day. */
function DailyTokens({ snapshot, retryHref }: DossierRead) {
  const head = <div className="sheet-head"><h2 id="upstream-tokens-title">每日令牌</h2>{snapshot.profile.status === "unavailable" ? <Unread retryHref={retryHref} /> : null}</div>;
  if (snapshot.profile.status === "unavailable") return <section className="sheet" aria-labelledby="upstream-tokens-title" data-upstream-read="unavailable">{head}</section>;
  const profile = snapshot.profile.data;
  const candidates: ReadonlyArray<readonly [string, string | null]> = [
    ["累计", profile.lifetimeTokens === null ? null : formatNumber(profile.lifetimeTokens)],
    ["单日峰值", profile.peakDailyTokens === null ? null : formatNumber(profile.peakDailyTokens)],
    ["最长单轮", duration(profile.longestRunningTurnSeconds)],
    ["连续", profile.currentStreakDays === null ? null : `${formatNumber(profile.currentStreakDays)} 天${profile.longestStreakDays === null ? "" : `（最长 ${formatNumber(profile.longestStreakDays)} 天）`}`]
  ];
  const totals = candidates.filter((entry): entry is readonly [string, string] => entry[1] !== null);
  const days = [...profile.dailyUsage].sort((a, b) => b.date.localeCompare(a.date));
  const busiest = Math.max(1, ...days.map(day => day.tokens));
  return <section className="sheet" aria-labelledby="upstream-tokens-title" data-upstream-tokens="">
    {head}
    {totals.length ? <dl className="upstream-totals">{totals.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : null}
    {days.length === 0 ? <p className="sheet-pad caption">没有按日报告的令牌用量。</p>
      : <ol className="upstream-days" aria-label="每日令牌用量">{days.map(day => <li key={day.date}>
        <span className="upstream-day">{day.date}</span>
        <span className="connection-record-bar" aria-hidden="true"><span style={{ width: `${Math.max(1, Math.round(day.tokens / busiest * 100))}%` }} /></span>
        <span className="upstream-day-tokens">{formatNumber(day.tokens)}</span>
      </li>)}</ol>}
  </section>;
}

function ResetCredits({ snapshot, retryHref }: DossierRead) {
  if (snapshot.resetCredits.status === "unavailable") {
    const count = snapshot.usage.status === "available" ? snapshot.usage.data.resetCreditAvailableCount : null;
    return <section className="sheet" aria-labelledby="reset-credits-title" data-upstream-read="unavailable"><div className="sheet-head"><h2 id="reset-credits-title">重置额度</h2><Unread what={count == null ? undefined : "明细"} retryHref={retryHref} /></div>{count == null ? null : <p className="sheet-pad"><strong>{formatNumber(count)} 个可用</strong></p>}</section>;
  }
  const details = snapshot.resetCredits.data;
  return <section className="sheet" aria-labelledby="reset-credits-title" data-upstream-resets="">
    <div className="sheet-head"><h2 id="reset-credits-title">重置额度</h2><span className="caption">{formatNumber(details.availableCount)} 个可用</span></div>
    {details.credits.length === 0 ? <p className="sheet-pad caption">没有重置额度的明细。</p>
      : <Table className="upstream-reset-table" aria-label="重置额度明细" scrollLabel="重置额度明细，可横向滚动"><TableHeader><TableRow>{["额度", "类型", "状态", "授予", "到期"].map(label => <TableHead key={label} scope="col">{label}</TableHead>)}</TableRow></TableHeader><TableBody>
        {details.credits.map(credit => {
          const description = reported(credit.description, { "Weekly + 5 hr": "每周加 5 小时" });
          return <TableRow key={credit.id}>
            <TableCell><span className="two-line"><strong>{reported(credit.title, { "Full reset": "完全重置" }) ?? "重置额度"}</strong>{description ? <span className="caption">{description}</span> : null}</span></TableCell>
            <TableCell>{reported(credit.resetType, { codexRateLimits: "Codex 限额" })}</TableCell>
            <TableCell>{reported(credit.status, { available: "可用", expired: "已过期", redeemed: "已使用" })}</TableCell>
            <TableCell>{instant(credit.grantedAt)}</TableCell>
            <TableCell>{credit.expiresAt ? instant(credit.expiresAt) : <span className="caption">不过期</span>}</TableCell>
          </TableRow>;
        })}
      </TableBody></Table>}
  </section>;
}

/** The connection's 上游用量 tab: the limit strip, then daily tokens beside the reset credits. */
export function AccountDossier({ credentialId, snapshot, retryHref }: DossierRead & { readonly credentialId: string }) {
  const unavailable = [snapshot.usage, snapshot.profile, snapshot.resetCredits].every(read => read.status === "unavailable");
  if (unavailable) return <section className="sheet" aria-label="上游用量" data-chatgpt-upstream="true" data-credential-id={credentialId}>
    <div className="sheet-pad" data-chatgpt-dossier="true" data-upstream-read="unavailable"><p role="alert">上游用量与限制暂时无法读取，不代表连接已断开或额度为零。<a href={retryHref}>重新读取</a></p></div>
  </section>;
  return <section className="page-stack" aria-label="上游用量" data-chatgpt-upstream="true" data-chatgpt-dossier="true" data-credential-id={credentialId}>
    <Limits snapshot={snapshot} retryHref={retryHref} />
    <div className="upstream-pair"><DailyTokens snapshot={snapshot} retryHref={retryHref} /><ResetCredits snapshot={snapshot} retryHref={retryHref} /></div>
  </section>;
}
