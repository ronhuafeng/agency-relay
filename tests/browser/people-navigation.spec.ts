import { test, expect } from './fixtures';

async function alignedPageSize(page: import('@playwright/test').Page): Promise<void> {
  expect(await page.getByRole('form', {name:'账号每页数量'}).evaluate(form => {
    const label = form.querySelector('label')!.getBoundingClientRect();
    const select = form.querySelector('select')!.getBoundingClientRect();
    const button = form.querySelector('button')!.getBoundingClientRect();
    const icon = form.querySelector('[data-slot="native-select-icon"]')!.getBoundingClientRect();
    const centers = [label,select,button].map(rect=>rect.top+rect.height/2);
    return Math.max(...centers)-Math.min(...centers)<=1 && icon.left>=select.left && icon.right<=select.right;
  })).toBe(true);
}

const kindLink = (page: import('@playwright/test').Page, name: string) =>
  page.getByRole('navigation', {name:'类型', exact:true}).getByRole('link', {name: new RegExp(`^${name}( \\d+)?$`)});

test('native category reads keep the current collection until commit and retain the page size', async ({page, worker}) => {
  const service = await worker.seedDelegatedService();
  await page.goto('/admin?view=people&kind=human&page_size=10&page=2');
  await expect(kindLink(page, '成员')).toHaveAttribute('aria-current','true');
  await expect(page.locator('[data-user-id]')).toHaveCount(10);
  await page.evaluate(() => { (window as unknown as {peopleDocumentRetained:boolean}).peopleDocumentRetained = true; });
  const originalUrl = page.url();
  const gate = worker.hold({method:'GET',path:'/admin',view:'people'});
  const request = page.waitForRequest(request => request.isNavigationRequest()
    && request.frame() === page.mainFrame() && new URL(request.url()).searchParams.get('kind') === 'admin');
  try {
    await kindLink(page, '管理员').click({noWaitAfter:true});
    await gate.entered;
    expect((await request).method()).toBe('GET');
    // The response is held before headers; this nonwaiting observation proves
    // no destination has committed without waiting on that held navigation.
    expect(page.url()).toBe(originalUrl);
  } finally { gate.release(); }
  await expect(kindLink(page, '管理员')).toHaveAttribute('aria-current','true');
  await expect(page.locator('[data-user-id]')).toHaveCount(2);
  const current = new URL(page.url());
  expect(current.searchParams.get('kind')).toBe('admin');
  expect(current.searchParams.get('page_size')).toBe('10');
  expect(current.searchParams.has('page')).toBe(false);
  expect(await page.evaluate(() => Boolean((window as unknown as {peopleDocumentRetained?:boolean}).peopleDocumentRetained))).toBe(false);
  await kindLink(page, '服务账号').click();
  await expect(page.locator('[data-user-id]')).toHaveCount(1);
  await expect(page.locator('[data-user-id]')).toHaveAttribute('data-user-id',service);
  expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
});

test('chosen page size survives resize and native search while document departure clears drafts', async ({page, worker}) => {
  await page.goto('/admin?view=people&kind=human&page_size=10&page=2');
  await expect(page.locator('[data-user-id]')).toHaveCount(10);
  await alignedPageSize(page);
  const rows = await page.locator('[data-user-id]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-user-id')));
  const location = page.url();
  const reads = worker.requests.length;
  await page.setViewportSize({width:390,height:600});
  await alignedPageSize(page);
  const alignment = await page.locator('[data-user-id]').first().evaluate(row => {
    const cell = row.querySelector('td')!.getBoundingClientRect();
    const identity = row.querySelector('td a')!.getBoundingClientRect();
    return Math.abs(identity.left - cell.left);
  });
  expect(alignment).toBeLessThanOrEqual(1);
  await expect(page.getByRole('combobox',{name:'每页',exact:true})).toHaveValue('10');
  expect(page.url()).toBe(location);
  expect(await page.locator('[data-user-id]').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('data-user-id')))).toEqual(rows);
  expect(worker.requests).toHaveLength(reads);
  const create = page.locator('#people-create-root');
  await create.getByRole('button',{name:'添加成员',exact:true}).click();
  await page.locator('#add-person input[name=email]').fill('unfinished@example.test');
  const size = page.getByRole('form',{name:'账号每页数量',exact:true});
  await size.getByRole('combobox',{name:'每页',exact:true}).selectOption('40');
  await size.getByRole('button',{name:'应用',exact:true}).click();
  await expect(page.locator('[data-user-id]')).toHaveCount(20);
  // Every account fits on one page, so neither paging nor a page size is offered.
  await expect(page.getByRole('form',{name:'账号每页数量',exact:true})).toHaveCount(0);
  const current = new URL(page.url());
  expect(current.searchParams.get('page_size')).toBe('40');
  expect(current.searchParams.get('kind')).toBe('human');
  expect(current.searchParams.has('page')).toBe(false);
  await create.getByRole('button',{name:'添加成员',exact:true}).click();
  await expect(page.locator('#add-person input[name=email]')).toHaveValue('');
  await page.locator('#add-person').getByRole('button',{name:'取消',exact:true}).click();
  const search = page.getByRole('search',{name:'查找账号',exact:true});
  await search.getByRole('searchbox').fill('person-');
  await search.getByRole('button',{name:'查找账号',exact:true}).click();
  await expect(page.locator('[data-user-id]')).toHaveCount(18);
  expect(new URL(page.url()).searchParams.get('page_size')).toBe('40');
  await kindLink(page, '管理员').click();
  await expect(page.locator('[data-user-id]')).toHaveCount(0);
  expect(new URL(page.url()).searchParams.get('q')).toBe('person-');
  expect(new URL(page.url()).searchParams.get('page_size')).toBe('40');
  expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
});

test.describe('native people search and pagination', () => {
  test.use({script:false});
  test('category and page size controls use GET, reset the page and retain exact query context', async ({page, worker}) => {
    await page.goto('/admin?view=people&q=example&page_size=10&page=2');
    await expect(page.locator('[data-user-id]')).toHaveCount(10);
    await page.getByRole('navigation',{name:'账号分页',exact:true}).getByRole('link',{name:'上一页',exact:true}).click();
    await expect(page.locator('[data-user-id]')).toHaveCount(10);
    expect(new URL(page.url()).searchParams.has('page')).toBe(false);
    const size = page.getByRole('form',{name:'账号每页数量',exact:true});
    await size.getByRole('combobox',{name:'每页',exact:true}).selectOption('20');
    await size.getByRole('button',{name:'应用',exact:true}).click();
    await expect(page.locator('[data-user-id]')).toHaveCount(20);
    expect(new URL(page.url()).searchParams.get('page_size')).toBe('20');
    expect(new URL(page.url()).searchParams.get('q')).toBe('example');
    await page.getByRole('navigation',{name:'账号分页',exact:true}).getByRole('link',{name:'下一页',exact:true}).click();
    await expect(page.locator('[data-user-id]')).toHaveCount(2);
    expect(new URL(page.url()).searchParams.get('page')).toBe('2');
    await kindLink(page, '管理员').click();
    await expect(page.locator('[data-user-id]')).toHaveCount(2);
    const current = new URL(page.url());
    expect(current.searchParams.get('kind')).toBe('admin');
    expect(current.searchParams.get('page_size')).toBe('20');
    expect(current.searchParams.get('q')).toBe('example');
    expect(current.searchParams.has('page')).toBe(false);
    expect(worker.requests.every(request=>request.method==='GET')).toBe(true);
  });
});
