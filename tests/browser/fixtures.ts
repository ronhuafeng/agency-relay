import { test as base, expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { NOW, ORIGIN, startConsoleWorker, type ConsoleWorker, type Identity } from "./worker";

export const test = base.extend<{ worker: ConsoleWorker; identity: Identity; script: boolean; runtime: boolean|"connectors" }>({
  identity: ["admin", { option: true }],
  script: [true, { option: true }],
  runtime: [false,{option:true}],
  worker: async ({runtime}, use) => {
    const worker = await startConsoleWorker({runtime});
    try { await use(worker); expect(worker.unexpected, "No fixture errors or business-network access").toEqual([]); }
    finally { await worker.close(); }
  },
  context: async ({ browser, worker, identity, script, viewport, colorScheme }, use) => {
    const context = await browser.newContext({
      baseURL: ORIGIN, proxy: { server: worker.proxy }, ignoreHTTPSErrors: true,
      locale: "zh-CN", timezoneId: "UTC", reducedMotion: "reduce", viewport,
      colorScheme, javaScriptEnabled: script, serviceWorkers: "block"
    });
    await authenticate(context, worker, identity);
    await context.addInitScript(() => {
      // Observe real browser lifecycle events; never synthesize pagehide/pageshow.
      (window as unknown as { restoredFromCache: boolean }).restoredFromCache = false;
      (window as unknown as { pageShowObserved: boolean }).pageShowObserved = false;
      addEventListener("pagehide", event => {
        if (event.isTrusted) (window as unknown as { pageShowObserved: boolean }).pageShowObserved = false;
      });
      addEventListener("pageshow", (event) => {
        if (!event.isTrusted) return;
        (window as unknown as { restoredFromCache: boolean }).restoredFromCache = (event as PageTransitionEvent).persisted;
        (window as unknown as { pageShowObserved: boolean }).pageShowObserved = true;
      });
    });
    try { await use(context); } finally { await context.close(); }
  },
  page: async ({ context }, use) => {
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date(NOW));
    await use(page);
  }
});

export async function authenticate(context: BrowserContext, worker: ConsoleWorker, identity: Identity): Promise<void> {
  // Session values never enter a URL, test title, trace, storageState file or log.
  await context.addCookies([{ name: "__Host-agency-console", value: await worker.session(identity), url: ORIGIN, httpOnly: true, secure: true, sameSite: "Lax" }]);
}
/** Explicitly leave an unresolved write for its native read-only recovery. */
export async function acceptUnknownOutcomeRead(page: Page, link: Locator): Promise<void> {
  await expect(page.locator('main#content')).toHaveAttribute('data-console-outcome', 'unknown');
  const confirmation = page.waitForEvent('dialog', {timeout:5000}).then(async dialog => {
    const type = dialog.type();
    await test.step('accept unresolved-write departure for recovery', () => dialog.accept(), {timeout:5000});
    expect(type).toBe('beforeunload');
  });
  const click = link.click({timeout:5000});
  const settled = await Promise.allSettled([confirmation, click]);
  const failures = settled.flatMap(result => result.status === 'rejected' ? [result.reason] : []);
  if (failures.length) throw new AggregateError(failures, 'Unknown-outcome recovery requires confirmed native departure');
}
export async function expectAccountRole(page: Page, role: string): Promise<void> {
  await page.getByRole('button', {name:'账号菜单',exact:true}).click();
  await expect(page.getByRole('menu').getByText(role, {exact: true})).toBeVisible();
  await page.keyboard.press('Escape');
}
export async function openMemberCreate(page: Page): Promise<void> {
  const trigger = page.locator('a[data-member-create-toggle]');
  await expect(trigger).toBeVisible();
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  await expect(page.locator('[data-member-key-create] input[name=name]')).toBeVisible();
}
export async function openKeyEditor(page: Page, task: 'rename' | 'replace'): Promise<void> {
  const detail = page.locator('[data-key-detail]:visible');
  const trigger = detail.getByRole('button', {name: task === 'rename' ? '重命名' : '更换密钥', exact: true});
  await expect(trigger).toBeVisible();
  // Native details owns this state both before and after hydration.
  if (!await trigger.evaluate(node => node.closest('details')?.open)) await trigger.click();
  await expect(trigger.locator('xpath=parent::details')).toHaveAttribute('open', '');
}
export { expect };

