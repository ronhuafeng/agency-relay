import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "./components/button";
import { Input } from "./components/input";
import { NativeSelect } from "./components/native-select";
import { Field, FieldError, FieldLabel } from "./components/field";
import { InfoPopover } from "./components/info-popover";
import { PUBLIC_ID_PATTERN } from "../return-target";

export interface RequestFiltersControl {
  readonly action: string;
  readonly query: {readonly from: string; readonly to: string; readonly plan: string; readonly user: string; readonly result: string; readonly request: string; readonly recordId?: string};
  readonly services: readonly {readonly id: string; readonly label: string}[];
  readonly retentionDays: number | null;
}
export function readRequestFilters(value: unknown): RequestFiltersControl | null {
  if (!value || typeof value !== "object" || !("action" in value) || typeof value.action !== "string"
    || !("query" in value) || !value.query || typeof value.query !== "object"
    || !("services" in value) || !Array.isArray(value.services)
    || !("retentionDays" in value) || value.retentionDays !== null && typeof value.retentionDays !== "number") return null;
  const q = value.query as Record<string, unknown>;
  if (["from", "to", "plan", "user", "result", "request"].some(field => typeof q[field] !== "string")) return null;
  if (q.recordId !== undefined && typeof q.recordId !== "string") return null;
  if (q.result !== "" && q.result !== "ok" && q.result !== "error" && q.result !== "unknown") return null;
  const services: {id: string; label: string}[] = [];
  for (const service of value.services) {
    if (!service || typeof service !== "object" || typeof service.id !== "string" || typeof service.label !== "string") return null;
    services.push({id: service.id, label: service.label});
  }
  return {action: value.action, services, retentionDays: value.retentionDays, query: {from:q.from as string,to:q.to as string,plan:q.plan as string,user:q.user as string,result:q.result,request:q.request as string,recordId:q.recordId as string | undefined}};
}

export function RequestScope({retentionDays, id = "request-history-scope"}: {readonly retentionDays: number | null; readonly id?: string}) {
  return <InfoPopover id={id} label="记录范围" iconOnly><p>仅显示当前仍保留的请求元数据{retentionDays === null ? "；保留配置暂时无法确认" : `；保留 ${retentionDays} 天`}。并非每次入口拒绝都采集，旧记录可能已清理。</p><p>用量报告和管理记录分别保存。历史成功不代表当前服务健康。</p></InfoPopover>;
}

