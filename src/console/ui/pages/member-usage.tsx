import { allowanceStop, allowanceUsed } from "../../member-data";
import { serviceLabel } from "../../client-setup";
import { useMemberScope } from "../../member-scope";
import { formatNumber } from "../../format";
import type { ReadFact } from "../../member-access";
import type { SurfaceCreditState } from "../../../auth/credits";
import { UsagePage, type UsagePageModel } from "./usage";
import { MemberPageHead } from "../member-head";
import { surfaceOf } from "../../../plans/execution-plans";

function remaining(state: SurfaceCreditState): string {
  if (state.mode === "unlimited") return "不限";
  if (state.mode === "disabled") return "已停用";
  return state.remaining_credits === null ? "无法读取" : formatNumber(state.remaining_credits);
}

/** This month's allowance per service: the one place a member reads their quota. */
function MemberQuota({ states }: { readonly states: ReadFact<SurfaceCreditState[]> }) {
  const scope = useMemberScope();
  return <section className="sheet" aria-labelledby="member-quota" data-member-quota="true">
    <div className="sheet-head"><h2 id="member-quota">本月额度</h2>{states.known && states.value[0] ? <span className="caption">UTC · {states.value[0].reset_at.slice(0, 10)} 重置</span> : null}</div>
    {!states.known ? <p className="sheet-pad" role="alert" data-read-state="unknown">额度暂时无法读取。<a href={scope.href("usage")}>重新读取</a></p>
      : <ul className="member-services member-quota">
        <li className="member-services-head" aria-hidden="true"><span>服务</span><span>剩余</span><span>已用 / 上限</span><span>来源</span></li>
        {states.value.map(state => {
          const surface = surfaceOf(state.surface_grant);
          const cap = state.mode === "limited" ? state.monthly_allowance : null;
          const stop = allowanceStop(state);
          const share = cap !== null && cap > 0 ? Math.min(100, state.consumed_credits / cap * 100) : null;
          return <li key={surface} data-surface={surface} data-credit-mode={state.mode}>
            <span className="two-line"><strong>{serviceLabel(surface)}</strong>{stop ? <span className="caption" data-credit-detail={stop}>{stop === "zero-allowance" ? "额度为 0，只能使用不计额度的操作" : "本月额度已用完"}</span> : null}</span>
            <span className="two-line"><strong data-credit-remaining="">{remaining(state)}</strong><span className="caption">credits</span></span>
            <span className="two-line"><span className="member-credit-value"><span className="member-cell-label">已用 / 上限：</span>{allowanceUsed(state)}</span>
              {share !== null ? <span className="member-meter" role="img" aria-label={`${serviceLabel(surface)} 本月已用 ${Math.round(share)}%`} data-full={share >= 100 ? "true" : undefined}><i style={{ width: `${share}%` }} /></span> : null}</span>
            <span className="caption">{state.source === "personal" ? scope.service ? "服务账号单独设置" : "个人额度" : "组织默认"}</span>
          </li>;
        })}
      </ul>}
    <div className="sheet-foot"><span className="caption">此账号的密钥共用各服务的额度；更换密钥后本月已用额度保留。被拒的请求不计额度。</span></div>
  </section>;
}

export function MemberUsagePage({ model, credits }: { readonly model: UsagePageModel; readonly credits: ReadFact<SurfaceCreditState[]> }) {
  return <>
    <MemberPageHead section="records" view="usage" />
    <MemberQuota states={credits} />
    <UsagePage model={model} />
  </>;
}