/** Each side of every layout breakpoint, from the narrowest phone to a wide desktop. */
export const LAYOUT_WIDTHS = [320, 390, 768, 999, 1000, 1024, 1199, 1200, 1440, 1920, 2560] as const;
/** The phone and desktop widths that also keep review evidence and run whole journeys. */
export const REVIEW_WIDTHS = [390, 1440] as const;
/** The sweeps alternate themes so both are measured across the breakpoints. */
export const layoutColorScheme = (width: number) => width < 1000 ? 'dark' as const : 'light' as const;
/** Console pages the layout checks measure, by the identity that opens them. */
export const LAYOUT_ROUTES = {
  admin: {
    inbox: '/admin?view=inbox',
    catalog: '/admin?view=catalog',
    'catalog-source': '/admin?view=catalog&by=source',
    credentials: '/admin?view=credentials',
    'credential-detail': '/admin?view=credentials&credential=grok%3Afixture-grok',
    credits: '/admin?view=people&tab=defaults',
    timeline: '/admin?view=timeline',
    'key-detail': '/admin?view=people&person=member&key=member-key',
    'configure-client': '/admin?view=people&person=member&key=member-key&task=configure-client',
    people: '/admin?view=people&person=member',
    requests: '/admin?view=requests',
    usage: '/admin?view=usage'
  },
  member: {
    home: '/admin?area=me&view=home',
    keys: '/admin?area=me&view=keys',
    'key-detail': '/admin?area=me&view=keys&key=member-key',
    catalog: '/admin?area=me&view=catalog',
    timeline: '/admin?area=me&view=timeline',
    requests: '/admin?area=me&view=requests',
    usage: '/admin?area=me&view=usage'
  }
} as const;

// Controls a user operates. Compact checkbox and radio indicators are measured
// through their visible labels. Inline prose links are not targets, and no element,
// role or data hook separates the action-styled link classes below from them.
const LAYOUT_TARGETS = [
  'button:not(:disabled):not([role="checkbox"]):not([role="radio"])',
  'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not(:disabled)',
  'select:not(:disabled)', 'summary', '[data-slot="button"]',
  '[data-slot="sidebar"] a', '[data-console-email] a',
  '.action-link',
  '.section-links a', '.segmented a', '.console-simple .keys a',
  'label[for="console-navigation-toggle"]', 'label[data-confirmation-fallback]',
  '.radix-check label', 'label.radix-check', '.access-choice > label'
].join(',');
// Usage search, legend and export controls sit in text-sized rows; they keep the 24px minimum.
const TEXT_SIZED_TARGETS = '.usage-search,.usage-legend-item,.usage-export';

export interface LayoutTarget { name: string; tag: string; editable: boolean; font: number; zone: 'dialog' | 'navigation' | 'header' | 'content'; x: number; y: number; width: number; height: number }
export interface LayoutReport { viewport: { width: number; height: number }; documentWidth: number; targets: LayoutTarget[] }

/** The console layout rule: no page-level horizontal overflow, every rendered target at
 * least 44×44 CSS pixels and every target inside the viewport or its own horizontal
 * scroll region. Soft assertions keep measuring the remaining pages; the report is
 * returned so a spec can attach it or check what only it owns. */
