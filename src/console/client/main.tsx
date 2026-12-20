import { afterDocumentParsed } from "./document-ready";
import { initializeRecovery } from "./recovery";
import { useEffect, useRef, useState } from "react";
import { createRoot, hydrateRoot, type Root } from "react-dom/client";
import { flushSync } from "react-dom";
import { AlertDialog, AlertDialogContent, AlertDialogHeader, AlertDialogTitle, AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction } from "../ui/components/alert-dialog";
import { createDrafts } from "./drafts";
import { createTaskController } from "./navigation";
import { initializeBackgroundRefresh } from "./background-refresh";
import { initializeCredentialStatus } from "./credential-status";
import { initializeCredentialWorkspace } from "./credential-workspace";
import { initializeMutations } from "./mutations";
import { initializeMemberMutations } from "./member-mutations";
import { initializeMemberKeyRows, disposeMemberKeyRows } from "./member-key-rows";
import { initializeVisibleRowFilters } from "./filters";
import { initializeSetup } from "./setup";
import { AccessChoiceView, AddAccountView, MemberKeyForm } from "../ui/forms";
import { CopySecretView, DisclosureView } from "../ui/secrets";
import { readAccessChoice, readAddAccount, readCopySecret, readDisclosure, readMemberKeyForm } from "../ui/models";
import { AccountMenuView, readAccountMenu } from "../ui/account-menu";
import { SetupFilesView, readSetupFiles } from "../ui/setup-files";
import { TaskEditorView, readTaskEditor } from "../ui/task-editor";
import { CreditTableView, readCreditTable } from "../ui/credit-table";
import { PeopleCreateView, readPeopleCreate } from "../ui/people-create";
import { ReviewCounts } from "../ui/review-counts";

interface PendingConfirmation {
  form: HTMLFormElement;
  submitter: HTMLElement | null;
  message: string;
  details: string;
  counts: Array<{label:string;value:string}>;
  items: string[];
  label: string;
  destructive: boolean;
}

function hideFallbacks(root: ParentNode): void {
  const nodes = Array.from(root.querySelectorAll<HTMLElement>("[data-confirmation-fallback]"));
  if (root instanceof HTMLElement && root.matches("[data-confirmation-fallback]")) nodes.push(root);
  // The dialog repeats the same consequence on submission, so the whole native prompt,
  // including its help button, leaves the enhanced layout.
  nodes.forEach((node) => {
    node.hidden = true;
    node.querySelector("input")?.setAttribute("disabled", "");
    const prompt = node.closest<HTMLElement>("[data-confirmation-prompt]");
    if (prompt) prompt.hidden = true;
  });
}

function confirmationItems(form: HTMLFormElement): string[] {
  if (form.dataset.action === "credential-migrate") {
    return Array.from(form.querySelectorAll<HTMLInputElement>("input[data-migration-choice]:checked"), input => input.dataset.migrationChoice!);
  }
  const rows = form.querySelectorAll<HTMLElement>("[data-quota-default][data-quota-label]");
  if (rows.length) {
    const fields = new FormData(form);
    return Array.from(rows, row => {
      const surface = row.dataset.quotaDefault!;
      return `${row.dataset.quotaLabel}　${fields.get("expected_" + surface)} → ${fields.get(surface)} credits / 月`;
    });
  }
  return Array.from(form.querySelectorAll("[data-approval-item]"), item => item.textContent ?? "");
}

