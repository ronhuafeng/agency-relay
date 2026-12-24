import { useLayoutEffect, useRef, useState } from "react";
import { Button } from "./components/button";
import { Input } from "./components/input";
import { Label } from "./components/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/tabs";
import { ConfirmationFallback, confirmationAttributes } from "./fields";
import { TaskLink } from "./chrome";
import { Icon } from "./icon";
import { SetupFileTargetView, installStep, type SetupFileTarget } from "./setup-files";
import { useEnhanced } from "./use-enhanced";
import type { ProductAccessId } from "../client-setup";
import { formatOperatorInstant } from "../format";
import { SECTION } from "../sections";

interface SetupVerification {
  readonly client: string;
  readonly result: "works" | "failed" | "not-verified";
  /** Instant of the recorded outcome, exposed as `data-recorded-at`; null when nothing is recorded or readable. */
  readonly at: string | null;
  /** "unavailable" when the task records could not be read, exposed as `data-read-state`. */
  readonly readState: "unavailable" | null;
}
interface SetupWorkbenchKey {
  readonly id: string;
  /** The files a replacement's package holds. */
  readonly files: readonly SetupFileTarget[];
  readonly verifications: readonly SetupVerification[];
  readonly requestsHref: string;
  readonly replacementBlocker?: {reason: string; message: string; action: string; href: string};
  /** `fact` and `state` are the stable `data-preflight` / `data-preflight-state` hooks; label and value are copy. */
  readonly preflight?: readonly {fact: string; state: string; label: string; value: string}[];
  readonly replacement?: { readonly action: string; readonly returnHref: string; readonly confirmation: string; readonly confirmationDetails: string };
}
export interface SetupWorkbenchControl {
  readonly id: string;
  readonly initialClient?: ProductAccessId;
  /** The clients a held key's file can be written for. */
  readonly localFiles: readonly SetupFileTarget[];
  /** The organization's key page: one key, by replacing it and downloading its package. */
  readonly selected?: SetupWorkbenchKey;
  /** The selected key's page writes a file from the key the person saved instead. */
  readonly held?: boolean;
  /** The member's own setup: where a request shows up, and a new key for each client. */
  readonly member?: { readonly requests: string; readonly requestsTitle: string; readonly timeline: string; readonly newKey?: Readonly<Partial<Record<ProductAccessId, {readonly label: string; readonly href: string}>>> };
}

export function SetupWorkbenchView({control}: {readonly control: SetupWorkbenchControl}) {
  return control.selected && !control.held ? <ReplaceKey apiKey={control.selected}/> : <HeldKey control={control}/>;
}

/** Replacing issues one package with every client of the key, so there is no client to choose. */
function ReplaceKey({apiKey: key}: {readonly apiKey: SetupWorkbenchKey}) {
  const {replacement, replacementBlocker: blocker} = key;
  return <section className="sheet setup-workbench" id={SECTION.syncConfiguration} tabIndex={-1} aria-label="更换密钥" data-task-help="configuration" data-setup-selected-key={key.id} data-configuration-mode="replace">
    <div className="sheet-body">
      {replacement ? <form className="fields" method="post" action={replacement.action} data-action="create-setup-package" autoComplete="off" data-dashboard-draft="replacement" data-draft-scope="setup" {...confirmationAttributes({primary: replacement.confirmation, details: replacement.confirmationDetails})}>
        <input type="hidden" name="confirm" value="1"/><input type="hidden" name="return" value={replacement.returnHref}/>
        <div className="field"><Label htmlFor="replacement-expiry">新密钥的到期时间（UTC，可选）</Label>
          <Input id="replacement-expiry" name="expires_at_utc" type="datetime-local" min="0001-01-01T00:00" max="9999-12-31T23:59:59" step="1" aria-describedby="replacement-expiry-hint"/>
          <span className="hint" id="replacement-expiry-hint">留空为 90 天，最长 365 天</span></div>
        <ConfirmationFallback message={replacement.confirmation} details={replacement.confirmationDetails}/>
        <div><Button type="submit">更换密钥并下载配置包</Button></div>
      </form> : <div className="fields">
        {blocker ? <p className="note" data-issuance-blocker={blocker.reason}><Icon name="attention"/><span>{blocker.message}<TaskLink href={blocker.href}>{blocker.action}</TaskLink></span></p> : null}
      </div>}
      <section className="setup-target">
        {replacement ? <><h2>下载之后</h2><ol className="setup-steps">
          {key.files.map(file => <li key={file.client} data-setup-client={file.client}><p>{installStep(file)}</p></li>)}
          <li><p>启动{clientName(key.files.length === 1 ? key.files[0] : undefined)}发送一次请求，确认可用。</p></li>
          <li><p>撤销原密钥。更换不会让它自动失效。</p></li>
        </ol></> : key.preflight ? <><h2>更换前核对</h2><dl className="pairs">{key.preflight.map(row =>
          <div key={row.fact} data-preflight={row.fact} data-preflight-state={row.state}><dt>{row.label}</dt><dd>{row.value}</dd></div>)}</dl></> : null}
      </section>
    </div>
  </section>;
}