export async function expectLayout(page: Page, scope: Locator = page.locator('main'), label = ''): Promise<LayoutReport> {
  await page.evaluate(() => document.fonts.ready);
  const measured = await scope.evaluate((root, selectors) => {
    const scrolledAway = (element: Element) => {
      for (let node = element.parentElement; node && node !== document.documentElement; node = node.parentElement) {
        const overflow = getComputedStyle(node).overflowX;
        if ((overflow === 'auto' || overflow === 'scroll') && node.scrollWidth > node.clientWidth + 1) return true;
      }
      return false;
    };
    const targets = [...root.querySelectorAll(selectors.targets)].filter(element => {
      const box = element.getBoundingClientRect();
      // Closed native details can retain bounds for unrendered descendants.
      return element.checkVisibility() && getComputedStyle(element).visibility !== 'hidden' && box.width > 0 && box.height > 0;
    }).map(element => {
      const box = element.getBoundingClientRect();
      const accessibleName = element.getAttribute('aria-label') ?? (element instanceof HTMLInputElement || element instanceof HTMLSelectElement
        ? Array.from(element.labels ?? []).map(item => item.textContent?.trim()).join(' ') : element.textContent?.trim()) ?? '';
      return {
        name: accessibleName.replace(/\s+/g, ' ').slice(0, 120), tag: element.tagName.toLowerCase(),
        editable: element.matches('input,select,textarea'), font: Number.parseFloat(getComputedStyle(element).fontSize),
        zone: element.closest('[role="alertdialog"]') ? 'dialog' as const
          : element.closest('[role="navigation"][aria-label="控制台页面"],[role="navigation"][aria-label="成员页面"]') ? 'navigation' as const
          : element.closest('body > header') ? 'header' as const : 'content' as const,
        x: box.x, y: box.y, width: box.width, height: box.height,
        minimum: element.closest(selectors.textSized) ? 24 : 44,
        outside: (box.left < -1 || box.right > innerWidth + 1) && !scrolledAway(element)
      };
    });
    return { viewport: { width: innerWidth, height: innerHeight }, documentWidth: document.documentElement.scrollWidth, targets };
  }, { targets: LAYOUT_TARGETS, textSized: TEXT_SIZED_TARGETS });
  const prefix = label ? `${label}: ` : '';
  expect.soft(measured.documentWidth, `${prefix}page overflow`).toBeLessThanOrEqual(measured.viewport.width + 1);
  expect.soft(measured.targets.filter(target => target.width < target.minimum || target.height < target.minimum).map(target => target.name), `${prefix}44px targets`).toEqual([]);
  expect.soft(measured.targets.filter(target => target.outside).map(target => target.name), `${prefix}targets within the viewport`).toEqual([]);
  return { ...measured, targets: measured.targets.map(({ minimum: _minimum, outside: _outside, ...target }) => target) };
}

/** The page never scrolls sideways; wide content scrolls inside its own region. */
export async function expectNoPageOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'page overflow').toBe(true);
}

export async function openNativeConfirmation(form: Locator): Promise<void> {
  await expect(form.locator('[data-confirmation-fallback]').getByRole('checkbox')).toBeVisible();
}

// A native history traversal may return a fresh response or a scrubbed BFCache
// document. Both require a current authorized GET before asserting task content.
export async function reopenRestoredConsolePage(page: Page, target: string): Promise<void> {
  await expect.poll(() => page.evaluate(() => (window as unknown as {pageShowObserved?: boolean}).pageShowObserved === true)).toBe(true);
  if (!await page.evaluate(() => (window as unknown as {restoredFromCache?: boolean}).restoredFromCache === true)) return;
  await expect(page.locator('[data-console-recovery]')).toBeVisible();
  expect(await page.locator('[data-slot="sidebar-wrapper"],[data-console-email],[data-ui-props],[data-one-time-key],[data-created-token]').count()).toBe(0);
  const url = new URL(target, page.url());
  const reopen = page.getByRole('link', {name:'查看当前页面',exact:true});
  await expect(reopen).toHaveAttribute('href', url.pathname + url.search + url.hash);
  await reopen.click();
  await page.waitForURL(url.href, {waitUntil:'load'});
}
