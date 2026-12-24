import { ReviewCounts, type ReviewCount } from "./review-counts";
import {feishuToolChanges} from "../feishu-tool-changes";
import { useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { formatNumber } from "../format";
import { Button } from "./components/button";
import { Checkbox } from "./components/checkbox";
import { Icon } from "./icon";
import { StateWord } from "./state-word";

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
  return tool.description.replace(/^\[Feishu\/Lark\]-/, "").split("-").at(-1)?.trim().replace(/^此接口用于/, "").replace(/。$/, "") || undefined;
}

function ToolDetails({ tool }: { tool: FeishuChoice }) {
  return <div className="feishu-tool-permissions">
    {tool.description && <p data-feishu-description="">{tool.description}</p>}
    <div>
      <p className="sub">{tool.scopes.length
        ? tool.alternatives ? "所需应用权限（任选一项）" : "所需应用权限"
        : "官方权限目录暂无此项记录"}</p>
      <div className="feishu-scope-list">{tool.scopes.map(scope =>
        <code className="mono" data-feishu-scope="" key={scope}>{scope}</code>)}</div>
    </div>
    {tool.supplementalScopes?.length ? <div>
      <p className="sub">知识库链接可能需要</p>
      <div className="feishu-scope-list">{tool.supplementalScopes.map(scope =>
        <code className="mono" data-feishu-extra-scope="" key={scope}>{scope}</code>)}</div>
    </div> : null}
    {tool.docsUrl && <p><a data-feishu-doc="" href={tool.docsUrl} target="_blank" rel="noreferrer">飞书 API 文档</a></p>}
  </div>;
}

/** What a tool does, then its identifier; one without a summary is named by its identifier alone. */
function ToolIdentity({ tool, titleId, checked, labelFor }: {
  tool: FeishuChoice; titleId: string; checked?: boolean; labelFor?: string;
}) {
  const named = tool.title !== tool.name;
  const summary = named ? tool.title : toolSummary(tool);
  const draft = checked !== undefined && checked !== tool.enabled ? <strong className="feishu-tool-draft">{checked ? "新增" : "关闭"}</strong> : null;
  const content = <>
    {summary ? <span><span id={named ? titleId : undefined}>{summary}</span>{draft}</span> : draft}
    <code id={named ? undefined : titleId} className={summary ? "sub mono" : "mono"}>{tool.name}</code>
    {tool.enabled === undefined ? <span className="sub" data-feishu-authority="">{tool.authority}</span> : null}
  </>;
  return labelFor ? <label className="feishu-tool-identity" htmlFor={labelFor}>{content}</label>
    : <span className="feishu-tool-identity">{content}</span>;
}

/** Reading is expected; a high-risk write just added is what the administrator is about to allow. */
function ToolAccess({ tool, added = false }: { tool: FeishuChoice; added?: boolean }) {
  if (tool.enabled === undefined) return null;
  if (tool.highRisk) return added ? <StateWord tone="warn" label="高风险写入" /> : <>高风险写入</>;
  return tool.writes ? <>写入</> : <span className="quiet">只读</span>;
}

const enabledLine = (enabled: number, total: number) => `已启用 ${formatNumber(enabled)} / ${formatNumber(total)}`;

function NativeToolRow({ tool }: { tool: FeishuChoice }) {
  const titleId = useId();
  return <li data-feishu-choice={tool.name} data-feishu-title={tool.title}
    data-feishu-alternatives={tool.alternatives || undefined} data-feishu-writes={tool.writes || undefined} data-feishu-high-risk={tool.highRisk || undefined}>
    <div className="feishu-tool-line">
      {tool.enabled !== undefined
        ? <input id={`${titleId}-check`} type="checkbox" aria-labelledby={titleId} name={`tool.${tool.name}`} value="1" defaultChecked={tool.enabled}/>
        : <span/>}
      <ToolIdentity tool={tool} titleId={titleId} labelFor={tool.enabled === undefined ? undefined : `${titleId}-check`}/>
      {tool.enabled === undefined ? null : <span className="quiet" data-feishu-authority="">{tool.authority}</span>}
      <span><ToolAccess tool={tool}/></span>
    </div>
    <details className="feishu-native-details">
      <summary className="link">权限</summary>
      <ToolDetails tool={tool}/>
    </details>
  </li>;
}

