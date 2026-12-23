import { ReviewCounts, type ReviewCount } from "./review-counts";
import {feishuToolChanges} from "../feishu-tool-changes";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Ban, BookOpen, CalendarDays, ChevronDown, ContactRound, FileText, Folder, Grid3X3, MessagesSquare, Search, Table2, Workflow } from "lucide-react";
import { Button } from "./components/button";
import { Checkbox } from "./components/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "./components/collapsible";
import { InputGroup, InputGroupAddon, InputGroupInput } from "./components/input-group";
import { NativeSelect, NativeSelectOption } from "./components/native-select";

interface FeishuChoice {
  name: string;
  title: string;
  description?: string;
  docsUrl?: string;
  scopes: string[];
  alternatives?: boolean;
  supplementalScopes?: string[];
  /** Whose token calls it, or why it cannot be enabled. */
  authority: string;
  writes?: boolean;
  highRisk?: boolean;
  enabled?: boolean;
}
export interface FeishuGroup { name: string; title: string; tools: FeishuChoice[] }

/** The catalog describes an endpoint as "[Feishu/Lark]-domain-…-action"; its last part names the action. */
function toolSummary(tool: FeishuChoice): string | undefined {
  if (tool.title !== tool.name || !tool.description) return undefined;
  return tool.description.replace(/^\[Feishu\/Lark\]-/, "").split("-").at(-1)?.trim() || undefined;
}
function accessLabel(tool: FeishuChoice): string {
  if (tool.enabled === undefined) return "—";
  return tool.highRisk ? "高风险写入" : tool.writes ? "写入" : "只读";
}

function ToolDetails({ tool }: { tool: FeishuChoice }) {
  return <div className="feishu-tool-permissions">
    {tool.description && <p data-feishu-description="">{tool.description}</p>}
    <div>
      <p>{tool.scopes.length
        ? tool.alternatives ? "所需应用权限（任选一项）" : "所需应用权限"
        : "官方权限目录暂无此项记录"}</p>
      <div className="feishu-scope-list">{tool.scopes.map(scope =>
        <code data-feishu-scope="" key={scope}>{scope}</code>)}</div>
    </div>
    {tool.supplementalScopes?.length ? <div>
      <p>知识库链接可能需要</p>
      <div className="feishu-scope-list">{tool.supplementalScopes.map(scope =>
        <code data-feishu-extra-scope="" key={scope}>{scope}</code>)}</div>
    </div> : null}
    {tool.docsUrl && <a data-feishu-doc="" href={tool.docsUrl} target="_blank" rel="noreferrer">飞书 API 文档</a>}
  </div>;
}

/** A hosted tool is named by its title; an OpenAPI tool by its endpoint, with its action shown beside it. */
function ToolIdentity({ tool, titleId, checked, labelFor }: {
  tool: FeishuChoice; titleId: string; checked?: boolean; labelFor?: string;
}) {
  const named = tool.title !== tool.name;
  const summary = toolSummary(tool);
  const primary = named ? <strong id={titleId}>{tool.title}</strong> : summary ? <span className="feishu-tool-summary">{summary}</span> : null;
  const code = <code id={named ? undefined : titleId} className="feishu-tool-id">{tool.name}</code>;
  const content = <>
    <span className="feishu-tool-name">
      {primary}
      {tool.enabled === undefined && <span className="feishu-tool-unavailable">暂不可用</span>}
      {checked !== undefined && checked !== tool.enabled &&
        <span className="feishu-tool-draft">{checked ? "新增" : "关闭"}</span>}
    </span>
    {code}
  </>;
  return labelFor ? <label className="feishu-tool-identity" htmlFor={labelFor}>{content}</label>
    : <span className="feishu-tool-identity">{content}</span>;
}

function ToolFacts({ tool }: { tool: FeishuChoice }) {
  return <>
    <span className="feishu-tool-authority" data-feishu-authority="">{tool.authority}</span>
    <span className="feishu-tool-access" data-access={tool.highRisk ? "high-risk" : tool.writes ? "write" : tool.enabled === undefined ? undefined : "read"}>{accessLabel(tool)}</span>
  </>;
}

