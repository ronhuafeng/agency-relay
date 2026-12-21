import { useLayoutEffect, useRef, useState } from "react";
import { Braces, Orbit, Terminal } from "lucide-react";
import { ISSUED_API_KEY_PATTERN } from "../../crypto";
import { Badge } from "./components/badge";
import { Button } from "./components/button";
import { Card } from "./components/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/tabs";
import { ConfirmationFallback, Field, KeyExpiryField } from "./fields";
import { SelectView } from "./forms";
import { TaskLink } from "./chrome";
import { TaskClose } from "./task-workspace";
import { SetupFileTargetView, SetupTemplate, type SetupFileTarget } from "./setup-files";
import { ConfigurationInstructions } from "./configuration-instructions";
import { useEnhanced } from "./use-enhanced";
import type { ProductAccessId } from "../client-setup";
import { SECTION } from "../sections";

interface SetupVerification {
  readonly client: string;
  readonly result: "works" | "failed" | "not-verified";
  /** Instant of the recorded outcome, exposed as `data-recorded-at`; null when nothing is recorded or readable. */
  readonly at: string | null;
  /** "unavailable" when the task records could not be read, exposed as `data-read-state`. */
  readonly readState: "unavailable" | null;
  readonly text: string;
}
export interface SetupWorkbenchKey {
  readonly id: string;
  readonly owner: string;
  readonly name: string;
  readonly prefix: string;
  readonly state: string;
  readonly status: string;
  readonly files: readonly SetupFileTarget[];
  readonly verifications: readonly SetupVerification[];
  readonly manageHref: string;
  readonly closeHref: string;
  readonly heldHref: string;
  readonly selectedHref: string;
  readonly newKeyHref?: string;
  readonly hideTemplates?: boolean;
  readonly replacementBlocker?: {reason: string; message: string; action: string; href: string};
  /** `fact` and `state` are the stable `data-preflight` / `data-preflight-state` hooks; label and value are copy. */
  readonly preflight?: readonly {fact: string; state: string; label: string; value: string}[];
  readonly replacement?: { readonly action: string; readonly returnHref: string; readonly confirmation: string; readonly confirmationDetails: string };
}
export interface SetupWorkbenchControl {
  readonly id: string;
  readonly initialClient?: ProductAccessId;
  readonly localFiles: readonly SetupFileTarget[];
  readonly existing?:boolean;
  readonly selected?: SetupWorkbenchKey;
  readonly initialMode?: "held";
  /** Personal recovery pages: own requests, usage and allowance, and a new key for each client. */
  readonly recovery?: { readonly requests: string; readonly usage: string; readonly newKey: Readonly<Record<ProductAccessId, string>> };
}