function ConfirmDialog() {
  const returnFocus = useRef<HTMLElement | null>(null);
  const [pending, setPending] = useState<PendingConfirmation | null>(null);

  useEffect(() => {
    hideFallbacks(document);
    const onSubmit = (event: Event): void => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement) || !form.matches("form[data-confirmation]")) return;
      if (document.documentElement.hasAttribute("data-console-authority-pending")
        || document.querySelector('main[data-mutation-pending="true"],main form[aria-busy="true"],main[data-member-mutation-blocked="true"],main[data-dashboard-mutation-blocked="true"]')) {
        delete form.dataset.confirmed;
        event.preventDefault(); event.stopImmediatePropagation(); return;
      }
      if (form.dataset.confirmed === "true") {
        delete form.dataset.confirmed;
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const submitter = event instanceof SubmitEvent && event.submitter instanceof HTMLElement ? event.submitter : null;
      returnFocus.current = submitter;
      setPending({
        form,
        submitter,
        message: (form.dataset.confirmation ?? "")
          + (form.hasAttribute("data-confirm-email") ? ` 新邮箱：${new FormData(form).get("email") ?? ""}` : "")
          + (form.hasAttribute("data-confirm-service-owner") ? ` 新的管理人：${form.querySelector<HTMLSelectElement>('select[name="owner_selection"]')?.selectedOptions[0]?.textContent ?? "未选择"}` : "")
          + (form.hasAttribute("data-confirm-credential") ? ` 选择的连接：${form.querySelector<HTMLSelectElement>('select[name="credential_id"],select[name="replacement_credential_id"]')?.selectedOptions[0]?.textContent ?? "未选择"}` : ""),
        details: form.dataset.confirmationDetails ?? "",
        counts: Array.from(form.querySelectorAll<HTMLElement>("[data-approval-summary] [data-review-label]"), item => ({
          label:item.dataset.reviewLabel!,value:item.dataset.reviewValue!
        })),
        items: confirmationItems(form),
        label: submitter?.dataset.confirmLabel || submitter?.textContent?.trim() || "确认",
        destructive: submitter?.dataset.variant === "destructive"
      });
    };
    document.addEventListener("submit", onSubmit, true);
    return () => {
      document.removeEventListener("submit", onSubmit, true);
    };
  }, []);

  const close = (): void => setPending(null);
  const confirm = (): void => {
    const current = pending;
    setPending(null);
    if (!current?.form.isConnected) return;
    current.form.dataset.confirmed = "true";
    current.form.requestSubmit(current.submitter instanceof HTMLButtonElement ? current.submitter : undefined);
  };

  return <AlertDialog open={pending !== null} onOpenChange={(open) => { if (!open) close(); }}>
    <AlertDialogContent data-action-confirmation="" onCloseAutoFocus={(event) => {
      event.preventDefault();
      if (returnFocus.current?.isConnected) returnFocus.current.focus();
    }}>
      <AlertDialogHeader>
        <AlertDialogTitle>{pending?.label ?? "确认操作"}</AlertDialogTitle>
        {/* The dialog is the on-demand surface: the primary sentence leads and the details stay visible below it. */}
        <AlertDialogDescription asChild data-tone={pending?.destructive ? "bad" : undefined}><div><p>{pending?.message}</p>
          {pending?.counts.length ? <ReviewCounts counts={pending.counts}/> : null}
          {pending?.items.length ? <><p>{pending.form.dataset.approvalHeading ?? "新增高风险写入"}</p><ul>{pending.items.map(item=><li key={item}><code>{item}</code></li>)}</ul></> : null}
          {pending?.details ? <p className="confirmation-details" data-confirmation-details="">{pending.details}</p> : null}</div></AlertDialogDescription>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel className="confirmation-cancel" autoFocus>取消</AlertDialogCancel>
        <AlertDialogAction className="confirmation-submit" variant={pending?.destructive ? "destructive" : "default"} onClick={confirm}>{pending?.label ?? "确认"}</AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>;
}

function parseJson(text: string): unknown {
  try { return JSON.parse(text); } catch { return null; }
}

const pendingTrees = new WeakSet<HTMLElement>();
const hydrated = new Map<HTMLElement, Root>();
const consumed = new WeakSet<HTMLScriptElement>();

// A deferred island can arrive after a task change. Keep the native fallback
// in place and never hydrate a different task that reused the same root id.
function showLoadFailure(node: Element): void {
  if (!node.isConnected) return;
  const message = document.createElement("p");
  message.setAttribute("role", "status");
  message.textContent = "部分交互未能加载，请重新打开此页面。";
  node.after(message);
}