function NativeToolRow({ tool }: { tool: FeishuChoice }) {
  const titleId = useId();
  return <li className="feishu-tool-row" data-feishu-choice={tool.name} data-feishu-title={tool.title}
    data-feishu-alternatives={tool.alternatives || undefined} data-feishu-writes={tool.writes || undefined} data-feishu-high-risk={tool.highRisk || undefined}>
    <div className="feishu-tool-line">
      {tool.enabled !== undefined
        ? <input id={`${titleId}-check`} type="checkbox" aria-labelledby={titleId} name={`tool.${tool.name}`} value="1" defaultChecked={tool.enabled}/>
        : <Ban className="feishu-tool-unavailable-icon" aria-hidden="true"/>}
      <ToolIdentity tool={tool} titleId={titleId} labelFor={tool.enabled === undefined ? undefined : `${titleId}-check`}/>
      <ToolFacts tool={tool}/>
    </div>
    <details className="feishu-native-details">
      <summary>权限详情</summary>
      <ToolDetails tool={tool}/>
    </details>
  </li>;
}

export function NativeFeishuToolTree({ groups }: { groups: FeishuGroup[] }) {
  return <div data-feishu-tool-tree="">
    {groups.map((group, index) => <details key={group.name} open={index === 0}
      data-feishu-group={group.name} data-feishu-title={group.title}>
      <summary>{group.title} · {group.tools.length} 项</summary>
      <ul className="feishu-tool-results">{group.tools.map(tool => <NativeToolRow key={tool.name} tool={tool}/>)}</ul>
    </details>)}
    <div className="feishu-tool-actions"><Button type="submit" name="review" value="1" formNoValidate>预览工具变更</Button></div>
  </div>;
}

/** Enhance the native form without sending the catalog twice. A restored draft has already changed what is
 * checked, so the saved state is what the server rendered. */
export function readNativeFeishuToolTree(root: HTMLElement): { groups: FeishuGroup[]; draft: ReadonlySet<string> } {
  const list = (row: Element, selector: string) => Array.from(row.querySelectorAll(selector), node => node.textContent ?? "");
  const draft = new Set(Array.from(root.querySelectorAll<HTMLInputElement>("input:checked"), input => input.name.slice("tool.".length)));
  const groups = Array.from(root.querySelectorAll<HTMLElement>("[data-feishu-group]"), group => ({
    name: group.dataset.feishuGroup ?? "",
    title: group.dataset.feishuTitle ?? "",
    tools: Array.from(group.querySelectorAll<HTMLElement>("[data-feishu-choice]"), row => ({
      name: row.dataset.feishuChoice ?? "",
      title: row.dataset.feishuTitle ?? "",
      description: row.querySelector("[data-feishu-description]")?.textContent ?? undefined,
      docsUrl: row.querySelector<HTMLAnchorElement>("[data-feishu-doc]")?.href,
      scopes: list(row, "[data-feishu-scope]"),
      supplementalScopes: list(row, "[data-feishu-extra-scope]"),
      alternatives: row.dataset.feishuAlternatives === "true",
      writes: row.dataset.feishuWrites === "true",
      highRisk: row.dataset.feishuHighRisk === "true",
      authority: row.querySelector("[data-feishu-authority]")?.textContent ?? "",
      enabled: row.querySelector<HTMLInputElement>('input[type="checkbox"]')?.defaultChecked,
    })),
  }));
  return { groups, draft };
}

const ALL_DOMAINS = "";
const RESULT_LIMIT = 25;
const DOMAIN_ICONS = new Map([
  [ALL_DOMAINS, Grid3X3], ["hosted", Workflow], ["docx", FileText], ["wiki", BookOpen],
  ["bitable", Table2], ["calendar", CalendarDays], ["contact", ContactRound], ["im", MessagesSquare],
]);
const STATUS_OPTIONS = [
  ["all", "全部状态"], ["enabled", "已启用"], ["disabled", "未启用"], ["changed", "本次变更"], ["unavailable", "暂不可用"],
] as const;
type ToolStatus = typeof STATUS_OPTIONS[number][0];

