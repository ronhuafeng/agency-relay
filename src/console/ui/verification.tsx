import { useEffect, useId, useRef, useState } from "react";
import { UPSTREAMS, type UpstreamId } from "../../plans/upstreams";
import { Badge } from "./components/badge";
import { Button } from "./components/button";
import { Input } from "./components/input";
import { Label } from "./components/label";
import { NativeSelect, NativeSelectOption } from "./components/native-select";
import { RadioGroup, RadioGroupItem } from "./components/radio-group";
import { Icon, type IconName } from "./icon";
import { useEnhanced } from "./use-enhanced";

interface RecordRow {
  operation: string;
  upstream: string;
  connection: string;
  generation: string;
  revision: string;
  outcome: string;
  started: number;
  finished: number | null;
  status: number | null;
  colo: string;
  egress: string;
}
interface Data {
  choices: { connection: string; kind: string; label: string; grant: string; generation: string }[];
  history: RecordRow[];
  origins: {
    id: string;
    seq: number;
    /** The egress HTTP to this origin uses now. */
    egress: "proxy" | "direct";
    /** When the latest stored change reaches every request; null while the table default was never changed. */
    settledAt: number | null;
    traffic: { egress: string; total: number; ok: number }[];
  }[];
  items: {
    id: string;
    label: string;
    ref: string;
    upstream: UpstreamId | null;
    egress: string | null;
    route: null | {
      grant: string;
      personal: boolean;
      path: string;
      aliases: string[];
      reason: string | null;
      revision: string;
      scenario?: string;
    };
  }[];
}
const reasons: Record<string, string> = {
  running: "验证中",
  timeout: "超时",
  conditions: "需要条件，请检查授权或额度",
  invalid: "返回内容不可用",
  edge: "边缘拦截",
  reached: "已到达应用",
  success: "已验证",
  denied: "上游拒绝",
  transport: "请求失败",
};
const name = (value: string) => (value === "direct" ? "直连" : "代理");
/** Stable state hooks; the displayed words are free copy. */
const STATE_CODE: Record<string, string> = {
  未验证: "unverified",
  验证中: "running",
  已验证: "verified",
  验证未通过: "failed",
  需要条件: "conditions",
};
/** Display word, badge tone and glyph per state; an unimplemented entry shows 尚未接入 instead of its verification state. */
const BADGE: Record<string, { tone?: "ok" | "bad"; icon: IconName }> = {
  未验证: { icon: "untested" },
  验证中: { icon: "pending" },
  已验证: { tone: "ok", icon: "check" },
  验证未通过: { tone: "bad", icon: "close" },
  需要条件: { icon: "locked" },
  尚未接入: { icon: "unavailable" },
};
/** State filter choices; a running check stays under 未验证 so it does not vanish mid-check. */
const FILTERS = [
  ["all", "全部"],
  ["unverified", "未验证"],
  ["verified", "已验证"],
  ["failed", "验证未通过"],
  ["conditions", "需要条件"],
  ["missing", "尚未接入"],
] as const;
type Filter = (typeof FILTERS)[number][0];
const PAGE = 20;
const METHOD = /^(GET|POST|PUT|PATCH|DELETE|websocket)$/;
/** Splits a reference such as "openai/codex GET /path" into its source, method and path; RPC names keep the whole text. */
function split(ref: string) {
  const parts = ref.trim().split(/\s+/);
  const at = parts.findIndex((part, index) => index < 2 && METHOD.test(part));
  if (at < 0) return { source: "", method: "", path: parts.join(" ") };
  return {
    source: parts.slice(0, at).join(" "),
    method: parts[at] === "websocket" ? "WebSocket" : parts[at]!,
    path: parts.slice(at + 1).join(" "),
  };
}
const stamp = (time: number) => new Date(time).toLocaleString("zh-CN");
function describe(r?: RecordRow) {
  return r
    ? [
        reasons[r.outcome],
        r.status && "HTTP " + r.status,
        r.finished && r.finished - r.started + " ms",
        r.colo,
        stamp(r.started),
      ]
        .filter(Boolean)
        .join(" · ")
    : "尚无记录";
}
export function Verification({ upstream }: { upstream?: UpstreamId }) {
  const enhanced = useEnhanced();
  const opener = useRef<HTMLElement | null>(null);
  function promptFor(button:HTMLElement,value: { text: string; body: Record<string, unknown> }) {
    opener.current = button;
    ask(value);
  }
  const [data, setData] = useState<Data>();
  const [choice, select] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [filter, search] = useState("");
  const [only, setOnly] = useState<Filter>("all");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);
  const [confirm, ask] = useState<{ text: string; body: Record<string, unknown> }>();
  async function load(body?: Record<string, unknown>) {
    if (busy) return;
    ask(undefined);
    setBusy(String(body?.operation ?? body?.action ?? "read"));
    setMessage("");
    setFailed(false);
    try {
      const url = "/me/verification";
      if (body) {
        const result = await fetch(url, {
          method: "POST",
          redirect: "error",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...body, confirm: true }),
        });
        if (!result.ok) {
          setFailed(true);
          setMessage(result.status === 429 ? "请求过于频繁，请稍后刷新。" : "操作未完成，请刷新并检查权限。");
          return;
        }
      }
      const result = await fetch(url, {
        cache: "no-store",
        redirect: "error",
        headers: { Accept: "application/json" },
      });
      if (!result.ok) throw Error();
      const value = (await result.json()) as Data;
      if (!Array.isArray(value.items)) throw Error();
      setData(value);
      if (body?.action === "restore" || body?.action === "switch")
        setMessage("已保存。15 秒内生效，请刷新页面查看路由详情。");
    } catch {
      setFailed(true);
      setMessage("无法确认最新状态，请先刷新记录。");
    } finally {
      setBusy("");
    }
  }
  const c = data?.choices.find((v) => v.connection + "|" + v.grant === choice);
  const binding = { connection: c?.connection, generation: c?.generation };
  const u = upstream && UPSTREAMS[upstream];
  const origin = data?.origins.find((o) => o.id === upstream);
  const current = origin?.egress;
  const settling = origin?.settledAt != null && origin.settledAt > Date.now();
  const rows = (["direct", "proxy"] as const).map((egress) => {
    const last = data?.history.filter((r) => r.upstream === upstream && r.egress === egress);
    const traffic = origin?.traffic.filter((t) => t.egress === egress) ?? [];
    const total = traffic.reduce((n, t) => n + t.total, 0);
    const ok = traffic.reduce((n, t) => n + t.ok, 0);
    const l2 = last?.find(
      (r) => r.operation === "L2" && c && r.connection === c.connection && r.generation === c.generation,
    );
    const text =
      name(egress) +
      " · 近 24 小时真实请求 " +
      (total ? ok + "/" + total + " 成功" : "尚无记录") +
      " · L1 " +
      describe(last?.find((r) => r.operation === "L1")) +
      " · L2 " +
      describe(l2);
    return { egress, text };
  });
  const items = data?.items.filter((i) => !upstream || i.upstream === upstream) ?? [];
  const models = items.find((i) => i.id.endsWith(".models") && i.route?.scenario && i.route.grant === c?.grant);
  // Upstreams in their declared order, then entries without a relay entry; families keep catalog order.
  const rank = (i: Data["items"][number]) => {
    const at = i.upstream ? Object.keys(UPSTREAMS).indexOf(i.upstream) : -1;
    return at < 0 ? Object.keys(UPSTREAMS).length : at;
  };
  const familyOf = (i: Data["items"][number]) => (i.upstream ?? "") + "|" + i.label;
  const firstOf = new Map<string, number>();
  items.forEach((i, index) => {
    if (!firstOf.has(familyOf(i))) firstOf.set(familyOf(i), index);
  });
  const ordered = items
    .map((i, index) => ({ i, index }))
    .sort((a, b) => rank(a.i) - rank(b.i) || firstOf.get(familyOf(a.i))! - firstOf.get(familyOf(b.i))! || a.index - b.index)
    .map(({ i }) => i);
  const states = ordered
    .map((i) => {
      const evidence =
        data?.history.filter(
          (r) => r.operation === i.id && r.connection === c?.connection && r.upstream === i.upstream,
        ) ?? [];
      const matched = evidence.filter(
        (r) => r.generation === c?.generation && r.egress === i.egress && r.revision === i.route?.revision,
      );
      const latest = matched[0];
      const reason =
        i.route?.reason ??
        (i.route && (i.route.grant !== c?.grant || (i.route.personal && c?.kind !== "personal"))
          ? "选择已绑定相应权限的连接"
          : null);
      const state = !i.route
        ? "未验证"
        : busy === i.id
          ? "验证中"
          : !latest
            ? reason
              ? "需要条件"
              : "未验证"
            : ["success", "running", "conditions"].includes(latest.outcome)
              ? reasons[latest.outcome]
              : "验证未通过";
      const prior = evidence.find((r) => !matched.includes(r));
      const code = STATE_CODE[state]!;
      const shown = i.route ? state : "尚未接入";
      // One short line beside the state: the evidence, the blocking condition or what is missing.
      const note = !i.route
        ? "无中继入口"
        : state === "已验证"
          ? [latest!.finished && latest!.finished - latest!.started + " ms", latest!.colo, stamp(latest!.started)]
              .filter(Boolean)
              .join(" · ")
          : state === "验证未通过"
            ? [reasons[latest!.outcome] ?? "验证未通过", latest!.status && "HTTP " + latest!.status].filter(Boolean).join(" · ")
            : state === "验证中"
              ? "等待结果"
              : state === "需要条件"
                ? (reason ?? "请检查授权或额度")
                : prior
                  ? "仅有历史记录"
                  : "尚无记录";
      return {
        i,
        latest,
        state,
        code,
        shown,
        note,
        group: (!i.route ? "missing" : code === "running" ? "unverified" : code) as Filter,
        reason,
        prior,
        success: matched.find((r) => r.outcome === "success"),
      };
    });
  // Operations sharing an upstream and label form one family; its coverage counts every operation
  // in it, so one verified method never stands for the family.
  const coverage = new Map<string, { verified: number; total: number }>();
  const sections = new Map<string, { verified: number; total: number }>();
  for (const { i, state } of states) {
    for (const [map, key] of [
      [coverage, familyOf(i)],
      [sections, i.upstream ?? ""],
    ] as const) {
      const group = map.get(key) ?? { verified: 0, total: 0 };
      group.total += 1;
      if (state === "已验证") group.verified += 1;
      map.set(key, group);
    }
  }
  const matching = states.filter(({ i, state, shown }) =>
    [
      i.label,
      i.ref,
      i.id,
      i.upstream && UPSTREAMS[i.upstream].label,
      i.route?.path,
      ...(i.route?.aliases ?? []),
      i.route ? "已接入" : "尚未接入",
      state,
      shown,
    ]
      .join(" ")
      .toLowerCase()
      .includes(filter.trim().toLowerCase()),
  );
  const counts = new Map<Filter, number>([["all", matching.length]]);
  for (const { group } of matching) counts.set(group, (counts.get(group) ?? 0) + 1);
  const visible = matching.filter(({ group }) => only === "all" || group === only);
  // Consecutive rows of one upstream and family render under one heading.
  const page: { key: string; title: string; families: { key: string; label: string; rows: typeof visible }[] }[] = [];
  for (const row of visible.slice(0, limit)) {
    const key = row.i.upstream ?? "";
    let section = page.at(-1);
    if (section?.key !== key) {
      section = { key, title: row.i.upstream ? UPSTREAMS[row.i.upstream].label : "尚未接入的接口", families: [] };
      page.push(section);
    }
    let family = section.families.at(-1);
    if (family?.key !== familyOf(row.i)) {
      family = { key: familyOf(row.i), label: row.i.label, rows: [] };
      section.families.push(family);
    }
    family.rows.push(row);
  }
  const panel = useRef<HTMLDetailsElement>(null);
  const ids = useId();
  useEffect(() => {
    // The native disclosure may already be open when the island hydrates.
    if (enhanced && panel.current?.open && !busy && !data) void load();
  }, [enhanced]);
  return (
    <details ref={panel}
      className="surface-capability-view"
      data-verification-panel={upstream ?? "catalog"}
      onToggle={(event) => {
        if (enhanced && event.currentTarget.open && !data && !busy) void load();
      }}
    >
      <summary>
        <strong>{u ? "出口测试与接口验证" : "逐项验证 API"}</strong>
        <small>{u ? "测试与切换 HTTP" : "只读 · 按连接查看"}</small>
      </summary>
      {!enhanced ? <p className="caption">在线验证需要启用 JavaScript。</p> : <div className="surface-capability-body verification-body">
        <div className="verification-controls">
        <div className="verification-toolbar">
          {data && (
            <div className="radix-field">
              <Label htmlFor={ids + "connection"}>验证连接</Label>
              <NativeSelect
                id={ids + "connection"}
                aria-describedby={ids + "connection-hint"}
                disabled={!!busy}
                value={c ? choice : ""}
                onChange={(event) => {
                  select(event.target.value);
                  ask(undefined);
                }}
              >
                <NativeSelectOption value="">选择连接</NativeSelectOption>
                {data.choices.map((v) => (
                  <NativeSelectOption key={v.connection + v.grant} value={v.connection + "|" + v.grant}>
                    {v.label.slice(0, 12) + " · " + v.connection.slice(-6)} ·{" "}
                    {v.kind === "personal" ? "个人" : "共享"} · {v.grant.slice(8)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </div>
          )}
          {data && (
            <div className="radix-field">
              <Label htmlFor={ids + "filter"}>筛选接口</Label>
              <Input
                id={ids + "filter"}
                type="search"
                placeholder="方法、路径或状态"
                value={filter}
                onChange={(event) => {
                  setLimit(PAGE);
                  search(event.target.value);
                  ask(undefined);
                }}
              />
            </div>
          )}
          <Button variant="outline" disabled={!!busy} onClick={() => void load()}>
            刷新记录
          </Button>
        </div>
        {data && (
          <p className="caption" id={ids + "connection-hint"}>
            {!data.choices.length
              ? "需要本人有效密钥绑定的个人连接。管理员还可选本人密钥绑定的共享连接。"
              : c
                ? "结果只属于这个连接及其当前凭据。"
                : "选择连接后显示它的验证结果。"}
          </p>
        )}
        <p role="status" className="verification-status" data-tone={!busy && failed ? "bad" : undefined}>
          {busy ? (busy === "read" ? "正在读取…" : "验证中，请稍候…") : message}
        </p>
        </div>
        {data && (
          <>
            {u && origin && (
              <>
                <p data-origin-egress={current} data-egress-settled={origin.settledAt == null ? "default" : settling ? "pending" : "settled"}>
                  HTTP 当前使用{name(current!)}，默认{name(u.egress)}。
                  {origin.settledAt != null &&
                    (settling ? "最近的修改将于 " + stamp(origin.settledAt) + " 前对全部请求生效。" : "最近的修改已对全部请求生效。")}
                  WebSocket 始终直连。测试仅说明本次结果。
                </p>
                <p className="caption">
                  直连请求不经出口代理，没有代理的 egress_request_accepted 记录，排查只能依据 Worker 的请求记录。
                </p>
                {rows.map(({ egress, text }) => (
                  <div key={egress}>
                    <p>{text}</p>
                    <div className="verification-actions">
                      <Button
                        disabled={!!busy}
                        variant="outline"
                        onClick={() => void load({ upstream, egress, action: "L1" })}
                      >
                        立即测试 · {name(egress)} L1
                      </Button>
                      {models && (
                        <Button
                          disabled={!!busy}
                          variant="outline"
                          onClick={event =>
                            promptFor(event.currentTarget,{
                              text:
                                u.label +
                                " " +
                                name(egress) +
                                " · " +
                                c?.label +
                                " · 读取非空模型目录，0 点。" +
                                (egress === "direct" && upstream === "chatgpt" && c?.kind === "shared"
                                  ? "上游账号可能将本次访问记录为异常登录。"
                                  : ""),
                              body: { upstream, egress, action: "L2", operation: models.id, ...binding },
                            })
                          }
                        >
                          测试 {name(egress)} L2
                        </Button>
                      )}
                      {egress !== current && (
                        <Button
                          disabled={!!busy}
                          onClick={event =>
                            promptFor(event.currentTarget,{
                              text:
                                u.origin +
                                " 所有 HTTP 请求将切换到" +
                                name(egress) +
                                "。15 秒内生效，不自动回退。" +
                                rows.map((r) => r.text).join("。"),
                              body: {
                                upstream,
                                egress,
                                action: egress === u.egress ? "restore" : "switch",
                                seq: origin.seq,
                              },
                            })
                          }
                        >
                          {egress === u.egress ? "恢复默认" : "切换到" + name(egress)}
                        </Button>
                      )}
                    </div>
                  </div>
                ))}
                <p className="caption">
                  L1 匿名检查连通性。L2 需要已选连接和免费模型列表接口。{!models && "当前没有符合条件的组合。"}
                </p>
              </>
            )}
            {confirm && (
              <div role="group" aria-label="确认操作">
                <p>{confirm.text}</p>
                <div className="verification-actions">
                  <Button onClick={() => void load(confirm.body)}>确认执行</Button>
                  <Button
                    autoFocus
                    variant="outline"
                    onClick={() => {
                      ask(undefined);
                      opener.current?.focus();
                    }}
                  >
                    取消
                  </Button>
                </div>
              </div>
            )}
            <RadioGroup
              className="verification-states"
              aria-label="按状态筛选"
              value={only}
              onValueChange={(value) => {
                const next = FILTERS.find(([key]) => key === value);
                if (!next) return;
                setLimit(PAGE);
                setOnly(next[0]);
              }}
            >
              {FILTERS.map(([key, text]) => (
                <Label key={key} className="radix-check" htmlFor={ids + "state-" + key} data-state-filter={key}>
                  <RadioGroupItem value={key} id={ids + "state-" + key} />
                  {text}
                  <span className="verification-count">{counts.get(key) ?? 0}</span>
                </Label>
              ))}
            </RadioGroup>
            {!visible.length && (
              <div className="verification-empty" data-empty="verification">
                <p>没有符合条件的接口。</p>
                <Button
                  variant="outline"
                  onClick={() => {
                    search("");
                    setOnly("all");
                    setLimit(PAGE);
                  }}
                >
                  清除筛选
                </Button>
              </div>
            )}
            {page.map((section) => (
              <section key={section.key} className="verification-upstream">
                {!u && (
                  <h3 className="verification-upstream-head">
                    {section.title}
                    {section.key && (
                      <small>
                        已验证 {sections.get(section.key)!.verified} / {sections.get(section.key)!.total}
                      </small>
                    )}
                  </h3>
                )}
                {section.families.map((family) => {
                  const group = coverage.get(family.key)!;
                  const grouped = group.total > 1;
                  return (
                    <div key={family.key} className="verification-family">
                      <p className="verification-family-head" aria-hidden="true">
                        {family.label}
                        {!section.key ? (
                          <small>{group.total} 项</small>
                        ) : (
                          grouped && (
                            <small>
                              已验证 {group.verified} / {group.total}
                            </small>
                          )
                        )}
                      </p>
                      <div className="verification-ops">
                      {family.rows.map(({ i, state, code, shown, note, reason, latest, prior, success }) => {
                        const { source, method, path } = split(i.ref);
                        return (
                          <details
                            key={i.id}
                            className="verification-op"
                            data-verification-item={i.id}
                            data-route-implemented={i.route ? "true" : "false"}
                            data-verification-state={code}
                          >
                            <summary
                              data-group-verified={grouped ? group.verified : undefined}
                              data-group-total={grouped ? group.total : undefined}
                            >
                              <span className="sr-only">
                                {family.label}
                                {grouped && section.key && "，同组已验证 " + group.verified + " / " + group.total}
                              </span>
                              <Badge data-tone={BADGE[shown]!.tone}>
                                <Icon name={BADGE[shown]!.icon} />
                                {shown}
                              </Badge>
                              <code className="verification-op-path">
                                {method && <b>{method}</b>}
                                {path}
                              </code>
                              <span className="verification-op-note">{note}</span>
                            </summary>
                            <div className="verification-op-detail">
                              <dl>
                                {i.route && (
                                  <>
                                    <div>
                                      <dt>权限</dt>
                                      <dd>
                                        {i.route.grant} · {i.route.personal ? "仅个人连接" : "需服务授权"} · {name(i.egress!)}
                                      </dd>
                                    </div>
                                    <div>
                                      <dt>中继路径</dt>
                                      <dd>
                                        {[i.route.path, ...i.route.aliases].map((value) => (
                                          <code key={value}>{value}</code>
                                        ))}
                                      </dd>
                                    </div>
                                  </>
                                )}
                                <div>
                                  <dt>参考</dt>
                                  <dd>
                                    <code>{[source, method, path].filter(Boolean).join(" ")}</code>
                                  </dd>
                                </div>
                                {i.route && (
                                  <>
                                    <div>
                                      <dt>最近尝试</dt>
                                      <dd>{describe(latest)}</dd>
                                    </div>
                                    <div>
                                      <dt>上次成功</dt>
                                      <dd>{success ? stamp(success.started) : "尚无记录"}</dd>
                                    </div>
                                  </>
                                )}
                                {prior && (
                                  <div data-verification-history={prior.egress}>
                                    <dt>历史记录</dt>
                                    <dd>
                                      {name(prior.egress)} · {describe(prior)}
                                    </dd>
                                  </div>
                                )}
                                {(reason || !i.route) && (
                                  <div>
                                    <dt>{i.route ? "需要条件" : "尚未接入"}</dt>
                                    <dd>{reason ?? "需要对应服务及独立授权，当前无中继入口。"}</dd>
                                  </div>
                                )}
                              </dl>
                              {i.route && !reason && (
                                <Button
                                  disabled={!!busy}
                                  variant={state === "已验证" || state === "验证未通过" ? "outline" : "default"}
                                  onClick={() => {
                                    const text =
                                      c?.label +
                                      " · " +
                                      i.ref +
                                      " · " +
                                      name(i.egress!) +
                                      " · 只读，0 点。预期返回非空" +
                                      (i.route?.scenario === "voices" ? "语音" : "模型") +
                                      "目录。" +
                                      (i.upstream === "chatgpt" && i.egress === "direct" && c?.kind === "shared"
                                        ? "上游账号可能记录异常登录。"
                                        : "");
                                    if (window.confirm(text))
                                      void load({
                                        action: "verify",
                                        upstream: i.upstream,
                                        egress: i.egress,
                                        revision: i.route?.revision,
                                        operation: i.id,
                                        ...binding,
                                      });
                                  }}
                                >
                                  {state === "已验证" || state === "验证未通过" ? "重新验证" : "立即验证"}
                                </Button>
                              )}
                            </div>
                          </details>
                        );
                      })}
                      </div>
                    </div>
                  );
                })}
              </section>
            ))}
            {visible.length > 0 && (
              <div className="verification-more">
                <p className="caption">
                  显示 {Math.min(limit, visible.length)} / {visible.length} 项
                </p>
                {visible.length > limit && (
                  <Button variant="outline" onClick={() => setLimit(limit + PAGE)}>
                    再显示 {PAGE} 项
                  </Button>
                )}
              </div>
            )}
          </>
        )}
      </div>}
    </details>
  );
}
