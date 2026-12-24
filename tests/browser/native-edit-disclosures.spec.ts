import { test, expect, openNativeConfirmation } from './fixtures';

// Native disclosure must expose the same mounted, editable task without a
// runtime. An SSR-expanded fallback or an inert hidden form fails this journey.
test.describe('native edit disclosures', () => {
  test.use({script:false});
  test('quota disclosure preserves its draft and submits the reviewed policy', async ({page,worker}) => {
    await page.goto('/admin?view=people&person=member');
    const trigger = page.locator('[data-credit-user=member][data-credit-surface=codex]').getByRole('button',{name:'调整 Codex 额度',exact:true});
    const editor = page.locator('#credit-policy-member-codex-editor');
    await expect(editor).toBeHidden();
    await trigger.focus(); await page.keyboard.press('Enter');
    await expect(editor).toBeVisible();
    await editor.getByRole('spinbutton').fill('28');
    await trigger.click(); await expect(editor).toBeHidden();
    await trigger.click(); await expect(editor.getByRole('spinbutton')).toHaveValue('28');
    await editor.getByRole('button',{name:'保存',exact:true}).click();
    expect(worker.requests.filter(request=>request.method==='POST')).toHaveLength(0);
    await openNativeConfirmation(editor.locator('form[data-action=credit-set]')); 
    await editor.locator('form[data-action=credit-set]').getByRole('checkbox').check();
    await editor.getByRole('button',{name:'保存',exact:true}).click();
    await expect(page.locator('[data-mutation-flash=credit_policy]')).toHaveAttribute('data-credit-surface', 'codex');
    expect(worker.servicePolicy('member')).toEqual(expect.arrayContaining([expect.objectContaining({monthly_allowance:28})]));
  });
  // The document policy admits no data: images. Wrong: a checked acknowledgement whose tick is
  // such an image, which the browser refuses, leaving a filled box that reads as a blocked control.
  test('a checked native acknowledgement needs no image the document policy refuses', async ({page}) => {
    const refused: string[] = [];
    page.on('console', message => { if (message.type() === 'error' && message.text().includes('data:image')) refused.push('refused image'); });
    await page.goto('/admin?view=people&person=member');
    const form = page.locator('#credit-policy-member-codex-editor form[data-action=credit-set]');
    await page.locator('[data-credit-user=member][data-credit-surface=codex]').getByRole('button',{name:'调整 Codex 额度',exact:true}).click();
    await openNativeConfirmation(form);
    const acknowledgement = form.getByRole('checkbox');
    await acknowledgement.check();
    await expect(acknowledgement).toBeChecked();
    expect(await acknowledgement.evaluate(node => getComputedStyle(node).backgroundImage.includes('url('))).toBe(false);
    expect(refused).toEqual([]);
  });
  test('email task opens from the menu by keyboard, keeps its input beside another task and closes to the account', async ({page}) => {
    await page.goto('/admin?view=people&person=other');
    const trigger = page.locator('[popovertarget=account-manage]');
    const email = page.getByRole('textbox',{name:'新的组织邮箱',exact:true});
    await expect(email).toHaveCount(0);
    await trigger.focus(); await page.keyboard.press('Space');
    await page.keyboard.press('Tab'); await page.keyboard.press('Enter');
    await expect(email).toBeFocused();
    await email.fill('unfinished@example.test');
    // Closing and reopening another disclosure on the page leaves the input alone.
    const credits = page.getByRole('button',{name:'调整 Codex 额度',exact:true});
    await credits.press('Enter'); await credits.press('Enter');
    await expect(email).toHaveValue('unfinished@example.test');
    await expect(page.getByRole('button',{name:'迁移邮箱',exact:true})).toBeVisible();
    await page.getByRole('link',{name:'取消',exact:true}).click();
    await expect(email).toHaveCount(0); await expect(page).toHaveURL(/person=other$/);
  });
});
