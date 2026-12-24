import { consoleWritesBlocked } from "./mutations";
import { AUTH_MANAGEMENT_STATES, authorizationEvidence, type AuthManagementState, type StatusTone } from "../auth-management";
import { consoleDenialReason, consoleErrorCode, type ConsoleDenial } from "../ui/messages";
import { consoleActorId } from "./authority";

interface CredentialStatus {
  key: string;
  state: AuthManagementState;
  /** Whether the server offers a refresh for this state. */
  refreshable: boolean;
  admissionState: "enabled" | "paused" | null;
  statusLabel: string;
  tone: StatusTone;
  hint: string | null;
  expiresAt: string | null;
  lastRefreshAt: string | null;
}

const states = new Set<string>(AUTH_MANAGEMENT_STATES);
const tones = ["ok", "warn", "bad", "neutral"] as const;
const nullableText = (value: unknown, limit: number): boolean => value === null || typeof value === "string" && value.length <= limit;

function readStatuses(value: unknown): Map<string, CredentialStatus> | null {
  if (!value || typeof value !== "object" || !("revision" in value) || typeof value.revision !== "string" || value.revision.length > 256
    || !("credentials" in value) || !Array.isArray(value.credentials) || value.credentials.length > 1000) return null;
  const result = new Map<string, CredentialStatus>();
  for (const item of value.credentials) {
    if (!item || typeof item !== "object" || typeof item.key !== "string" || !/^(chatgpt|grok):[^\s]{1,200}$/.test(item.key)
      || result.has(item.key) || !states.has(item.state) || typeof item.refreshable !== "boolean" || !tones.includes(item.tone)
      || (item.key.startsWith("chatgpt:") ? !["enabled", "paused"].includes(item.admissionState) : item.admissionState !== null)
      || typeof item.statusLabel !== "string" || item.statusLabel.length > 200
      || !nullableText(item.hint, 1000) || !nullableText(item.expiresAt, 200) || !nullableText(item.lastRefreshAt, 200)) return null;
    result.set(item.key, item as CredentialStatus);
  }
  return result;
}

/** Pushes are invalidations only. Read local metadata before changing the current
 * actor's status; never replace a task, restore authority or probe a provider. */
