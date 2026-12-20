import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "./components/button";
import { Input } from "./components/input";
import { Label } from "./components/label";
import { NativeSelect, NativeSelectOption } from "./components/native-select";
import { Checkbox } from "./components/checkbox";
import { Switch } from "./components/switch";
import { RadioGroup, RadioGroupItem } from "./components/radio-group";
import { useEnhanced } from "./use-enhanced";
import { ConfirmationFallback, ReturnFields, confirmationAttributes, type Confirmation } from "./fields";
import { isCreditPolicyMode, type SelectControl, type CreditPolicyControl, type CreditPolicyMode, type AddAccountControl, type CheckControl, type AccessChoiceControl, type MemberKeyFormModel } from "./models";

export function SelectView({ control, onValueChange }: { readonly control: SelectControl; readonly onValueChange?: (value: string) => void }) {
  return <div className="radix-field">
    <Label htmlFor={control.id}>{control.label}</Label>
    <NativeSelect id={control.id} name={control.name} defaultValue={control.value} required={control.required} onChange={(event) => "value" in event.target && typeof event.target.value === "string" && onValueChange?.(event.target.value)}>
      {control.options.map((option) => <NativeSelectOption key={option.value} value={option.value} disabled={option.disabled} data-option-state={option.state}>{option.label}</NativeSelectOption>)}
    </NativeSelect>
  </div>;
}