/** Saved state decides the enabled filters; "changed" is the draft as it stood when the filter was chosen,
 * so a row does not vanish while it is being edited. */
function matchesStatus(tool: FeishuChoice, status: ToolStatus, changed: ReadonlySet<string>) {
  if (status === "all") return true;
  if (status === "unavailable") return tool.enabled === undefined;
  if (status === "changed") return changed.has(tool.name);
  return tool.enabled === (status === "enabled");
}

function ToolRow({ tool, checked, open, onOpen, onChecked }: {
  tool: FeishuChoice; checked?: boolean; open: boolean;
  onOpen: (open: boolean) => void; onChecked: (checked: boolean) => void;
}) {
  const titleId = useId();
  return <li className="feishu-tool-row" data-draft={checked !== undefined && checked !== tool.enabled || undefined}>
    <Collapsible open={open} onOpenChange={onOpen}>
      <div className="feishu-tool-line">
        {tool.enabled === undefined
          ? <Ban className="feishu-tool-unavailable-icon" aria-hidden="true"/>
          : <Checkbox id={`${titleId}-check`} aria-labelledby={titleId} checked={checked} onCheckedChange={value => onChecked(value === true)}/>}
        <ToolIdentity tool={tool} titleId={titleId} checked={checked} labelFor={tool.enabled === undefined ? undefined : `${titleId}-check`}/>
        <ToolFacts tool={tool}/>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="sm" aria-label={`${tool.title}的权限详情`}>
            权限 <ChevronDown aria-hidden="true"/>
          </Button>
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent><ToolDetails tool={tool}/></CollapsibleContent>
    </Collapsible>
  </li>;
}

export function FeishuChangeSummary({changes,review=false}:{changes:ReturnType<typeof feishuToolChanges>;review?:boolean}) {
  const counts:ReviewCount[]=[
    {label:"草稿已选",value:`${changes.selected} 项`},
    {label:"含高风险写入",value:`${changes.highRisk} 项`},
    {label:"新增",value:`${changes.added} 项`},
    {label:"关闭",value:`${changes.removed} 项`},
  ];
  if(review)return <ReviewCounts counts={counts}/>;
  return <span>{counts.map(({label,value},index)=><span key={label}>{index?" · ":""}
    <span data-review-label={label} data-review-value={value}>{label} {value}</span>
  </span>)}</span>;
}

const count = (value: number) => value.toLocaleString("zh-CN");

