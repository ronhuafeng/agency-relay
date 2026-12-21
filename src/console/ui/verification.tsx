import { useEffect, useRef, useState } from "react";
import { UPSTREAMS, type UpstreamId } from "../../plans/upstreams";
import { Button } from "./components/button";
import { Input } from "./components/input";
import { NativeSelect, NativeSelectOption } from "./components/native-select";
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
  const [limit, setLimit] = useState(20);
  const [filter, search] = useState("");
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [confirm, ask] = useState<{ text: string; body: Record<string, unknown> }>();
  async function load(body?: Record<string, unknown>) {
    if (busy) return;
    ask(undefined);
    setBusy(String(body?.operation ?? body?.action ?? "read"));
    setMessage("");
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
  const states = items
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
      return {
        i,
        latest,
        state,
        reason,
        prior: evidence.find((r) => !matched.includes(r)),
        success: matched.find((r) => r.outcome === "success"),
      };
    });
  // Operations sharing a label form one group; its coverage counts every operation in it,
  // so one verified method never stands for the group.
  const coverage = new Map<string, { verified: number; total: number }>();
  for (const { i, state } of states) {
    const group = coverage.get(i.label) ?? { verified: 0, total: 0 };
    group.total += 1;
    if (state === "已验证") group.verified += 1;
    coverage.set(i.label, group);
  }
  const visible = states
    .filter(({ i, state }) =>
      [i.label, i.ref, i.id, i.route?.path, ...(i.route?.aliases ?? []), i.route ? "已接入" : "尚未接入", state]
        .join(" ")
        .toLowerCase()
        .includes(filter.trim().toLowerCase()),
    );
  const panel = useRef<HTMLDetailsElement>(null);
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
        <Button variant="outline" disabled={!!busy} onClick={() => void load()}>
          刷新记录
        </Button>
        <p role="status">{busy ? (busy === "read" ? "正在读取…" : "验证中，请稍候…") : message}</p>
        {data && (
          <>
            <NativeSelect
              aria-label="验证连接"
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
            {!data.choices.length && <p>需要本人有效密钥绑定的个人连接。管理员还可选本人密钥绑定的共享连接。</p>}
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
            <Input
              aria-label="筛选接口"
              placeholder="搜索方法、路径或验证状态"
              value={filter}
              onChange={(event) => {
                setLimit(20);
                search(event.target.value);
                ask(undefined);
              }}
            />
            <p>
              已验证 {visible.filter((r) => r.state === "已验证").length} / {visible.length} 项
            </p>
            {!visible.length && <p>没有匹配的接口，请修改搜索条件。</p>}
            {visible.slice(0, limit).map(({ i, state, reason, latest, prior, success }) => {
              // Every operation of a multi-operation group states the group's coverage.
              const group = coverage.get(i.label)!;
              const grouped = group.total > 1;
              return (
              <details
                key={i.id}
                className="capability-paths"
                data-verification-item={i.id}
                data-route-implemented={i.route ? "true" : "false"}
                data-verification-state={STATE_CODE[state]}
              >
                <summary
                  data-group-verified={grouped ? group.verified : undefined}
                  data-group-total={grouped ? group.total : undefined}
                >
                  {i.label} · {i.route ? "已接入" : "尚未接入"} · {state}
                  {grouped && " · 同组已验证 " + group.verified + " / " + group.total}
                  <code className="route-path">{i.ref}</code>
                </summary>
                {i.route ? (
                  <>
                    <p>
                      {i.route.grant} · {i.route.personal ? "仅个人连接" : "需服务授权"} · {name(i.egress!)}
                    </p>
                    {[i.route.path, ...i.route.aliases].map((path) => (
                      <code className="route-path" key={path}>
                        {path}
                      </code>
                    ))}
                    <p>
                      最近尝试 · {describe(latest)}。上次成功 · {success ? stamp(success.started) : "尚无记录"}
                    </p>
                    {prior && (
                      <p data-verification-history={prior.egress}>
                        历史记录 · {name(prior.egress)} · {describe(prior)}
                      </p>
                    )}
                    {reason ? (
                      <p>{reason}</p>
                    ) : (
                      <Button
                        disabled={!!busy}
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
                        立即验证
                      </Button>
                    )}
                  </>
                ) : (
                  <p>需要对应服务及独立授权，当前无中继入口。</p>
                )}
              </details>
              );
            })}
            {visible.length > limit && (
              <Button variant="outline" onClick={() => setLimit(limit + 20)}>
                再显示 20 项
              </Button>
            )}
          </>
        )}
      </div>}
    </details>
  );
}
