import { useMemberScope } from "../member-scope";
import { Button } from "./components/button";
import { NativeSelect, NativeSelectOption } from "./components/native-select";

/** Narrows the timeline to one key. Choosing a key reads the list again; without script a button does. */
export function KeyFilter({ keys, selected, hidden }: { readonly keys: readonly { id: string; label: string }[]; readonly selected: string | null; readonly hidden: Readonly<Record<string, string | null>> }) {
  const scope = useMemberScope();
  return <form className="key-filter" method="get" action={scope.service ? scope.prefix : "/admin"} aria-label="按密钥筛选" data-submit-on-change="">
    {scope.service ? null : <input type="hidden" name="area" value="me" />}
    <input type="hidden" name="view" value="timeline" />
    {Object.entries(hidden).map(([name, value]) => value === null ? null : <input key={name} type="hidden" name={name} value={value} />)}
    <NativeSelect name="key" defaultValue={selected ?? ""} aria-label="密钥">
      <NativeSelectOption value="">全部密钥</NativeSelectOption>
      {keys.map(key => <NativeSelectOption key={key.id} value={key.id}>{key.label}</NativeSelectOption>)}
    </NativeSelect>
    <span className="unscripted-only"><Button type="submit" variant="outline">筛选</Button></span>
  </form>;
}