function hydrateControl(node: HTMLScriptElement): void {
  if (consumed.has(node) || !node.textContent) return;
  consumed.add(node);
  const value = parseJson(node.textContent);
  if (node.dataset.uiProps === "people-create") {
    const control = readPeopleCreate(value); const root = document.getElementById("people-create-root");
    if (control && root && !hydrated.has(root)) hydrated.set(root, hydrateRoot(root, <PeopleCreateView control={control}/>));
    return;
  }
  if (node.dataset.uiProps === "credit-table") {
    const rows = readCreditTable(value); const root = document.getElementById("person-credit-table-root");
    if (rows && root && !hydrated.has(root)) hydrated.set(root, hydrateRoot(root, <CreditTableView rows={rows}/>));
    return;
  }
  if (node.dataset.uiProps === "task-editor") {
    const control = readTaskEditor(value); const root = control && document.getElementById(`${control.id}-root`);
    if (control && root && !hydrated.has(root)) hydrated.set(root, hydrateRoot(root, <TaskEditorView control={control}/>));
    return;
  }
  if(node.dataset.uiProps==="verification"){
    void import("./page-controls").then(({Verification})=>{
      const root=document.getElementById("verification-root");
      if(node.isConnected && root && !hydrated.has(root)) hydrated.set(root,hydrateRoot(root,<Verification/>));
    }).catch(()=>showLoadFailure(node));
    return;
  }
  if (node.dataset.uiProps === "routes") {
    void import("./page-controls").then(({readRoutes, RoutesView}) => {
      if (!node.isConnected) return;
      const routes = readRoutes(value); const root = document.getElementById("routes-root");
      if (routes && root && !hydrated.has(root)) hydrated.set(root, hydrateRoot(root, <RoutesView routes={routes}/>));
    }).catch(() => showLoadFailure(node));
    return;
  }
  if (node.dataset.uiProps === "usage-comparison") {
    void import("./page-controls").then(({readUsageComparison, UsageComparison}) => {
      if (!node.isConnected) return;
      const control = readUsageComparison(value); const root = control && document.getElementById(`${control.id}-root`);
      if (!control || !root || hydrated.has(root)) return;
      hydrated.set(root, hydrateRoot(root, <UsageComparison control={control}/>));
    }).catch(() => showLoadFailure(node));
    return;
  }
  if (node.dataset.uiProps === "request-filters") {
    void import("./page-controls").then(({readRequestFilters, RequestFiltersView}) => {
      if (!node.isConnected) return;
      const control = readRequestFilters(value); const root = document.getElementById("request-filters-root");
      if (!control || !root || hydrated.has(root)) return;
      hydrated.set(root, hydrateRoot(root, <RequestFiltersView control={control}/>));
    }).catch(() => showLoadFailure(node));
    return;
  }
  if (node.dataset.uiProps === "account-menu") {
    const control = readAccountMenu(value); const root = document.getElementById("account-menu-root");
    if (!control || !root || hydrated.has(root)) return;
    hydrated.set(root, hydrateRoot(root, <AccountMenuView control={control}/>));
    return;
  }
  if (node.dataset.uiProps === "setup-files") {
    const control = readSetupFiles(value); const root = control && document.getElementById(`${control.id}-root`);
    if (!control || !root || hydrated.has(root)) return;
    hydrated.set(root, hydrateRoot(root, <SetupFilesView control={control}/>));
    return;
  }
  if (node.dataset.uiProps === "setup-workbench") {
    void import("./page-controls").then(({readSetupWorkbench, SetupWorkbenchView}) => {
      if (!node.isConnected) return;
      const control = readSetupWorkbench(value); const root = control && document.getElementById(`${control.id}-root`);
      if (!control || !root || hydrated.has(root)) return;
      hydrated.set(root, hydrateRoot(root, <SetupWorkbenchView control={control}/>));
    }).catch(() => showLoadFailure(node));
    return;
  }
  if (node.dataset.uiProps === "member-key-form") {
    const model = readMemberKeyForm(value);
    const root = document.getElementById("member-key-form");
    if (!model || !root || hydrated.has(root)) return;
    hydrated.set(root, hydrateRoot(root, <MemberKeyForm model={model} />));
    return;
  }
  if (node.dataset.uiProps === "disclosure") {
    const control = readDisclosure(value);
    if (!control) return;
    const root = document.getElementById(`${control.id}-root`);
    if (!root || hydrated.has(root)) return;
    hydrated.set(root, hydrateRoot(root, <DisclosureView control={control} />));
    return;
  }
  if (node.dataset.uiProps === "copy-secret") {
    const control = readCopySecret(value);
    const root = document.getElementById("copy-secret-root");
    if (!control || !root || hydrated.has(root)) return;
    hydrated.set(root, hydrateRoot(root, <CopySecretView control={control} />));
    return;
  }
  if (node.dataset.uiProps === "add-account") {
    const control = readAddAccount(value);
    const root = document.getElementById("add-account-root");
    if (!control || !root || hydrated.has(root)) return;
    hydrated.set(root, hydrateRoot(root, <AddAccountView control={control} />));
    return;
  }
  if (node.dataset.uiProps === "access-choice") {
    const choice = readAccessChoice(value);
    if (!choice) return;
    const root = document.getElementById(`access-choice-${choice.id}-root`);
    if (!root || hydrated.has(root)) return;
    hydrated.set(root, hydrateRoot(root, <AccessChoiceView choice={choice} />));
    return;
  }

}