export function initializeCredentialStatus(): () => void {
  const actor = consoleActorId();
  const admin = (): boolean => document.querySelector<HTMLElement>("[data-console-role]")?.dataset.consoleRole === "admin"
    && Boolean(document.querySelector(".shell[data-dashboard-nav]"));
  if (!actor || !admin()) return () => {};
  const listeners = new AbortController();
  const disabledByStatus = new WeakSet<HTMLButtonElement | HTMLInputElement>();
  const pendingHints = new WeakMap<HTMLElement, string>();
  let latest = new Map<string, CredentialStatus>();
  let observedMain = document.querySelector("main#content");
  let observedCredentials = Boolean(observedMain?.querySelector("[data-credential-key]"));
  let disposed = false;
  let generation = 0;
  let request: AbortController | null = null;
  let queued = false;
  let socket: WebSocket | null = null;
  let reconnect: number | undefined;
  let connecting: number | undefined;
  let backoff = 1000;
  const writing = (): boolean => Boolean(document.querySelector('main[data-mutation-pending="true"],main[aria-busy="true"],main form[aria-busy="true"]'));
  const ready = (): boolean => !disposed && admin() && consoleActorId() === actor && document.visibilityState === "visible"
    && Boolean(document.querySelector("main#content [data-credential-key]")) && navigator.onLine
    && !document.documentElement.hasAttribute("data-console-authority-pending") && !writing();
  const authorityChanged = (reason: ConsoleDenial | "verify-session", changed = false, denial?: Promise<ConsoleDenial>): void => {
    stop();
    document.dispatchEvent(new CustomEvent("console:actor-changed", {detail: {outcome: "read", changed, reason, denial}}));
  };
  const submits = (form: HTMLFormElement): Array<HTMLButtonElement | HTMLInputElement> => Array.from(form.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button[type="submit"],button:not([type]),input[type="submit"]'));
  const restrictRefresh = (root: HTMLElement, blocked: boolean): void => {
    root.querySelectorAll<HTMLFormElement>("form[data-credential-refresh]").forEach(form => {
      if (blocked) form.dataset.credentialRefreshBlocked = "true";
      else delete form.dataset.credentialRefreshBlocked;
      submits(form).forEach(button => {
        if (blocked) {
          if (!button.disabled) disabledByStatus.add(button);
          button.disabled = true;
        } else if (disabledByStatus.has(button) && !consoleWritesBlocked()) {
          button.disabled = false;
          disabledByStatus.delete(button);
        }
      });
    });
  };
  // Reading the connection again is worth a link only when its actions no longer fit its state: a
  // refresh this page offers is blocked, or the state that decided them changed. It would end a sign-in in progress.
  const offerRead = (root: HTMLElement, status: CredentialStatus | undefined): void => {
    const stale = root.querySelector("form[data-credential-refresh]") ? !status?.refreshable : status?.state !== root.dataset.renderedState;
    root.querySelectorAll<HTMLElement>("[data-credential-read-current]").forEach(link => { link.hidden = !stale || root.dataset.oauthPending === "true"; });
  };
  // The page's template holds the glyph of each exceptional tone.
  const updateStateWord = (label: HTMLElement, tone: StatusTone): void => {
    const word = label.closest<HTMLElement>("[data-credential-tone]");
    const next = tone === "neutral" ? "no" : tone;
    if (!word || word.dataset.tone === next) return;
    word.dataset.tone = next;
    // Only an exception has a glyph and colour; an expected state is plain words.
    word.classList.toggle("bad", next === "bad");
    word.classList.toggle("warn", next === "warn");
    word.querySelector(":scope > svg")?.remove();
    const glyph = document.querySelector<HTMLTemplateElement>("template[data-state-glyphs]")?.content.querySelector(`[data-glyph="${next}"] svg`);
    if (glyph) word.prepend(glyph.cloneNode(true));
  };
  const updateAdmission = (root: HTMLElement, status: CredentialStatus | undefined): void => {
    if (status) root.querySelectorAll<HTMLElement>("[data-credential-admission]").forEach(badge => { badge.hidden = status.admissionState !== "paused"; });
    root.querySelectorAll<HTMLFormElement>("form[data-credential-admission-form]").forEach(form => {
      if (!status || status.admissionState !== form.dataset.admissionState) {
        // A different server state invalidates this rendered action and its impact.
        // Keep the action and its words as rendered; a fresh GET owns the next confirmation.
        form.dataset.credentialAdmissionBlocked = "true";
        submits(form).forEach(button => { button.disabled = true; });
        root.querySelectorAll<HTMLElement>("[data-credential-admission-changed]").forEach(element => { element.hidden = false; });
      }
    });
  };
  // What the page said about the state it was read in, and the repair it offered for it, end with that state.
  const updateRendered = (root: HTMLElement, status: CredentialStatus, authorizing: boolean): void => {
    const changed = status.state !== root.dataset.renderedState;
    if (!authorizing) root.querySelectorAll<HTMLElement>("[data-credential-reason],[data-credential-repair],[data-credential-state] [data-credential-since]").forEach(element => { element.hidden = changed; });
    // 已连接 steps aside in a list row while another exception stands beside it.
    root.querySelectorAll<HTMLElement>("[data-credential-state]").forEach(line => {
      line.hidden = status.tone === "ok" && Array.from(line.parentElement?.children ?? []).some(other => other !== line && !(other as HTMLElement).hidden);
    });
  };
  const updateLive = (root: HTMLElement, status: CredentialStatus | undefined): void => {
    root.querySelectorAll<HTMLElement>("[data-credential-live]").forEach(line => {
      const hint = line.querySelector<HTMLElement>("[data-credential-hint]");
      line.hidden = root.dataset.oauthPending === "true" ? !hint || hint.hidden
        : status?.state === root.dataset.renderedState && !line.querySelector("[data-credential-read-current]:not([hidden])");
    });
  };
  const apply = (credentials: Map<string, CredentialStatus>): void => {
    latest = credentials;
    document.querySelectorAll<HTMLElement>("[data-credential-key]").forEach(root => {
      const status = credentials.get(root.dataset.credentialKey ?? "");
      restrictRefresh(root, !status?.refreshable);
      offerRead(root, status);
      updateAdmission(root, status);
      if (!status) { updateLive(root, status); return; }
      const authorizing = root.dataset.oauthPending === "true";
      if (root.hasAttribute("data-mgmt-state") && !authorizing) root.dataset.mgmtState = status.state;
      if (!authorizing) root.querySelectorAll<HTMLElement>("[data-credential-status]").forEach(badge => {
        if (badge.textContent !== status.statusLabel) badge.textContent = status.statusLabel;
        updateStateWord(badge, status.tone);
      });
      updateRendered(root, status, authorizing);
      if (!authorizing) root.querySelectorAll<HTMLElement>("[data-credential-authorization]").forEach(sentence => {
        const next = authorizationEvidence(status, !root.querySelector("[data-credential-refresh-failing]"), new Date());
        if (sentence.textContent !== next) sentence.textContent = next;
      });
      root.querySelectorAll<HTMLElement>("[data-credential-hint]").forEach(hint => {
        let message = status.hint ?? "";
        if (authorizing) {
          if (["reauth_required", "revoked"].includes(status.state)) {
            if (!pendingHints.has(hint)) pendingHints.set(hint, hint.textContent ?? "");
            message = `当前连接：${status.statusLabel}。${message}`;
          } else if (pendingHints.has(hint)) {
            message = pendingHints.get(hint)!; pendingHints.delete(hint);
          } else return;
        }
        if (hint.textContent !== message) hint.textContent = message;
        hint.hidden = !message;
      });
      updateLive(root, status);
    });
  };
  const invalidate = (): void => {
    generation++;
    request?.abort(); request = null; queued = true;
  };
  const read = async (): Promise<void> => {
    if (request || !ready()) { queued = true; return; }
    queued = false;
    const currentMain = document.querySelector("main#content");
    const id = generation;
    const controller = new AbortController(); request = controller;
    const current = (): boolean => !controller.signal.aborted && id === generation && ready()
      && document.querySelector("main#content") === currentMain;
    const timeout = window.setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch("/admin/credential-status", {headers: {Accept: "application/json"}, credentials: "same-origin", cache: "no-store", redirect: "error", signal: controller.signal});
      if (!current()) return;
      if (response.status === 401) { authorityChanged("login"); return; }
      if (response.status === 403) {
        // The headers already withdraw access. Transfer this bounded body read to
        // recovery so the private task is discarded before the reason arrives.
        request = null;
        const denial = response.json().then(error => consoleDenialReason(response.status, consoleErrorCode(error))).catch(() => "authority" as const);
        authorityChanged("verify-session", false, denial);
        await denial;
        return;
      }
      if (!response.ok || !response.headers.get("Content-Type")?.includes("application/json")) return;
      const value: unknown = await response.json();
      if (!current()) return;
      if (!value || typeof value !== "object" || !("actorId" in value) || typeof value.actorId !== "string") return;
      if (value.actorId !== actor) { authorityChanged("authority", true); return; }
      const credentials = readStatuses(value);
      if (credentials) apply(credentials);
    } catch {
      // Retain last confirmed facts. A later notification, poll or reconnect reads
      // again; a transport failure is not a disconnected credential.
    } finally {
      clearTimeout(timeout); controller.abort();
      if (request === controller) { request = null; if (queued && ready()) void read(); }
    }
  };
  const connect = (): void => {
    if (!ready() || socket || reconnect !== undefined) return;
    const url = new URL("/admin/events/credentials", location.href);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const retry = (): void => {
      if (!ready() || reconnect !== undefined) return;
      reconnect = window.setTimeout(() => { reconnect = undefined; connect(); }, backoff);
      backoff = Math.min(backoff * 2, 30000);
    };
    let connection: WebSocket;
    try { connection = new WebSocket(url.href); } catch { retry(); return; }
    socket = connection;
    const active = (): boolean => !disposed && socket === connection;
    connecting = window.setTimeout(() => {
      if (!active()) return;
      socket = null; connection.close(); connecting = undefined; retry();
    }, 10000);
    connection.addEventListener("message", event => {
      if (!active() || typeof event.data !== "string" || event.data.length > 128) return;
      let message: unknown;
      try { message = JSON.parse(event.data); } catch { return; }
      if (!message || typeof message !== "object" || !("type" in message)) return;
      if (message.type === "connected") { clearTimeout(connecting); connecting = undefined; backoff = 1000; void read(); }
      else if (message.type === "credentials-changed") void read();
    });
    connection.addEventListener("close", event => {
      if (!active()) return;
      socket = null; clearTimeout(connecting); connecting = undefined;
      if (event.code === 4403) { if (ready()) authorityChanged("verify-session"); return; }
      retry();
    });
  };
  const pause = (): void => {
    invalidate(); clearTimeout(reconnect); reconnect = undefined; clearTimeout(connecting); connecting = undefined;
    const connection = socket; socket = null; connection?.close();
  };
  const resume = (): void => { if (ready()) { connect(); void read(); } };
  const stop = (): void => {
    if (disposed) return;
    disposed = true; pause(); listeners.abort(); observer.disconnect(); clearInterval(poll); latest.clear();
  };
  document.addEventListener("submit", event => {
    const form = event.target;
    if (form instanceof HTMLFormElement && form.dataset.credentialAdmissionBlocked === "true") {
      event.preventDefault(); event.stopImmediatePropagation(); return;
    }
    if (!(form instanceof HTMLFormElement) || !form.matches("[data-credential-refresh]")) return;
    const key = form.closest<HTMLElement>("[data-credential-key]")?.dataset.credentialKey;
    const status = key ? latest.get(key) : undefined;
    if (form.dataset.credentialRefreshBlocked === "true" || status && !status.refreshable) {
      event.preventDefault(); event.stopImmediatePropagation();
    }
  }, {capture: true, signal: listeners.signal});
  document.addEventListener("visibilitychange", () => { pause(); queueMicrotask(resume); }, {signal: listeners.signal});
  window.addEventListener("offline", pause, {signal: listeners.signal});
  window.addEventListener("online", resume, {signal: listeners.signal});
  window.addEventListener("pagehide", stop, {signal: listeners.signal});
  document.addEventListener("console:actor-changed", stop, {signal: listeners.signal});
  document.addEventListener("console:document-ended", stop, {signal: listeners.signal});
  const observer = new MutationObserver(records => {
    if (disposed) return;
    let activityChanged = false;
    let newCredentials = false;
    for (const record of records) {
      if (record.type === "attributes") {
        if (record.attributeName === "disabled" && record.target instanceof Element) {
          const form = record.target.closest<HTMLFormElement>('form[data-credential-refresh-blocked="true"],form[data-credential-admission-blocked="true"]');
          if (form) submits(form).forEach(button => { if (!button.disabled) { disabledByStatus.add(button); button.disabled = true; } });
        } else activityChanged = true;
      } else for (const node of record.addedNodes) {
        if (node instanceof Element && (node.matches("[data-credential-key]") || node.querySelector("[data-credential-key]"))) newCredentials = true;
      }
    }
    const main = document.querySelector("main#content");
    const credentials = Boolean(main?.querySelector("[data-credential-key]"));
    if (main !== observedMain || newCredentials || credentials !== observedCredentials) {
      observedMain = main; observedCredentials = credentials; latest.clear(); pause(); resume();
    } else if (activityChanged) { if (!ready()) pause(); else resume(); }
  });
  observer.observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ["disabled", "data-console-role", "data-mutation-pending", "aria-busy"]});
  observer.observe(document.documentElement, {attributes: true, attributeFilter: ["data-console-authority-pending"]});
  const poll = window.setInterval(() => { void read(); }, 120000);
  resume();
  return stop;
}
