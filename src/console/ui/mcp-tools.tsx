import { useEffect, useMemo, useRef, useState } from "react";
import { isRecord } from "../../records";
import type { McpChoice, McpOperation } from "../../verification/mcp-types";
import { Button } from "./components/button";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogFooter,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogCancel,
  AlertDialogAction,
} from "./components/alert-dialog";
import { Input } from "./components/input";
import { NativeSelect, NativeSelectOption } from "./components/native-select";
import { McpDocumentation, searchText } from "./mcp-documentation";
import { StateWord } from "./state-word";

const outcomes = { success: "调用成功", failed: "调用失败", unknown: "结果尚未确认" } as const;

function risk(t: McpOperation) {
  return t.destructive ? "破坏性操作" : t.readOnly ? "应用标注为只读" : "可能更改数据";
}

function identity(choice: McpChoice) {
  const shortId = choice.connection.slice(-8);
  return choice.label.endsWith(" · " + shortId) ? choice.label : shortId + " · " + choice.label;
}

export function McpTools({ choices }: { choices: McpChoice[] }) {
  const [ready, enable] = useState(false);
  const [unknown, remember] = useState(new Map<string, string>());
  useEffect(() => enable(true), []);
  const [selected, select] = useState(choices[0]?.connection);
  const [busy, setBusy] = useState(false);
  const choice = choices.find((c) => c.connection === selected);
  return (
    <section className="sheet" aria-label="MCP 工具">
      <div className="sheet-head">
        <h2>应用与工具</h2>
      </div>
      {choice ? (
        <div className="sheet-body">
          <div className="catalog-form">
            个人订阅
            <NativeSelect
              aria-label="个人订阅"
              autoComplete="off"
              disabled={!ready || busy}
              value={selected}
              onChange={(e) => select(e.target.value)}
            >
              {choices.map((c) => (
                <NativeSelectOption key={c.connection} value={c.connection}>
                  {identity(c)}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </div>
          {ready ? (
            <Directory
              key={choice.connection}
              choice={choice}
              busy={busy}
              setBusy={setBusy}
              uncertain={unknown.get(choice.connection)}
              block={(name) => remember((prev) => new Map(prev).set(choice.connection, name))}
            />
          ) : (
            <p className="sub">加载后可发现工具。请启用 JavaScript。</p>
          )}
        </div>
      ) : (
        <p className="sheet-body">请先绑定有效的个人订阅密钥。</p>
      )}
    </section>
  );
}

function Directory({
  choice,
  busy,
  setBusy,
  uncertain,
  block,
}: {
  choice: McpChoice;
  busy: boolean;
  setBusy: (value: boolean) => void;
  uncertain?: string;
  block: (name: string) => void;
}) {
  const [tools, setTools] = useState<McpOperation[]>();
  const [message, say] = useState("");
  const [query, search] = useState("");
  const [group, filter] = useState("");
  const [accounts, choose] = useState(new Map<string, string>());
  const [active, open] = useState("");
  const [args, edit] = useState("{}");
  const [confirm, review] = useState(false);
  const verify = useRef<HTMLButtonElement>(null);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const [page, showPage] = useState(0);
  const index = useMemo(() => tools?.map(searchText), [tools]);
  const term = query.trim().toLowerCase();
  const matches = tools?.filter((_, i) => !term || index?.[i]?.includes(term)) ?? [];
  const groups = new Map<string, { name: string; count: number }>();
  for (const t of matches) {
    const row = groups.get(t.group);
    if (row) row.count++;
    else groups.set(t.group, { name: t.connector, count: 1 });
  }
  const visible = matches.filter((t) => t.group === group);
  const selected = visible.find((t) => t.id === active);
  const account = selected?.accounts?.find((a) => a.id === accounts.get(selected.id));
  const latest = account?.latest ?? selected?.latest;
  const size = 25;
  const heading = useRef<HTMLHeadingElement>(null);
  function browse(next: string, id = "", number = 0) {
    reset(id);
    filter(next);
    showPage(number);
    heading.current?.focus();
  }
  function reset(id = "") {
    open(id);
    edit("{}");
    review(false);
    say("");
  }
  async function run(tool?: McpOperation) {
    if (
      pending.current ||
      (tool && uncertain) ||
      document.querySelector("main[data-console-writes-blocked],[data-console-authority-pending]")
    )
      return;
    const handle = tool?.accounts ? accounts.get(tool.id) : tool?.id;
    let input: unknown;
    if (tool) {
      try {
        input = JSON.parse(args);
      } catch {
        input = null;
      }
      if (
        !handle ||
        !isRecord(input) ||
        Object.hasOwn(input, "link_id") ||
        tool.required.some((k) => !Object.hasOwn(input as object, k))
      ) {
        say("请填写 JSON 对象，包含全部必填参数。");
        return;
      }
      if (JSON.stringify(input).length > 32768) {
        say("参数最多 32768 个字符。");
        return;
      }
      if (!confirm) {
        review(true);
        say("");
        return;
      }
    }
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    if (!tool) reset();
    say(tool ? "正在调用工具……" : "正在读取应用与工具……");
    try {
      const response = await fetch("/me/verification", {
        method: "POST",
        cache: "no-store",
        redirect: "error",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({
          action: tool ? "mcp.call" : "mcp.list",
          connection: choice.connection,
          generation: choice.generation,
          confirm: true,
          ...(tool ? { tool: handle, arguments: input, execute: true } : {}),
        }),
      });
      if (controller.signal.aborted) return;
      if (!response.ok) {
        if (tool && [401, 403].includes(response.status)) block(tool.name);
        if ([401, 403, 409].includes(response.status)) {
          setTools(undefined);
          say(
            response.status === 401
              ? "登录已失效，请重新登录。"
              : response.status === 403
                ? "当前订阅或密钥不可用，请检查授权。"
                : "工具或参数已变化，请重新发现工具。",
          );
          return;
        }
        if ([402, 429].includes(response.status)) {
          say("请检查额度和请求频率后重试。");
          return;
        }
        throw new Error();
      }
      const result = (await response.json()) as {
        tools?: McpOperation[];
        id?: string;
        latest?: McpOperation["latest"];
      };
      if (controller.signal.aborted) return;
      if (tool) {
        if (result.id !== handle || !result.latest) throw new Error();
        setTools((rows) =>
          rows?.map((t) =>
            t.id !== tool.id
              ? t
              : t.accounts
                ? { ...t, accounts: t.accounts.map((a) => (a.id === handle ? { ...a, latest: result.latest } : a)) }
                : { ...t, latest: result.latest },
          ),
        );
        if (result.latest.outcome === "unknown") {
          block(tool.name);
          say("");
        } else say(tool.name + " · " + outcomes[result.latest.outcome]);
      } else {
        if (!Array.isArray(result.tools)) throw new Error();
        reset();
        choose(new Map());
        filter("");
        showPage(0);
        search("");
        setTools(result.tools);
      }
    } catch {
      if (controller.signal.aborted) return;
      if (tool) {
        block(tool.name);
        say("");
      } else {
        setTools(undefined);
        say("读取工具失败，请检查连接后重试。");
      }
    } finally {
      if (!controller.signal.aborted) {
        review(false);
        setBusy(false);
        pending.current = null;
      }
    }
  }
  return (
    <>
      <div className="catalog-form" data-mcp-active={tools || busy || uncertain ? "" : undefined}>
        <Button type="button" variant={tools ? "outline" : "default"} disabled={busy} onClick={() => void run()}>
          {tools ? "刷新工具" : "发现工具"}
        </Button>
        <span className="sub">发现通常消耗 3 额度，验证通常消耗 4 额度。每多一页加 1 额度。</span>
      </div>
      {uncertain ? (
        <p role="alert">{uncertain} 结果尚未确认。请先到应用核对，勿重复调用。核对后请重新打开页面。</p>
      ) : null}
      {message && (!active || !tools) ? <p role="status">{message}</p> : null}
      {tools ? (
        <>
          <div className="mcp-tools">
            {group ? (
              <div className="catalog-form">
                <Button variant="ghost" disabled={busy} onClick={() => browse("")}>
                  全部应用
                </Button>
                {selected ? (
                  <Button variant="ghost" disabled={busy} onClick={() => browse(group, "", page)}>
                    {selected.connector}
                  </Button>
                ) : null}
              </div>
            ) : null}
            <h3 tabIndex={-1} ref={heading}>
              {selected?.name ?? (group ? tools.find((t) => t.group === group)?.connector : "应用目录")}
            </h3>
            {!selected ? (
              <>
                <Input
                  type="search"
                  aria-label="查找工具"
                  placeholder={group ? "查找工具、说明或参数" : "查找应用或工具"}
                  value={query}
                  disabled={busy}
                  onChange={(e) => {
                    search(e.target.value);
                    showPage(0);
                  }}
                />
                {!tools.length ? (
                  <p>此订阅没有返回工具。</p>
                ) : !(group ? visible.length : groups.size) ? (
                  <Button variant="outline" disabled={busy} onClick={() => search("")}>
                    没有匹配项，清除搜索
                  </Button>
                ) : !group ? (
                  <>
                    <p className="sub">
                      {groups.size} 个应用 · {matches.length} 个工具
                    </p>
                    <table className="ledger">
                      <thead>
                        <tr>
                          <th scope="col">应用</th>
                          <th scope="col" className="num">工具数</th>
                        </tr>
                      </thead>
                      <tbody>
                        {Array.from(groups, ([id, row]) => (
                          <tr key={id}>
                            <td data-phone="wide">
                              <button className="link" disabled={busy} onClick={() => browse(id)}>
                                {row.name}
                              </button>
                            </td>
                            <td className="num" data-label="工具数">
                              {row.count}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                ) : (
                  <>
                    <table className="ledger">
                      <thead>
                        <tr>
                          <th scope="col">工具</th>
                          <th scope="col">操作提示</th>
                          <th scope="col">验证结果</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visible.slice(page * size, (page + 1) * size).map((t) => {
                          const latest = t.accounts?.find((a) => a.id === accounts.get(t.id))?.latest ?? t.latest;
                          return (
                            <tr key={t.id}>
                              <td data-phone="wide">
                                <button className="link" disabled={busy} onClick={() => browse(group, t.id, page)}>
                                  {t.name}
                                </button>
                                {t.documentation.title ? <div className="sub">{t.documentation.title}</div> : null}
                              </td>
                              <td data-label="操作提示">{t.ambiguous ? "同名工具，无法调用" : risk(t)}</td>
                              <td data-label="验证结果">
                                {uncertain === t.name ? (
                                  "结果尚未确认"
                                ) : latest ? (
                                  <StateWord
                                    tone={
                                      latest.outcome === "success" ? "ok" : latest.outcome === "failed" ? "bad" : "warn"
                                    }
                                    label={outcomes[latest.outcome]}
                                  />
                                ) : t.accounts ? (
                                  "选择关联账号"
                                ) : (
                                  "未验证"
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    <div className="catalog-form">
                      <span>
                        第 {page + 1} / {Math.ceil(visible.length / size)} 页 · {visible.length} 个工具
                      </span>
                      {visible.length > size ? (
                        <>
                          <Button
                            variant="outline"
                            disabled={busy || !page}
                            onClick={() => browse(group, "", page - 1)}
                          >
                            上一页
                          </Button>
                          <Button
                            variant="outline"
                            disabled={busy || (page + 1) * size >= visible.length}
                            onClick={() => browse(group, "", page + 1)}
                          >
                            下一页
                          </Button>
                        </>
                      ) : null}
                    </div>
                  </>
                )}
              </>
            ) : (
              <div key={selected.id} className="mcp-tools">
                <McpDocumentation tool={selected} />
                {selected.accounts ? (
                  <div className="catalog-form">
                    关联账号
                    <NativeSelect
                      aria-label="关联账号"
                      disabled={busy || confirm}
                      value={account?.id ?? ""}
                      onChange={(e) => {
                        reset(selected.id);
                        choose(new Map(accounts).set(selected.id, e.target.value));
                      }}
                    >
                      <NativeSelectOption value="">
                        {selected.accounts.length ? "请选择账号" : "没有可用账号"}
                      </NativeSelectOption>
                      {selected.accounts.map((a) => (
                        <NativeSelectOption key={a.id} value={a.id}>
                          {a.label} · {a.latest ? outcomes[a.latest.outcome] : "未验证"}
                        </NativeSelectOption>
                      ))}
                    </NativeSelect>
                  </div>
                ) : null}
                {latest ? (
                  <p>
                    {outcomes[latest.outcome]} · 上次验证时间 {new Date(latest.started).toLocaleString()}
                  </p>
                ) : null}
                {selected.ambiguous ? (
                  <p>上游返回了同名工具，无法唯一选择。</p>
                ) : (
                  <>
                    <label>
                      调用参数（JSON）
                      <textarea
                        rows={4}
                        className="mono"
                        value={args}
                        autoComplete="off"
                        spellCheck={false}
                        readOnly={busy || confirm}
                        onChange={(e) => edit(e.target.value)}
                      />
                    </label>
                    <p>{risk(selected)}。验证会实际执行，只显示调用状态。</p>
                    <div className="catalog-form">
                      <Button
                        type="button"
                        ref={verify}
                        disabled={busy || !!uncertain || (!!selected.accounts && !account)}
                        onClick={() => void run(selected)}
                      >
                        在线验证
                      </Button>
                    </div>
                    <AlertDialog open={confirm} onOpenChange={review}>
                      <AlertDialogContent
                        onCloseAutoFocus={(e) => {
                          e.preventDefault();
                          verify.current?.focus();
                        }}
                      >
                        <AlertDialogHeader>
                          <AlertDialogTitle>执行一次工具调用？</AlertDialogTitle>
                          <AlertDialogDescription asChild>
                            <div>
                              <p>
                                通过 {identity(choice)} {account?.label} 执行 {selected.name}。
                              </p>
                              <p className="confirmation-details">
                                {risk(selected)}。调用会消耗额度，可能发送信息或产生费用。
                              </p>
                            </div>
                          </AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>取消</AlertDialogCancel>
                          <AlertDialogAction
                            variant={selected.destructive ? "danger" : "default"}
                            onClick={() => void run(selected)}
                          >
                            确认执行一次
                          </AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                    {message ? <p role="status">{message}</p> : null}
                  </>
                )}
              </div>
            )}
          </div>
        </>
      ) : null}
    </>
  );
}
