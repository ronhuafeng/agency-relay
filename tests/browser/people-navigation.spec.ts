import { test, expect } from './fixtures';

const kindLink = (page: import('@playwright/test').Page, kind: 'human' | 'admin' | 'service') => page.locator(`a[data-choice="${kind}"]`);

test('category reads keep the current collection until commit and start at the first page', async ({page, worker}) => {
  const service = await worker.seedDelegatedService();
  await page.goto('/admin?view=people&page=2');
  await expect(page.locator('a[data-choice=everyone]')).toHaveAttribute('aria-current','true');
  await expect(page.locator('[data-user-id]')).toHaveCount(3);
  await page.evaluate(() => { (window as unknown as {peopleDocumentRetained:boolean}).peopleDocumentRetained = true; });
  const originalUrl = page.url();
  const gate = worker.hold({method:'GET',path:'/admin',view:'people'});
  const request = page.waitForRequest(request => new URL(request.url()).searchParams.get('kind') === 'admin');
  try {
    await kindLink(page, 'admin').click({noWaitAfter:true});
    await gate.entered;
    // A filter is a step inside the page, read with GET; the rows stay until its answer arrives.
    expect((await request).method()).toBe('GET');
    expect((await request).isNavigationRequest()).toBe(false);
    await expect(page.locator('[data-user-id]')).toHaveCount(3);
    expect(page.url()).toBe(originalUrl);
  } finally { gate.release(); }
  await expect(kindLink(page, 'admin')).toHaveAttribute('aria-current','true');
  await expect(page.locator('[data-user-id]')).toHaveCount(2);
  const current = new URL(page.url());
  expect(current.searchParams.get('kind')).toBe('admin');
  expect(current.searchParams.has('page')).toBe(false);
  expect(await page.evaluate(() => Boolean((window as unknown as {peopleDocumentRetained?:boolean}).peopleDocumentRetained))).toBe(true);
  await kindLink(page, 'service').click();
  await expect(page.locator('[data-user-id]')).toHaveCount(1);
  await expect(page.locator('[data-user-id]')).toHaveAttribute('data-user-id',service);
  expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
});

test('on a phone an account opens from anywhere on its row, and a link beside others answers in the 44px around it', async ({page}) => {
  await page.setViewportSize({width:390,height:900});
  await page.goto('/admin?view=people');
  const row = page.locator('[data-user-id=member]'), box = (await row.boundingBox())!;
  await row.click({position:{x:box.width-12,y:box.height-12}});
  await expect(page.locator('[data-person-detail=member]')).toBeVisible();
  const height = await page.locator('[data-credit-allowances] .sheet-foot a').first().evaluate(link => {
    link.scrollIntoView({block:'center'});
    const rect = link.getBoundingClientRect(), x = rect.left+rect.width/2, middle = rect.top+rect.height/2;
    const reach = (step: number) => { let n = 0; while (n < 60 && document.elementFromPoint(x,middle+step*(n+1)) === link) n++; return n; };
    return reach(-1)+reach(1)+1;
  });
  expect(height).toBeGreaterThanOrEqual(43);
});

test('a page of accounts survives a resize, and leaving the document clears an unfinished creation', async ({page, worker}) => {
  await page.goto('/admin?view=people');
  await expect(page.locator('[data-user-id]')).toHaveCount(20);
  const rows = await page.locator('[data-user-id]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-user-id')));
  const location = page.url();
  const reads = worker.requests.length;
  await page.setViewportSize({width:390,height:600});
  const alignment = await page.locator('[data-user-id]').first().evaluate(row => {
    const cell = row.querySelector('td')!.getBoundingClientRect();
    const identity = row.querySelector('th a')!.getBoundingClientRect();
    return Math.abs(identity.left - cell.left);
  });
  expect(alignment).toBeLessThanOrEqual(1);
  expect(page.url()).toBe(location);
  expect(await page.locator('[data-user-id]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-user-id')))).toEqual(rows);
  expect(worker.requests).toHaveLength(reads);
  const create = page.locator('[aria-controls=add-person]');
  await create.click();
  await page.locator('#add-person input[name=email]').fill('unfinished@example.test');
  await page.getByRole('navigation',{name:'账号分页',exact:true}).getByRole('link',{name:'下一页',exact:true}).click();
  await expect(page.locator('[data-user-id]')).toHaveCount(2);
  await create.click();
  await expect(page.locator('#add-person input[name=email]')).toHaveValue('');
  await page.locator('#add-person').getByRole('button',{name:'取消',exact:true}).click();
  await expect(create).toBeFocused();
  // Enter in the one search field submits it; there is no button to find.
  await page.getByRole('search',{name:'查找账号',exact:true}).getByRole('searchbox').fill('person-');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-user-id]')).toHaveCount(18);
  expect(new URL(page.url()).searchParams.has('page')).toBe(false);
  await kindLink(page, 'admin').click();
  await expect(page.locator('[data-user-id]')).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('q')).toBe('person-');
  expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
});

test.describe('native people search and pagination', () => {
  test.use({script:false});
  test('category, search and paging use GET, reset the page and retain exact query context', async ({page, worker}) => {
    await page.goto('/admin?view=people&page=2');
    await expect(page.locator('[data-user-id]')).toHaveCount(2);
    await page.getByRole('navigation',{name:'账号分页',exact:true}).getByRole('link',{name:'上一页',exact:true}).click();
    await expect(page.locator('[data-user-id]')).toHaveCount(20);
    expect(new URL(page.url()).searchParams.has('page')).toBe(false);
    await page.goto('/admin?view=people&page=2');
    await page.getByRole('search',{name:'查找账号',exact:true}).getByRole('searchbox').fill('example');
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-user-id]')).toHaveCount(20);
    expect(new URL(page.url()).searchParams.get('q')).toBe('example');
    expect(new URL(page.url()).searchParams.has('page')).toBe(false);
    await page.getByRole('navigation',{name:'账号分页',exact:true}).getByRole('link',{name:'下一页',exact:true}).click();
    await expect(page.locator('[data-user-id]')).toHaveCount(2);
    expect(new URL(page.url()).searchParams.get('page')).toBe('2');
    await kindLink(page, 'admin').click();
    await expect(page.locator('[data-user-id]')).toHaveCount(2);
    const current = new URL(page.url());
    expect(current.searchParams.get('kind')).toBe('admin');
    expect(current.searchParams.get('q')).toBe('example');
    expect(current.searchParams.has('page')).toBe(false);
    expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
  });
});
