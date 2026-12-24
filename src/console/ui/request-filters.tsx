import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "./components/button";
import { Input } from "./components/input";
import { NativeSelect } from "./components/native-select";
import { Field, FieldError, FieldLabel } from "./components/field";
import { InfoPopover } from "./components/info-popover";
import { PathSegments } from "./path-segments";
import { PUBLIC_ID_PATTERN } from "../public-id";
import { SECTION } from "../sections";

export interface RequestFiltersControl {
  readonly action: string;
  readonly query: {readonly from: string; readonly to: string; readonly plan: string; readonly user: string; readonly key?: string; readonly credential?: string; readonly result: string; readonly request: string; readonly recordId?: string};
  readonly services: readonly {readonly id: string; readonly label: string}[];
  /** Shared connections to filter by. */
  readonly connections?: readonly {readonly id: string; readonly label: string}[];
  /** The keys of the filtered account; empty until an account is chosen. */
  readonly keys?: readonly {readonly id: string; readonly label: string}[];
  readonly retentionDays: number;
}

export function RequestScope({retentionDays, id = "request-history-scope"}: {readonly retentionDays: number; readonly id?: string}) {
  return <InfoPopover id={id} label="记录范围" iconOnly><p>{`仅显示当前仍保留的请求元数据；保留 ${retentionDays} 天。并非每次入口拒绝都采集，旧记录可能已清理。`}</p><p>被拒的请求没有放行，只按原因计数，见被拒汇总和时间线。用量报告另行保存。历史成功不代表当前服务健康。</p></InfoPopover>;
}

/** The applied UTC date range in words, so empty date inputs never imply an unstated range. */
function appliedRange(from: string, to: string): string {
  if (from && to) return `显示 ${from} 至 ${to} 的保留记录`;
  if (from) return `显示 ${from} 起的保留记录`;
  if (to) return `显示截至 ${to} 的保留记录`;
  return "显示全部保留记录";
}

const DATE_ORDER_ERROR = "结束日期不能早于开始日期。";

