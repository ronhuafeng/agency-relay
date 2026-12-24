import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "./components/button";
import { Input } from "./components/input";
import { Label } from "./components/label";
import { NativeSelect, NativeSelectOption } from "./components/native-select";
import { Checkbox } from "./components/checkbox";
import { Switch } from "./components/switch";
import { useEnhanced } from "./use-enhanced";
import { creditPolicyText } from "../format";
import { ConfirmationFallback, confirmationAttributes, type Confirmation } from "./fields";
import { isCreditPolicyMode, type SelectControl, type CreditPolicyControl, type CreditPolicyMode, type CheckControl, type AccessChoiceControl, type MemberKeyFormModel } from "./models";

export function SelectView({ control, onValueChange }: { readonly control: SelectControl; readonly onValueChange?: (value: string) => void }) {
  return <div className="radix-field">
    <Label htmlFor={control.id}>{control.label}</Label>
    <NativeSelect id={control.id} name={control.name} defaultValue={control.value} required={control.required} onChange={(event) => "value" in event.target && typeof event.target.value === "string" && onValueChange?.(event.target.value)}>
      {control.options.map((option) => <NativeSelectOption key={option.value} value={option.value} disabled={option.disabled} data-option-state={option.state}>{option.label}</NativeSelectOption>)}
    </NativeSelect>
  </div>;
}

/** The policy this form was opened with; the server refuses a change made from any other. */
export function ExpectedPolicy({control}: {readonly control: CreditPolicyControl}) {
  return <><input type="hidden" name="expected_source" value={control.source}/><input type="hidden" name="expected_mode" value={control.mode}/><input type="hidden" name="expected_monthly_allowance" value={control.monthlyAllowance}/></>;
}

export function CreditPolicyForm({control, initialMode = control.mode, onCancel, onDraft}: {readonly control: CreditPolicyControl; readonly initialMode?: CreditPolicyMode; readonly onCancel?: () => void; readonly onDraft?: (dirty: boolean) => void}) {
  const enhanced = useEnhanced(); const [mode,setMode] = useState<CreditPolicyMode>(initialMode); const [allowance,setAllowance] = useState(control.monthlyAllowance); const form = useRef<HTMLFormElement | null>(null);
  // Enhanced, the confirmation names the change being saved; without scripts it explains every choice.
  const detached = control.source === "organization" ? "改为个人额度，不再随组织默认额度变化。" : "";
  const warning: Confirmation = enhanced ? {
    primary: `${control.personLabel} 的 ${control.clientLabel} 额度：${creditPolicyText(control.mode, control.monthlyAllowance)} → ${creditPolicyText(mode, allowance)}？`,
    details: detached + (mode === "disabled" ? "所有新请求会被拒绝。" : mode === "limited" && Number(allowance) === 0 ? "只允许不计额度的操作。" : "")
  } : {
    primary: `更改 ${control.personLabel} 的 ${control.clientLabel} 额度？`,
    details: detached + "停用：拒绝所有新请求。0：只允许不计额度的操作。不限：取消每月上限。"
  };
  useEffect(() => {
    const current = form.current; if (!current) return;
    const restore = (): void => {const field = current.elements.namedItem("mode"); if (field instanceof HTMLSelectElement && isCreditPolicyMode(field.value)) setMode(field.value); const amount = current.elements.namedItem("monthly_allowance"); if (amount instanceof HTMLInputElement) setAllowance(amount.value);};
    restore(); current.addEventListener("console:restore", restore); return () => current.removeEventListener("console:restore", restore);
  }, []);
  useEffect(() => onDraft?.(mode !== initialMode || allowance !== control.monthlyAllowance), [onDraft, mode, initialMode, allowance, control.monthlyAllowance]);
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
            onChange={(event) => setAllowance(event.target.value)}
            placeholder="每月额度"
          />
        </Label>
      </div>
      <ExpectedPolicy control={control} />
      <input type="hidden" name="return" value={control.returnHref} />
      <input type="hidden" name="confirm" value="1" />
      <ConfirmationFallback message={warning.primary} details={warning.details} />
      <div className="person-form-actions"><Button type="submit">保存</Button>{enhanced && onCancel ? <Button type="button" variant="ghost" onClick={onCancel}>取消</Button> : null}</div>
    </form>
  );
}

function FormCheckbox({ option, describedBy: explanation, onSelection }: { readonly option: CheckControl; readonly describedBy?: string; readonly onSelection?:(name:string,checked:boolean)=>void }) {
  const enhanced = useEnhanced();
  const id = `check-${option.name}-${option.value}`;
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

/** A new key: its name and validity beside one row per service. A service it cannot include says why in its row. */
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
  const connection=model.codexConnection;
  return <form className="sheet-body key-form" method="post" action={model.action} data-member-key-create="true" autoComplete="off">
    <input type="hidden" name="return" value={model.returnHref}/>
    <input type="hidden" name="submission_id" value={model.submissionId ?? ""}/>
    <div className="key-form-parts">
      <div className="fields">
        <div className="field"><Label htmlFor="member-key-name">名称</Label><Input id="member-key-name" name="name" required maxLength={64}/></div>
        <div className="field"><Label htmlFor={model.expiry.id}>{model.expiry.label}</Label><OptionSelect control={model.expiry}/></div>
      </div>
      <fieldset className="key-form-services"><legend>服务</legend>
        {model.surfaces.map(option=><div key={option.value} className="key-service" data-key-service={option.value}>
          <div className="radix-check"><FormCheckbox option={option} describedBy={option.reason ? `key-service-${option.value}-reason` : option.value==="xai" ? "member-xai-impact" : undefined} onSelection={onSelection}/></div>
          {option.reason ? <span className="quiet" id={`key-service-${option.value}-reason`}>{option.reason}</span>
            : option.value==="codex" && connection && (!enhanced || selection.has("codex")) ? <OptionSelect control={{...connection, required: enhanced && connection.required}} named/>
            : option.value==="xai" ? <span id="member-xai-impact" className="sub">可以操作团队共享资源，也能签发短期凭据。撤销密钥后，已签发的凭据可能仍然有效。</span> : null}
        </div>)}
      </fieldset>
    </div>
    <div className="toolbar">
      <div className="key-form-actions"><Button type="submit" disabled={enhanced && selection.size===0}>创建密钥</Button>{model.cancelHref ? <Button asChild variant="ghost"><a href={model.cancelHref}>取消</a></Button> : null}</div>
      <span className="quiet">密钥只在创建后显示一次，请当时保存。</span>
    </div>
  </form>;
}

/** `named`: no visible label names the choice, so the control carries it. */
function OptionSelect({control, named = false}: {readonly control: SelectControl; readonly named?: boolean}) {
  return <NativeSelect id={control.id} name={control.name} defaultValue={control.value} required={control.required} aria-label={named ? control.label : undefined}>
    {control.options.map(option => <NativeSelectOption key={option.value} value={option.value} disabled={option.disabled}>{option.label}</NativeSelectOption>)}
  </NativeSelect>;
}