export function CreditPolicyForm({control, initialMode = control.mode}: {readonly control: CreditPolicyControl; readonly initialMode?: CreditPolicyMode}) {
  const enhanced = useEnhanced(); const [mode,setMode] = useState<CreditPolicyMode>(initialMode); const form = useRef<HTMLFormElement | null>(null);
  const warning: Confirmation = {
    primary: `更改 ${control.personLabel} 的 ${control.clientLabel} 额度？`,
    details: "停用：拒绝所有新请求。0：只允许不计额度的操作。不限：取消每月上限。"
  };
  useEffect(() => {
    const current = form.current; if (!current) return;
    const restore = (): void => {const field = current.elements.namedItem("mode"); if (field instanceof HTMLSelectElement && isCreditPolicyMode(field.value)) setMode(field.value);};
    restore(); current.addEventListener("console:restore", restore); return () => current.removeEventListener("console:restore", restore);
  }, []);
  return (
    <form ref={form} className="inline-form" method="post" action={control.action} data-action="credit-set" autoComplete="off" data-dashboard-draft="credit" {...confirmationAttributes(warning)}>
      <SelectView
        control={{
          id: `${control.id}-mode`,
          name: "mode",
          label: "额度政策",
          required: true,
          value: initialMode,
          options: [
            { value: "limited", label: "限额", disabled: false },
            { value: "unlimited", label: "不限", disabled: false },
            { value: "disabled", label: "停用", disabled: false }
          ]
        }}
        onValueChange={(value) => {
          if (isCreditPolicyMode(value)) setMode(value);
        }}
      />
      <div className="credit-allowance" hidden={enhanced && mode !== "limited"}>
        <Label className="radix-field">
          每月额度
          <Input
            aria-label={`${control.clientLabel} 每月额度，账号 ${control.personLabel}`}
            name="monthly_allowance"
            type="number"
            min={0}
            step={1}
            required={enhanced && mode === "limited"}
            disabled={enhanced && mode !== "limited"}
            defaultValue={control.monthlyAllowance}
            placeholder="每月额度"
          />
        </Label>
      </div>
      <input type="hidden" name="person_return" value={control.personReturn} />
      <input type="hidden" name="confirm" value="1" />
      <ConfirmationFallback message={warning.primary} details={warning.details} />
      <Button type="submit">保存</Button>
    </form>
  );
}
export function CreditPolicySwitch({control,onEnable}: {readonly control: CreditPolicyControl; readonly onEnable: () => void}) {
  const enhanced = useEnhanced();
  if (control.mode === "disabled") return <Switch checked={false} disabled={!enhanced} aria-label={`${control.clientLabel} 请求准入`} onCheckedChange={onEnable}/>;
  const warning: Confirmation = {primary: `停用 ${control.personLabel} 的 ${control.clientLabel} 请求准入？新请求立即被拒绝。`, details: "包括不计额度的操作。密钥不会被撤销。"};
  return <form className="inline-form" method="post" action={control.action} data-action="credit-set" {...confirmationAttributes(warning)}><input type="hidden" name="person_return" value={control.personReturn}/><input type="hidden" name="mode" value="disabled"/><input type="hidden" name="confirm" value="1"/><ConfirmationFallback message={warning.primary} details={warning.details}/><Switch type="submit" checked aria-label={`${control.clientLabel} 请求准入`} data-confirm-label={`停用 ${control.clientLabel}`} data-variant="destructive"/></form>;
}
export function AddAccountView({ control }: { readonly control: AddAccountControl }) {
  const enhanced = useEnhanced();
  const [kind, setKind] = useState<"chatgpt" | "grok">("chatgpt");
  return (
    <section className="workspace-section add-account" data-add-kind={enhanced ? kind : undefined}>
      {enhanced ? <RadioGroup className="add-kind-group" value={kind} aria-label="连接类型" onValueChange={(value) => { if (value === "chatgpt" || value === "grok") setKind(value); }}>
        <Label className="radix-check" htmlFor="add-chatgpt"><RadioGroupItem value="chatgpt" id="add-chatgpt" />ChatGPT</Label>
        <Label className="radix-check" htmlFor="add-grok"><RadioGroupItem value="grok" id="add-grok" />Grok</Label>
      </RadioGroup> : <p className="caption">选择下面的连接类型，填写名称后添加。</p>}
      <form className="board-form add-chatgpt" method="post" action="/admin/ui/credentials" aria-label="添加 ChatGPT 连接" autoComplete="off" data-dashboard-draft="credential">
        {!enhanced ? <h3>ChatGPT</h3> : null}
        <ReturnFields query={control.query} page={control.page} />
        <input type="hidden" name="capability_source" value="chatgpt" />
        <Label>名称 <Input name="label" required autoComplete="off" placeholder="团队或负责人" /></Label>
        <Button type="submit">添加上游连接</Button>
      </form>
      <form className="board-form add-grok" method="post" action="/admin/ui/credentials" aria-label="添加 Grok 连接" autoComplete="off" data-dashboard-draft="credential">
        {!enhanced ? <h3>Grok</h3> : null}
        <ReturnFields query={control.query} page={control.page} />
        <input type="hidden" name="capability_source" value="grok" />
        <Label>名称 <Input name="label" required autoComplete="off" placeholder="团队或负责人" /></Label>
        <Button type="submit">添加上游连接</Button>
      </form>
    </section>
  );
}

function FormCheckbox({ option, onSelection }: { readonly option: CheckControl; readonly onSelection?:(name:string,checked:boolean)=>void }) {
  const enhanced = useEnhanced();
  const id = `check-${option.name}-${option.value}`;
  const explanation = option.name === "surfaces" && option.value === "xai" ? "member-xai-impact" : undefined;
  const [checked, setChecked] = useState(option.checked);
  useEffect(()=>onSelection?.(option.value,checked && !option.disabled),[checked,onSelection,option.value,option.disabled]);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const field = input.current; if (!field) return;
    setChecked(field.checked);
    const form = field.form; if (!form) return;
    const restore = (): void => { if (input.current) setChecked(input.current.checked); };
    form.addEventListener("console:restore", restore);
    return () => form.removeEventListener("console:restore", restore);
  }, []);
  return <>
    {enhanced ? <Checkbox id={id} aria-label={option.label} aria-describedby={explanation} checked={checked} disabled={option.disabled} onCheckedChange={(state) => setChecked(state === true)} /> : <input ref={input} id={id} aria-describedby={explanation} type="checkbox" name={option.name} value={option.value} defaultChecked={option.checked} disabled={option.disabled} />}
    {enhanced ? <input ref={input} type="checkbox" name={option.name} value={option.value} checked={checked} disabled={option.disabled} hidden readOnly /> : null}
    <Label htmlFor={id}>{option.label}</Label>
  </>;
}

