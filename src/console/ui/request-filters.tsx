import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./components/button";
import { Input } from "./components/input";
import { NativeSelect } from "./components/native-select";
import { FieldError } from "./components/field";
import { RequestIdSearch } from "./request-id-search";
import { PageHead } from "./page-parts";
import { SECTION } from "../sections";

interface Option { readonly id: string; readonly label: string }
export interface RequestFiltersControl {
  readonly action: string;
  /** The applied filters; its dates are the range the page shows. */
  readonly query: { readonly from: string; readonly to: string; readonly plan: string; readonly user: string; readonly key: string; readonly credential: string; readonly result: string; readonly request: string; readonly requestType: string };
  /** The address narrows the list, so there is something to clear. */
  readonly narrowed: boolean;
  readonly operations: readonly Option[];
  /** Shared connections to filter by. */
  readonly connections: readonly Option[];
  /** The keys of the filtered account; empty until an account is chosen. */
  readonly keys: readonly Option[];
}

const DATE_ORDER_ERROR = "结束日期不能早于开始日期。";

function Choice({ id, label, name, value, all, options, unknown }: { readonly id: string; readonly label: string; readonly name: string; readonly value: string; readonly all: string; readonly options: readonly Option[]; readonly unknown?: string }) {
  return <div className="field"><label htmlFor={id}>{label}</label>
    <NativeSelect id={id} name={name} defaultValue={value}>
      <option value="">{all}</option>
      {value && !options.some(option => option.id === value) ? <option value={value}>{value}{unknown}</option> : null}
      {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
    </NativeSelect></div>;
}

/** The page's head with its identifier search, and the filters that wait behind 筛选. Without script
 * 筛选 is a link that shows them. */
export function RequestFiltersView({ control }: { readonly control: RequestFiltersControl }) {
  const q = control.query;
  const [dates, setDates] = useState({ from: q.from, to: q.to });
  const dateOrderError = Boolean(dates.from && dates.to && dates.from > dates.to);
  const [open, setOpen] = useState(dateOrderError);
  const [enhanced, setEnhanced] = useState(false);
  const opener = useRef<HTMLButtonElement>(null), link = useRef<HTMLAnchorElement>(null);
  const keyChoice = useRef<HTMLSelectElement>(null), endDate = useRef<HTMLInputElement>(null);
  const focused = useRef(false);
  useLayoutEffect(() => {
    focused.current = document.activeElement === link.current;
    if (location.hash === `#${SECTION.requestFilters}`) setOpen(true);
    setEnhanced(true);
  }, []);
  useLayoutEffect(() => { if (enhanced && focused.current) opener.current?.focus(); }, [enhanced]);
  // Native validation keeps a reversed range on the page and moves to the end date.
  useEffect(() => { endDate.current?.setCustomValidity(dateOrderError ? DATE_ORDER_ERROR : ""); }, [dateOrderError]);
  const readDates = (form: HTMLFormElement) => {
    const values = new FormData(form);
    setDates({ from: String(values.get("audit_from") ?? ""), to: String(values.get("audit_to") ?? "") });
  };
  const noKeys = !control.keys.length && !q.key;
  const describedBy = dateOrderError ? "request-date-error" : undefined;
  return <>
    <PageHead title="请求记录" actions={<>
      <form method="get" action={control.action} role="search" data-dashboard-search="">
        <input type="hidden" name="view" value="requests" />
        <RequestIdSearch name="audit_request" value={q.requestType ? "" : q.request} />
      </form>
      {enhanced
        ? <Button ref={opener} type="button" variant="outline" aria-expanded={open} aria-controls={SECTION.requestFilters} onClick={() => setOpen(!open)}>筛选</Button>
        : <Button asChild variant="outline"><a ref={link} href={`#${SECTION.requestFilters}`}>筛选</a></Button>}
    </>} />
    <form id={SECTION.requestFilters} method="get" action={`${control.action}#${SECTION.requestHistory}`} className="sheet request-query" aria-label="筛选请求记录" data-dashboard-search=""
      data-slot="collapsible-content" data-state={open ? "open" : "closed"} data-enhanced={enhanced ? "" : undefined} data-request-filter-error={dateOrderError ? "date-order" : undefined}
      onInput={event => readDates(event.currentTarget)}>
      <div className="sheet-body">
        <div className="request-fields">
          <div className="field"><label htmlFor="request-person">账号</label><Input id="request-person" name="audit_user" placeholder="邮箱或账号 ID" defaultValue={q.user} maxLength={254}
            pattern={/[^\u0000-\u001f\u007f]*/.source} title="请输入完整的邮箱或账号 ID。"
            // A key belongs to one account, so another account starts at every key.
            onChange={() => { if (keyChoice.current) keyChoice.current.value = ""; }} /></div>
          <div className="field"><label htmlFor="request-key">密钥</label>
            <NativeSelect ref={keyChoice} id="request-key" name="audit_key" defaultValue={q.key} disabled={noKeys}>
              <option value="">{noKeys ? "先按账号筛选" : "全部密钥"}</option>
              {q.key && !control.keys.some(key => key.id === q.key) ? <option value={q.key}>{q.key}</option> : null}
              {control.keys.map(key => <option key={key.id} value={key.id}>{key.label}</option>)}
            </NativeSelect></div>
          <Choice id="request-connection" label="上游连接" name="audit_credential" value={q.credential} all="全部连接" options={control.connections} />
          <Choice id="request-plan" label="操作" name="audit_plan" value={q.plan} all="全部操作" options={control.operations} unknown="（历史标识）" />
          <div className="field"><label htmlFor="request-from">开始日期（UTC）</label><Input id="request-from" type="date" name="audit_from" defaultValue={q.from} max="9998-12-31" aria-invalid={dateOrderError || undefined} aria-describedby={describedBy} /></div>
          <div className="field"><label htmlFor="request-to">结束日期（UTC）</label><Input ref={endDate} id="request-to" type="date" name="audit_to" defaultValue={q.to} max="9998-12-31" aria-invalid={dateOrderError || undefined} aria-describedby={describedBy} />
            {dateOrderError ? <FieldError id="request-date-error">{DATE_ORDER_ERROR}</FieldError> : null}</div>
        </div>
        <div className="request-filter-actions">
          <input type="hidden" name="view" value="requests" />
          {q.result ? <input type="hidden" name="audit_result" value={q.result} /> : null}
          {q.request ? <input type="hidden" name="audit_request" value={q.request} /> : null}
          {q.requestType ? <input type="hidden" name="audit_request_type" value={q.requestType} /> : null}
          <Button type="submit">应用筛选</Button>
          {control.narrowed ? <Button asChild variant="ghost"><a href="?view=requests" data-dashboard-link="">清除筛选</a></Button> : null}
        </div>
      </div>
    </form>
  </>;
}
