import { consoleWritesBlocked } from "./mutations";
let listeners: AbortController | null = null;

function inventory(): HTMLElement | null {
  return document.querySelector<HTMLElement>("[data-member-key-collection]");
}

function locked(root: HTMLElement): boolean {
  const main = root.closest<HTMLElement>("main");
  return document.documentElement.hasAttribute("data-console-authority-pending")
    || main?.dataset.mutationPending === "true" || consoleWritesBlocked()
    || main?.getAttribute("aria-busy") === "true"
    || Boolean(main?.querySelector('form[aria-busy="true"],[data-one-time-key]'));
}

/** The exact key location within the current scoped collection (member-href.ts writes `key` first). */
function keyHref(root: HTMLElement, id: string): string {
  return `${root.dataset.memberKeyCollection!}&key=${encodeURIComponent(id)}`;
}

/** Every toggle of the open key closes it to the collection; any other toggle opens its key. */
function select(root: HTMLElement, id: string | null): void {
  const rows = Array.from(root.querySelectorAll<HTMLElement>("[data-member-key-row]"));
  const selected = rows.find(row => row.dataset.memberKeyRow === id);
  for (const row of rows) {
    row.hidden = row !== selected;
    if (row === selected) row.dataset.memberKeyOpen = "true"; else delete row.dataset.memberKeyOpen;
  }
  root.querySelectorAll<HTMLElement>("[data-member-key-toggle]").forEach(trigger => {
    const open = trigger.dataset.memberKeyToggle === selected?.dataset.memberKeyRow;
    trigger.setAttribute("aria-expanded", String(open));
    trigger.setAttribute("href", open ? root.dataset.memberKeyCollection! : keyHref(root, trigger.dataset.memberKeyToggle!));
    if (open) trigger.setAttribute("aria-current", "true"); else trigger.removeAttribute("aria-current");
  });
  root.querySelectorAll<HTMLElement>("[data-key-id]").forEach(row => {
    if (row.dataset.keyId === selected?.dataset.memberKeyRow) row.dataset.state = "selected"; else delete row.dataset.state;
  });
  root.querySelectorAll<HTMLElement>("[data-member-key-missing]").forEach(row => { row.hidden = Boolean(selected) || id === null; });
  const workspace = root.closest<HTMLElement>(".member-key-workspace");
  if (workspace) workspace.dataset.selectedKey = String(Boolean(selected));
}

function create(root: HTMLElement, open: boolean): void {
  const row = root.querySelector<HTMLElement>("[data-member-create-row]");
  if (!row) return;
  row.hidden = !open;
  if (open) row.dataset.memberKeyOpen = "true"; else delete row.dataset.memberKeyOpen;
  root.querySelectorAll<HTMLElement>("[data-member-create-toggle]").forEach(trigger => trigger.setAttribute("aria-expanded",String(open)));
}

function address(root: HTMLElement, href: string): void {
  const target = new URL(href,location.href);
  const collection = new URL(root.dataset.memberKeyCollection!,location.href);
  if (target.origin !== location.origin || target.pathname !== collection.pathname || target.searchParams.get("view") !== "keys") return;
  target.hash = "";
  const main = root.closest<HTMLElement>("main");
  if (main) main.dataset.consoleReadUrl = target.pathname + target.search;
  // Reloading, sharing or coming Back shows the same key; the entry keeps its Back context.
  history.replaceState(history.state,"",target.pathname + target.search + location.hash);
}

/** Enhance only the current server-authorized rows. No reads, hidden key material,
 * or new write path is introduced; native links remain exact GET targets. */
export function initializeMemberKeyRows(scope: ParentNode): void {
  const root = scope instanceof HTMLElement && scope.matches("[data-member-key-collection]")
    ? scope : scope.querySelector<HTMLElement>("[data-member-key-collection]");
  if (!root) return;
  if (root.dataset.memberKeysEnhanced !== "true") {
    root.dataset.memberKeysEnhanced = "true";
    root.querySelectorAll<HTMLElement>("[data-member-enhanced-only]").forEach(control => {control.hidden = false;});
    // Keep an eligible first issuance open. Late enhancement must also preserve
    // an editor the member already focused or started using in the native page.
    const editor = root.querySelector<HTMLElement>("[data-member-create-row]");
    const editing = editor?.contains(document.activeElement) || editor?.querySelector<HTMLInputElement>('input[name="name"]')?.value;
    create(root,location.hash === "#member-key-form" || editor?.dataset.firstKey === "true" || Boolean(editing));
  }
  if (listeners) return;
  listeners = new AbortController(); const signal = listeners.signal;
  // A link elsewhere on the page (a client's 创建密钥) only moves the hash to the form, and
  // not at all when it is already there: open the form for it.
  document.addEventListener("click",event => {
    const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href*="#member-key-form"]:not([data-member-create-toggle])') : null;
    const current = inventory();
    if (!link || !current || event.defaultPrevented || locked(current)) return;
    const target = new URL(link.href);
    if (target.hash !== "#member-key-form" || target.origin + target.pathname + target.search !== location.origin + location.pathname + location.search) return;
    // The form preselects the client it was rendered for; a client chosen since needs the server's form.
    const row = current.querySelector<HTMLElement>("[data-member-create-row]");
    if (row && (target.searchParams.get("client") ?? "") !== (row.dataset.client ?? "")) { event.preventDefault(); history.pushState(null,"",target.href); location.reload(); return; }
    create(current,true);
  },{signal});
  document.addEventListener("click",event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const trigger = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a[data-member-key-toggle],a[data-member-create-toggle],a[data-member-create-close]") : null;
    const current = inventory(); if (!trigger || !current?.contains(trigger)) return;
    event.preventDefault(); if (locked(current)) return;
    if (trigger.hasAttribute("data-member-create-toggle") || trigger.hasAttribute("data-member-create-close")) {
      const row = current.querySelector<HTMLElement>("[data-member-create-row]");
      const open = trigger.hasAttribute("data-member-create-toggle") && Boolean(row?.hidden);
      create(current,open);
      if (!open) current.querySelector<HTMLElement>("[data-member-create-toggle]")?.focus();
      return;
    }
    const id = trigger.dataset.memberKeyToggle;
    const row = Array.from(current.querySelectorAll<HTMLElement>("[data-member-key-row]")).find(candidate=>candidate.dataset.memberKeyRow===id);
    if (!row) return;
    const open = row.hidden;
    select(current,open ? id! : null);
    address(current,open ? keyHref(current,id!) : current.dataset.memberKeyCollection!);
    const controls = Array.from(current.querySelectorAll<HTMLElement>("[data-member-key-toggle]"));
    if (open) {
      current.querySelectorAll<HTMLElement>("[data-member-key-focus]").forEach(control=>control.removeAttribute("data-member-key-focus"));
      const focus = trigger.closest("[hidden]")
        ? controls.find(control=>control.dataset.memberKeyToggle===id && !control.closest("[hidden]"))
        : trigger;
      if (focus) {
        focus.dataset.memberKeyFocus = "";
        if (focus !== trigger) focus.focus();
      }
    } else {
      (controls.find(control=>control.dataset.memberKeyToggle===id && control.hasAttribute("data-member-key-focus"))
        ?? controls.find(control=>control.dataset.memberKeyToggle===id && !control.closest("[hidden]")))?.focus();
    }
  },{signal});
}

export function disposeMemberKeyRows(): void { listeners?.abort(); listeners = null; }
