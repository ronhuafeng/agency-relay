import { writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import type { Page, TestInfo } from '@playwright/test';
import { consoleStyles } from '../../src/console/generated/console-styles';
import { test, expect, authenticate, expectLayout, LAYOUT_ROUTES, LAYOUT_WIDTHS, layoutColorScheme, openMemberCreate, openNativeConfirmation, REVIEW_WIDTHS } from './fixtures';

const head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const stylesSha256=createHash('sha256').update(consoleStyles).digest('hex');
async function inspect(page:Page,info:TestInfo,scene:string,role:string,zoom=1) {
  expect(await page.locator('[data-one-time-key],[data-created-token],[data-authorizing]').count()).toBe(0);
  const measurement=await expectLayout(page,page.locator('main'),scene);
  const facts=await page.locator('main').evaluate(main=>({
    scrollRegions:[...main.querySelectorAll('*')].filter(element=>{
      const style=getComputedStyle(element);return element.checkVisibility()&&['auto','scroll'].includes(style.overflowY)&&element.scrollHeight>element.clientHeight+1;
    }).map(element=>({tag:element.tagName,label:element.getAttribute('aria-label')})),
    theme:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light'}));
  expect.soft(facts.scrollRegions,`${scene}: one primary document scroll region`).toEqual([]);
  const result={head,stylesSha256,scene,role,engine:info.project.name,zoom,zoomKind:zoom===1?'CSS pixels, default browser zoom':'CSS magnification, not browser-chrome zoom',...measurement,...facts};
  const path=info.outputPath(`${scene}-geometry.json`);writeFileSync(path,JSON.stringify(result,null,2));await info.attach(scene+' geometry',{path,contentType:'application/json'});
  return result;
}
async function screenshot(page:Page,info:TestInfo,scene:string) {
  expect(await page.locator('[data-one-time-key],[data-created-token],[data-authorizing]').count()).toBe(0);
  await page.evaluate(()=>scrollTo(0,0));const path=info.outputPath(`safe-${scene}.png`);
  await page.screenshot({path,animations:'disabled'});await info.attach(scene,{path,contentType:'image/png'});
}
for(const width of LAYOUT_WIDTHS) {
  test.describe(`remaining workspace ${width}px`,()=>{
    test.use({viewport:{width,height:900},colorScheme:layoutColorScheme(width)});
    test('People, Activity, member Keys and usage reflow without hidden primary actions',async({page,context,worker},info)=>{
      worker.seedRemainingLayouts();worker.seedRequestHistory();worker.seedUsageTrends();
      for(const scene of ['people','requests','usage'] as const) {
        await page.goto(LAYOUT_ROUTES.admin[scene]);await inspect(page,info,scene,'admin');
        if((REVIEW_WIDTHS as readonly number[]).includes(width))await screenshot(page,info,`${scene}-${width}`);
      }
      await authenticate(context,worker,'member');await page.goto(LAYOUT_ROUTES.member.keys);
      await inspect(page,info,'member-keys','member');
      await openMemberCreate(page);
      const form=page.locator('[data-member-key-create]');await form.getByRole('textbox',{name:'名称',exact:true}).focus();
      await page.keyboard.press('Tab');await expect(form.getByRole('combobox',{name:'有效期',exact:true})).toBeFocused();
      await page.keyboard.press('Tab');await expect(form.getByRole('checkbox',{name:'Codex',exact:true})).toBeFocused();
      if((REVIEW_WIDTHS as readonly number[]).includes(width))await screenshot(page,info,`member-keys-${width}`);
      // No business mutation is needed to measure or show these display fixtures.
      expect(worker.requests.filter(request=>request.method==='POST')).toHaveLength(0);
    });
  });
}
for(const width of REVIEW_WIDTHS)test.describe(`remaining journeys ${width}px`,()=>{
  test.use({viewport:{width,height:900},colorScheme:width===390?'light':'dark'});
  test('exact people/key return, member pages, unknown states and login remain reachable',async({page,context,worker},info)=>{
    worker.seedRemainingLayouts();worker.seedUsageTrends();
    await page.goto('/admin?view=people&q=long.person');
    await page.locator('[data-user-id="layout-long"]').getByRole('link',{name:'long.person.for.console.layout.and.precise.return@example.test',exact:true}).click();
    await expect(page.locator('[data-person-detail="layout-long"]')).toBeVisible();
    await inspect(page,info,'long-person','admin');
    await expect(page.locator('.crumb').getByRole('link',{name:'成员与服务',exact:true})).toHaveAttribute('href','/admin?view=people');
    await page.goBack();await expect(page).toHaveURL(/q=long.person/);await expect(page.locator('tr[data-user-id="layout-long"]')).toBeVisible();
    await page.goto('/admin?view=people&person=member&section=keys');
    expect(await page.locator('[data-advanced-keys]').evaluate(root=>[...root.querySelectorAll('a[data-slot="button"]')].filter(link=>link.checkVisibility()).every(link=>{
      const rect=link.getBoundingClientRect();return rect.left>=-1&&rect.right<=innerWidth+1&&rect.width>=44&&rect.height>=44;
    }))).toBe(true);
    await page.locator('[data-advanced-keys] [data-key-id="member-key"] a').click();
    await expect(page.locator('[data-key-detail="member-key"]')).toBeVisible();
    await page.locator('.crumb a[href*="person=member"]').click();await expect(page).toHaveURL(/person=member/);await expect(page).not.toHaveURL(/key=/);
    await authenticate(context,worker,'member');
    for(const view of ['home','catalog','timeline','requests','usage','keys','key-detail','key-setup'] as const) {
      await page.goto(LAYOUT_ROUTES.member[view]);await inspect(page,info,`member-${view}`,'member');
    }
    await page.goto(LAYOUT_ROUTES.member['key-setup']);
    await page.locator('[data-task-help="configuration"]').getByRole('link',{name:'我的请求',exact:true}).click();
    await expect(page.locator('[data-member-view="requests"]')).toBeVisible();
    await page.goto(LAYOUT_ROUTES.member.keys);
    await page.locator('[data-key-id="member-key"] th a').click();
    await expect(page.locator('[data-key-detail="member-key"]')).toBeVisible();
    await page.getByRole('navigation',{name:'位置',exact:true}).getByRole('link').last().click();await expect(page.locator('tr[data-key-id="member-key"]')).toBeVisible();
    worker.failRead('inventory');await page.reload();await expect(page.locator('[data-read-state="unknown"]')).toBeVisible();
    expect(worker.readFailures('inventory')).toBeGreaterThan(0);
    await inspect(page,info,'unknown-inventory','member');worker.restoreRead('inventory');
    await page.goto('/admin?area=me&view=keys&key=not-owned');await expect(page.locator('[data-key-detail]:visible')).toHaveCount(0);await expect(page.locator('[data-key-state="missing"]')).toBeVisible();
    await context.clearCookies();await page.goto('/login');await inspect(page,info,'login','unauthenticated');
    const login=page.getByRole('button',{name:'使用飞书继续'});await login.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await expect(login).toBeFocused();
    await screenshot(page,info,`login-${width}`);
    expect(worker.requests.filter(request=>request.method==='POST')).toHaveLength(0);
  });
});
test.describe('native narrow policy and key controls',()=>{
  test.use({script:false,viewport:{width:320,height:900},colorScheme:'dark'});
  test('native policy form keeps the exact person and acknowledgement',async({page,worker},info)=>{
    await page.goto('/admin?view=people&person=member');
    await page.locator('[data-credit-user=member][data-credit-surface=codex]').getByRole('button',{name:'调整 Codex 额度',exact:true}).click();
    const policy=page.locator('#credit-policy-member-codex-editor');
    await policy.getByRole('spinbutton').fill('37');
    await openNativeConfirmation(policy.locator('form[data-action=credit-set]'));
    await policy.getByRole('checkbox').check();
    await inspect(page,info,'native-person-policy','admin');
    await policy.getByRole('button',{name:'保存',exact:true}).click();
    await expect(page.locator('[data-mutation-flash]')).toBeVisible();
    await expect(page.locator('[data-person-detail="member"]')).toBeVisible();
    await expect(page.locator('[data-credit-user="member"][data-credit-surface="codex"]')).toContainText('37');
    expect(worker.requests.filter(request=>request.method==='POST')).toHaveLength(1);
  });
});
test.describe('200 percent CSS magnification',()=>{
  test.use({viewport:{width:1440,height:1000},colorScheme:'dark'});
  test('People, usage comparison and member actions keep keyboard access',async({page,context,worker},info)=>{
    worker.seedUsageTrends();
    for(const scene of ['people','requests','usage'] as const) {
      await page.goto(LAYOUT_ROUTES.admin[scene]);await page.evaluate(()=>{document.documentElement.style.zoom='2';});
      await inspect(page,info,`zoom-${scene}`,'admin',2);
    }
    const comparison=page.getByRole('group',{name:'每日令牌柱状图',exact:true});await expect(comparison).toBeVisible();
    const day=comparison.locator('[data-chart-day="2026-06-23"]');await day.focus();await expect(day).toBeFocused();
    await screenshot(page,info,'usage-css-zoom-200');
    await page.keyboard.press('Escape');
    await authenticate(context,worker,'member');
    for(const view of ['keys','key-setup','key-detail'] as const) {
      await page.goto(LAYOUT_ROUTES.member[view]);
      const workspace=page.locator('main .sheet').first();
      expect(await workspace.evaluate(element=>element.getBoundingClientRect().right<=innerWidth)).toBe(true);
      await page.evaluate(()=>{document.documentElement.style.zoom='2';});
      await inspect(page,info,`zoom-member-${view}`,'member',2);
    }
    const manage=page.getByRole('button',{name:/^管理 密钥 /});await manage.focus();await page.keyboard.press('Enter');
    await page.locator('#member-key-manage').getByRole('button',{name:'撤销密钥',exact:true}).focus();await page.keyboard.press('Enter');
    const dialog=page.getByRole('alertdialog');await expect(dialog.getByRole('button',{name:'取消'})).toBeFocused();await page.keyboard.press('Escape');await expect(dialog).toHaveCount(0);
    expect(worker.requests.filter(request=>request.method==='POST')).toHaveLength(0);
  });
});


test.describe('selected key safe identity',()=>{
  test.use({identity:'member',script:false,viewport:{width:390,height:900},colorScheme:'dark'});
  test('same-name old and replacement prefixes stay exact in personal and assigned-service Keys',async({page,worker},info)=>{
    const service=await worker.seedDelegatedService();
    for(const owner of ['member',service]) {
      worker.seedSetupOverlap(owner);
      const base=owner==='member'?'/admin?area=me&view=':`/me/service-accounts/${owner}?view=`;
      for(const suffix of ['old','new']) {
        const id=`${owner}-setup-${suffix}`; const prefix=`display_${owner==='member'?'member':'service'}_${suffix}`;
        await page.goto(`${base}keys&key=${id}`);
        await expect(page.locator('[data-key-detail]')).toHaveAttribute('data-key-detail',id);
        await expect(page.getByRole('heading',{name:'Workstation',level:1,exact:true})).toHaveCount(1);
        await expect(page.locator('.page-head .mono')).toHaveText(prefix);
        if(owner===service) await expect(page.locator('.crumb')).toContainText('Nightly build');
      }
      await inspect(page,info,owner==='member'?'keys-overlap-personal':'keys-overlap-service',owner==='member'?'member':'assigned-service-member');
      await screenshot(page,info,owner==='member'?'keys-overlap-personal':'keys-overlap-service');
      await page.getByRole('navigation',{name:'位置',exact:true}).getByRole('link').last().click();
      await expect(page).toHaveURL(new URL(`${base}keys`,page.url()).href);
      // The list tells the two apart by the same prefixes.
      for(const suffix of ['old','new']) await expect(page.locator(`[data-key-id="${owner}-setup-${suffix}"]`)).toContainText(`display_${owner==='member'?'member':'service'}_${suffix}`);
    }
    expect(worker.requests.filter(request=>request.method==='POST')).toHaveLength(0);
  });
});


for(const [width,zoom] of [[320,1],[390,1],[1200,1],[1440,1],[1440,2]] as const) test.describe(`selected key long name ${width}px at ${zoom}x`,()=>{
  test.use({identity:'member',script:false,viewport:{width,height:900},colorScheme:'light'});
  test('a valid unbroken key name stays inside its row and its page head, clear of the page actions',async({page,worker},info)=>{
    const name='W'.repeat(64);worker.seedSetupOverlap('member',name);
    const enlarge=()=>page.evaluate(async value=>{if(value!==1)document.documentElement.style.zoom=String(value);await document.fonts.ready;},zoom);
    await page.goto('/admin?area=me&view=keys');await enlarge();
    expect(await page.getByRole('table',{name:'我的密钥',exact:true}).locator('tr[data-key-id]').evaluateAll(rows=>rows.every(row=>{
      const cell=row.querySelector('th')!.getBoundingClientRect();
      const range=document.createRange();range.selectNodeContents(row.querySelector('th a')!);
      return [...range.getClientRects()].every(rect=>rect.left>=cell.left-1&&rect.right<=cell.right+1);
    }))).toBe(true);
    await page.goto('/admin?area=me&view=keys&key=member-setup-new');await enlarge();
    await expect(page.locator('[data-key-detail]')).toHaveAttribute('data-key-detail','member-setup-new');
    await expect(page.locator('.page-head .mono')).toHaveText('display_member_new');
    const geometry=await page.locator('main .page-head').evaluate(head=>{
      const box=head.closest('main')!.getBoundingClientRect();const range=document.createRange();range.selectNodeContents(head.querySelector('h1')!);
      const rect=({left,right,top,bottom}:DOMRect)=>({left,right,top,bottom});
      return {column:rect(box),rects:[...range.getClientRects()].map(rect),
        actions:[...head.querySelectorAll('a[data-slot=button],button')].filter(element=>element.checkVisibility()).map(element=>rect(element.getBoundingClientRect()))};
    });
    expect(geometry.rects.length).toBeGreaterThan(0);expect(geometry.actions.length).toBeGreaterThan(0);
    for(const rect of [...geometry.rects,...geometry.actions]) {expect(rect.left).toBeGreaterThanOrEqual(geometry.column.left-1);expect(rect.right).toBeLessThanOrEqual(geometry.column.right+1);}
    expect(geometry.rects.some(rect=>geometry.actions.some(action=>Math.min(rect.right,action.right)-Math.max(rect.left,action.left)>1&&Math.min(rect.bottom,action.bottom)-Math.max(rect.top,action.top)>1))).toBe(false);
    const report={head,stylesSha256,role:'member',engine:info.project.name,viewport:{width,height:900},theme:'light',zoom,syntheticNameLength:name.length,...geometry};
    const path=info.outputPath('selected-key-descendant-geometry.json');writeFileSync(path,JSON.stringify(report,null,2));await info.attach('selected key text containment',{path,contentType:'application/json'});
    await screenshot(page,info,`key-long-name-${width}-${zoom}x`);
    expect(worker.requests.filter(request=>request.method==='POST')).toHaveLength(0);
  });
});
for(const script of [true,false])for(const {width,zoom} of [{width:320,zoom:1},{width:390,zoom:1},{width:768,zoom:1},{width:1024,zoom:1},{width:1280,zoom:1},{width:1600,zoom:1},{width:1280,zoom:2}])test.describe(`person service comparison ${width}px at ${zoom}x script=${script}`,()=>{
  test.use({viewport:{width,height:900},script});
  test('shows every service cap, use, connection, today and edit control without clipping or per-character wrapping',async({page})=>{
    await page.goto('/admin?view=people&person=member');
    if(zoom!==1)await page.evaluate(value=>{document.documentElement.style.zoom=String(value);},zoom);
    const result=await page.locator('[data-person-detail] [data-credit-allowances]').evaluate(pane=>{
      const box=pane.getBoundingClientRect();const table=pane.querySelector('table[aria-label=各服务的额度]')!;
      const rows=[...table.querySelectorAll('tr[data-credit-surface]')].map(row=>{
        const inside=(element:Element|null)=>{if(!element)return false;const r=element.getBoundingClientRect();return r.width>0&&r.left>=box.left-1&&r.right<=box.right+1;};
        const name=row.querySelector<HTMLElement>('th')!;
        return {surface:row.getAttribute('data-credit-surface'),cells:['td:nth-child(2)','td:nth-child(3)','td:nth-child(4)','td:nth-child(5)'].every(selector=>!row.querySelector(selector)!.textContent||inside(row.querySelector(selector))),
          edit:inside(row.querySelector('details>summary')),
          overlap:(()=>{const a=row.querySelector('td:nth-child(2)')!.getBoundingClientRect(),b=row.querySelector('td:last-child>details')!.getBoundingClientRect();return a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom;})(),
          nameLines:new Set([...name.getClientRects()].map(rect=>Math.round(rect.top))).size};
      });
      const style=getComputedStyle(pane);
      const contentWidth=pane.clientWidth-parseFloat(style.paddingLeft)-parseFloat(style.paddingRight);
      return {rows,contentWidth,scrolls:pane.scrollWidth>pane.clientWidth+1};
    });
    expect(result.rows.map(row=>row.surface)).toEqual(['codex','grok','xai']);
    for(const row of result.rows){expect(row.cells&&row.edit,row.surface!).toBe(true);expect(row.overlap,`${row.surface} allowance and edit control`).toBe(false);expect(row.nameLines,row.surface!).toBe(1);}
    // The primary comparison never needs horizontal scrolling.
    expect(result.scrolls).toBe(false);
    // Navigation, page gutters and the account's side column change independently of the
    // comparison; only the widest layout is assumed to give it more than 720px.
    if(width>=1600 && zoom===1) expect(result.contentWidth).toBeGreaterThan(720);
    if(width<=390 || zoom===2) expect(result.contentWidth).toBeLessThanOrEqual(720);
  });
});
