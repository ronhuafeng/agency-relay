import { recordConsoleOutcome, hasUnknownConsoleOutcome } from "./authority";
import { consoleDenialReason, consoleErrorCode, readConsoleRejection } from "../ui/messages";

const BLOCKED = "data-console-writes-blocked";

/** A previous write's outcome is not known to this document: no console write and no
 * background replace proceeds until a fresh read replaces it. Fails closed. */
export function consoleWritesBlocked(): boolean {
  return document.querySelector(`main[${BLOCKED}]`) !== null;
}

/** What one console scope's write controller shares with its forms. */
export interface WriteContext {
  readonly signal: AbortSignal;
  isPending(): boolean;
  isDisposed(): boolean;
  /** Keeps this form from submitting again until a fresh read replaces the document. */
  block(form: HTMLFormElement): void;
  /** Blocks every console write and background replace until a fresh read replaces the document. */
  blockDocument(): void;
}

/** One submission, from pending feedback to a known or unknown outcome. */
interface WriteAttempt {
  /** The server answered with a document. "unknown" when it does not confirm or reject this write. */
  document(response: Response, doc: Document, request: AbortSignal): Promise<"known" | "unknown">;
  /** The server rejected the write with an explanation the console can show. */
  rejected(message: string, status: number, code: string): void;
  /** Always called last, also after disposal; an unknown result must block replay. */
  finish(unknown: boolean): void | Promise<void>;
}

/** The result documents and feedback of one console scope. */
export interface WriteScope {
  owns(form: HTMLFormElement, action: URL): boolean;
  /** Writes of this scope wait for something other than an unknown result, such as an authority check. */
  blocked?(): boolean;
  /** Statuses whose JSON explanation is a definite rejection rather than an unknown result. */
  readonly rejections: readonly number[];
  install?(context: WriteContext): void;
  begin(form: HTMLFormElement, submitter: HTMLElement | null, body: URLSearchParams, context: WriteContext): WriteAttempt;
}

const ACTOR_CHANGED = ["admin_auth_required", "admin_required", "console_identity_changed"];

/** The one console write controller. A write is never replayed: an outcome is pending,
 * rejected, confirmed or unknown, and an unknown one blocks further writes until a
 * fresh read. The scope interprets its own result documents. */
export function initializeMutations(scope: WriteScope): () => void {
  let disposed = false;
  let pending: AbortController | null = null;
  const blocked = new WeakSet<HTMLFormElement>();
  const listeners = new AbortController(); const signal = listeners.signal;
  const context: WriteContext = {signal, isPending: () => pending !== null, isDisposed: () => disposed, block: form => {blocked.add(form);},
    blockDocument: () => { document.querySelector<HTMLElement>("main#content")?.setAttribute(BLOCKED, ""); }};
  const writable = (target: EventTarget | null): HTMLFormElement | null => {
    if (!(target instanceof HTMLFormElement) || target.method !== "post") return null;
    // A protocol field named "action" can shadow HTMLFormElement.action.
    const url = new URL(target.getAttribute("action") ?? "", location.href);
    return url.origin === location.origin && scope.owns(target, url) ? target : null;
  };
  document.addEventListener("submit", event => {
    const form = writable(event.target);
    if (form && (pending || blocked.has(form) || consoleWritesBlocked() || scope.blocked?.())) { event.preventDefault(); event.stopImmediatePropagation(); }
  }, {capture: true, signal});
  scope.install?.(context);
  const submit = async (form: HTMLFormElement, submitter: HTMLElement | null, body: URLSearchParams): Promise<void> => {
    recordConsoleOutcome("unknown");
    const controller = new AbortController(); pending = controller;
    const attempt = scope.begin(form, submitter, body, context);
    let unknown = false;
    try {
      const response = await fetch(form.getAttribute("action") ?? "", {method: "POST", body, headers: {Accept: "text/html"}, credentials: "same-origin", cache: "no-store", redirect: "error", signal: controller.signal});
      if (disposed) return;
      const type = response.headers.get("Content-Type") ?? "";
      if (type.includes("text/html")) {
        const doc = new DOMParser().parseFromString(await response.text(), "text/html");
        if (disposed) return;
        unknown = await attempt.document(response, doc, controller.signal) === "unknown";
      } else if (scope.rejections.includes(response.status) && type.includes("application/json")) {
        const value: unknown = await response.json(); if (disposed) return;
        const message = readConsoleRejection(value);
        if (!message) { unknown = true; return; }
        recordConsoleOutcome("rejected");
        const code = consoleErrorCode(value);
        if ([401, 403].includes(response.status) && ACTOR_CHANGED.includes(String(code)) || response.status === 404 && code === "service_not_found") {
          document.dispatchEvent(new CustomEvent("console:actor-changed", {detail: {outcome: "rejected", changed: false, reason: consoleDenialReason(response.status, code)}}));
          return;
        }
        attempt.rejected(message, response.status, typeof code === "string" ? code : "unknown");
      } else unknown = true;
    } catch { unknown = true; }
    finally {
      pending = null;
      await attempt.finish(unknown);
      if (!disposed && blocked.has(form)) form.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button[type="submit"],button:not([type]),input[type="submit"]').forEach(button => { button.disabled = true; });
    }
  };
  document.addEventListener("submit", event => {
    if (event.defaultPrevented) return; const form = writable(event.target); if (!form) return;
    const data = new FormData(form);
    const submitter = event instanceof SubmitEvent ? event.submitter : null;
    if ((submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement) && submitter.name) data.append(submitter.name, submitter.value);
    const body = new URLSearchParams(); for (const [name, value] of data) { if (typeof value !== "string") return; body.append(name, value); }
    event.preventDefault(); void submit(form, submitter, body);
    // Capture once, then clear sensitive values even when the response is lost.
    // Draft restoration already excludes password controls.
    form.querySelectorAll<HTMLInputElement>('input[type="password"]').forEach(input => {input.value = "";});
  }, {signal});
  document.addEventListener("click", event => { if (event.target instanceof Element && event.target.closest("[data-stop-waiting]")) pending?.abort(); }, {signal});
  // The notice of an unknown outcome asks the person to follow its link; every other way out still asks first.
  let reconciling = false;
  document.addEventListener("click", event => {
    reconciling = event.target instanceof Element && event.target.closest("[data-member-feedback] a[href]") !== null
      && !(event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey);
  }, {signal});
  window.addEventListener("beforeunload", event => { if (pending || hasUnknownConsoleOutcome() && !reconciling) { event.preventDefault(); event.returnValue = ""; } }, {signal});
  return () => { disposed = true; listeners.abort(); pending?.abort(); };
}