/** One client choice owns the destination, public template and local download. */
export function SetupWorkbenchView({control}: {readonly control: SetupWorkbenchControl}) {
  const enhanced = useEnhanced();
  const key = control.selected;
  const [mode,setMode] = useState<"selected" | "held">(key && control.initialMode !== "held" ? "selected" : "held");
  const [selectedClient,setSelectedClient] = useState(key?.files.length === 1 ? key.files[0]!.client : "");
  const [heldClient,setHeldClient] = useState<string>(control.initialClient ?? "");
  const client = mode === "selected" ? selectedClient : heldClient;
  const [discardFocus,setDiscardFocus] = useState<string | null>(null);
  const localForm = useRef<HTMLFormElement | null>(null);
  const clientTabs = useRef<HTMLDivElement | null>(null);
  const files = mode === "selected" && key ? key.files : control.localFiles;
  const activeFile = files.find(file => file.client === client);
  useLayoutEffect(() => {
    if (discardFocus === null || client !== discardFocus) return;
    if (clientTabs.current?.isConnected) clientTabs.current.querySelector<HTMLButtonElement>(discardFocus ? '[data-slot="tabs-trigger"][data-state="active"]' : '[data-slot="tabs-trigger"]')?.focus();
    setDiscardFocus(null);
  },[client,discardFocus]);
  const chooseClient = (next: string): void => {
    setDiscardFocus(null);
    if (mode === "selected") { setSelectedClient(next); return; }
    setHeldClient(next);
    if (!key && files.some(file=>file.client===next)) {
      const main = localForm.current?.closest("main");
      const address = main?.dataset.consoleReadUrl;
      if (main && address) {
        const url = new URL(address,location.origin);
        url.searchParams.set("client",next);
        main.dataset.consoleReadUrl = url.pathname + url.search;
        history.replaceState(history.state,"",main.dataset.consoleReadUrl + location.hash);
      }
    }
    const select = localForm.current?.elements.namedItem("client");
    if (select instanceof HTMLSelectElement) {
      select.value = next;
      select.dispatchEvent(new Event("change",{bubbles:true}));
    }
  };
  useLayoutEffect(() => {
    const form = localForm.current;
    if (!form) return;
    const restore = (): void => {
      const select = form.elements.namedItem("client");
      if (select instanceof HTMLSelectElement) setHeldClient(select.value);
    };
    const discard = (): void => {
      const select = form.elements.namedItem("client");
      if (select instanceof HTMLSelectElement) setDiscardFocus(select.value);
    };
    // A task can restore the native select before the deferred workbench loads.
    // Read that choice before enabling tabs, then follow later restores.
    restore();
    form.addEventListener("console:restore",restore); form.addEventListener("console:discard",discard);
    return () => {form.removeEventListener("console:restore",restore); form.removeEventListener("console:discard",discard);};
  },[]);
  const chooseMode = (next: "selected" | "held"): void => {
    setDiscardFocus(null);
    const select = localForm.current?.elements.namedItem("client");
    if (next === "held" && select instanceof HTMLSelectElement) setHeldClient(select.value);
    setMode(next);
  };
  const content = <>
    {activeFile ? <SetupFileTargetView key={activeFile.client} file={activeFile} enhanced={enhanced} showTemplate={false}/> : <div className="setup-choose"><h2>选择要配置的客户端</h2><p className="caption">选择后可查看文件位置和配置模板。只下载模板时，无需填写密钥。</p></div>}
    {key ? <div className="setup-mode-choices" role="group" aria-label="配置方式"><Button asChild variant={mode === "selected" ? "secondary" : "outline"}><a role="button" onKeyDown={event=>{if(event.key === " "){event.preventDefault();event.currentTarget.click();}}} href={key.selectedHref} aria-pressed={mode === "selected"} onClick={event=>{event.preventDefault();chooseMode("selected");}}>{key.replacement ? "更换密钥" : "所选密钥"}</a></Button><Button asChild variant={mode === "held" ? "secondary" : "outline"}><a role="button" onKeyDown={event=>{if(event.key === " "){event.preventDefault();event.currentTarget.click();}}} href={key.heldHref} aria-pressed={mode === "held"} onClick={event=>{event.preventDefault();chooseMode("held");}}>已有密钥</a></Button></div> : null}
    {key ? <div className="setup-selected-action" hidden={mode !== "selected"}>
      {key.replacementBlocker && <p className="caption" data-issuance-blocker={key.replacementBlocker.reason}>{key.replacementBlocker.message} <TaskLink href={key.replacementBlocker.href}>{key.replacementBlocker.action}</TaskLink></p>}
      {key.preflight && <section aria-label="换发前核对"><h3>换发前核对</h3><dl className="decision-facts">{key.preflight.map(row =>
        <div key={row.label} data-preflight={row.fact} data-preflight-state={row.state}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl></section>}
      {key.replacement ? <><p className="caption">更换会创建新密钥，不会自动撤销原密钥。配置包只包含此密钥获准使用的客户端。</p><form className="board-form" method="post" action={key.replacement.action} data-action="create-setup-package" autoComplete="off" data-dashboard-draft="replacement" data-draft-scope="setup" data-confirmation={key.replacement.confirmation} data-confirmation-details={key.replacement.confirmationDetails}>
        <ConfirmationFallback message={key.replacement.confirmation} details={key.replacement.confirmationDetails}/><input type="hidden" name="confirm" value="1"/><input type="hidden" name="key_return" value={key.replacement.returnHref}/><KeyExpiryField/>
        <div className="form-footer"><Button type="submit">更换密钥并下载配置包</Button><TaskLink className="action-link" href={key.manageHref}>管理密钥</TaskLink></div>
      </form></> : key.newKeyHref ? <TaskLink className="action-link" href={key.newKeyHref}>创建新密钥</TaskLink> : <p className="caption">旧密钥无法重新显示明文。持有完整密钥时，可切换到“已有密钥”生成配置文件。</p>}
      {!key.replacement ? <TaskLink className="action-link" href={key.manageHref}>管理密钥</TaskLink> : null}
    </div> : null}
    <form ref={localForm} className="board-form setup-held-form" data-local-config-sync="true" autoComplete="off" data-dashboard-draft="sync" data-draft-scope={`sync-${control.initialClient ?? "choice"}`} hidden={mode !== "held"}>
      <fieldset disabled={!enhanced} className="setup-local-fields">
      <div hidden><SelectView control={{id:"select-sync-client",name:"client",label:"客户端",required:true,value:control.initialClient ?? "",options:[{value:"",label:"请选择客户端",disabled:true},...control.localFiles.map(file=>({value:file.client,label:file.clientLabel,disabled:false}))]}} onValueChange={setHeldClient}/></div>
      <Field control={{label:"已有密钥",name:"existing_key",type:"password",autoComplete:"off",pattern:ISSUED_API_KEY_PATTERN,required:true}}/>
      <p className="caption">请粘贴创建时保存的完整密钥。密钥仅在本机生成配置文件，不会上传。</p>
      </fieldset>
      <div className="form-footer"><Button type="submit" disabled={!enhanced || !activeFile}>生成配置文件</Button>{mode === "held" ? <ConfigurationInstructions recoveryHref={control.recovery ? view=>control.recovery![view] : undefined}/> : null}</div>
    </form>
    {control.recovery && !key && !control.existing && activeFile ? <div className="setup-new-key">
      <div><h2>还没有密钥？</h2><p>创建后可以同时保存密钥和配置文件。</p></div>
      <Button asChild variant="outline"><a href={`${control.recovery.newKey[activeFile.client as ProductAccessId]}#member-key-form`}>为 {activeFile.clientLabel} 创建密钥</a></Button>
    </div> : null}
  </>;
  return <Card className="setup-config-card setup-workbench" id={SECTION.syncConfiguration} tabIndex={-1} data-task-help="configuration" data-setup-selected-key={key?.id} data-sync-configuration={!key || mode === "held" ? "local-only" : undefined} data-configuration-mode={mode}>
    {key ? <header className="setup-workbench-key"><div><strong>{key.owner}</strong><span>{key.name} · <code>{key.prefix}</code></span></div><div className="task-head-actions"><Badge className="key-state" data-key-state={key.state}>{key.status}</Badge><TaskClose href={key.closeHref} label="收起密钥配置"/></div></header> : null}
    <Tabs ref={clientTabs} activationMode="manual" value={client} onValueChange={chooseClient} className="setup-workbench-clients">
      <div className="setup-workbench-controls">
        <TabsList aria-label="客户端配置">{files.map(file=>{
          const Mark = file.client === "codex" ? Terminal : file.client === "grok" ? Orbit : Braces;
          return <TabsTrigger key={file.client} value={file.client} disabled={!enhanced} id={`${control.id}-tab-${file.client}`} aria-controls={`${control.id}-panel`}>
            <Mark aria-hidden="true" className="ui-icon"/>{file.clientLabel}
          </TabsTrigger>;
        })}</TabsList>
        {/* One panel serves every client. Its relations are named from the control, because ids
            generated for the whole server document differ from this island's own once it re-renders. */}
        <TabsContent className="setup-workbench-body" value={client} id={`${control.id}-panel`} aria-labelledby={activeFile ? `${control.id}-tab-${activeFile.client}` : undefined} aria-label={activeFile ? undefined : "客户端配置"}>{content}</TabsContent>
      </div>
      {activeFile?.template && !(mode === "selected" && key?.hideTemplates) ? <section className="setup-workbench-preview" aria-label="配置文件预览"><h2>配置文件预览</h2><SetupTemplate file={activeFile}/></section> : null}
    </Tabs>
    <noscript><span className="setup-native-fallback"/><p className="caption">要在这台设备上生成文件或切换客户端，请启用 JavaScript。其他客户端的安装位置和模板：</p>{files.filter(file=>file.client!==activeFile?.client).map(file=><SetupFileTargetView key={file.client} file={file} enhanced={false} showTemplate={!key?.hideTemplates}/>)}</noscript>
    {key && mode === "selected" ? <footer className="setup-workbench-footer">
      <section className="setup-verification" aria-label="所选密钥的任务记录"><h3>所选密钥的任务记录</h3>{key.verifications.map(row=><p hidden={row.client!==activeFile?.client} key={row.client} data-client-verification={row.client} data-result={row.result} data-recorded-at={row.at ?? undefined} data-read-state={row.readState ?? undefined}><strong>{files.find(file=>file.client===row.client)?.clientLabel}</strong><Badge data-tone={row.result==="works"?"ok":row.result==="failed"?"bad":undefined}>{row.text}</Badge></p>)}</section>
      <ConfigurationInstructions recoveryHref={control.recovery ? view=>control.recovery![view] : undefined}/>
    </footer> : null}
  </Card>;
}
