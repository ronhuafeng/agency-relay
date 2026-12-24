import type { AttentionCopy } from "../attention-copy";
import { Button } from "./components/button";
import { EXCEPTION_GLYPH } from "./state-word";
import { Icon } from "./icon";

interface AttentionRow {
  id: string;
  copy: AttentionCopy;
  /** The step this reader can take, which is not always the administrator's step in `copy`. */
  action: { label: string; href: string; primary: boolean } | null;
}

/** What needs someone now, one row per item: what holds, what it costs, its cause or the way out, and one step. */
export function AttentionList({ items }: { readonly items: readonly AttentionRow[] }) {
  return <ul className="rows attention">{items.map(({ id, copy, action }) => <li key={id} data-attention={id} data-tone={copy.tone}>
    <Icon name={EXCEPTION_GLYPH[copy.tone]!} />
    <div className="grow">
      <h2><span className="sr-only">{copy.tone === "bad" ? "需要处理：" : "需要留意："}</span>{copy.headline}</h2>
      {copy.impact ? <p>{copy.impact}</p> : null}
      {copy.source || copy.detail ? <p className="sub">{[copy.source, copy.detail].filter(Boolean).join("，")}</p> : null}
    </div>
    {action ? <Button asChild variant={action.primary ? "default" : "outline"}><a href={action.href} data-dashboard-link="">{action.label}</a></Button> : null}
  </li>)}</ul>;
}