export function RequestFiltersView({control}: {readonly control: RequestFiltersControl}) {
  const q = control.query;
  const [expanded, setExpanded] = useState(Boolean(q.user || q.request || q.recordId));
  const [enhanced, setEnhanced] = useState(false);
  const disclosure = useRef<HTMLDetailsElement | null>(null);
  useLayoutEffect(() => {if (disclosure.current) setExpanded(disclosure.current.open); setEnhanced(true);}, []);
  const form = useRef<HTMLFormElement>(null);
  const [plan, setPlan] = useState(q.plan);
  const planLabel = control.services.find(service => service.id === plan)?.label ?? (plan ? plan + "（历史标识）" : "");
  const pathIndex = planLabel.indexOf(" /");
  const [dates, setDates] = useState({from:q.from, to:q.to});
  const dateOrderError = Boolean(dates.from && dates.to && dates.from > dates.to);
  const readDates = (current: HTMLFormElement) => {
    const values = new FormData(current);
    setDates({from:String(values.get("audit_from") ?? ""), to:String(values.get("audit_to") ?? "")});
  };
  const exactCount = Number(Boolean(q.user)) + Number(Boolean(q.request)) + Number(Boolean(q.recordId));
  const filtered = Boolean(q.from || q.to || q.plan || q.user || q.result || q.request || q.recordId);
  useEffect(() => {
    const current = form.current;
    if (!current) return;
    const restore = () => {
      if (new FormData(current).get("audit_user") || new FormData(current).get("audit_request") || new FormData(current).get("audit_record_id")) setExpanded(true);
      setPlan(String(new FormData(current).get("audit_plan") ?? ""));
      readDates(current);
    };
    restore();
    current.addEventListener("console:restore", restore);
    return () => current.removeEventListener("console:restore", restore);
  }, []);
  return <form ref={form} id="request-history" tabIndex={-1} method="get" action={`${control.action}#request-history`} data-dashboard-search="" className="board-form request-filters" aria-label="筛选请求记录" onInput={event=>readDates(event.currentTarget)}>
    <input type="hidden" name="view" value="requests" />
    <div className="request-filter-content" data-request-filters-enhanced={String(enhanced)} data-exact-expanded={String(expanded)}>
      <div className="request-filter-primary">
        <Field><FieldLabel htmlFor="request-from">开始日期（UTC）</FieldLabel><Input id="request-from" type="date" name="audit_from" defaultValue={q.from} max="9998-12-31" aria-invalid={dateOrderError || undefined} aria-describedby={dateOrderError ? "request-date-error" : undefined} /></Field>
        <Field><FieldLabel htmlFor="request-to">结束日期（UTC）</FieldLabel><Input id="request-to" type="date" name="audit_to" defaultValue={q.to} max="9998-12-31" aria-invalid={dateOrderError || undefined} aria-describedby={dateOrderError ? "request-date-error" : undefined} />{dateOrderError ? <FieldError id="request-date-error">结束日期不能早于开始日期。</FieldError> : null}</Field>
        <Field><FieldLabel htmlFor="request-plan">服务与路由</FieldLabel><div className="request-route-choice">
          <NativeSelect id="request-plan" name="audit_plan" defaultValue={q.plan} onChange={event=>setPlan(event.currentTarget.value)}>
            <option value="">全部服务</option>
            {q.plan && !control.services.some(service => service.id === q.plan) ? <option value={q.plan}>{q.plan}（历史标识）</option> : null}
            {control.services.map(service => <option key={service.id} value={service.id}>{service.label}</option>)}
          </NativeSelect>
          {planLabel && (enhanced
            ? <span className="request-route-value" data-request-route-value="" aria-hidden="true">{pathIndex < 0 ? planLabel :
              <>{planLabel.slice(0, pathIndex + 1)}<span>{planLabel.slice(pathIndex + 1).split("/").slice(1).map((segment, index) =>
                <span key={index}>/{segment}</span>)}</span></>}</span>
            : <span className="caption">已应用路由　{planLabel}</span>)}
        </div></Field>
        <Field><FieldLabel htmlFor="request-result">结果</FieldLabel><NativeSelect id="request-result" name="audit_result" defaultValue={q.result}><option value="">全部结果</option><option value="ok">成功</option><option value="error">失败</option><option value="unknown">未识别</option></NativeSelect></Field>
      </div>
      <div className="request-filter-actions">
        <Button type="submit">筛选请求</Button>
        <Button type="button" variant="outline" hidden={!enhanced} aria-controls="request-exact-filters" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>精确定位{exactCount ? ` · ${exactCount}` : ""}<ChevronDown className="ui-icon" aria-hidden="true" /></Button>
        <details ref={disclosure} hidden={enhanced} className="request-exact-disclosure" open={expanded} onToggle={event=>{if (!enhanced) setExpanded(event.currentTarget.open);}}><Button asChild variant="outline"><summary role="button" aria-controls="request-exact-filters">精确定位{exactCount ? ` · ${exactCount}` : ""}<ChevronDown className="ui-icon" aria-hidden="true" /></summary></Button></details>
        {filtered ? <Button asChild variant="ghost"><a data-dashboard-link="" href="?view=requests#request-history">清除筛选</a></Button> : null}
        <RequestScope retentionDays={control.retentionDays}/>
      </div>
      <div id="request-exact-filters" className="request-exact-filters" onInvalid={() => setExpanded(true)}>
        <Field><FieldLabel htmlFor="request-person">账号</FieldLabel><Input id="request-person" name="audit_user" placeholder="邮箱或账号 ID · 精确匹配" defaultValue={q.user} maxLength={254}
          pattern={/\s*[^\u0000-\u0020\u007f]*\s*/.source} title="请输入完整的邮箱或账号 ID，中间不能有空格。" /></Field>
        <Field><FieldLabel htmlFor="request-record-number">Relay 记录编号</FieldLabel><Input id="request-record-number" name="audit_record_id" placeholder="成员回执中的完整记录编号" defaultValue={q.recordId ?? ""} maxLength={128} autoComplete="off"
          pattern={`\\s*(?:${PUBLIC_ID_PATTERN})?\\s*`} /></Field>
        <input type="hidden" name="audit_request_type" value="correlation"/>
        <Field><FieldLabel htmlFor="request-correlation">请求关联编号</FieldLabel><Input id="request-correlation" name="audit_request" placeholder="同一编号可对应多次尝试" defaultValue={q.request} maxLength={128} autoComplete="off"
          pattern={`\\s*(?:${PUBLIC_ID_PATTERN})?\\s*`} title="请输入公开请求 ID，以字母或数字开头，可包含点、冒号、下划线和连字符。" /></Field>
      </div>
    </div>
  </form>;
}
