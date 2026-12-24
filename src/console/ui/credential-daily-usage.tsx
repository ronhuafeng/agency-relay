import type { CodexLongAllowance } from "../../codex/account";
import { DAILY_USAGE_WEEKDAYS, type DailyUsageSettings } from "../../codex/daily-usage";
import { formatRecentInstant } from "../format";
import { DashLink } from "./chrome";
import { Button } from "./components/button";
import { Input } from "./components/input";
import { Progress } from "./components/progress";
import { ReturnField } from "./fields";

const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
export const UPSTREAM_USAGE_PAUSED = "暂停期间不读取上游用量。";

function PercentInput({ id, name, value, required, placeholder }: { readonly id: string; readonly name: string; readonly value?: number | null; readonly required?: boolean; readonly placeholder?: string }) {
  return <Input id={id} name={name} type="number" min="0" max="100" step="1" defaultValue={value ?? undefined} required={required} placeholder={placeholder} />;
}

const periodName = (days: number | null) => days === null ? "订阅周期" : days === 7 ? "周额度" : Number.isInteger(days) ? `${days} 天额度` : "长周期额度";

/** What is left upstream until the period resets, or why that is not known. */
function Remaining({ allowance, percent, paused, now }: { readonly allowance: CodexLongAllowance | null; /** Given after the plan, which already names the period. */ readonly percent?: number; readonly paused: boolean; readonly now: Date }) {
  if (!allowance) return <span className="quiet" data-subscription-remaining={paused ? "paused" : "unavailable"}>{paused ? UPSTREAM_USAGE_PAUSED : "上游剩余的额度暂时无法读取。"}</span>;
  const reset = new Date(allowance.resetsAt * 1000).toISOString();
  const left = percent ?? (10_000 - allowance.usedBps) / 100;
  return <span data-subscription-remaining="available" data-remaining-percent={left}>上游{percent === undefined ? periodName(allowance.seconds / 86_400) : ""}还剩 {left}%，<time dateTime={reset}>{formatRecentInstant(reset, now)}</time> 重置。</span>;
}

/** Today against its limit, and whether the rules below fit what is left upstream. */
function Today({ settings, allowance, paused, now }: { readonly settings: DailyUsageSettings; readonly allowance: CodexLongAllowance | null; readonly paused: boolean; readonly now: Date }) {
  const { limit, usedPercent: used, plan, reached } = settings;
  const period = periodName(allowance ? allowance.seconds / 86_400 : settings.periodDays);
  const title = limit === null ? "没有启用每日上限"
    : used === null ? `今天的上限是 ${limit.percent}%，${reached ? "不允许消耗额度" : "还没有读取到用量"}`
    : reached ? `今天已用 ${used}%，达到上限 ${limit.percent}%` : `今天已用 ${used}%，上限 ${limit.percent}%`;
  const share = reached ? 100 : limit && used !== null ? Math.min(100, Math.round(used / limit.percent * 100)) : null;
  return <section className="sheet" aria-labelledby="daily-usage-title" data-daily-usage-state={limit === null ? "off" : reached ? "reached" : "enabled"}>
    <div className="sheet-head"><h2 id="daily-usage-title">{title}</h2></div>
    <div className="sheet-body">
      {share === null ? null : <Progress value={share} data-level={reached ? "warn" : undefined} aria-label={`今天的上限已用 ${share}%`} />}
      {plan?.exceedsAllowance ? <p className="note warn" data-daily-usage-plan="exceeds">按下面的规则，{period}重置前计划使用 {plan.plannedPercent}%，超过上游剩余的额度。</p> : null}
      <p>{plan && !plan.exceedsAllowance ? <span data-daily-usage-plan="fits">按下面的规则，{period}重置前最多再用 {plan.plannedPercent}%。</span> : null}<Remaining allowance={allowance} percent={plan?.remainingPercent} paused={paused} now={now} /></p>
    </div>
    <p className="sheet-foot"><span>{limit === null ? "启用后，达到当天上限就拒绝消耗额度的请求，次日 00:00 UTC 重新计算。"
      : <>达到上限后，消耗额度的请求会被拒，次日 00:00 UTC 重新计算。百分比按{period}计算{settings.observedAt ? `，读取于 ${formatRecentInstant(settings.observedAt, now)}` : ""}。</>}</span></p>
  </section>;
}