export function NativeFeishuToolTree({ groups }: { groups: FeishuGroup[] }) {
  return <div data-feishu-tool-tree=""><div className="sheet">
    {groups.map((group, index) => <details key={group.name} open={index === 0} className="feishu-native-domain"
      data-feishu-group={group.name} data-feishu-title={group.title}>
      <summary><Icon name="expand"/><span className="name">{group.title}</span><span className="quiet">{enabledLine(group.tools.filter(tool => tool.enabled).length, group.tools.length)}</span></summary>
      <ul>{group.tools.map(tool => <NativeToolRow key={tool.name} tool={tool}/>)}</ul>
    </details>)}
    <div className="sheet-foot"><Button type="submit" name="review" value="1" formNoValidate>预览工具变更</Button></div>
  </div></div>;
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

const DOMAIN_LIMIT = 25;
const TOOL_FILTERS = [
  ["enabled", "已启用"], ["changed", "本次变更"], ["disabled", "未启用"], ["unavailable", "暂不可用"], ["all", "全部"],
] as const;
type ToolFilter = typeof TOOL_FILTERS[number][0];

function ToolRow({ tool, checked, open, onOpen, onChecked }: {
  tool: FeishuChoice; checked?: boolean; open: boolean;
  onOpen: () => void; onChecked: (checked: boolean) => void;
}) {
  const titleId = useId();
  const selectable = tool.enabled !== undefined;
  return <tr data-feishu-tool={tool.name} data-draft={checked !== undefined && checked !== tool.enabled || undefined}>
    <th scope="row"><div className="feishu-tool-choice">
      {selectable ? <Checkbox id={`${titleId}-check`} aria-labelledby={titleId} checked={checked} onCheckedChange={value => onChecked(value === true)}/> : <span/>}
      <ToolIdentity tool={tool} titleId={titleId} checked={checked} labelFor={selectable ? `${titleId}-check` : undefined}/>
      {/* An opened detail keeps the page's background read from replacing it. */}
      {open ? <div id={`${titleId}-details`} data-slot="collapsible-content" data-state="open"><ToolDetails tool={tool}/></div> : null}
    </div></th>
    <td>{selectable ? <span className="quiet" data-feishu-authority="">{tool.authority}</span> : null}</td>
    <td>{selectable ? <ToolAccess tool={tool} added={checked === true && !tool.enabled}/> : null}</td>
    <td className="act" data-phone="top"><button className="link" type="button" aria-expanded={open} aria-controls={open ? `${titleId}-details` : undefined} aria-label={`${tool.title}的权限详情`} onClick={onOpen}>权限</button></td>
  </tr>;
}

export function FeishuChangeSummary({changes,review=false}:{changes:ReturnType<typeof feishuToolChanges>;review?:boolean}) {
  const counts=[
    {label:"新增",value:`${changes.added} 项`},
    {label:"关闭",value:`${changes.removed} 项`},
    {label:"保存后共启用",value:`${changes.selected} 项`},
    {label:"其中高风险写入",value:`${changes.highRisk} 项`},
  ] satisfies ReviewCount[];
  if(review)return <ReviewCounts counts={counts}/>;
  const [added,removed,selected,highRisk]=counts.map(({label,value})=>({"data-review-label":label,"data-review-value":value}));
  return <><span {...added}>新增 {formatNumber(changes.added)} 项</span>，<span {...removed}>关闭 {formatNumber(changes.removed)} 项</span>。<span {...selected}>保存后共启用 {formatNumber(changes.selected)} 项</span>，<span {...highRisk}>其中 {formatNumber(changes.highRisk)} 项是高风险写入</span>。</>;
}

export function FeishuToolTree({ groups, draft }: { groups: FeishuGroup[]; draft: ReadonlySet<string> }) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState<ToolFilter>("enabled");
  const saved = useMemo(() => new Set(groups.flatMap(group => group.tools.filter(tool => tool.enabled).map(tool => tool.name))), [groups]);
  const [selected, setSelected] = useState(draft);
  // The changes as they stood when the filter was chosen: a row does not vanish while it is being edited.
  const [changedAtFilter, setChangedAtFilter] = useState<ReadonlySet<string>>(new Set());
  // A short list opens whole; a long one starts as its domains. What the reader opens or closes then holds.
  const [listed, setListed] = useState(() => new Set([...saved, ...draft]).size <= DOMAIN_LIMIT);
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [limits, setLimits] = useState<ReadonlyMap<string, number>>(new Map());
  const [openTool, setOpenTool] = useState<string>();
  const payload = useRef<HTMLDivElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const selectable = useMemo(() => groups.flatMap(group => group.tools).filter(tool => tool.enabled !== undefined), [groups]);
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
  // Each filter keeps what is saved and what is being changed, so both ways of an edit stay in sight.
  const shows = (tool: FeishuChoice): boolean => {
    const { name, enabled } = tool, on = selected.has(name);
    switch (filter) {
      case "all": return true;
      case "unavailable": return enabled === undefined;
      case "changed": return enabled !== undefined && (changedAtFilter.has(name) || on !== enabled);
      case "disabled": return enabled !== undefined && !(enabled && on);
      case "enabled": return enabled === true || on;
    }
  };
  const matches = groups.flatMap(group => {
    const domainMatches = !query || [group.name, group.title].some(value => value.toLowerCase().includes(query));
    const tools = group.tools.filter(tool => shows(tool) &&
      (domainMatches || [tool.name, tool.title, tool.description, ...tool.scopes, ...(tool.supplementalScopes ?? [])]
        .some(value => value?.toLowerCase().includes(query))));
    return tools.length ? [{ group, tools }] : [];
  });
  const changes = useMemo(() => feishuToolChanges(groups.flatMap(group => group.tools), saved, selected), [groups, saved, selected]);
  const dirty = changes.added + changes.removed > 0;
  const total = groups.reduce((sum, group) => sum + group.tools.length, 0);
  const counts: Record<ToolFilter, number> = { enabled: selected.size, changed: changes.added + changes.removed, disabled: selectable.length - selected.size, unavailable: total - selectable.length, all: total };
  // What is enabled is each domain's own line; any narrower list says how much of a closed domain it holds.
  const narrowed = query !== "" || filter !== "enabled" && filter !== "all";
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
  function reopen(open: boolean) {
    setListed(open);
    setToggled(new Map());
    setLimits(new Map());
  }
  function chooseFilter(next: ToolFilter) {
    const changed = new Set(selectable.filter(tool => selected.has(tool.name) !== tool.enabled).map(tool => tool.name));
    setChangedAtFilter(changed);
    setFilter(next);
    reopen(next === "changed" ? changed.size <= DOMAIN_LIMIT : next === "enabled" && new Set([...saved, ...selected]).size <= DOMAIN_LIMIT);
  }

  return <div className="tool-page">
    <div className="toolbar">
      <div className="filters" role="group" aria-label="筛选工具">{TOOL_FILTERS.map(([value, label]) =>
        <button key={value} type="button" data-choice={value} aria-pressed={filter === value} onClick={() => chooseFilter(value)}>{label} <span>{formatNumber(counts[value])}</span></button>)}</div>
      <label className="search end"><Icon name="search"/><input ref={searchField} type="search" aria-label="查找飞书工具" placeholder="工具、业务域或应用权限" value={search}
        onChange={event => { setSearch(event.target.value); setToggled(new Map()); setLimits(new Map()); }}
        onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }}/></label>
    </div>
    <div ref={payload} hidden>
      {selectable.map(({ name }) => <input key={name} type="checkbox" name={`tool.${name}`} value="1" checked={selected.has(name)} readOnly/>)}
    </div>
    <div className="sheet">
      <p className={matchCount ? "sr-only" : "sheet-body quiet"} role="status">{matchCount ? `${formatNumber(matchCount)} 项工具` : filter === "changed" && !query ? "还没有更改。" : filter === "enabled" && !query ? "还没有启用任何工具。" : "没有匹配的工具。"}</p>
      {matchCount ? <table className="ledger feishu-tools">
        <thead><tr><th scope="col">工具</th><th scope="col">调用身份</th><th scope="col">读写</th><th scope="col" aria-label="操作"/></tr></thead>
        {matches.map(({ group, tools }) => {
          const open = toggled.get(group.name) ?? (query !== "" || listed);
          const choices = tools.filter(tool => tool.enabled !== undefined);
          const on = choices.filter(tool => selected.has(tool.name)).length;
          const close = filter === "enabled" ? on > 0 : on === choices.length;
          const highRisk = group.tools.filter(tool => tool.highRisk && selected.has(tool.name)).length;
          const limit = limits.get(group.name) ?? DOMAIN_LIMIT;
          return <tbody key={group.name} data-feishu-domain={group.name}>
            <tr>
              <th scope="row"><button className="feishu-domain" type="button" aria-expanded={open} onClick={() => setToggled(previous => new Map(previous).set(group.name, !open))}>
                <Icon name="expand"/><span className="feishu-domain-line"><span className="name">{group.title}</span><span className="quiet">{enabledLine(group.tools.filter(tool => selected.has(tool.name)).length, group.tools.length)}{narrowed && !open ? `，匹配 ${formatNumber(tools.length)} 项` : null}</span></span></button></th>
              <td/>
              <td data-phone="wide">{!open && highRisk ? `${formatNumber(highRisk)} 项高风险写入` : null}</td>
              <td className="act" data-phone="top">{open && choices.length ? <button className="link" type="button" aria-label={`${close ? "全部关闭" : `全部启用 ${choices.length} 项`}：${group.title}`}
                onClick={() => changeTools(choices, !close)}>{close ? "全部关闭" : `全部启用 ${formatNumber(choices.length)} 项`}</button> : null}</td>
            </tr>
            {open ? tools.slice(0, limit).map(tool => <ToolRow key={tool.name} tool={tool}
              checked={tool.enabled === undefined ? undefined : selected.has(tool.name)}
              open={openTool === tool.name} onOpen={() => setOpenTool(openTool === tool.name ? undefined : tool.name)}
              onChecked={checked => changeTools([tool], checked)}/>) : null}
            {open && tools.length > limit ? <tr><td colSpan={4} data-phone="wide"><button className="link" type="button"
              onClick={() => setLimits(previous => new Map(previous).set(group.name, limit + DOMAIN_LIMIT))}>再显示 {formatNumber(Math.min(DOMAIN_LIMIT, tools.length - limit))} 项（还有 {formatNumber(tools.length - limit)} 项）</button></td></tr> : null}
          </tbody>;
        })}
      </table> : null}
      {dirty ? null : <p className="sheet-foot">已授权的客户端刷新工具列表后就能看到更新。</p>}
      {/* The bar stays mounted: the draft store reads its state and answers its discard button. */}
      <div className="sheet-foot draft" data-draft-state="" hidden={!dirty}>
        <div className="feishu-draft"><p role="status" data-approval-summary=""><FeishuChangeSummary changes={changes}/></p>
          <p className="sub">已授权的客户端刷新工具列表后就能看到更新。</p>
          {/* The confirmation names each high-risk tool this draft adds. */}
          <ul hidden>{changes.addedHighRisk.map(name => <li key={name} data-approval-item="">{name}</li>)}</ul></div>
        <div className="toolbar">
          <Button type="button" variant="ghost" data-discard-draft="" onClick={() => { setSelected(saved); searchField.current?.focus(); }}>放弃更改</Button>
          <Button type="submit" disabled={!dirty}>保存工具设置</Button>
        </div>
      </div>
    </div>
  </div>;
}
