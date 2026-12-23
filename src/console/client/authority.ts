import type { ConsoleDenial } from '../ui/messages';

/** Retained DOM is bound to a server-projected actor, never to a reusable mailbox.
 * These checks only discard browser state; server session/role checks remain the
 * authority for every read and write. */
export type ConsoleOutcome = 'read' | 'confirmed' | 'rejected' | 'unknown';
/** Only the current task's known write outcome is retained in this document.
 * Fresh GET replacement and document disposal discard it with the task. */
export function recordConsoleOutcome(outcome: Exclude<ConsoleOutcome, 'read'>): void {
  const main = document.querySelector<HTMLElement>('main#content');
  if (main) main.dataset.consoleOutcome = outcome;
}
/** Transport completion does not settle a write. Fresh read replacement or a
 * confirmed/rejected result releases the current document's unknown outcome. */
export function hasUnknownConsoleOutcome(): boolean {
  return document.querySelector<HTMLElement>('main#content')?.dataset.consoleOutcome === 'unknown';
}
export function consoleActorId(root: ParentNode = document): string | null {
  return root.querySelector<HTMLElement>('[data-console-actor-id]')?.dataset.consoleActorId || null;
}
export function retainConsoleActor(incoming: Document, outcome: ConsoleOutcome = 'read'): boolean {
  const actor = consoleActorId();
  if (actor && consoleActorId(incoming) === actor) return true;
  document.dispatchEvent(new window.CustomEvent('console:actor-changed', {detail: {outcome, changed: Boolean(actor && consoleActorId(incoming))}}));
  return false;
}
/** This login ended or lost the page: recovery discards the page and offers one way on. `target` is
 * the address to reopen when it is not the page's own. */
export function endConsoleAuthority(reason: ConsoleDenial, target?: string): void {
  document.dispatchEvent(new window.CustomEvent('console:actor-changed', {detail: {outcome: 'read', changed: false, reason, target}}));
}
/** A bounded public terminal outcome replaces the private document completely. */
export function endConsoleRuntime(): void {
  document.dispatchEvent(new Event('console:document-ended'));
}

/** Only Relay's explicit verification failure supersedes private state. A
 * generic 503 at the edge gives no new information about this session. */
export function discardUnverifiedRead(response: Response, url: URL): boolean {
  if (response.status !== 503 || response.headers.get("X-Console-Authority") !== "unverified") return false;
  document.dispatchEvent(new window.CustomEvent("console:read-unverified", {
    detail: {target: url.href, reference: readReference(response)}
  }));
  return true;
}
export function readReference(response: Response): string {
  const id = response.headers.get("x-request-id");
  return id && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ? ` 请求 ID：${id}` : "";
}
