import { retainConsoleActor, endConsoleRuntime, recordConsoleOutcome } from "./authority";
import type { TaskController } from "./navigation";
import type { WriteScope } from "./mutations";
import { consoleLoginTarget, consoleReturnTarget } from "../return-target";
import { runtimeClientRevokeCommand } from "../runtime-location";

type Control = HTMLButtonElement | HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
function isControl(value: Element): value is Control {
  return value instanceof HTMLButtonElement || value instanceof HTMLInputElement || value instanceof HTMLSelectElement || value instanceof HTMLTextAreaElement;
}
function owns(form: HTMLFormElement, action: URL): boolean {
  return !form.matches("[data-local-config-sync]") && (action.pathname.startsWith("/admin/ui/") || runtimeClientRevokeCommand(action.pathname) !== null);
}
function ownedForm(form: HTMLFormElement): boolean {
  const action = new URL(form.getAttribute("action") ?? "", location.href);
  return form.method === "post" && action.origin === location.origin && owns(form, action);
}

/** Organization console writes: results are dashboard documents shown by the task controller. */
export function organizationWrites(navigation: TaskController): WriteScope {
  const focusNotice = (): void => {
    const region = document.querySelector<HTMLElement>("[data-dashboard-notice]"); if (!region) return;
    region.tabIndex = -1; region.focus({ preventScroll: true }); region.scrollIntoView({ block: "nearest" });
  };
  const readUrl = (): URL => { const url = navigation.currentUrl(); url.searchParams.delete("task"); return url; };
  return {
    owns,
    rejections: [400, 401, 403, 409, 422],
    blocked: () => document.documentElement.hasAttribute("data-console-authority-pending"),
    begin(form, submitter, _body, context) {
      const controls = [...document.querySelectorAll('.shell form button,.shell form input[type="submit"]'), ...form.elements].filter(isControl);
      const disabled = new Map(controls.map(control => [control, control.disabled]));
      // Only the latest write's result stays, except a one-time key that was not saved yet.
      document.querySelectorAll("[data-mutation-flash]:not([data-one-time-key])").forEach(result => result.remove());
      navigation.setMutationPending(true); controls.forEach(control => { control.disabled = true; });
      form.setAttribute("aria-busy", "true"); const action = submitter?.textContent?.trim() || "提交"; navigation.notice(`正在${action}…`, "pending");
      const timer = setTimeout(() => { if (context.isPending()) navigation.notice(`仍在等待“${action}”的结果。停止等待不会撤销服务器上的操作。`, "pending"); }, 20000);
      const unknownResult = (): void => {
        context.block(form); context.blockDocument(); navigation.discardDraft(form);
        document.querySelector<HTMLElement>("main#content")?.querySelectorAll("form").forEach(candidate => {
          if (!ownedForm(candidate)) return;
          Array.from(candidate.elements).forEach(control => {
            if ((control instanceof HTMLButtonElement || control instanceof HTMLInputElement) && control.type === "submit") control.disabled = true;
          });
        });
        navigation.notice("操作结果尚未确认，请先查看当前状态。不要重复提交。", "error", readUrl(), form.dataset.reconcileLabel ?? "查看当前状态"); focusNotice();
      };
      return {
        async document(response, doc) {
          const terminal = doc.querySelector<HTMLElement>("[data-console-terminal-result]");
          const incomingMain = doc.querySelector("main#content");
          const shells = Array.from(doc.querySelectorAll(".shell"));
          const publicLayout = shells.length <= 1 && shells.every(shell => shell.childElementCount === 1 && shell.firstElementChild === incomingMain && shell.contains(terminal));
          const unknownTarget = terminal?.dataset.consoleTerminalResult === "unknown" ? consoleReturnTarget(terminal.dataset.consoleNext ?? "") : null;
          const knownTarget = consoleLoginTarget(terminal?.dataset.consoleNext ?? "") ?? consoleReturnTarget(terminal?.dataset.consoleNext ?? "");
          const unknownLink = doc.querySelector<HTMLAnchorElement>('[data-console-recovery] a');
          const publicUnknown = Boolean(publicLayout && unknownTarget && unknownLink && consoleReturnTarget(unknownLink.getAttribute("href") ?? "") === unknownTarget
            && doc.querySelector('[data-console-recovery] [data-console-outcome="unknown"]')
            && !doc.querySelector('[data-console-actor-id],[data-console-email],[data-dashboard-nav],[data-member-nav],[data-dashboard-view],[data-member-view],.account-identity,form,[data-ui-props],script[type="application/json"],[data-one-time-key]'));
          if (terminal && incomingMain && (publicUnknown
            || terminal.dataset.consoleTerminalResult !== "unknown" && (response.ok || response.status === 403) && knownTarget)) {
            navigation.discardDraft(form); navigation.dispose(); endConsoleRuntime();
            document.body.replaceChildren(...doc.body.childNodes); document.body.className = doc.body.className; document.title = doc.title;
            history.replaceState(null, "", publicUnknown ? unknownTarget! : knownTarget!);
            const heading = document.querySelector<HTMLElement>("h1"); if (heading) {heading.tabIndex = -1; heading.focus();}
            return "known";
          }
          const result = doc.querySelector<HTMLElement>("main[data-dashboard-mutation]");
          const url = result?.dataset.dashboardUrl ? new URL(result.dataset.dashboardUrl, location.href) : null;
          if (!result || url?.origin !== location.origin || !["/", "/admin"].includes(url.pathname) || !doc.querySelector(".shell")) return "unknown";
          const outcome = result.dataset.dashboardMutation?.endsWith("_error") ? "rejected" : "confirmed";
          recordConsoleOutcome(outcome);
          if (!retainConsoleActor(doc, outcome)) return "known";
          const inputError = doc.querySelector<HTMLElement>("[data-mutation-input-error]");
          if (inputError) {
            const recovery = inputError.querySelector<HTMLAnchorElement>("a[data-rejected-read]");
            const recoveryUrl = recovery ? new URL(recovery.getAttribute("href") ?? "", location.href) : null;
            navigation.notice(inputError.querySelector("p")?.textContent ?? inputError.textContent ?? "请检查填写的内容。", "error", recoveryUrl?.origin === location.origin ? recoveryUrl : null, recovery?.textContent?.trim() || "查看当前状态", inputError.querySelector<HTMLElement>("[data-error-code]")?.dataset.errorCode);
            focusNotice(); return "known";
          }
          navigation.showMutationResult(doc, form); recordConsoleOutcome(outcome); return "known";
        },
        rejected(message, status, code) {
          const denied = [401, 403].includes(status);
          if (denied) { context.block(form); navigation.discardDraft(form); }
          // Lost authority and a changed object are answered by the current page; a refused value by the form still on screen.
          const read = denied || status === 409;
          navigation.notice(message, "error", read ? readUrl() : null, read ? "查看当前状态" : undefined, code);
          focusNotice();
        },
        finish(unknown) {
          clearTimeout(timer);
          if (context.isDisposed()) return;
          navigation.setMutationPending(false); disabled.forEach((value, control) => { control.disabled = value; }); form.removeAttribute("aria-busy");
          if (unknown) unknownResult();
        }
      };
    }
  };
}
