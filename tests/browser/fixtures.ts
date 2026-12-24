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
/** Follow an unresolved write's own recovery link, which opens without a leave question: an
 * unexpected dialog is dismissed by the browser and keeps the page. */
export async function acceptUnknownOutcomeRead(page: Page, link: Locator): Promise<void> {
  await expect(page.locator('main#content')).toHaveAttribute('data-console-outcome', 'unknown');
  await link.click();
  await expect(page.locator('main#content')).not.toHaveAttribute('data-console-outcome', 'unknown');
}
export async function expectAccountRole(page: Page, role: string): Promise<void> {
  await page.getByRole('button', {name:'账号菜单',exact:true}).click();
  await expect(page.getByRole('menu').getByText(role, {exact: true})).toBeVisible();
  await page.keyboard.press('Escape');
}
/** Open the member's key creation; a first key's form already stands open without an action. */
export async function openMemberCreate(page: Page): Promise<void> {
  const name = page.locator('[data-member-key-create] input[name=name]');
  await expect(page.locator('[data-member-key-create]')).toHaveCount(1);
  if (!await name.isVisible()) await page.getByRole('link', {name: '创建密钥', exact: true}).click();
  await expect(name).toBeVisible();
}
/** Open one task of the key whose page is shown: each has its own address. */
export async function openKeyEditor(page: Page, task: 'rename' | 'replace'): Promise<void> {
  const form = page.locator(`[data-key-detail] form[action$="/${task}"]`);
  if (!await form.isVisible()) {
    if (task === 'rename') await openManagement(page);
    await page.getByRole('link', {name: task === 'rename' ? '重命名' : '更换密钥', exact: true}).click();
  }
  await expect(form).toBeVisible();
}
/** Ask to revoke the key whose page is shown; the caller confirms or cancels. */
export async function askKeyRevoke(page: Page): Promise<void> {
  await (await openManagement(page)).getByRole('button', {name: '撤销密钥', exact: true}).click();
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
    'key-setup': '/admin?area=me&view=keys&key=member-key&task=setup&client=codex',
    catalog: '/admin?area=me&view=catalog',
    timeline: '/admin?area=me&view=timeline',
    requests: '/admin?area=me&view=requests',
    usage: '/admin?area=me&view=usage'
  }
} as const;

// Controls a user operates. Compact checkbox and radio indicators are measured
// through their visible labels, and a search box through the label that is its whole frame. Inline prose links are not targets, and no element,
// role or data hook separates the action-styled link classes below from them.
const LAYOUT_TARGETS = [
  'button:not(:disabled):not([role="checkbox"]):not([role="radio"])',
  'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not(:disabled):not(.search input)', '.search',
  'select:not(:disabled)', 'summary', '[data-slot="button"]',
  '[data-slot="sidebar"] a', '[data-console-email] a',
  '.action-link',
  '.segment a',
  'label[for="console-navigation-toggle"]', 'label[data-confirmation-fallback]',
  '.radix-check label', 'label.radix-check', '.access-choice > label'
].join(',');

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
    // A segment option's face is lower than its target, which an absolutely placed ::after extends.
    const targetBox = (element: Element) => {
      const box = element.getBoundingClientRect(), area = getComputedStyle(element, '::after');
      if (area.content === 'none' || area.position !== 'absolute' || getComputedStyle(element).position === 'static') return box;
      const [top, right, bottom, left] = [area.top, area.right, area.bottom, area.left].map(edge => Math.max(0, -Number.parseFloat(edge) || 0)) as [number, number, number, number];
      return new DOMRect(box.x - left, box.y - top, box.width + left + right, box.height + top + bottom);
    };
    const targets = [...root.querySelectorAll(selectors.targets)].filter(element => {
      const box = element.getBoundingClientRect();
      // Closed native details can retain bounds for unrendered descendants.
      return element.checkVisibility() && getComputedStyle(element).visibility !== 'hidden' && box.width > 0 && box.height > 0;
    }).map(element => {
      const box = targetBox(element);
      // A label around an icon and its field is that field's target, so it goes by the field's name.
      const accessibleName = element.getAttribute('aria-label') ?? (element instanceof HTMLLabelElement && !element.textContent?.trim() ? element.control?.getAttribute('aria-label') : element instanceof HTMLInputElement || element instanceof HTMLSelectElement
        ? Array.from(element.labels ?? []).map(item => item.textContent?.trim()).join(' ') : element.textContent?.trim()) ?? '';
      return {
        name: accessibleName.replace(/\s+/g, ' ').slice(0, 120), tag: element.tagName.toLowerCase(),
        editable: element.matches('input,select,textarea'), font: Number.parseFloat(getComputedStyle(element).fontSize),
        zone: element.closest('[role="alertdialog"]') ? 'dialog' as const
          : element.closest('[role="navigation"][aria-label="控制台页面"],[role="navigation"][aria-label="成员页面"]') ? 'navigation' as const
          : element.closest('body > header') ? 'header' as const : 'content' as const,
        x: box.x, y: box.y, width: box.width, height: box.height,
        outside: (box.left < -1 || box.right > innerWidth + 1) && !scrolledAway(element)
      };
    });
    return { viewport: { width: innerWidth, height: innerHeight }, documentWidth: document.documentElement.scrollWidth, targets };
  }, { targets: LAYOUT_TARGETS });
  const prefix = label ? `${label}: ` : '';
  expect.soft(measured.documentWidth, `${prefix}page overflow`).toBeLessThanOrEqual(measured.viewport.width + 1);
  expect.soft(measured.targets.filter(target => target.width < 44 || target.height < 44).map(target => target.name), `${prefix}44px targets`).toEqual([]);
  expect.soft(measured.targets.filter(target => target.outside).map(target => target.name), `${prefix}targets within the viewport`).toEqual([]);
  return { ...measured, targets: measured.targets.map(({ outside: _outside, ...target }) => target) };
}

/** The page never scrolls sideways; wide content scrolls inside its own region. */
export async function expectNoPageOverflow(page: Page): Promise<void> {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'page overflow').toBe(true);
}

export async function openNativeConfirmation(form: Locator): Promise<void> {
  await expect(form.locator('[data-confirmation-fallback]').getByRole('checkbox')).toBeVisible();
}

/** Opens the 管理 menu in the page's head; it holds every action on the object that is not beside it. */
export async function openManagement(page: Page): Promise<Locator> {
  const menu = page.locator('.page-head [data-slot="action-menu"]');
  const button = page.locator('.page-head').getByRole('button', {name: /^管理 /});
  if (!await menu.isVisible()) await button.click();
  await expect(menu).toBeVisible();
  return menu;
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
