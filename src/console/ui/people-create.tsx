import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Button } from "./components/button";
import { Collapsible, CollapsibleContent } from "./components/collapsible";
import { Field, ReturnField } from "./fields";
import { PageHead } from "./page-parts";
import { useEnhanced } from "./use-enhanced";
import { SECTION } from "../sections";

type CreationKind = "human" | "service";
export interface PeopleCreateControl {
  /** The list the forms are opened from, with its filters. */
  readonly returnHref: string;
  readonly initialKind: CreationKind | null;
  readonly error: { readonly kind: CreationKind; readonly value: string; readonly message: string; readonly code?: string } | null;
}

const CREATIONS = {
  service: { kind: "service", id: SECTION.addService, label: "创建服务账号", action: "/admin/ui/services", draft: "service", about: "服务账号不能登录。创建时不生成密钥，三项服务的额度都是停用，之后在它的账号页里设置。",
    field: { label: "服务名称", name: "display_name", type: "text", maxLength: 64, placeholder: "例如：构建机器人" }, hint: "在组织内唯一" },
  human: { kind: "human", id: SECTION.addPerson, label: "添加成员", action: "/admin/ui/users", draft: "person", about: "成员首次单点登录时会自动加入，也可以在这里预先添加。",
    field: { label: "组织邮箱", name: "email", type: "email", maxLength: 254, placeholder: undefined }, hint: null }
} as const;

/** The head of the account list: its two creations, and the open one as a sheet below. */
export function PeopleCreateView({ control }: { readonly control: PeopleCreateControl }) {
  const enhanced = useEnhanced();
  const [active, setActive] = useState<CreationKind | null>(control.error?.kind ?? control.initialKind);
  const triggers = useRef<Partial<Record<CreationKind, HTMLButtonElement | null>>>({});
  const closed = useRef<CreationKind | null>(null);
  // The button that opened a form is back only once the form is gone.
  useLayoutEffect(() => {
    if (active === null && closed.current) triggers.current[closed.current]?.focus({ preventScroll: true });
    closed.current = null;
  }, [active]);
  return <Collapsible className="people-create" open={active !== null}>
    <PageHead title="成员与服务" actions={[CREATIONS.service, CREATIONS.human].filter(({ kind }) => kind !== active).map(({ kind, id, label }) => {
      const variant = kind === "human" && active === null ? "default" : "outline";
      return enhanced ? <Button key={kind} ref={node => { triggers.current[kind] = node; }} type="button" variant={variant} aria-expanded="false" aria-controls={id} onClick={() => setActive(kind)}>{label}</Button>
        : <Button key={kind} asChild variant={variant}><a href={`${control.returnHref}&task=${id}#${id}`}>{label}</a></Button>;
    })} />
    <CollapsibleContent forceMount hidden={active === null}>{[CREATIONS.service, CREATIONS.human].map(({ kind }) => <Creation key={kind} kind={kind} control={control} enhanced={enhanced} open={active === kind}
      onClose={() => { closed.current = kind; setActive(null); }} />)}</CollapsibleContent>
  </Collapsible>;
}

function Creation({ kind, control, enhanced, open, onClose }: {
  readonly kind: CreationKind; readonly control: PeopleCreateControl; readonly enhanced: boolean; readonly open: boolean; readonly onClose: () => void;
}) {
  const { id, label, action, draft, about, field, hint } = CREATIONS[kind];
  const error = control.error?.kind === kind ? control.error : null;
  const form = useRef<HTMLFormElement | null>(null);
  useEffect(() => {
    if (enhanced && open) form.current?.querySelector<HTMLInputElement>("input:not([type=hidden])")?.focus({ preventScroll: true });
  }, [enhanced, open]);
  return <section className="sheet" hidden={!open} id={id} tabIndex={-1} aria-labelledby={`${id}-title`}>
    <div className="sheet-head"><h2 id={`${id}-title`}>{label}</h2></div>
    <form ref={form} className="sheet-body" method="post" action={action} autoComplete="off" data-dashboard-draft={draft}>
      <p>{about}</p>
      <div className="field"><Field control={{ ...field, required: true, autoComplete: "off", width: "short", value: error?.value ?? "", autoFocus: !enhanced && open, error, describedBy: hint ? `${id}-hint` : undefined }} />
        {hint ? <p className="hint" id={`${id}-hint`}>{hint}</p> : null}</div>
      <ReturnField href={control.returnHref} />
      <div className="person-form-actions"><Button type="submit">{label}</Button>{enhanced ? <Button type="button" variant="ghost" onClick={onClose}>取消</Button>
        : <Button asChild variant="ghost"><a href={`${control.returnHref}#${SECTION.peopleList}`}>取消</a></Button>}</div>
    </form>
  </section>;
}
