import type { CodexLongAllowance } from "../../codex/account";
import { DAILY_USAGE_WEEKDAYS, type DailyUsageSettings } from "../../codex/daily-usage";
import { formatOperatorInstant } from "../format";
import { Button } from "./components/button";
import { Label } from "./components/label";
import { NativeSelect, NativeSelectOption } from "./components/native-select";
import { Field, ReturnField } from "./fields";
import { StateWord } from "./state-word";

const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const REACHED_EFFECT = "消耗额度的请求被拒";
/** A reached daily limit, as the list and the connection's head say it. */
export function DailyLimitReached() {
  return <><StateWord tone="bad" label="今日已达上限" data-daily-limit-reached="" /><span className="caption">{REACHED_EFFECT}</span></>;
}
export const UPSTREAM_USAGE_PAUSED = "暂停期间不读取上游用量。";
const LIMIT_SOURCES = { default: "默认上限", weekday: "每周规则", date: "指定日期" };

function PercentField({ label, name, value, required, placeholder }: {
  readonly label: string;
  readonly name: string;
  readonly value?: number | null;
  readonly required?: boolean;
  readonly placeholder?: string;
}) {
  return <Field control={{ label, name, type: "number", min: "0", max: "100", step: "1",
    value: value == null ? undefined : String(value), required, placeholder }} />;
}

function RemainingAllowance({ allowance, remainingPercent, paused }: { readonly allowance: CodexLongAllowance | null; readonly remainingPercent?: number; readonly paused: boolean }) {
  if (!allowance) return <p className="caption" data-subscription-remaining={paused ? "paused" : "unavailable"}>{paused ? UPSTREAM_USAGE_PAUSED : "上游周期剩余用量暂不可用。"}</p>;
  const days = allowance.seconds / 86_400;
  const period = days === 7 ? "周额度" : Number.isInteger(days) ? `${days} 天额度` : "长周期额度";
  const reset = new Date(allowance.resetsAt * 1000).toISOString();
  return <p className="caption" data-subscription-remaining="available">
    上游{period}剩余 <strong>{remainingPercent ?? (10_000 - allowance.usedBps) / 100}%</strong>
    {" · "}<time dateTime={reset}>{formatOperatorInstant(reset)}</time> 重置
  </p>;
}

/**
 * The daily usage plan of one ChatGPT connection: today's state and what remains upstream above
 * the rules that set it, as the connection's 每日用量 tab.
 */
export function CredentialDailyUsage({ credentialId, settings, allowance, paused, returnHref }: {
  readonly credentialId: string;
  readonly settings: DailyUsageSettings | null;
  readonly allowance: CodexLongAllowance | null;
  readonly paused: boolean;
  readonly returnHref: string;
}) {
  const head = <h2 id="daily-usage-title" className="sr-only">每日用量</h2>;
  if (!settings) return <section className="sheet" aria-labelledby="daily-usage-title">
    {head}
    <div className="daily-usage-state">
      <p className="caption" data-read-state="unavailable">每日用量设置暂时无法读取。<a href={returnHref}>重新读取</a></p>
      <RemainingAllowance allowance={allowance} paused={paused}/>
    </div>
  </section>;

  const endpoint = `/admin/ui/credentials/${encodeURIComponent(credentialId)}/daily-usage`;
  const fields = <><ReturnField href={returnHref}/><input type="hidden" name="revision" value={settings.revision}/></>;
  const limit = settings.limit;
  const period = settings.periodDays === null ? "订阅周期" : settings.periodDays === 7 ? "周额度" : `${settings.periodDays} 天额度`;
  const observed = settings.usedPercent === null ? "今日用量待观测" : `今日已用 ${settings.usedPercent}%`;
  const plan = settings.plan;
  return <section className="sheet" aria-labelledby="daily-usage-title">
    {head}
    <div className="daily-usage-state">
      <p role="status" data-daily-usage-state={limit === null ? "off" : settings.reached ? "reached" : "enabled"}>
        <strong>{limit === null ? "今天未启用" : `今日上限 ${limit.percent}% · ${LIMIT_SOURCES[limit.source]} · ${observed}`}</strong>
        {settings.reached ? ` · 已达上限，${REACHED_EFFECT}` : null}
      </p>
      <RemainingAllowance allowance={allowance} paused={paused} remainingPercent={plan?.remainingPercent}/>
      {plan ? <p data-daily-usage-plan={plan.exceedsAllowance ? "exceeds" : "fits"}>
        重置前计划使用 <strong>{plan.plannedPercent}%</strong>{plan.exceedsAllowance ? " · 超过上游剩余额度" : null}
      </p> : null}
      {settings.observedAt ? <p className="caption">观测于 {formatOperatorInstant(settings.observedAt)} · {period}</p> : null}
    </div>
    <div className="daily-usage-rules">
      <form className="board-form" action={endpoint} method="post" autoComplete="off" data-dashboard-draft="daily-usage" data-action="chatgpt-daily-usage-schedule">
        {fields}<input type="hidden" name="action" value="schedule"/>
        <fieldset className="daily-usage-fields">
          <legend className="sr-only">每日规则</legend>
          <div className="daily-usage-row">
            <div className="radix-field">
              <Label htmlFor="chatgpt-daily-usage-mode">每日上限</Label>
              <NativeSelect id="chatgpt-daily-usage-mode" name="enabled" defaultValue={settings.enabled ? "1" : "0"}>
                <NativeSelectOption value="0">停用</NativeSelectOption>
                <NativeSelectOption value="1">启用</NativeSelectOption>
              </NativeSelect>
            </div>
            <PercentField label="默认每日上限（%）" name="default_percent" value={settings.defaultPercent}/>
          </div>
          <fieldset className="daily-usage-fields">
            <legend>每周规则（%）</legend>
            <div className="daily-usage-week">
              {DAILY_USAGE_WEEKDAYS.map((day, index) => <PercentField key={day} label={WEEKDAY_LABELS[index]} name={day}
                value={settings.weekdays[day]} placeholder="默认"/>)}
            </div>
          </fieldset>
          <div><Button type="submit">保存每日规则</Button></div>
        </fieldset>
      </form>
      <section className="daily-usage-fields" aria-labelledby="daily-usage-dates-title">
        <h3 id="daily-usage-dates-title" className="daily-usage-legend">指定日期</h3>
        <form className="board-form" action={endpoint} method="post" autoComplete="off" data-dashboard-draft="daily-usage-date" data-action="chatgpt-daily-usage-set-date">
          {fields}<input type="hidden" name="action" value="set-date"/>
          <fieldset className="daily-usage-row">
            <legend className="sr-only">指定日期的上限</legend>
            <Field control={{ label: "日期（UTC）", name: "date", type: "date", value: settings.day, min: settings.day, required: true }}/>
            <PercentField label="该日上限（%）" name="date_percent" required/>
            <Button type="submit" variant="outline">保存指定日期</Button>
          </fieldset>
        </form>
        {settings.dates.length > 0 ? <ul className="daily-usage-dates">
          {settings.dates.map(([date, percent]) => <li key={date}>
            <form action={endpoint} method="post" data-action="chatgpt-daily-usage-remove-date">
              {fields}<input type="hidden" name="action" value="remove-date"/><input type="hidden" name="date" value={date}/>
              <time dateTime={date}>{date}</time><strong>{percent}%</strong>
              <Button type="submit" variant="ghost" aria-label={`移除 ${date} 的上限`}>移除</Button>
            </form>
          </li>)}
        </ul> : null}
      </section>
    </div>
  </section>;
}
