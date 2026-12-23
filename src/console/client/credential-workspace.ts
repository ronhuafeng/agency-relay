import { consoleWritesBlocked } from "./mutations";

/** The parts of the test service's read that choose what a connection test sends. */
interface TestRead {
  items: Array<{ id: string; upstream: string; egress: string; grant: string; connectionTest: boolean }>;
  choices: Array<{ connection: string; grant: string; generation: string }>;
}

function readTest(value: unknown): TestRead | null {
  if (!value || typeof value !== "object" || !("items" in value) || !Array.isArray(value.items) || !("choices" in value) || !Array.isArray(value.choices)) return null;
  return value as TestRead;
}

/**
 * The connection page's test: read the bindings the test service admits for this administrator,
 * run the free model-list read through this connection and its current egress, then read the page
 * again so the recorded result is what the page shows. Without script the button stays hidden.
 */
export function initializeCredentialWorkspace(root: ParentNode): void {
  root.querySelectorAll<HTMLButtonElement>("button[data-connection-test]").forEach(button => {
    if (button.dataset.testReady) return;
    button.dataset.testReady = "true";
    button.hidden = false;
    const page = button.closest<HTMLElement>("[data-credential-detail]");
    const status = page?.querySelector<HTMLElement>("[data-connection-test-status]");
    const say = (message: string): void => { if (status) { status.hidden = !message; status.textContent = message; } };
    button.addEventListener("click", async () => {
      if (button.disabled || consoleWritesBlocked()) return;
      button.disabled = true;
      button.setAttribute("aria-busy", "true");
      say("正在测试……");
      try {
        const read = await fetch("/me/verification", { cache: "no-store", redirect: "error", credentials: "same-origin", headers: { Accept: "application/json" } });
        const data = read.ok ? readTest(await read.json()) : null;
        if (!data) { say("暂时无法读取测试条件，请刷新页面后再试。"); return; }
        const models = (grant: string) => data.items.find(item => item.connectionTest && item.grant === grant);
        const choice = data.choices.find(candidate => candidate.connection === button.dataset.connection && models(candidate.grant));
        const item = choice && models(choice.grant);
        if (!choice || !item) { say("测试条件已变化，请刷新页面查看。"); return; }
        const result = await fetch("/me/verification", {
          method: "POST", redirect: "error", credentials: "same-origin", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "L2", upstream: item.upstream, egress: item.egress, operation: item.id, connection: choice.connection, generation: choice.generation, confirm: true })
        });
        if (!result.ok) { say(result.status === 429 ? "测试过于频繁，请稍后再试。" : "测试没有完成，请刷新页面并检查权限。"); return; }
        say("测试已完成，正在读取结果……");
        // Read the page again through the console's own navigation, so the recorded result replaces the old one
        // and the fragment returns focus to the new button, which the result describes.
        const current = page?.querySelector<HTMLAnchorElement>("a[data-credential-read-current]");
        if (current) { current.hash = button.id; current.dataset.dashboardRefresh = ""; current.click(); } else location.reload();
      } catch {
        say("无法确认测试结果，请刷新页面查看。");
      } finally {
        button.disabled = false;
        button.removeAttribute("aria-busy");
      }
    });
  });
}