/**
 * The daily usage plan of one ChatGPT connection, as its 每日用量 tab: today's state and what
 * remains upstream, then the weekly rules beside the dates that replace them.
 */
export function CredentialDailyUsage({ credentialId, settings, allowance, paused, returnHref, now }: {
  readonly credentialId: string;
  readonly settings: DailyUsageSettings | null;
  readonly allowance: CodexLongAllowance | null;
  readonly paused: boolean;
  readonly returnHref: string;
  readonly now: Date;
}) {
  if (!settings) return <section className="sheet" aria-label="每日用量">
    <div className="sheet-body">
      <p role="alert" data-read-state="unavailable">每日用量设置暂时无法读取。<DashLink className="link" href={returnHref}>重新读取</DashLink></p>
      <p><Remaining allowance={allowance} paused={paused} now={now} /></p>
    </div>
  </section>;

  const endpoint = `/admin/ui/credentials/${encodeURIComponent(credentialId)}/daily-usage`;
  const fields = <><ReturnField href={returnHref} /><input type="hidden" name="revision" value={settings.revision} /></>;
  return <>
    <Today settings={settings} allowance={allowance} paused={paused} now={now} />
    <div className="pair" data-lead="">
      <section className="sheet" aria-labelledby="daily-rules-title">
        <div className="sheet-head"><h2 id="daily-rules-title">每日规则</h2></div>
        <form className="sheet-body connection-form" action={endpoint} method="post" autoComplete="off" data-dashboard-draft="daily-usage" data-action="chatgpt-daily-usage-schedule">
          {fields}<input type="hidden" name="action" value="schedule" />
          <label className="connection-choice"><input type="checkbox" name="enabled" value="1" defaultChecked={settings.enabled} />启用每日上限</label>
          <div className="field connection-percent"><label htmlFor="daily-default">默认上限（%）</label><PercentInput id="daily-default" name="default_percent" value={settings.defaultPercent} /></div>
          <fieldset className="connection-week"><legend>每周规则（%）</legend>
            {DAILY_USAGE_WEEKDAYS.map((day, index) => <div key={day}><label className="sub" htmlFor={`daily-${day}`}>{WEEKDAY_LABELS[index]}</label><PercentInput id={`daily-${day}`} name={day} value={settings.weekdays[day]} placeholder="默认" /></div>)}
          </fieldset>
          <div><Button type="submit">保存每日规则</Button></div>
        </form>
      </section>
      <section className="sheet" aria-labelledby="daily-dates-title">
        <div className="sheet-head"><h2 id="daily-dates-title">指定日期</h2></div>
        {settings.dates.length ? <ul className="rows">{settings.dates.map(([date, percent]) => <li key={date}>
          <time className="grow" dateTime={date}>{date}</time><span>{percent}%</span>
          <form className="connection-date-remove" action={endpoint} method="post" data-action="chatgpt-daily-usage-remove-date">
            {fields}<input type="hidden" name="action" value="remove-date" /><input type="hidden" name="date" value={date} />
            <Button type="submit" variant="ghost" aria-label={`移除 ${date} 的上限`}>移除</Button>
          </form>
        </li>)}</ul> : null}
        <form className={`sheet-body connection-form${settings.dates.length ? " connection-band" : ""}`} action={endpoint} method="post" autoComplete="off" data-dashboard-draft="daily-usage-date" data-action="chatgpt-daily-usage-set-date">
          {fields}<input type="hidden" name="action" value="set-date" />
          <div className="connection-date">
            <div className="field"><label htmlFor="daily-date">日期（UTC）</label><Input id="daily-date" name="date" type="date" defaultValue={settings.day} min={settings.day} required /></div>
            <div className="field"><label htmlFor="daily-date-percent">上限（%）</label><PercentInput id="daily-date-percent" name="date_percent" required /></div>
          </div>
          <div><Button type="submit" variant="outline">保存指定日期</Button></div>
        </form>
      </section>
    </div>
  </>;
}