export function FeishuToolTree({ groups, draft }: { groups: FeishuGroup[]; draft: ReadonlySet<string> }) {
  const [search, setSearch] = useState("");
  const [browseDomain, setBrowseDomain] = useState(groups[0]?.name ?? ALL_DOMAINS);
  const [searchDomain, setSearchDomain] = useState(ALL_DOMAINS);
  const [status, setStatus] = useState<ToolStatus>("all");
  const [changedAtFilter, setChangedAtFilter] = useState<ReadonlySet<string>>(new Set());
  const [visibleCount, setVisibleCount] = useState(RESULT_LIMIT);
  const [openTool, setOpenTool] = useState<string>();
  const saved = useMemo(() => new Set(groups.flatMap(group => group.tools.filter(tool => tool.enabled).map(tool => tool.name))), [groups]);
  const [selected, setSelected] = useState(draft);
  const payload = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const selectableNames = useMemo(() => groups.flatMap(group => group.tools
    .filter(tool => tool.enabled !== undefined).map(tool => tool.name)), [groups]);
  useLayoutEffect(() => {
    const controls = payload.current;
    const form = controls?.closest("form");
    if (!controls || !form) return;
    const restore = () => setSelected(new Set(Array.from(
      controls.querySelectorAll<HTMLInputElement>("input:checked"), input => input.name.slice("tool.".length))));
    form.addEventListener("console:restore", restore);
    return () => form.removeEventListener("console:restore", restore);
  }, []);
  const query = search.trim().toLowerCase();
  const domain = query ? searchDomain : browseDomain;
  // Each matching group keeps every match, so a group's bulk choice covers matches outside the shown page.
  const matches = useMemo(() => groups.flatMap(group => {
    if (domain && group.name !== domain) return [];
    const entireDomainMatches = !query || [group.name, group.title].some(value => value.toLowerCase().includes(query));
    const tools = group.tools.filter(tool => matchesStatus(tool, status, changedAtFilter) &&
      (entireDomainMatches || [tool.name, tool.title, tool.description, ...tool.scopes, ...(tool.supplementalScopes ?? [])]
        .some(value => value?.toLowerCase().includes(query))));
    return tools.length ? [{ group, tools }] : [];
  }), [groups, domain, query, status, changedAtFilter]);
  const changes = useMemo(() => feishuToolChanges(groups.flatMap(group => group.tools), saved, selected), [groups, saved, selected]);
  const dirty = changes.added + changes.removed > 0;
  const total = selectableNames.length;
  const filtered = query !== "" || status !== "all";
  let remaining = visibleCount;
  const shown = matches.flatMap(({ group, tools }) => {
    if (remaining <= 0) return [];
    const visible = tools.slice(0, remaining);
    remaining -= visible.length;
    return [{ group, tools, visible }];
  });
  const matchCount = matches.reduce((sum, { tools }) => sum + tools.length, 0);

  function changeTools(tools: FeishuChoice[], checked: boolean) {
    setSelected(previous => {
      const next = new Set(previous);
      for (const tool of tools) {
        if (checked) next.add(tool.name);
        else next.delete(tool.name);
      }
      return next;
    });
  }
  function selectDomain(name: string) {
    if (query) setSearchDomain(name);
    else setBrowseDomain(name);
    setVisibleCount(RESULT_LIMIT);
    if (results.current && results.current.getBoundingClientRect().top < 0) results.current.scrollIntoView({ block: "start" });
  }
  const enabledIn = (tools: readonly FeishuChoice[]) => tools.filter(tool => selected.has(tool.name)).length;

  return <div className="feishu-tool-picker">
    <div className="feishu-tool-toolbar">
      <InputGroup>
        <InputGroupAddon><Search aria-hidden="true"/></InputGroupAddon>
        <InputGroupInput type="search" aria-label="搜索飞书工具" value={search} placeholder="搜索工具、业务域或应用权限"
          onChange={event => {
            const value = event.target.value;
            if (!query || !value.trim()) setSearchDomain(ALL_DOMAINS);
            setSearch(value);
            setVisibleCount(RESULT_LIMIT);
          }}
          onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}/>
      </InputGroup>
      <NativeSelect className="feishu-domain-picker" aria-label="业务域" value={domain} onChange={event => selectDomain(event.target.value)}>
        <NativeSelectOption value={ALL_DOMAINS}>全部工具 · {selected.size}/{total}</NativeSelectOption>
        {groups.map(group => <NativeSelectOption key={group.name} value={group.name}>{group.title} · {enabledIn(group.tools)}/{group.tools.length}</NativeSelectOption>)}
      </NativeSelect>
      <NativeSelect aria-label="工具状态" value={status} onChange={event => {
        const next = event.target.value as ToolStatus;
        if (next === "changed") {
          setChangedAtFilter(new Set(selectableNames.filter(name => selected.has(name) !== saved.has(name))));
          setBrowseDomain(ALL_DOMAINS);
          setSearchDomain(ALL_DOMAINS);
        }
        setStatus(next);
        setVisibleCount(RESULT_LIMIT);
      }}>
        {STATUS_OPTIONS.map(([value, label]) => <NativeSelectOption key={value} value={value}>{label}</NativeSelectOption>)}
      </NativeSelect>
      <p className="feishu-toolbar-summary">已选 <strong>{count(selected.size)}</strong> / {count(total)} · 含高风险写入 {changes.highRisk}</p>
    </div>
    <div ref={payload} hidden>
      {selectableNames.map(name => <input key={name} type="checkbox" name={`tool.${name}`} value="1" checked={selected.has(name)} readOnly/>)}
    </div>
    <div className="feishu-tool-workspace" ref={results}>
      <nav className="feishu-domain-list" aria-label="业务域">
        <button type="button" aria-current={!domain ? "true" : undefined} onClick={() => selectDomain(ALL_DOMAINS)}>
          <Grid3X3 aria-hidden="true"/><span>全部工具</span><span className="feishu-domain-count">{selected.size}/{total}</span>
        </button>
        {groups.map(group => {
          const Icon = DOMAIN_ICONS.get(group.name) ?? Folder;
          return <button type="button" key={group.name}
            aria-current={domain === group.name ? "true" : undefined} onClick={() => selectDomain(group.name)}>
            <Icon aria-hidden="true"/><span>{group.title}</span>
            <span className="feishu-domain-count">{enabledIn(group.tools)}/{group.tools.length}</span>
          </button>;
        })}
      </nav>
      <div className="feishu-tool-groups">
        <p className={matchCount ? "sr-only" : "feishu-empty-results"} role="status">{matchCount ? `${count(matchCount)} 项工具` : "没有匹配的工具。"}</p>
        {shown.map(({ group, tools, visible }) => {
          const selectable = tools.filter(tool => tool.enabled !== undefined);
          const on = selectable.filter(tool => selected.has(tool.name)).length;
          const bulk = on === 0 ? false : on === selectable.length ? true : "indeterminate";
          return <section key={group.name} className="feishu-tool-group" aria-label={group.title}>
            <header className="feishu-group-head">
              <h4>{group.title}</h4>
              <span className="caption">{group.tools.length} 项 · 已选 {enabledIn(group.tools)} 项{filtered ? ` · 匹配 ${tools.length} 项` : ""}</span>
              {selectable.length > 0 && <label className="feishu-bulk-choice">
                <Checkbox checked={bulk} onCheckedChange={value => changeTools(selectable, value === true)}/>
                全部启用 {selectable.length} 项
              </label>}
            </header>
            <div className="feishu-tool-columns" aria-hidden="true"><span/><span>工具</span><span>调用身份</span><span>读写</span><span/></div>
            <ul aria-label={`${group.title}的工具`} className="feishu-tool-results">
              {visible.map(tool => <ToolRow key={tool.name} tool={tool}
                checked={tool.enabled === undefined ? undefined : selected.has(tool.name)}
                open={openTool === tool.name} onOpen={open => setOpenTool(open ? tool.name : undefined)}
                onChecked={checked => changeTools([tool], checked)}/>)}
            </ul>
          </section>;
        })}
        {visibleCount < matchCount &&
          <div className="feishu-more-results"><Button type="button" variant="outline"
            onClick={() => setVisibleCount(value => value + RESULT_LIMIT)}>显示更多工具（还有 {matchCount - visibleCount} 项）</Button></div>}
      </div>
    </div>
    <div className="feishu-tool-actions" data-draft-state={dirty ? "" : undefined}>
      <p role="status" data-approval-summary="">{dirty ? <strong>未保存：</strong> : <span className="caption">没有未保存的更改。保存后，已授权的客户端刷新工具列表即可看到更新。</span>}
        <span hidden={!dirty}><FeishuChangeSummary changes={changes}/></span></p>
      {changes.addedHighRisk.length ? <details><summary>新增高风险写入（{changes.addedHighRisk.length}）</summary>
        <ul>{changes.addedHighRisk.map(name=><li key={name}><code data-approval-item="">{name}</code></li>)}</ul>
      </details> : null}
      <div>
        <Button type="button" variant="outline" data-discard-draft="" disabled={!dirty} onClick={() => setSelected(saved)}>放弃更改</Button>
        <Button type="submit" disabled={!dirty}>保存工具设置</Button>
      </div>
    </div>
  </div>;
}
