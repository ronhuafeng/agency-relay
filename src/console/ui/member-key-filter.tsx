import { useMemberScope } from "../member-scope";
import { Button } from "./components/button";
import { NativeSelect, NativeSelectOption } from "./components/native-select";

/** A key filter that works without script: a native select and a submit. */
export function KeyFilter({ keys, selected, view, hidden }: { readonly keys: readonly { id: string; label: string }[]; readonly selected: string | null; readonly view: "timeline" | "requests"; readonly hidden: Readonly<Record<string, string | null>> }) {
  const scope = useMemberScope();
  return <form className="member-key-filter" method="get" action={scope.service ? scope.prefix : "/admin"} aria-label="按密钥筛选">
    {scope.service ? null : <input type="hidden" name="area" value="me" />}
    <input type="hidden" name="view" value={view} />
    {Object.entries(hidden).map(([name, value]) => value === null ? null : <input key={name} type="hidden" name={name} value={value} />)}
    <label htmlFor={`member-${view}-key`}>密钥</label>
    <div className="member-key-filter-row">
      <NativeSelect id={`member-${view}-key`} name="key" defaultValue={selected ?? ""}>
        <NativeSelectOption value="">全部密钥</NativeSelectOption>
        {keys.map(key => <NativeSelectOption key={key.id} value={key.id}>{key.label}</NativeSelectOption>)}
      </NativeSelect>
      <Button type="submit" variant="outline">筛选</Button>
    </div>
  </form>;
}