// Only acknowledgements whose result is still visible on the page may expire.
const acknowledgements = new WeakMap<HTMLElement,number>();
function acknowledge(status:HTMLElement) {
  window.clearTimeout(acknowledgements.get(status));
  status.hidden=false;
  status.classList.add("console-toast");
  acknowledgements.set(status,window.setTimeout(()=>{
    status.classList.remove("console-toast");
    status.hidden=true;
    acknowledgements.delete(status);
  },4000));
}

function prepareControls(scope: ParentNode): void {
  const selector='[data-brief-success="true"]';
  if(scope instanceof HTMLElement && scope.matches(selector)) acknowledge(scope);
  scope.querySelectorAll<HTMLElement>(selector).forEach(acknowledge);
  hideFallbacks(scope);
  if (navigator.clipboard) {
    scope.querySelectorAll<HTMLButtonElement>("button[data-runtime-copy][hidden]").forEach(button => {
      const snippet = button.closest("[data-runtime-snippet]");
      const code = snippet?.querySelector("code");
      const status = snippet?.querySelector<HTMLElement>('[role="status"]');
      if (!code || !status) return;
      button.hidden = false;
      button.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(code.textContent ?? "");
          status.textContent = "已复制";
          acknowledge(status);
        } catch {
          window.clearTimeout(acknowledgements.get(status));
          status.classList.remove("console-toast");
          status.hidden=false;
          status.textContent = "无法自动复制，请选择并复制文本。";
        }
      });
    });
  }
  const scripts = Array.from(scope.querySelectorAll<HTMLScriptElement>("script[data-ui-props]"));
  if (scope instanceof HTMLScriptElement && scope.matches("[data-ui-props]")) scripts.push(scope);
  const controls = scripts.filter(node => !consumed.has(node) && Boolean(node.textContent));
  // Integration is a browser document boundary, not a React render. Finish the
  // small islands before layout so native fallback and enhanced controls cannot
  // paint as two different task layouts during in-document navigation.
  const trees=Array.from(scope.querySelectorAll<HTMLElement>("[data-feishu-tool-tree]"));
  if(scope instanceof HTMLElement&&scope.hasAttribute("data-feishu-tool-tree"))trees.push(scope);
  const nativeTrees=trees.filter(tree=>!pendingTrees.has(tree) && !hydrated.has(tree));
  if (controls.length) flushSync(() => controls.forEach(hydrateControl));
  for (const tree of nativeTrees) {
    pendingTrees.add(tree);
    void import("./page-controls").then(({FeishuToolTree, readNativeFeishuToolTree}) => {
      if (!tree.isConnected) return;
      const groups = readNativeFeishuToolTree(tree);
      const root = createRoot(tree);
      hydrated.set(tree, root);
      root.render(<FeishuToolTree groups={groups}/>);
    }).catch(() => showLoadFailure(tree));
  }
  initializeMemberKeyRows(scope);
}

