import type { CodexLongAllowance } from "../../codex/account";
import { DAILY_USAGE_WEEKDAYS, type DailyUsageSettings } from "../../codex/daily-usage";
import { formatOperatorInstant } from "../format";
import { Button } from "./components/button";
import { Label } from "./components/label";
import { NativeSelect, NativeSelectOption } from "./components/native-select";
import { Field, ReturnFields } from "./fields";

const WEEKDAY_LABELS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const LIMIT_SOURCES = { default: "默认上限", weekday: "每周规则", date: "指定日期" };

function PercentField({ label, name, value, required }: {
  readonly label: string;
  readonly name: string;
  readonly value?: number | null;
  readonly required?: boolean;
}) {
  return <Field control={{ label, name, type: "number", min: "0", max: "100", step: "1",
    value: value == null ? undefined : String(value), required }} />;
}

function RemainingAllowance({ allowance, remainingPercent }: { readonly allowance: CodexLongAllowance | null; readonly remainingPercent?: number }) {
  if (!allowance) return <p data-subscription-remaining="unavailable">上游周期剩余用量暂不可用。</p>;
  const days = allowance.seconds / 86_400;
  const period = days === 7 ? "周额度" : Number.isInteger(days) ? `${days} 天额度` : "长周期额度";
  const reset = new Date(allowance.resetsAt * 1000).toISOString();
  return <p data-subscription-remaining="available">
    上游{period}剩余 <strong>{remainingPercent ?? (10_000 - allowance.usedBps) / 100}%</strong>
    {" · "}<time dateTime={reset}>{formatOperatorInstant(reset)}</time> 重置
  </p>;
}

export function AccountDailyUsage({ accountId, settings, allowance, query, page, readOnly }: {
  readonly accountId: string;
  readonly settings: DailyUsageSettings | null;
  readonly allowance: CodexLongAllowance | null;
  readonly query: string;
  readonly page: string;
  readonly readOnly: boolean;
}) {
  if (!settings) return <section className="workspace-section" id="daily-usage" aria-labelledby="daily-usage-title">
    <h2 id="daily-usage-title">每日用量控制</h2>
    <RemainingAllowance allowance={allowance}/>
    <p className="caption" data-read-state="unavailable">暂时无法读取每日用量设置。请重新打开当前连接。</p>
  </section>;

  const endpoint = `/admin/ui/codex-auths/${encodeURIComponent(accountId)}/daily-usage`;
  const fields = <><ReturnFields query={query} page={page}/><input type="hidden" name="revision" value={settings.revision}/></>;
  const limit = settings.limit;
  const reached = limit !== null && (limit.percent === 0 ||
    settings.usedPercent !== null && settings.usedPercent >= limit.percent);
  const period = settings.periodDays === null ? "订阅周期" : settings.periodDays === 7 ? "周额度" : `${settings.periodDays} 天额度`;
  const observed = settings.usedPercent === null ? "今日用量待观测" : `今日已观测用量 ${settings.usedPercent}%`;
  const plan = settings.plan;
  return <section className="workspace-section" id="daily-usage" aria-labelledby="daily-usage-title">
    <h2 id="daily-usage-title">每日用量控制</h2>
    <RemainingAllowance allowance={allowance} remainingPercent={plan?.remainingPercent}/>
    {plan ? <p data-daily-usage-plan={plan.exceedsAllowance ? "exceeds" : "fits"}>
      到上游重置前计划使用 <strong>{plan.plannedPercent}%</strong>{plan.exceedsAllowance ? " · 已超过上游剩余额度" : null}
    </p> : null}
    <p role="status" data-daily-usage-state={limit === null ? "off" : reached ? "reached" : "enabled"}>
      {limit === null ? "未启用" : `${observed} · 今日上限 ${limit.percent}% · ${LIMIT_SOURCES[limit.source]}`}
      {reached ? " · 已暂停新消耗请求" : null}
    </p>
    {settings.observedAt ? <p className="caption">最近观测 {formatOperatorInstant(settings.observedAt)} · {period}</p> : null}
    <p className="caption">通过此连接发出的请求共用这份计划和用量。</p>
    <p className="caption">比例按上游长周期总额度计算。每日 00:00 UTC 重置。0% 暂停新消耗请求。用量从当天首次读取开始观测，已发出的请求可能使实际用量超出上限。无法确认用量时，暂缓新消耗请求。</p>
    <p className="caption">保存时会用上游剩余额度校验计划。计划合计包括今天尚未使用的部分，以及上游重置前各天的上限。</p>
    <form className="board-form" action={endpoint} method="post" data-action="codex-daily-usage-schedule">
      {fields}<input type="hidden" name="action" value="schedule"/>
      <fieldset className="grid min-w-0 gap-3" disabled={readOnly}>
        <div className="flex flex-wrap items-center gap-2">
          <Label htmlFor="codex-daily-usage-mode">用量控制</Label>
          <NativeSelect id="codex-daily-usage-mode" name="enabled" defaultValue={settings.enabled ? "1" : "0"}>
            <NativeSelectOption value="0">停用</NativeSelectOption>
            <NativeSelectOption value="1">启用</NativeSelectOption>
          </NativeSelect>
        </div>
        <PercentField label="默认每日上限（%）" name="default_percent" value={settings.defaultPercent}/>
        <fieldset className="min-w-0">
          <legend>每周规则（%）</legend>
          <p className="caption">留空时使用默认上限。</p>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {DAILY_USAGE_WEEKDAYS.map((day, index) => <PercentField key={day} label={WEEKDAY_LABELS[index]} name={day}
              value={settings.weekdays[day]}/>)}
          </div>
        </fieldset>
        <div><Button type="submit">保存每日规则</Button></div>
      </fieldset>
    </form>
    <section className="grid min-w-0 gap-3" aria-labelledby="daily-usage-dates-title">
      <h3 id="daily-usage-dates-title">指定日期</h3>
      <p className="caption">指定日期优先于每周规则。同一日期再次保存时，以新比例为准。</p>
      <form className="board-form" action={endpoint} method="post" data-action="codex-daily-usage-set-date">
        {fields}<input type="hidden" name="action" value="set-date"/>
        <fieldset className="grid min-w-0 gap-3" disabled={readOnly}>
          <div className="grid min-w-0 gap-3 sm:grid-cols-2">
            <Field control={{ label: "日期（UTC）", name: "date", type: "date", value: settings.day, min: settings.day, required: true }}/>
            <PercentField label="该日上限（%）" name="date_percent" required/>
          </div>
          <div><Button type="submit" variant="outline">保存指定日期</Button></div>
        </fieldset>
      </form>
      {settings.dates.length > 0 ? <ul className="grid gap-2">
        {settings.dates.map(([date, percent]) => <li key={date}>
          <form className="flex flex-wrap items-center gap-3" action={endpoint} method="post" data-action="codex-daily-usage-remove-date">
            {fields}<input type="hidden" name="action" value="remove-date"/><input type="hidden" name="date" value={date}/>
            <span><time dateTime={date}>{date}</time> · {percent}%</span>
            <Button type="submit" variant="ghost" disabled={readOnly} aria-label={`移除 ${date} 的上限`}>移除</Button>
          </form>
        </li>)}
      </ul> : null}
    </section>
  </section>;
}