export function AccessChoiceView({ choice }: { readonly choice: AccessChoiceControl }) {
  const enhanced = useEnhanced(); const [checked, setChecked] = useState(false); const input = useRef<HTMLInputElement | null>(null);
  // The submitted checkbox exists only once enhanced: follow a restored draft from then on,
  // so the switch can never show "off" while the form still submits the service.
  useEffect(() => {
    const field = input.current; if (!field?.form) return;
    const restore = (): void => setChecked(field.checked); restore();
    const form = field.form; form.addEventListener("console:restore", restore);
    return () => form.removeEventListener("console:restore", restore);
  }, [enhanced]);
  return <div className="access-choice" data-access-choice={choice.id} data-access-level={choice.accessLevel}>
    {enhanced ? <><Label htmlFor={`access-${choice.id}`}>{choice.label}</Label><Switch id={`access-${choice.id}`} checked={!choice.disabled && checked} disabled={choice.disabled} onCheckedChange={setChecked} aria-label={`新密钥包含 ${choice.label}`}/><input ref={input} type="checkbox" name="clients" value={choice.id} checked={!choice.disabled && checked} disabled={choice.disabled} hidden readOnly/></> : <FormCheckbox option={{name: "clients", value: choice.id, label: choice.label, checked: false, disabled: Boolean(choice.disabled)}} />}
    <span className="access-choice-body">
      {choice.badge === null ? null : <span className="access-choice-badge" data-access-badge={choice.accessLevel}>{choice.badge}</span>}
      <span className="access-choice-promise" data-access-note={choice.description ? "" : undefined}>{choice.description}</span>
    </span>
  </div>;
}


export function MemberKeyForm({ model }: { readonly model: MemberKeyFormModel }) {
  const enhanced=useEnhanced();
  const [selection,setSelection]=useState(()=>new Set(model.surfaces.filter(item=>item.checked && !item.disabled).map(item=>item.value)));
  const onSelection=useCallback((value:string,checked:boolean)=>{
    setSelection(previous=>{
      if(previous.has(value)===checked) return previous;
      const next=new Set(previous);
      if(checked) next.add(value); else next.delete(value);
      return next;
    });
  },[]);
  return <form className="board-form member-create-editor" method="post" action={model.action} data-member-key-create="true">
      <h2>创建密钥</h2>
      <input type="hidden" name="key_return" value={model.returnHref ?? "/admin?area=me&view=keys"}/>
      <input type="hidden" name="submission_id" value={model.submissionId ?? ""}/>
      {model.lead === null ? null : <p className="lede">{model.lead}</p>}
      <Label>
        名称
        <Input name="name" required maxLength={64} autoComplete="off" />
      </Label>
      <fieldset className="service-choices"><legend>选择至少一项服务</legend>
        <div className="choices">{model.surfaces.map(option=><div key={option.value} className="radix-check"><FormCheckbox option={option} onSelection={onSelection}/></div>)}</div>
      </fieldset>
      {model.codexConnection && (!enhanced || selection.has("codex")) ?
        <SelectView control={{...model.codexConnection, required: enhanced && model.codexConnection.required}} /> : null}
      <p id="member-xai-impact" className="caption member-xai-impact">xAI API 可访问上游团队共享资源，并可签发短期凭据。撤销此 Relay 密钥后，已签发的上游凭据仍可能有效。</p>
      <SelectView control={model.expiry} />
      <div className="person-form-actions"><Button type="submit" disabled={!model.canCreate || enhanced && selection.size===0}>创建密钥</Button><Button asChild variant="ghost" hidden data-member-enhanced-only><a href={model.returnHref ?? "/admin?area=me&view=keys"} data-member-create-close>取消</a></Button></div>
    </form>
}