export function RequestFiltersView({control}: {readonly control: RequestFiltersControl}) {
  const q = control.query;
  const [expanded, setExpanded] = useState(Boolean(q.request || q.recordId));
  const [enhanced, setEnhanced] = useState(false);
  const disclosure = useRef<HTMLDetailsElement | null>(null);
  useLayoutEffect(() => {if (disclosure.current) setExpanded(disclosure.current.open); setEnhanced(true);}, []);
  const form = useRef<HTMLFormElement>(null);
  const [plan, setPlan] = useState(q.plan);
  const planLabel = control.services.find(service => service.id === plan)?.label ?? (plan ? plan + "（历史标识）" : "");
  const pathIndex = planLabel.indexOf(" /");
  const route = pathIndex < 0 ? planLabel : <>{planLabel.slice(0, pathIndex + 1)}<PathSegments path={planLabel.slice(pathIndex + 1)}/></>;
  const [dates, setDates] = useState({from:q.from, to:q.to});
  const dateOrderError = Boolean(dates.from && dates.to && dates.from > dates.to);
  const readDates = (current: HTMLFormElement) => {
    const values = new FormData(current);
    setDates({from:String(values.get("audit_from") ?? ""), to:String(values.get("audit_to") ?? "")});
  };
  const exactCount = Number(Boolean(q.request)) + Number(Boolean(q.recordId));
  const filtered = Boolean(q.from || q.to || q.plan || q.user || q.key || q.credential || q.result || q.request || q.recordId);
  const connections = control.connections ?? [], keys = control.keys ?? [];
  const endDate = useRef<HTMLInputElement>(null), keyChoice = useRef<HTMLSelectElement>(null);
  // Native validation keeps a reversed range on the page and moves to the end date.
  useEffect(() => { endDate.current?.setCustomValidity(dateOrderError ? DATE_ORDER_ERROR : ""); }, [dateOrderError]);
  useEffect(() => {
    const current = form.current;
    if (!current) return;
    const restore = () => {
      if (new FormData(current).get("audit_request") || new FormData(current).get("audit_record_id")) setExpanded(true);
      setPlan(String(new FormData(current).get("audit_plan") ?? ""));
      readDates(current);
    };
    restore();
    current.addEventListener("console:restore", restore);
    return () => current.removeEventListener("console:restore", restore);
  }, []);
  return <form ref={form} method="get" action={`${control.action}#${SECTION.requestHistory}`} data-dashboard-search="" className="board-form request-filters" aria-label="筛选请求记录" onInput={event=>readDates(event.currentTarget)}>
    <input type="hidden" name="view" value="requests" />
    <div className="request-filter-content" data-request-filters-enhanced={String(enhanced)} data-exact-expanded={String(expanded)}>
      <div className="request-filter-primary">
        <Field><FieldLabel htmlFor="request-person">账号</FieldLabel><Input id="request-person" name="audit_user" placeholder="邮箱或账号 ID" defaultValue={q.user} maxLength={254}
          pattern={/[^\u0000-\u001f\u007f]*/.source} title="请输入完整的邮箱或账号 ID。"
          // A key belongs to one account, so another account starts at every key.
          onChange={() => { if (keyChoice.current) keyChoice.current.value = ""; }} /></Field>
        <Field><FieldLabel htmlFor="request-key">密钥</FieldLabel>
          <NativeSelect ref={keyChoice} id="request-key" name="audit_key" defaultValue={q.key ?? ""} disabled={!keys.length && !q.key} aria-describedby={!keys.length && !q.key ? "request-key-help" : undefined}>
            <option value="">{keys.length || q.key ? "全部密钥" : "先按账号筛选"}</option>
            {q.key && !keys.some(key => key.id === q.key) ? <option value={q.key}>{q.key}</option> : null}
            {keys.map(key => <option key={key.id} value={key.id}>{key.label}</option>)}
          </NativeSelect>
          {!keys.length && !q.key ? <span id="request-key-help" className="sr-only">填写账号并筛选后，可选这个账号的密钥。</span> : null}</Field>
        <Field><FieldLabel htmlFor="request-connection">连接</FieldLabel>
          <NativeSelect id="request-connection" name="audit_credential" defaultValue={q.credential ?? ""}>
            <option value="">全部连接</option>
            {q.credential && !connections.some(item => item.id === q.credential) ? <option value={q.credential}>{q.credential}</option> : null}
            {connections.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </NativeSelect></Field>
        <Field><FieldLabel htmlFor="request-plan">服务与路由</FieldLabel><div className="request-route-choice">
          <NativeSelect id="request-plan" name="audit_plan" defaultValue={q.plan} onChange={event=>setPlan(event.currentTarget.value)}>
            <option value="">全部服务</option>
            {q.plan && !control.services.some(service => service.id === q.plan) ? <option value={q.plan}>{q.plan}（历史标识）</option> : null}
            {control.services.map(service => <option key={service.id} value={service.id}>{service.label}</option>)}
          </NativeSelect>
          {planLabel && (enhanced
            ? <span className="request-route-value" data-request-route-value="" aria-hidden="true">{route}</span>
            : <span className="caption">已应用路由　{route}</span>)}
        </div></Field>
        <div className="request-dates">
          <Field><FieldLabel htmlFor="request-from">开始日期（UTC）</FieldLabel><Input id="request-from" type="date" name="audit_from" defaultValue={q.from} max="9998-12-31" aria-invalid={dateOrderError || undefined} aria-describedby={dateOrderError ? "request-date-error" : undefined} /></Field>
          <Field><FieldLabel htmlFor="request-to">结束日期（UTC）</FieldLabel><Input ref={endDate} id="request-to" type="date" name="audit_to" defaultValue={q.to} max="9998-12-31" aria-invalid={dateOrderError || undefined} aria-describedby={dateOrderError ? "request-date-error" : undefined} />{dateOrderError ? <FieldError id="request-date-error">{DATE_ORDER_ERROR}</FieldError> : null}</Field>
        </div>
        <div className="request-range" data-request-range={q.from || q.to ? `${q.from}/${q.to}` : "all"}>{q.from && q.to && q.from > q.to ? null : <span className="caption">{appliedRange(q.from, q.to)}</span>}<RequestScope retentionDays={control.retentionDays}/></div>
        {q.result ? <input type="hidden" name="audit_result" value={q.result}/> : null}
      </div>
      <div className="request-filter-actions">
        <Button type="submit">筛选请求</Button>
        <Button type="button" variant="outline" hidden={!enhanced} aria-controls="request-exact-filters" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>精确定位{exactCount ? ` · ${exactCount}` : ""}<ChevronDown className="ui-icon" aria-hidden="true" /></Button>
        <details ref={disclosure} hidden={enhanced} className="request-exact-disclosure" open={expanded} onToggle={event=>{if (!enhanced) setExpanded(event.currentTarget.open);}}><Button asChild variant="outline"><summary role="button" aria-controls="request-exact-filters">精确定位{exactCount ? ` · ${exactCount}` : ""}<ChevronDown className="ui-icon" aria-hidden="true" /></summary></Button></details>
        {filtered ? <Button asChild variant="ghost"><a data-dashboard-link="" href="?view=requests#request-history">清除筛选</a></Button> : null}
      </div>
      <div id="request-exact-filters" className="request-exact-filters" onInvalid={() => setExpanded(true)}>
        <Field><FieldLabel htmlFor="request-record-number">记录 ID</FieldLabel><Input id="request-record-number" name="audit_record_id" placeholder="成员提供的完整记录 ID" defaultValue={q.recordId ?? ""} maxLength={128} autoComplete="off"
          pattern={`\\s*(?:${PUBLIC_ID_PATTERN})?\\s*`} /></Field>
        <input type="hidden" name="audit_request_type" value="correlation"/>
        <Field><FieldLabel htmlFor="request-correlation">请求 ID</FieldLabel><Input id="request-correlation" name="audit_request" placeholder="同一请求 ID 可对应多条记录" defaultValue={q.request} maxLength={128} autoComplete="off"
          pattern={`\\s*(?:${PUBLIC_ID_PATTERN})?\\s*`} title="请输入请求 ID，以字母或数字开头，可包含点、冒号、下划线和连字符。" /></Field>
      </div>
    </div>
  </form>;
}
