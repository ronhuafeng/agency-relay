import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { JSDOM } from 'jsdom';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createTestD1 } from '../support/sqlite-d1';
import { makeFixture } from '../router/fixture';
import { createConsoleSession } from '../../src/auth/console-session';
import { handleRequest } from '../../src/router';
import { CONSOLE_RETURN_SECTIONS, consoleLoginHref, consoleReturnTarget } from '../../src/console/return-target';
import { HomePage, type HomeModel } from '../../src/console/ui/pages/home';
import { parseUsageTrendRange } from '../../src/console/usage-query';

const at = '2026-06-24T12:00:00.000Z';
function fixture(onPrepare?: (sql: string) => void) {
  const db = createTestD1({onPrepare}); onTestFinished(() => db.close());
  const f = makeFixture({env:{DB:db.binding}});
  for (const id of ['admin','member','other']) db.sqlite.prepare(`INSERT INTO users
    (id,email,canonical_email,login_capable,account_kind,role,status,created_at,updated_at)
    VALUES (?,?,?,1,'human',?,'active',?,?)`).run(id,`${id}@example.com`,`${id}@example.com`,id==='admin'?'admin':'user',at,at);
  db.sqlite.exec(`UPDATE organization_surface_credit_defaults SET monthly_allowance=100;
    INSERT INTO credentials (id,kind,label,environment,status,created_at,updated_at,capability_source) VALUES ('layout-account','shared','Display only','production','active','t','t','chatgpt');
    INSERT INTO organization_surface_credential_defaults (surface_grant,credential_id,created_at,updated_at) VALUES ('surface:codex:production','layout-account','t','t');`);
  for (const id of ['first','second']) {
    db.sqlite.prepare(`INSERT INTO api_keys (id,user_id,key_prefix,key_hash,status,scopes,name,family_id,expires_at,created_at)
      VALUES (?,'member',?,?,'active','["surface:codex:production"]',?,?,'2026-09-01T00:00:00.000Z',?)`).run(id,`display_${id}`,`invalid-display-only-hash-${id}`,`Workstation ${id}`,`family-${id}`,at);
    db.sqlite.prepare(`INSERT INTO api_key_surface_credentials (api_key_id,surface_grant,credential_id,created_at,updated_at) VALUES (?,'surface:codex:production','layout-account',?,?)`).run(id,at,at);
  }
  const open = async (path:string, identity='admin') => {
    const session = await createConsoleSession(f.env,{id:identity,email:`${identity}@example.com`,sessionEpoch:0},new Date(at));
    const response = await handleRequest(new Request(`https://admin.example.test${path}`,{headers:{Cookie:`__Host-agency-console=${session}`}}),f.env,f.ctx,{...f.deps,now:()=>new Date(at)});
    expect(response.status).toBe(200); return new JSDOM(await response.text()).window.document;
  };
  return {db,open};
}
describe('task-oriented console layouts',()=>{
  it('resolves cross-category search to exact scoped objects and separates an unreadable category from no matches',async()=>{
    let failPeople=false;
    const f=fixture(sql=>{if(failPeople && /WITH page AS/i.test(sql) && /FROM users/i.test(sql))throw Error('offline');});
    const search=async(q:string)=>(await f.open('/admin?view=search&q='+q)).querySelector('.search-results')!;
    const people=await search('member');
    expect(people.querySelector('a[href*="person=member"]')?.getAttribute('href')).toMatch(/#person-detail$/);
    expect(people.querySelector('[aria-label="上游连接"]')?.textContent).toContain('没有匹配项');
    failPeople=true;
    const connections=await search('Display');
    expect(connections.querySelector('[aria-label="账号"] [role=alert]')).not.toBeNull();
    expect(connections.querySelector('a[href*="account=codex%3Alayout-account"]')?.getAttribute('href')).toMatch(/#account-detail$/);
    failPeople=false;
    f.db.sqlite.prepare("INSERT INTO request_audit (id,plan_id,user_id,key_id,credential_id,status,created_at) VALUES ('trace-001','codex.responses','member','first','layout-account','error',?)").run(at);
    const trace=await search('trace-001');
    const exact=trace.querySelector('a[href*="record=trace-001"]')?.getAttribute('href');
    expect(exact).toMatch(/#request-detail$/);
    const request=await f.open(exact!);
    expect(request.querySelector('.request-outcome a[href*="account=codex%3Alayout-account"]')).not.toBeNull();
    expect(request.querySelector('.request-detail-tools a[href*="control-audit&person=member"]')).not.toBeNull();
  });
  it('chooses an exact next read from personal evidence and never promotes another account’s activity',async()=>{
    const f=fixture();
    const next=async()=> (await f.open('/admin?area=me&view=home','member'))
      .querySelector('section[aria-label="下一步"] a')?.getAttribute('href');
    const observe=f.db.sqlite.prepare("INSERT INTO request_audit (id,plan_id,user_id,key_id,status,created_at) VALUES (?,'codex.responses',?,?,?,?)");
    observe.run('foreign','other','first','error',at);
    expect(await next()).toBeUndefined();
    observe.run('fail','member','second','error','2026-06-23T00:00:00.000Z');
    expect(await next()).toBe('/admin?area=me&view=keys&key=second');
    observe.run('succeed','member','first','ok',at);
    expect(await next()).toBeUndefined();
    f.db.sqlite.exec("UPDATE api_keys SET status='revoked',revoked_at='2026-06-24T11:00:00.000Z' WHERE id='first'");
    const rotated=await f.open('/admin?area=me&view=home','member');
    const card=rotated.querySelector('[data-surface=codex] .member-task-result')!;
    expect(card.getAttribute('href')).toBe(rotated.querySelector('section[aria-label="下一步"] a')?.getAttribute('href'));
    expect(card.querySelector('[data-request-result=failed]')).not.toBeNull();
    f.db.sqlite.exec("UPDATE api_keys SET status='revoked',revoked_at='2026-06-24T11:00:00.000Z'");
    expect(await next()).toBeUndefined();
    const first = await f.open('/admin?area=me&view=home','member');
    expect(first.querySelector('[data-surface=codex] a[aria-label="接入 Codex CLI，创建密钥"]')?.getAttribute("href")).toBe('/admin?area=me&view=keys&client=codex#member-key-form');
  });
  it('limits organization request drill-down to unfiltered reports in the same date range',async()=>{
    const {open}=fixture();
    for(const [path,role,visible] of [
      ['/admin?view=usage&range=7d','admin',true],
      ['/admin?view=usage&q=some-model','admin',false],
      ['/admin?area=me&view=usage','member',false]
    ] as const) {
      const doc=await open(path,role);
      const href=doc.querySelector('#usage-details a[href*="view=audit"]')?.getAttribute('href');
      expect(Boolean(href)).toBe(visible);
      if(visible) expect(href).toBe('/admin?view=audit&audit_from=2026-06-18&audit_to=2026-06-24#request-history');
    }
  });
  it.each([
    ['/admin?view=access&person=member&q=member&range=30d','admin'],
    ['/admin?area=me&view=keys','member'],
    ['/admin?view=audit&audit_user=member&audit_result=error','admin'],
    ['/admin?view=surfaces','admin']
  ])('retains rendered task-section links through exact login recovery: %s',async(path,identity)=>{
    const doc=await fixture().open(path,identity);
    const links=[...doc.querySelectorAll<HTMLAnchorElement>('main a[href^="#"]')];
    const fragments = links.map(link=>link.getAttribute("href")!);
    if (path === "/admin?area=me&view=keys") fragments.push("#member-key-form");
    if (path.startsWith("/admin?view=audit")) fragments.push("#request-history");
    expect(fragments.length).toBeGreaterThan(0);
    for(const fragment of fragments) {
      expect(doc.querySelector(fragment)).not.toBeNull();
      const target=path+fragment;
      expect(consoleReturnTarget(target)).toBe(target);
      expect(new URL(consoleLoginHref(target),'https://console.invalid').searchParams.get('return')).toBe(target);
    }
    if(path==='/admin?view=surfaces') {
      // The bounded recovery entries cover exactly the live catalog's upstream headings.
      const fragments=links.map(link=>link.getAttribute('href'));
      expect(CONSOLE_RETURN_SECTIONS.filter(section=>section.startsWith('#route-upstream-'))).toEqual(fragments);
      expect(consoleReturnTarget(`${path}#route-upstream-unknown`)).toBeNull();
    }
  });
  it('preserves the selected person, key actions, policy facts and exact filtered parent',async()=>{
    const f=fixture(); const doc=await f.open('/admin?view=access&q=member&person=member');
    const detail=doc.querySelector('[data-person-detail="member"]')!;
    expect(detail.querySelector('a[aria-label="管理密钥 display_first"]')?.getAttribute('href')).toContain('person=member');
    expect(detail.querySelector('a[aria-label="管理密钥 display_first"]')?.getAttribute('href')).toContain('key=first');
    const parent=new URL(doc.querySelector('a[aria-label="收起账号详情"]')!.getAttribute('href')!,'https://console.invalid');
    expect(parent.searchParams.get('q')).toBe('member');expect(parent.searchParams.has('person')).toBe(false);
    for(const surface of ['codex','grok','xai']) {
      const policy=detail.querySelector(`[data-credit-surface="${surface}"]`)!;
      expect(policy.textContent).toContain('组织默认');
      expect(policy.querySelector('form')?.getAttribute('action')).toBe(`/admin/ui/users/member/credits/${surface}`);
      expect(detail.querySelector(`#credit-policy-member-${surface}-editor select[name="mode"]`)?.querySelectorAll('option')).toHaveLength(3);
    }
    expect(detail.querySelector('[data-action="user-status"]')?.getAttribute('data-confirmation-details')).toContain('已复制的服务密钥');
    for(const link of detail.querySelectorAll<HTMLAnchorElement>('nav[aria-label="账号内容"] a')) expect(doc.querySelector(link.hash)).not.toBeNull();
    expect(doc.body.textContent).not.toContain('invalid-display-only-hash');
  });
  it('carries only an eligible client into the creation form without issuing a key',async()=>{
    const f=fixture();
    const base='/admin?area=me&view=keys&client=';
    for (const [client,expected] of [['codex',['codex']],['xai',[]]] as const) {
      const path=base+client;
      expect(consoleReturnTarget(path+'#member-key-form')).toBe(path+'#member-key-form');
      const doc=await f.open(path,'member');
      expect([...doc.querySelectorAll<HTMLInputElement>('[name=surfaces]:checked')].map(input=>input.value)).toEqual(expected);
      expect(doc.querySelector('[data-console-read-url]')?.getAttribute('data-console-read-url')).toBe(path);
    }
    expect(f.db.sqlite.prepare('SELECT count(*) AS total FROM api_keys').get()).toMatchObject({total:2});
    for(const suffix of ['other','codex&key=first','xai&client=grok','codex&receipts=recent']) expect(consoleReturnTarget(base+suffix)).toBeNull();
    const service='/me/service-accounts/build?view=keys&client=grok';
    expect(consoleReturnTarget(service)).toBe(service);
  });
  it('keeps member creation and selected/missing keys exact',async()=>{
    const f=fixture(); const doc=await f.open('/admin?area=me&view=keys','member');
    const form=doc.querySelector('[data-member-key-create]')!;
    expect(form.querySelector<HTMLInputElement>('input[name="key_return"]')?.value).toBe('/admin?area=me&view=keys');
    expect(doc.querySelectorAll('[data-key-id]')).toHaveLength(2);
    const header=doc.querySelector('[data-member-key-collection] header')!;
    expect(header.querySelector('[data-member-create-toggle]')?.getAttribute('aria-label')).toBe('创建密钥');
    expect(header.querySelector('[data-member-create-toggle]')?.textContent?.trim()).toBe('创建密钥');
    expect(doc.querySelector('thead [data-member-create-toggle],thead button[popovertarget]')).toBeNull();
    expect(header.querySelector('button[popovertarget="key-bulk-actions"]')).toBeNull();
    expect(doc.querySelector('.member-bulk-actions button[popovertarget="key-bulk-actions"]')?.getAttribute('aria-label')).toBe('撤销我的全部密钥');
    expect(doc.querySelector('[data-member-create-row]')?.hasAttribute('hidden')).toBe(false);
    expect(doc.querySelector('[data-member-key-row]:not([hidden])')).toBeNull();
    const selected=await f.open('/admin?area=me&view=keys&key=second','member');
    expect([...selected.querySelectorAll('[data-key-id]')].map(node=>node.getAttribute('data-key-id'))).toEqual(['first','second']);
    expect(selected.querySelector('[data-key-id=second]')?.getAttribute('data-state')).toBe('selected');
    const visible=selected.querySelector('[data-member-key-row]:not([hidden])')!;
    expect(visible.getAttribute('data-member-key-row')).toBe('second');
    expect(visible.previousElementSibling?.getAttribute('data-key-id')).toBe('second');
    expect(visible.querySelector('[data-key-detail] form')?.getAttribute('action')).toBe('/me/ui/keys/second/rename');
    expect(visible.querySelector('[data-member-key-close]')?.getAttribute('href')).toBe('/admin?area=me&view=keys');
    expect(selected.querySelectorAll('[data-member-key-row]')).toHaveLength(2);
    for(const row of selected.querySelectorAll('[data-member-key-row]')) {
      const id=row.getAttribute('data-member-key-row')!;
      expect(row.querySelector<HTMLInputElement>('input[name="key_return"]')?.value).toBe(`/admin?area=me&view=keys&key=${id}`);
    }
    const absent=await f.open('/admin?area=me&view=keys&key=foreign','member');
    expect(absent.querySelector('[data-key-state="missing"]')).not.toBeNull();expect(absent.querySelector('[data-member-key-row]:not([hidden])')).toBeNull();
  });
  it('keeps personal setup local and places task evidence in the exact key detail',async()=>{
    const f=fixture();const doc=await f.open('/admin?area=me&view=setup&key=second','member');
    expect(doc.querySelector('.selected-setup')?.textContent).toContain('display_second');
    expect(doc.querySelector('.selected-setup')?.textContent).not.toContain('display_first');
    for (const selection of ['foreign','second&client=grok']) {
      const stale=await f.open('/admin?area=me&view=setup&key='+selection,'member');
      expect(stale.querySelector('.selected-setup')).toBeNull();
      expect(stale.querySelector('[role=alert]')?.textContent).toContain('无法确认');
      expect(stale.querySelector('[data-local-config-sync]')).not.toBeNull();
    }
    expect(doc.querySelector('[data-setup-key]')).toBeNull();
    expect(doc.querySelector('#console-setup-config')?.textContent).toContain('api.trustedtunnel.app');
    expect(doc.querySelector('.member-setup-config [data-local-config-sync]')).not.toBeNull();
    expect(doc.querySelectorAll('.member-setup-config [popover]')).toHaveLength(1);
    const keys=await f.open('/admin?area=me&view=keys&key=second','member');
    const detail=keys.querySelector('[data-key-detail="second"]')!;
    expect(detail.querySelector('section[aria-label="这个密钥的任务记录"]')?.textContent).toContain('未记录成功请求');
    expect(detail.textContent).not.toContain('Workstation first');
    expect(detail.querySelector('[data-member-key-close]')?.getAttribute('href')).toBe('/admin?area=me&view=keys');
  });
  it('keeps zero, unlimited and disabled allowance facts without fabricated progress',async()=>{
    const f=fixture();
    f.db.sqlite.prepare(`INSERT INTO user_surface_credit_policies (user_id,surface_grant,mode,monthly_allowance,created_at,updated_at)
      VALUES ('member','surface:codex:production','limited',0,?,?)`).run(at,at);
    for(const [surface,mode] of [['grok','unlimited'],['xai','disabled']]) f.db.sqlite.prepare(`INSERT INTO user_surface_credit_policies
      (user_id,surface_grant,mode,created_at,updated_at) VALUES ('member',?,?,?,?)`).run(`surface:${surface}:production`,mode,at,at);
    f.db.sqlite.prepare(`INSERT INTO user_surface_credit_usage
      (user_id,surface_grant,period_start,consumed_credits,admitted_attempts,last_seen_at)
      VALUES ('member','surface:codex:production','2026-06-01',7,1,?)`).run(at);
    for(const view of ['quota','home']) {
      const doc=await f.open(`/admin?area=me&view=${view}`,'member');
      const table=doc.querySelector(view==='quota'?'[data-member-quota]':'[data-member-home]')!;
      expect(table.querySelectorAll('[role="progressbar"]')).toHaveLength(0);
      const value=(surface:string)=>table.querySelector(`[data-surface="${surface}"] .member-credit-value`)?.textContent;
      expect(value('codex')).toBe('已用 / 上限：7 / 0');
      expect(value('grok')).toBe('已用 / 上限：0 / 不限');
      expect(value('xai')).toBe('已用 / 上限：0 / 已停用');
      expect(table.querySelector('[data-surface="codex"] :is(td:first-child,.service-heading)')?.querySelector('strong')?.textContent).toBe('Codex');
      expect(table.querySelector('[data-surface="xai"] :is(td:first-child,.service-heading)')?.querySelector('strong')?.textContent).toBe('xAI API');
      if(view==='quota') {
        for (const [surface,remaining] of [['codex','0'],['grok','不限'],['xai','已停用']]) {
          const row=table.querySelector(`[data-surface="${surface}"]`)!;
          expect(row.querySelector('[data-credit-remaining] strong')?.textContent).toBe(remaining);
          expect(row.querySelector('.record-subline')?.textContent).toBe('个人额度');
          expect(row.querySelector('time')?.getAttribute('datetime')).toBe('2026-07-01T00:00:00.000Z');
        }
        expect(table.querySelector('[data-surface="codex"] [data-credit-remaining]')?.textContent).toContain('仅限零计次操作');
      }
    }
  });
  it('finds a setup key by its current name through the real SQL inventory',async()=>{
    const doc=await fixture().open('/admin?view=setup&q=Workstation%20second');
    const choices=[...doc.querySelectorAll('[data-setup-key-id]')];
    expect(choices.map(node=>node.getAttribute('data-setup-key-id'))).toEqual(['second']);
    expect(choices[0]?.textContent).toContain('Workstation second');
    const target=new URL(choices[0]!.querySelector('a')!.getAttribute('href')!,'https://console.invalid');
    expect(target.searchParams.get('person')).toBe('member');
    expect(target.searchParams.get('key')).toBe('second');
  });
  it('visibly distinguishes same-name old and replacement keys by their safe prefixes',async()=>{
    const f=fixture();
    f.db.sqlite.exec("UPDATE api_keys SET name='Workstation', family_id='family-first' WHERE id IN ('first','second')");
    for(const [id,other] of [['first','second'],['second','first']]) {
      const doc=await f.open(`/admin?area=me&view=keys&key=${id}`,'member');
      const selected=doc.querySelector(`[data-key-detail="${id}"]`)!;
      expect(selected.querySelector('h2')?.textContent).toBe('Workstation');
      const row=doc.querySelector(`[data-key-id="${id}"]`)!;
      expect(row.getAttribute('data-state')).toBe('selected');
      expect(row.querySelector('code')?.textContent).toBe(`display_${id}`);
      expect(selected.querySelector(`a[href="/admin?area=me&view=keys&key=${other}"]`)?.textContent).toBe(`display_${other}`);
      const observation=selected.querySelector('section[aria-label="这个密钥的任务记录"]');
      expect(observation?.querySelector('[data-key-task=codex]')).not.toBeNull();
      expect(observation?.textContent).not.toContain(`display_${other}`);
      const related=selected.querySelector('section[aria-label="同一密钥的其他版本"] a');
      expect(related?.textContent).toBe(`display_${other}`);
      expect(related?.getAttribute('href')).toBe(`/admin?area=me&view=keys&key=${other}`);
      expect(selected.querySelector('form[action$="/revoke"]')?.getAttribute('action')).toBe(`/me/ui/keys/${id}/revoke`);
      expect(row.querySelector('.key-manage-link')?.getAttribute('href')).toBe(`/admin?area=me&view=keys&key=${id}`);
      expect(doc.body.textContent).not.toContain('invalid-display-only-hash');
    }
  });
  it('distinguishes the assigned owner, a disabled owner and an unassigned service on the correct page',async()=>{
    const f=fixture();
    for(let i=0;i<12;i++) f.db.sqlite.prepare("INSERT INTO users (id,account_kind,display_name,login_capable,role,status,created_at,updated_at) VALUES (?,'service',?,0,'user','active',?,?)").run('service-'+String(i).padStart(2,'0'),'Build '+String(i).padStart(2,'0'),at,at);
    f.db.sqlite.prepare("INSERT INTO service_account_owners VALUES ('service-10','member',1,?)").run(at);
    const page=()=>f.open('/admin?view=access&kind=service&page_size=10&page=2');
    expect((await page()).querySelector('[data-user-id=service-10] .person-identity')?.textContent).toContain('管理人：member@example.com');
    f.db.sqlite.prepare("UPDATE users SET status='disabled' WHERE id='member'").run();
    const doc=await page();
    expect(doc.querySelector('[data-user-id=service-10] .person-identity')?.textContent).toContain('member@example.com · 已停用');
    expect(doc.querySelector('[data-user-id=service-11] .person-identity')?.textContent).toContain('管理人：未分配');
    expect((await f.open('/admin?view=access&kind=human')).querySelector('[data-user-id=service-10]')).toBeNull();
  });
  it('anchors a renamed member and maps defaults by both provider and stable connection',async()=>{
    const f=fixture();
    for(const email of ['member@example.com','renamed@example.com']){
      f.db.sqlite.prepare("UPDATE users SET email=?,canonical_email=? WHERE id='member'").run(email,email);
      const identity=(await f.open('/admin?view=access&person=member')).querySelector('.person-detail-identity')!;
      expect(identity.querySelector('h2')?.textContent).toBe(email);
      expect(identity.querySelector('code')?.textContent).toBe('member');
    }
    f.db.sqlite.prepare("INSERT INTO credentials (id,capability_source,label,environment,status,created_at,updated_at) VALUES ('layout-grok','grok','Display only','production','active',?,?)").run(at,at);
    f.db.sqlite.prepare("INSERT INTO organization_surface_credential_defaults (surface_grant,credential_id,created_at,updated_at) VALUES ('surface:xai:production','layout-grok',?,?)").run(at,at);
    const doc=await f.open('/admin?view=credentials');
    expect(doc.querySelector('[data-account-key="codex:layout-account"] .account-identity')?.textContent).toContain('默认：Codex');
    expect(doc.querySelector('[data-account-key="grok:layout-grok"] .account-identity')?.textContent).toContain('默认：xAI API');
    expect(doc.querySelector('[data-account-key="grok:layout-grok"] .account-identity')?.textContent).not.toContain('默认：Codex');
  });
  it('separates a key’s original binding from account, quota and explicit xAI permission when replacing',async()=>{
    const f=fixture();
    f.db.sqlite.prepare("INSERT INTO credentials (id,capability_source,label,environment,status,created_at,updated_at) VALUES ('team','grok','Team','production','active',?,?)").run(at,at);
    f.db.sqlite.prepare("INSERT INTO xai_connection_access (user_id,credential_id,granted,revision,updated_at) VALUES ('member','team',1,1,?)").run(at);
    f.db.sqlite.prepare("UPDATE api_keys SET scopes=? WHERE id='first'").run('["surface:codex:production","surface:xai:production"]');
    f.db.sqlite.prepare("INSERT INTO api_key_surface_credentials (api_key_id,surface_grant,credential_id,created_at,updated_at) VALUES ('first','surface:xai:production','team',?,?)").run(at,at);
    f.db.sqlite.prepare("UPDATE xai_connection_access SET granted=0,revision=2 WHERE user_id='member' AND credential_id='team'").run();
    const doc=await f.open('/admin?view=setup&person=member&key=first');
    const checks=doc.querySelector('[aria-label="换发前核对"]')!;
    const fact=(label:string)=>[...checks.querySelectorAll('dt')].find(node=>node.textContent===label)?.nextElementSibling?.textContent;
    expect(fact('xAI 连接授权')).toBe('未获原绑定连接授权');
    expect(fact('原绑定连接')).toContain('xAI API：可换发');
    expect(fact('服务额度政策')).toContain('xAI API：允许换发');
    expect(doc.querySelector('[data-issuance-blocker]')?.textContent).toContain('缺少原绑定');
    expect(doc.querySelector('[data-action=create-setup-package]')).toBeNull();
    f.db.sqlite.exec("ALTER TABLE xai_connection_access RENAME TO unavailable_connection_access");
    const unknown=await f.open('/admin?view=setup&person=member&key=first');
    expect(unknown.querySelector('[aria-label="换发前核对"]')?.textContent).toContain('xAI 连接授权未知');
  });
  it('counts active inheritors independently for each service and preserves unknown impact',async()=>{
    const f=fixture();
    f.db.sqlite.prepare("INSERT INTO user_surface_credit_policies VALUES ('member','surface:codex:production','limited',0,?,?)").run(at,at);
    f.db.sqlite.prepare("INSERT INTO user_surface_credit_policies VALUES ('admin','surface:codex:production','disabled',NULL,?,?)").run(at,at);
    f.db.sqlite.prepare("INSERT INTO user_surface_credit_policies VALUES ('member','surface:grok:production','unlimited',NULL,?,?)").run(at,at);
    f.db.sqlite.prepare("UPDATE users SET status='disabled' WHERE id='other'").run();
    const doc=await f.open('/admin?view=quotas');
    const fact=(service:string)=>doc.querySelector(`[data-quota-default="${service}"] .organization-policy-impact strong`)?.textContent;
    expect(fact('codex')).toBe('继承 0 · 个人覆盖 2');expect(fact('grok')).toBe('继承 1 · 个人覆盖 1');expect(fact('xai')).toBe('继承 2 · 个人覆盖 0');
    f.db.sqlite.exec("ALTER TABLE user_surface_credit_policies RENAME TO unavailable_policies");
    const partial=await f.open('/admin?view=quotas');
    expect(partial.querySelector('.organization-policy-workspace [role=alert]')?.textContent).toContain('暂时无法读取');
    expect(partial.querySelector('.organization-policy-form input[name=codex]')).not.toBeNull();
  });
  it('links Home failures to the observed plan, UTC date and failure result',()=>{
    const model:HomeModel={canonicalUrl:'/admin',requestTrend:{range:parseUsageTrendRange(new URL('https://console.invalid/?range=7d'),new Date(at)),rows:[]},range:{from:'2026-06-18',to:'2026-06-24'},userCount:2,keyCount:3,accounts:[],trends:{range:parseUsageTrendRange(new URL('https://console.invalid/?range=7d'),new Date(at)),daily:{responses:[],media:[]},scopeLabel:'组织用量'},attempts:[{plan_id:'codex.responses',request_count:4,ok_count:1,error_count:3,last_success_at:'2026-06-23T09:00:00.000Z',last_failure_at:at,avg_latency_ms:null,upstream_status_sample:null}]};
    const doc=new JSDOM(renderToStaticMarkup(createElement(HomePage,{model}))).window.document;
    const link=doc.querySelector('[data-attention="client-failure"] a')!;
    const url=new URL(link.getAttribute('href')!,'https://console.invalid');
    expect(url.pathname).toBe('/admin');expect(url.searchParams.get('audit_plan')).toBe('codex.responses');expect(url.searchParams.get('audit_result')).toBe('error');
    expect(url.searchParams.get('audit_from')).toBe('2026-06-18');expect(url.searchParams.get('audit_to')).toBe('2026-06-24');expect(url.hash).toBe('#request-history');
    const sparse=renderToStaticMarkup(createElement(HomePage,{model:{...model, requestTrend:{...model.requestTrend,rows:[{day:'2026-06-24',observed:5000,failed:1}]}}}));
    expect(new JSDOM(sparse).window.document.querySelector('[data-request-day="2026-06-24"] .daily-errors')?.textContent).toBe('1 次失败 · <0.1%');
    expect(new JSDOM(renderToStaticMarkup(createElement(HomePage,{model:{...model,attempts:[]}}))).window.document.querySelector('[data-attention-queue]')).toBeNull();
  });
  it('opens the UTC day observations and explicit failures that produced each rate',async()=>{
    const f=fixture(); const insert=f.db.sqlite.prepare("INSERT INTO request_audit (id,plan_id,user_id,key_id,status,created_at) VALUES (?,'codex.responses','member','first',?,?)");
    for(const [id,status,when] of [
      ['before','error','2026-06-17T23:59:59.999Z'],['first-day','ok','2026-06-18T00:00:00.000Z'],
      ['uncertain','historical','2026-06-24T00:00:00.000Z'],['final','error','2026-06-24T23:59:59.999Z'],
      ['next-day','error','2026-06-25T00:00:00.000Z']]) insert.run(id,status,when);
    const doc=await f.open('/admin?view=overview&range=7d');
    const trend=doc.querySelector('[data-panel=daily-requests]')!;
    expect([...trend.querySelectorAll('.incident-summary>*')].map(item=>item.textContent)).toEqual(['保留记录 3','明确失败 1','失败率 33.3%']);
    const failures=await f.open(trend.querySelector('.incident-summary a[href*="audit_result=error"]')!.getAttribute('href')!);
    expect([...failures.querySelectorAll('[data-request-record]')].map(row=>row.getAttribute('data-request-record'))).toEqual(['final']);
    expect(trend.querySelectorAll('[data-request-day]')).toHaveLength(7);
    expect(trend.querySelector('[data-request-day="2026-06-18"] .daily-errors')?.textContent).toBe('0 次失败 · 0%');
    expect(trend.querySelector('[data-request-day="2026-06-19"] .daily-errors')?.textContent).toBe('无记录 · —');
    const day=trend.querySelector('[data-request-day="2026-06-24"]')!;
    expect(day.querySelector('.daily-errors')?.textContent).toBe('1 次失败 · 50%');
    for(const [selector,ids] of [['.daily-day',['final','uncertain']],['.daily-errors',['final']]] as const){
      const list=await f.open(day.querySelector(selector)!.getAttribute('href')!);
      expect([...list.querySelectorAll('[data-request-record]')].map(row=>row.getAttribute('data-request-record'))).toEqual(ids);
    }
  });
  it('keeps resource and usage evidence visible when retained observations cannot be read',async()=>{
    const f=fixture(sql=>{
      if(sql.includes("COUNT(*) AS observed") && sql.includes("FROM request_audit")) throw new Error("daily aggregate unavailable");
    });
    f.db.sqlite.prepare("INSERT INTO request_audit (id,plan_id,user_id,key_id,status,created_at) VALUES ('known-failure','codex.responses','member','first','error',?)").run(at);
    const doc=await f.open('/admin?view=overview&range=7d');
    expect(doc.querySelector('[data-panel=daily-requests] [role=alert]')?.textContent).toContain('暂时无法读取');
    expect(doc.querySelector('[data-attention="client-failure"] a')?.textContent).toContain('查看这 1 次失败');
    expect(doc.querySelector('[data-request-day]')).toBeNull();
    expect(doc.querySelector('[data-home-summary]')).not.toBeNull();
    expect(doc.querySelector('#usage-trends')).not.toBeNull();
  });
  it('uses one server request filter and retains exact record details without independent summaries',async()=>{
    const f=fixture(); f.db.sqlite.prepare(`INSERT INTO request_audit (id,request_id,plan_id,user_id,key_id,status,upstream_status,created_at) VALUES ('request-one','correlation','codex.responses','member','first','error',NULL,?)`).run(at);
    const doc=await f.open('/admin?view=audit');
    expect(doc.querySelector('#activity-summary')).toBeNull();
    expect(doc.querySelector('[data-traffic-summary]')).toBeNull();
    expect(doc.querySelector('[data-request-record="request-one"] time[datetime]')?.getAttribute('title')).toBe(at);
    expect(doc.querySelectorAll('form[aria-label="筛选请求记录"]')).toHaveLength(1);
    expect(doc.querySelector('input[name="audit_user"]')).not.toBeNull();
    expect(doc.querySelector('select[name="audit_plan"]')).not.toBeNull();
    const record=doc.querySelector('[data-request-record="request-one"]')!;
    expect(record.querySelector('a[aria-label="查看请求 request-one"]')?.getAttribute('href')).toContain('record=request-one');
    const personPath=record.querySelector('a[href*="view=access"]')!.getAttribute('href')!;
    const person=await f.open(personPath);
    const requests=person.querySelector('a[href*="audit_user=member"]')!.getAttribute('href')!;
    const related=await f.open(requests);
    expect(related.querySelector('[data-request-record="request-one"]')).not.toBeNull();
    expect(doc.querySelector('form[aria-label="筛选请求记录"]')?.getAttribute('method')).toBe('get');
  });
});

it('keeps an explicit subscription across shared, sole, multiple and stale choices',async()=>{
  const {open,db}=fixture();
  const first='personal_11111111-1111-4111-8111-111111111111';
  const second='personal_22222222-2222-4222-8222-222222222222';
  function add(id:string){
    db.sqlite.prepare("INSERT INTO credentials(id,kind,label,environment,status,created_at,updated_at,capability_source) VALUES (?,'personal','Work','production','active','t','t','chatgpt')").run(id);
    db.sqlite.prepare("INSERT INTO personal_codex_connections VALUES (?,'member',0,'client',?,?,1,?)").run(id,id,id,id);
  }
  const form='/admin?area=me&view=keys&client=codex';
  const page=(suffix='')=>open(form+suffix,'member');
  const choice=(doc:Document)=>doc.querySelector('select[name=personal_codex_id] option[selected]')?.getAttribute('value');
  add(first);
  const link=(await open('/admin?area=me&view=subscriptions','member')).querySelector('a[href*="connection="]')!.getAttribute('href')!;
  expect(consoleReturnTarget(link)).toBe(form+'&connection='+first+'#member-key-form');
  expect(choice(await open(link,'member'))).toBe(first);
  expect(choice(await page())).toBe('');
  db.sqlite.exec("UPDATE credentials SET admission_state='paused' WHERE capability_source='chatgpt' AND kind='shared'");
  expect(choice(await page())).toBe(first);
  add(second);
  expect(choice(await page())).toBe('');
  expect(choice(await page('&connection='+second))).toBe(second);
  db.sqlite.prepare('UPDATE personal_codex_connections SET vault_id=NULL WHERE credential_id=?').run(second);
  const stale=await page('&connection='+second);
  expect(stale.querySelector('[role=alert]')?.textContent).toContain('重新选择个人订阅');
  expect(stale.querySelector('[data-member-key-create] button[type=submit]')?.hasAttribute('disabled')).toBe(true);
  expect(consoleReturnTarget('/me/service-accounts/build?view=keys&client=codex&connection='+first)).toBeNull();
  expect(consoleReturnTarget(form+'&connection='+first+'&connection='+second)).toBeNull();
  const selected=await open('/admin?area=me&view=keys&key=second','member');
  expect(selected.querySelector('[data-key-detail="second"] .key-diagnosis')?.textContent).toContain('已暂停接收请求');
  expect(selected.querySelector('[data-key-detail="second"]')!.compareDocumentPosition(selected.querySelector('[data-member-create-row]')!) & 4).toBe(4);
});

it('shows connection ids on demand and separates identical labels',async()=>{
  const {open,db}=fixture();
  const path='/admin?view=credentials&account=codex%3Alayout-account';
  const single=await open(path);
  expect(single.querySelector('.account-identity')?.textContent).not.toContain('layout-account');
  expect(single.querySelector('#connection-identifier code')?.textContent).toBe('layout-account');
  db.sqlite.exec("INSERT INTO credentials (id,kind,label,environment,status,created_at,updated_at,capability_source) VALUES ('another-sample','shared','Display only','production','active','t','t','chatgpt')");
  const rows=[...(await open(path)).querySelectorAll('.account-identity')].map(row=>row.textContent);
  expect(rows).toHaveLength(2);
  expect(new Set(rows).size).toBe(2);
});

it('recovers a failed document read without including identity or changing the JSON response',async()=>{
  const f=makeFixture();
  f.db.seedConsoleUser({id:'admin',email:'admin@example.com',role:'admin'});
  const cookie=await createConsoleSession(f.env,{id:'admin',email:'admin@example.com',sessionEpoch:0},new Date(at));
  const env={...f.env,DB:new Proxy(f.env.DB,{get(target,field){if(field==="prepare") throw new Error("private read diagnostic");return Reflect.get(target,field);}})};
  const read=(accept:string)=>handleRequest(new Request('https://admin.example.test/admin?view=surfaces',{headers:{Cookie:'__Host-agency-console='+cookie,Accept:accept}}),env,f.ctx,{...f.deps,now:()=>new Date(at)});
  const document=await read('text/html');
  expect(document.status).toBe(503);
  const html=await document.text();
  expect(html).not.toMatch(/private read diagnostic|admin@example.com/);
  expect(html).toContain(document.headers.get('x-request-id'));
  expect(new JSDOM(html).window.document.querySelector('main a')?.getAttribute('href')).toBe('/admin?view=surfaces');
  const api=await read('application/json');
  expect(api.status).toBe(500);
  expect(api.headers.get('content-type')).toContain('application/json');
});