/** One client choice owns the destination, public template and local download. */
function HeldKey({control}: {readonly control: SetupWorkbenchControl}) {
  const enhanced = useEnhanced();
  const {selected: key, member} = control;
  // A selected key writes files only for the clients it serves, and a sole one needs no choice.
  const files = key?.files ?? control.localFiles;
  const initialClient = control.initialClient ?? (key?.files.length === 1 ? key.files[0]!.client : "");
  const [client,setClient] = useState<string>(initialClient);
  const [discardFocus,setDiscardFocus] = useState<string | null>(null);
  const form = useRef<HTMLFormElement | null>(null);
  const clientTabs = useRef<HTMLDivElement | null>(null);
  const activeFile = files.find(file => file.client === client);
  const otherFiles = files.filter(file => file !== activeFile);
  useLayoutEffect(() => {
    if (discardFocus === null || client !== discardFocus) return;
    if (clientTabs.current?.isConnected) clientTabs.current.querySelector<HTMLButtonElement>(discardFocus ? '[data-slot="tabs-trigger"][data-state="active"]' : '[data-slot="tabs-trigger"]')?.focus();
    setDiscardFocus(null);
  },[client,discardFocus]);
  const chooseClient = (next: string): void => {
    setDiscardFocus(null);
    setClient(next);
    const main = form.current?.closest("main");
    const address = main?.dataset.consoleReadUrl;
    if (member && main && address) {
      const url = new URL(address,location.origin);
      url.searchParams.set("client",next);
      main.dataset.consoleReadUrl = url.pathname + url.search;
      history.replaceState(history.state,"",main.dataset.consoleReadUrl + location.hash);
    }
    const select = form.current?.elements.namedItem("client");
    if (select instanceof HTMLSelectElement) {
      select.value = next;
      select.dispatchEvent(new Event("change",{bubbles:true}));
    }
  };
  useLayoutEffect(() => {
    const current = form.current;
    if (!current) return;
    const restore = (): void => {
      const select = current.elements.namedItem("client");
      if (select instanceof HTMLSelectElement) setClient(select.value);
    };
    const discard = (): void => {
      const select = current.elements.namedItem("client");
      if (select instanceof HTMLSelectElement) setDiscardFocus(select.value);
    };
    // A task can restore the native select before the deferred workbench loads.
    // Read that choice before enabling tabs, then follow later restores.
    restore();
    current.addEventListener("console:restore",restore); current.addEventListener("console:discard",discard);
    return () => {current.removeEventListener("console:restore",restore); current.removeEventListener("console:discard",discard);};
  },[]);
  const newKey = activeFile && member?.newKey?.[activeFile.client as ProductAccessId];
  // Before a client is chosen, and without scripts, every client's own last result is told.
  const verifications = key ? activeFile ? key.verifications.filter(row => row.client === client) : key.verifications : [];
  return <section className="sheet setup-workbench" id={SECTION.syncConfiguration} tabIndex={-1} aria-label="配置客户端" data-task-help="configuration" data-setup-selected-key={key?.id} data-sync-configuration="local-only" data-configuration-mode="held">
    <Tabs ref={clientTabs} activationMode="manual" value={client} onValueChange={chooseClient} className="sheet-body">
      <form ref={form} className="fields" data-local-config-sync="true" autoComplete="off" data-dashboard-draft="sync" data-draft-scope={`sync-${initialClient || "choice"}`}>
        <div className="field"><span className="setup-label" id={`${control.id}-client`}>客户端</span>
          <TabsList aria-labelledby={`${control.id}-client`}>{files.map(file =>
            <TabsTrigger key={file.client} value={file.client} disabled={!enhanced} id={`${control.id}-tab-${file.client}`} aria-controls={`${control.id}-panel`}>{file.clientLabel}</TabsTrigger>)}</TabsList>
          {/* The draft keeps the choice in this control. */}
          <select name="client" hidden defaultValue={initialClient} onChange={event => setClient(event.target.value)}><option value=""/>{files.map(file => <option key={file.client} value={file.client}>{file.clientLabel}</option>)}</select>
        </div>
        <div className="field"><Label htmlFor={`${control.id}-held`}>创建时保存的完整密钥</Label>
          <Input id={`${control.id}-held`} name="existing_key" type="password" autoComplete="off" required disabled={!enhanced} aria-describedby={`${control.id}-held-hint`}/>
          <span className="hint" id={`${control.id}-held-hint`}>只在本机写入配置文件，不会上传</span></div>
        <div><Button type="submit" disabled={!enhanced || !activeFile}>生成配置文件</Button></div>
        {newKey ? <p className="quiet">没有保存就无法找回。<a className="link" href={newKey.href}>创建新的 {newKey.label} 密钥</a>，密钥和配置文件会一起给出。</p> : null}
        <noscript><p className="note">要在这台设备上生成文件或切换客户端，请启用 JavaScript。</p></noscript>
      </form>
      {/* One panel serves every client. Its relations are named from the control, because ids
          generated for the whole server document differ from this island's own once it re-renders. */}
      <TabsContent value={client} id={`${control.id}-panel`} aria-labelledby={activeFile ? `${control.id}-tab-${activeFile.client}` : `${control.id}-client`}>
        {activeFile ? <SetupFileTargetView key={activeFile.client} file={activeFile} enhanced={enhanced}/> : <p className="quiet">选择客户端后，这里给出安装位置和配置模板。</p>}
        {otherFiles.length ? <noscript>{otherFiles.map(file => <SetupFileTargetView key={file.client} file={file} enhanced={false}/>)}</noscript> : null}
      </TabsContent>
    </Tabs>
    {key ? <div className="sheet-foot">
      <p>启动{clientName(activeFile)}发送一次请求才能确认可用。{verifications.map(row => <span key={row.client} data-client-verification={row.client} data-result={row.result} data-recorded-at={row.at ?? undefined} data-read-state={row.readState ?? undefined}>{recordedResult(row, activeFile ? null : files.find(file => file.client === row.client)?.clientLabel ?? row.client)}</span>)}</p>
      <TaskLink className="link" href={key.requestsHref}>请求记录</TaskLink>
    </div> : member ? <div className="sheet-foot setup-check">
      <p>启动{clientName(activeFile)}发送一次请求，确认可用。结果记在<a className="link" href={member.requests}>{member.requestsTitle}</a>，被拒的记在<a className="link" href={member.timeline}>时间线</a>，两处都没有，说明请求没有到达 Relay，或配置里的密钥不对。</p>
      <p>请管理员排查时，提供记录 ID、时间和客户端名称，不要附密钥、完整配置、提示词或响应内容。</p>
    </div> : null}
  </section>;
}

/** The client a request is sent from. An API without a client of its own is used by the project's. */
function clientName(file: SetupFileTarget | undefined): string {
  return !file ? "客户端" : file.installTarget === null ? `使用 ${file.clientLabel} 的客户端` : ` ${file.clientLabel} `;
}
function recordedResult({result, at, readState}: SetupVerification, clientLabel: string | null): string {
  const subject = clientLabel ? `${clientLabel}：` : "这把密钥";
  if (readState) return `${clientLabel ? subject : "这把密钥的"}请求记录暂时无法读取。`;
  if (!at) return `${subject}还没有任务记录。`;
  return `${subject}最近一次任务在 ${formatOperatorInstant(at)} ${result === "works" ? "成功" : result === "failed" ? "失败" : "被上游接受，结果未确认"}。`;
}
