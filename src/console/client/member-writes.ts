import { consoleActorId, retainConsoleActor, endConsoleRuntime, recordConsoleOutcome } from "./authority";
import type { WriteContext, WriteScope } from "./mutations";
import { memberHref as personalHref, memberSubmissionKeyId } from "../member-href";
import { memberKeyCommand } from "../member-routes";
import { consoleLoginTarget } from "../return-target";
import { buttonVariants } from "../ui/components/button";

type Control = HTMLInputElement | HTMLButtonElement | HTMLSelectElement;
function isControl(value: Element): value is Control {
  return value instanceof HTMLInputElement || value instanceof HTMLButtonElement || value instanceof HTMLSelectElement;
}
function memberDocument(document: Document): {document: Document; main: HTMLElement} | null {
  const main = document.querySelector<HTMLElement>(".console-simple main#content");
  return main ? {document, main} : null;
}

/** Personal key writes: results are member documents, and an acknowledgement is
 * reported complete only after a fresh read of the keys page. */
export function memberWrites(): WriteScope {
  const serviceId = /^\/me\/service-accounts\/([^/]+)/.exec(location.pathname)?.[1];
  const memberHref = (view: Parameters<typeof personalHref>[0], key?: string): string => personalHref(view,key,serviceId ? decodeURIComponent(serviceId) : undefined);
  const returnPath = new URL(memberHref("keys"),location.href).pathname;
  const validReturn = (url: URL): boolean => url.origin === location.origin && url.pathname === returnPath && url.searchParams.get("view") === "keys";
  const blockDocument = (context: WriteContext): void => {
    context.blockDocument();
    const main = document.querySelector<HTMLElement>("main#content"); if (!main) return;
    main.querySelectorAll<HTMLButtonElement>("form button").forEach(button => {if (button.type === "submit") button.disabled = true;});
  };
  /** Stable hooks describe the outcome so tests and styling do not depend on the copy. */
  const feedback = (message: string, state: "pending" | "error" | "success", focus = false, recoveryHref?: string, hooks: {errorCode?: string; refresh?: "current" | "stale"; recoveryLabel?: string} = {}): void => {
    const main = document.querySelector<HTMLElement>("main#content"); if (!main) return;
    main.querySelector("[data-member-feedback]")?.remove();
    const notice = document.createElement("div"); notice.dataset.memberFeedback = "";
    notice.className = "member-feedback"; notice.dataset.state = state; notice.setAttribute("role", state === "error" ? "alert" : "status"); notice.setAttribute("aria-live", "polite");
    // The refreshed list shows the result itself, so its confirmation is brief.
    if (hooks.refresh === "current") notice.dataset.briefSuccess = "true";
    if (hooks.errorCode) notice.dataset.errorCode = hooks.errorCode;
    if (hooks.refresh) notice.dataset.refresh = hooks.refresh;
    const text = document.createElement("p"); text.textContent = message; notice.append(text);
    if (state === "pending") {
      const stop = document.createElement("button"); stop.type = "button"; stop.dataset.slot = "button"; stop.dataset.variant = "outline"; stop.dataset.stopWaiting = ""; stop.className = buttonVariants({variant: "outline"}); stop.textContent = "停止等待"; notice.append(stop);
    }
    if (recoveryHref) { const link = document.createElement("a"); link.href = recoveryHref; link.textContent = hooks.recoveryLabel ?? "查看当前密钥"; notice.append(link); }
    main.prepend(notice);
    if (focus) { notice.tabIndex = -1; notice.focus(); notice.scrollIntoView({block: "nearest"}); }
  };
  const show = (result: {document: Document; main: HTMLElement}, href = memberHref("keys")): void => {
    document.querySelector("main#content")?.replaceWith(result.main); document.title = result.document.title;
    history.replaceState(null, "", href);
    const focus = result.main.querySelector<HTMLElement>("[data-one-time-key],h1"); if (focus) {focus.tabIndex = -1; focus.focus(); focus.scrollIntoView({block: "start"});}
  };
  return {
    owns: (_form, action) => memberKeyCommand(action.pathname, "POST")?.write === true,
    rejections: [400, 403, 404, 409, 422],
    install(context) {
      document.addEventListener("click", event => {
        const link = event.target instanceof Element ? event.target.closest("a[href]") : null;
        if (context.isPending() && link) event.preventDefault();
      }, {signal: context.signal});
    },
    begin(form, _submitter, body, context) {
      const controls = Array.from(document.querySelectorAll("main form button,main form input,main form select")).filter(isControl);
      const disabled = new Map(controls.map(control => [control, control.disabled])); controls.forEach(control => {control.disabled = true;}); form.setAttribute("aria-busy", "true");
      document.querySelectorAll("[data-member-nav] a").forEach(link => link.setAttribute("aria-disabled", "true"));
      feedback("正在提交…停止等待不会撤销服务器上的操作。", "pending");
      let acknowledged: string | null = null;
      const submittedReturn = body.get("return");
      const parsedReturn = new URL(submittedReturn || memberHref("keys"), location.href);
      let href = validReturn(parsedReturn)
        ? memberHref("keys", parsedReturn.searchParams.get("key") ?? undefined) : memberHref("keys");
      const command = memberKeyCommand(new URL(form.getAttribute("action") ?? "", location.href).pathname, "POST");
      const selected = command?.operation === "revoke" && command.keySegment !== undefined ? decodeURIComponent(command.keySegment) : null;
      const bulk = command?.operation === "revoke-all";
      const issuing = command?.operation === "create" || command?.operation === "replace";
      const submissionId = body.get("submission_id");
      const actorId = consoleActorId();
      if (selected !== null) href = memberHref("keys", selected);
      const refresh = async (signal: AbortSignal): Promise<boolean> => {
        const read = await fetch(href, {headers: {Accept: "text/html"}, credentials: "same-origin", cache: "no-store", signal});
        const result = read.ok ? memberDocument(new DOMParser().parseFromString(await read.text(), "text/html")) : null;
        if (context.isDisposed()) return false;
        if (result && !retainConsoleActor(result.document, acknowledged ? "confirmed" : "read")) return false;
        if (!result?.main.querySelector('[data-member-view="keys"]') || result.main.querySelector('[data-read-state="unknown"],[data-read-state="unavailable"]')) return false;
        show(result, href); recordConsoleOutcome("confirmed"); feedback(acknowledged!, "success", false, undefined, {refresh: "current"}); return true;
      };
      return {
        async document(response, doc, request) {
          const result = memberDocument(doc);
          const terminal = result?.main.querySelector<HTMLElement>("[data-console-terminal-result]");
          const loginHref = consoleLoginTarget(terminal?.dataset.consoleNext ?? "");
          if (response.status === 403 && loginHref && result) {
            // A known authentication rejection is not an uncertain mutation.
            endConsoleRuntime(); show(result, loginHref);
            document.querySelector("[data-member-nav]")?.remove();
            document.querySelectorAll(".identity").forEach(node => node.remove());
            return "known";
          }
          const confirmedTarget = result?.main.querySelector<HTMLElement>('[data-member-result="confirmed"]')?.dataset.memberReturn;
          const matchesOperation = selected !== null ? confirmedTarget === href : !bulk || confirmedTarget === memberHref("keys");
          const authorityOutcome = result?.main.querySelector('[data-member-result="rejected"]') && [400,403,404,409,422,503].includes(response.status) ? "rejected"
            : response.ok && matchesOperation && result?.main.querySelector('[data-one-time-key],[data-member-result="confirmed"]') ? "confirmed" : "unknown";
          recordConsoleOutcome(authorityOutcome);
          if (result && !retainConsoleActor(result.document, authorityOutcome)) return "known";
          if (response.ok && selected === null && !bulk && result?.main.querySelector("[data-one-time-key]")) {
            const target = new URL(result.main.querySelector<HTMLElement>("[data-one-time-key]")?.dataset.memberReturn ?? href, location.href);
            if (validReturn(target)) href = memberHref("keys", target.searchParams.get("key") ?? undefined);
            show(result, href); recordConsoleOutcome("confirmed"); return "known";
          }
          const outcome = result?.main.querySelector<HTMLElement>("[data-member-result]");
          if (outcome?.dataset.memberResult === "rejected" && [400,403,404,409,422,503].includes(response.status)) {
            feedback(outcome.querySelector("p")?.textContent ?? "操作未执行，请查看当前状态。", "error", true, response.status === 400 ? undefined : href, {errorCode: outcome.querySelector<HTMLElement>("[data-error-code]")?.dataset.errorCode}); return "known";
          }
          if (response.ok && outcome?.dataset.memberResult === "confirmed" && result && matchesOperation) {
            acknowledged = outcome.querySelector("p")?.textContent ?? "操作已完成。";
            const target = new URL(outcome.dataset.memberReturn ?? href, location.href);
            if (validReturn(target)) href = memberHref("keys", target.searchParams.get("key") ?? undefined);
            show(result, href); recordConsoleOutcome("confirmed");
            if (await refresh(request)) return "known";
          }
          return "unknown";
        },
        rejected(message, status, code) {
          feedback(message, "error", true, status === 403 ? href : undefined, {errorCode: code});
        },
        async finish(failed) {
          if (context.isDisposed()) return;
          // An acknowledged write is known even when the follow-up read is lost.
          const unknown = failed && acknowledged === null;
          disabled.forEach((value, control) => {control.disabled = value;}); form.removeAttribute("aria-busy"); document.querySelectorAll("[data-member-nav] a").forEach(link => link.removeAttribute("aria-disabled"));
          if (acknowledged !== null && !document.querySelector('[data-member-feedback][data-state="success"]')) {
            blockDocument(context); context.block(form);
            form.querySelectorAll<HTMLButtonElement>('button[type="submit"]').forEach(button => {button.disabled = true;});
            feedback(`${acknowledged} 列表还没有刷新，请查看当前密钥，不要再次提交。`, "success", true, href, {refresh: "stale"});
          }
          if (unknown) {
            blockDocument(context); context.block(form);
            form.querySelectorAll<HTMLButtonElement>('button[type="submit"]').forEach(button => {button.disabled = true;});
            recordConsoleOutcome("unknown");
            if (selected !== null) {
              feedback("撤销结果尚未确认。请先读取这把密钥的状态，不要重复提交。", "error", true, href, {recoveryLabel:"查看这把密钥的当前状态"});
            } else if (submissionId && actorId && issuing) {
              const key = await memberSubmissionKeyId(actorId, submissionId);
              if (!context.isDisposed()) feedback("操作结果尚未确认。请核对本次创建的密钥，不要重复提交。如果已创建且未保存完整密钥，请撤销这把密钥，再创建新密钥。", "error", true, memberHref("keys", key));
            } else {
              feedback("操作结果尚未确认。请先查看当前密钥，不要重复提交。", "error", true, href);
            }
          }
        }
      };
    }
  };
}
