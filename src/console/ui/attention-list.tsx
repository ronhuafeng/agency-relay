import type { AttentionCopy } from "../attention-copy";
import { Button } from "./components/button";
import { Icon } from "./icon";

interface AttentionRow {
  id: string;
  copy: AttentionCopy;
  /** The step this reader can take, which is not always the administrator's step in `copy`. */
  action: { label: string; href: string; primary: boolean } | null;
}

/** What needs someone now, one row per item: the object, what holds, what it affects and one step. */
export function AttentionList({ items }: { readonly items: readonly AttentionRow[] }) {
  return <ul className="attention-list">{items.map(({ id, copy, action }) => <li key={id} data-attention={id}>
    <div className="attention-body">
      <p className="eyebrow" data-tone={copy.tone}><Icon name={copy.tone === "bad" ? "close" : "attention"} /><span className="sr-only">{copy.tone === "bad" ? "需要处理：" : "需要留意："}</span>{copy.object}</p>
      <h2>{copy.title}</h2>
      {copy.detail ? <p>{copy.detail}</p> : null}
      {copy.impact ? <p className="caption">{copy.impact}</p> : null}
    </div>
    {action ? <Button asChild variant={action.primary ? "default" : "outline"}><a href={action.href} data-dashboard-link="">{action.label}</a></Button> : <span />}
  </li>)}</ul>;
}