export function mountConsoleDialog(root: Element): () => void {
  const dialog = createRoot(root); flushSync(() => dialog.render(<ConfirmDialog />));
  prepareControls(document);
  const observer = new MutationObserver((records) => {
    for (const record of records) for (const node of record.addedNodes) {
      if (!(node instanceof Element)) continue;
      prepareControls(node);
    }
    for (const [element, reactRoot] of hydrated) if (!element.isConnected) { reactRoot.unmount(); hydrated.delete(element); }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  return () => { observer.disconnect(); dialog.unmount(); for (const reactRoot of hydrated.values()) reactRoot.unmount(); hydrated.clear(); };
}

// Keep native GETs, history and cancellation. A comparison started in the
// list should land on the new list, even when its sort order has changed.
function initializeUsageRanges(root: ParentNode): void {
  for (const link of root.querySelectorAll<HTMLAnchorElement>(".usage-period-links a")) {
    link.addEventListener("click", () => {
      const details = document.getElementById("usage-details");
      link.hash = details && scrollY > 0 && details.getBoundingClientRect().top < innerHeight * 0.7 ? "usage-details" : "";
    });
  }
}

function clearSecrets(): void {
  // An installed app or bfcache must not replay a one-time secret.
  for (const [element, reactRoot] of hydrated) if (element.closest("[data-one-time-key]")) { reactRoot.unmount(); hydrated.delete(element); }
  document.querySelectorAll("[data-one-time-key]").forEach((node) => node.remove());
  document.querySelectorAll<HTMLInputElement>('input[type="password"],input[name="callback_url"]').forEach((input) => { input.value = ""; });
  document.querySelectorAll<HTMLScriptElement>('script[data-ui-props="copy-secret"],script[data-ui-props="disclosure"]').forEach((node) => { node.textContent = ""; });
}
afterDocumentParsed(() => {
const mount = document.querySelector("#console-dialog-root");
if (mount) {
  const unmount = mountConsoleDialog(mount);
  let stop = (): void => {};
  initializeSetup();
  const initialize = (root: ParentNode): void => { prepareControls(root); initializeUsageRanges(root); initializeVisibleRowFilters(root); initializeCredentialWorkspace(root); };
  initialize(document);
  let acceptBackground = (doc: Document): void => {
    const next = doc.querySelector(".shell"); const current = document.querySelector(".shell");
    if (!next || !current) return;
    current.replaceWith(next); document.title = doc.title;
    const header = document.querySelector(".site-header"); const nextHeader = doc.querySelector(".site-header");
    if (header && nextHeader) header.replaceWith(nextHeader);
    initialize(next);
  };
  if (document.querySelector('.shell[data-dashboard-nav]')) {
    const tasks = createTaskController(initialize, createDrafts());
    const stopMutations = initializeMutations(tasks);
    acceptBackground = tasks.acceptBackground;
    stop = () => { stopMutations(); tasks.dispose(); };
  } else if (document.querySelector("[data-member-nav]")) stop = initializeMemberMutations();
  const stopBackground = initializeBackgroundRefresh(doc => acceptBackground(doc));
  const stopCredentials = initializeCredentialStatus();
  initializeRecovery(() => { stopCredentials(); stopBackground(); stop(); disposeMemberKeyRows(); clearSecrets(); unmount(); });
  // Recovery captures the safe GET and known outcome before this independent
  // one-time cleanup removes the result marker. Neither handler replays a POST.
  window.addEventListener("pagehide", clearSecrets);
  if (document.querySelector('link[rel="manifest"]') && "serviceWorker" in navigator) {
    void navigator.serviceWorker.register("/admin/app-worker.js", { scope: "/", updateViaCache: "none" }).catch(() => {});
  }
}
});
