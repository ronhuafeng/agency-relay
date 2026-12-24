import { JSDOM } from 'jsdom';
import { describe, expect, it, onTestFinished } from 'vitest';
import { createTestD1 } from '../support/sqlite-d1';
import { makeFixture } from '../router/fixture';
import { createConsoleSession } from '../../src/auth/console-session';
import { handleRequest } from '../../src/router';
import { consoleLoginHref, consoleReturnTarget } from '../../src/console/return-target';
import { seedCreditUsage, seedCredential, seedKey, seedPersonalConnection, seedUser, setAllowance, setDefaultCredential } from "../support/rows";

const at = '2026-06-24T12:00:00.000Z';
function fixture(onPrepare?: (sql: string) => void) {
  const db = createTestD1({onPrepare}); onTestFinished(() => db.close());
  const f = makeFixture({env:{DB:db.binding}});
  for (const id of ['admin','member','other']) seedUser(db,{id,email:`${id}@example.com`,role:id==='admin'?'admin':'user',at});
  setAllowance(db,100);
  seedCredential(db,{id:'layout-account',label:'Display only',at:'t'});
  setDefaultCredential(db,'surface:codex','layout-account','t');
  for (const id of ['first','second']) {
    seedKey(db,{id,user_id:'member',key_prefix:`display_${id}`,key_hash:`invalid-display-only-hash-${id}`,name:`Workstation ${id}`,family_id:`family:${id}`,
      expires_at:'2026-09-01T00:00:00.000Z',at,bindings:{'surface:codex':'layout-account'}});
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
    const f=fixture();
    const search=async(q:string)=>(await f.open('/admin?view=search&q='+encodeURIComponent(q))).querySelector('main')!;
    const people=await search('member');
    expect(people.querySelector('a[href*="person=member"]')?.getAttribute('href')).toMatch(/#person-detail$/);
    expect(people.querySelector('a[href*="credential="],[data-request-record],[data-search-unreadable],[data-empty]')).toBeNull();
    // A finished search without a match names what each list can be searched by, and links to it unfiltered.
    const none=await search('no such object');
    expect([...none.querySelectorAll('[data-empty=search] th a')].map(link=>link.getAttribute('href'))).toEqual(['/admin?view=people','/admin?view=credentials','/admin?view=requests']);
    expect(none.querySelector('[data-search-unreadable]')).toBeNull();
    // Only the people search joins service owners; the session and the other categories keep reading.
    const peopleFailure=f.db.failReads('service_account_owners');
    const connections=await search('Display');
    expect(peopleFailure.fired).toBeGreaterThan(0);
    expect(connections.querySelector('[data-search-unreadable]')?.getAttribute('data-search-unreadable')).toBe('accounts');
    expect(connections.querySelector('[data-search-unreadable][role=alert] a')?.getAttribute('href')).toBe('/admin?view=search&q=Display');
    expect(connections.querySelector('a[href*="credential=chatgpt%3Alayout-account"]')?.getAttribute('href')).not.toContain('#');
    // An unread category may hold the match, so the page does not say that there is none.
    const unknown=await search('no such object');
    expect(unknown.querySelector('[data-search-unreadable=accounts]')).not.toBeNull();
    expect(unknown.querySelector('[data-empty]')).toBeNull();
    peopleFailure.restore();
    f.db.sqlite.prepare("INSERT INTO request_audit (id,plan_id,user_id,key_id,credential_id,status,created_at) VALUES ('trace-001','codex.responses','member','first','layout-account','error',?)").run(at);
    const trace=await search('trace-001');
    const exact=trace.querySelector('a[href*="record=trace-001"]')?.getAttribute('href');
    const request=await f.open(exact!);
    expect(request.querySelector('[data-request-detail] a[href*="credential=chatgpt%3Alayout-account"]')).not.toBeNull();
    expect(request.querySelector('[data-request-detail] a[href*="view=people"][href*="person=member"]')).not.toBeNull();
    // The plan of an ok record can prove only that the upstream accepted it; search says no more than the record.
    f.db.sqlite.prepare("INSERT INTO request_audit (id,plan_id,user_id,key_id,credential_id,status,created_at) VALUES ('trace-002','codex.models','member','first','layout-account','ok',?)").run(at);
    expect((await search('trace-002')).querySelector('[data-request-record="trace-002"]')?.textContent).toContain('HTTP 已接受');
    // A list cut short leads to the whole filtered list of its own category.
    for(let n=0;n<6;n++)seedUser(f.db,{id:`crowd-${n}`,email:`crowd.${n}@example.test`,role:'user',at});
    const crowd=await search('crowd.');
    expect(crowd.querySelectorAll('a[href*="person=crowd-"]')).toHaveLength(5);
    expect([...crowd.querySelectorAll('[data-search-more] a')].map(link=>link.getAttribute('href'))).toEqual(['/admin?view=people&kind=everyone&q=crowd.']);
    // Connections of one name are told apart by their identifiers.
    const link=(main:Element,id:string)=>main.querySelector(`a[href$="credential=chatgpt%3A${id}"]`)?.closest('tr')?.textContent;
    expect(link(await search('Display'),'layout-account')).not.toContain('layout-account');
    seedCredential(f.db,{id:'layout-twin',label:'Display only',at});
    const twins=await search('Display');
    for(const id of ['layout-account','layout-twin'])expect(link(twins,id)).toContain(id);
  });
  it('keeps the latest own result of live keys in its service row and never promotes another account’s activity',async()=>{
    const f=fixture();
    const row=async()=>(await f.open('/admin?area=me&view=home','member')).querySelector('[data-surface=codex]')!;
    const latest=async()=>(await row()).getAttribute('data-latest-result');
    const observe=f.db.sqlite.prepare("INSERT INTO request_audit (id,plan_id,user_id,key_id,status,created_at) VALUES (?,'codex.responses',?,?,?,?)");
    observe.run('foreign','other','first','error',at);
    expect(await latest()).toBe('none');
    observe.run('fail','member','second','error','2026-06-23T00:00:00.000Z');
    expect(await latest()).toBe('failure');
    observe.run('succeed','member','first','ok',at);
    expect(await latest()).toBe('success');
    f.db.sqlite.exec("UPDATE api_keys SET revoked_at='2026-06-24T11:00:00.000Z' WHERE id='first'");
    expect(await latest()).toBe('failure');
    f.db.sqlite.exec("UPDATE api_keys SET revoked_at='2026-06-24T11:00:00.000Z'");
    expect(await latest()).toBeNull();
    expect((await f.open('/admin?area=me&view=home','member')).querySelector('.page-actions a')?.getAttribute('href')).toBe('/admin?area=me&view=keys&client=codex#member-key-form');
  });
  it('limits organization request drill-down to unfiltered reports in the same date range',async()=>{
    const {open}=fixture();
    for(const [path,role,visible] of [
      ['/admin?view=usage&range=7d','admin',true],
      ['/admin?view=usage&q=some-model','admin',false],
      ['/admin?area=me&view=usage','member',false]
    ] as const) {
      const doc=await open(path,role);
      const href=doc.querySelector('.sheet a[href*="view=requests"]')?.getAttribute('href');
      expect(Boolean(href)).toBe(visible);
      if(visible) expect(href).toBe('/admin?view=requests&audit_from=2026-06-18&audit_to=2026-06-24#request-history');
    }
  });
  it.each([
    ['/admin?view=people&person=member&q=member','admin'],
    ['/admin?area=me&view=keys','member'],
    ['/admin?view=requests&audit_user=member&audit_result=error','admin'],
    ['/admin?view=people&person=member&task=configure-client&key=first','admin'],
    ['/admin?view=credentials&credential=chatgpt%3Alayout-account','admin'],
    ['/admin?view=people&task=add-service','admin']
  ])('retains rendered task-section links through exact login recovery: %s',async(path,identity)=>{
    const doc=await fixture().open(path,identity);
    const links=[...doc.querySelectorAll<HTMLAnchorElement>('main a[href^="#"]')];
    const fragments = links.map(link=>link.getAttribute("href")!);
    // Sections a page opens on without an in-page link: the page still renders each one.
    if (path === "/admin?area=me&view=keys") fragments.push("#member-key-form");
    if (path.startsWith("/admin?view=requests")) fragments.push("#request-history");
    if (path.startsWith("/admin?view=credentials")) fragments.push("#credential-detail", "#credential-keys");
    if (path.endsWith("task=add-service")) fragments.push("#add-service");
    if (path.endsWith("task=configure-client&key=first")) fragments.push("#key-detail", "#sync-configuration");
    else if (path.startsWith("/admin?view=people&person=")) fragments.push("#person-detail");
    expect(fragments.length).toBeGreaterThan(0);
    for(const fragment of fragments) {
      expect(doc.querySelector(fragment)).not.toBeNull();
      const target=path+fragment;
      expect(consoleReturnTarget(target)).toBe(target);
      expect(new URL(consoleLoginHref(target),'https://console.invalid').searchParams.get('return')).toBe(target);
    }
  });
  it('preserves the selected person, key actions, policy facts and exact filtered parent',async()=>{
    const f=fixture(); const doc=await f.open('/admin?view=people&q=member&person=member');
    const detail=doc.querySelector('[data-person-detail="member"]')!;
    const keys=(await f.open('/admin?view=people&q=member&person=member&section=keys')).querySelector('[data-person-detail="member"]')!;
    expect(keys.querySelector('[data-key-id="first"] a')?.getAttribute('href')).toBe('/admin?view=people&person=member&key=first');
    // The account is its own page; its path leads back to the list.
    expect(doc.querySelector('.crumb a')?.getAttribute('href')).toBe('/admin?view=people');
    expect(doc.querySelectorAll('tr[data-user-id]')).toHaveLength(0);
    for(const surface of ['codex','grok','xai']) {
      const policy=detail.querySelector(`[data-credit-surface="${surface}"]`)!;
      expect(policy.querySelector('[data-credit-source]')?.getAttribute('data-credit-source')).toBe('organization');
      expect(detail.querySelector(`#credit-policy-member-${surface}-editor form[data-action="credit-set"]`)?.getAttribute('action')).toBe(`/admin/ui/users/member/credits/${surface}`);
      expect(detail.querySelector(`#credit-policy-member-${surface}-editor select[name="mode"]`)?.querySelectorAll('option')).toHaveLength(3);
    }
    // Disabling a human member: the confirmation is the human-disable variant and carries its consequence details.
    expect(detail.querySelector<HTMLElement>('[data-action="user-status"]')?.dataset.nextStatus).toBe('disabled');
    expect(detail.querySelector('[data-action="user-status"]')?.getAttribute('data-confirmation-details')).toBeTruthy();
    expect(doc.documentElement.outerHTML).not.toContain('invalid-display-only-hash');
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
    for(const suffix of ['other','codex&result=ok','xai&client=grok','codex&receipts=recent']) expect(consoleReturnTarget(base+suffix)).toBeNull();
    const service='/me/service-accounts/build?view=keys&client=grok';
    expect(consoleReturnTarget(service)).toBe(service);
  });
  it('lists each key as a link to its own page and opens creation from one action',async()=>{
    const f=fixture(); const doc=await f.open('/admin?area=me&view=keys','member');
    const form=doc.querySelector('#member-key-form [data-member-key-create]')!;
    expect(form.querySelector<HTMLInputElement>('input[name="return"]')?.value).toBe('/admin?area=me&view=keys');
    expect(doc.querySelectorAll('a[href="#member-key-form"]')).toHaveLength(1);
    // Cancelling goes back to the action that opened the form.
    const opener=doc.querySelector('a[href="#member-key-form"]')!;
    expect(form.querySelector(`a[href="#${opener.id}"]`)).not.toBeNull();
    expect([...doc.querySelectorAll('[data-key-id]')].map(row=>[row.getAttribute('data-key-id'),row.querySelector('th a')?.getAttribute('href')])).toEqual([
      ['first','/admin?area=me&view=keys&key=first'],['second','/admin?area=me&view=keys&key=second']]);
    expect(doc.querySelector('form[action$="/revoke-all"] button[type=submit]')?.getAttribute('aria-label')).toBe('撤销我的全部密钥');
    // One key's actions are on its page only.
    expect(doc.querySelector('form[action$="/rename"],form[action$="/replace"],form[action$="/revoke"]')).toBeNull();
  });
  it('opens one key task at a time on the page of exactly the selected key',async()=>{
    const f=fixture(); const page='/admin?area=me&view=keys&key=second';
    const selected=await f.open(page,'member');
    expect([...selected.querySelectorAll('[data-key-detail]')].map(node=>node.getAttribute('data-key-detail'))).toEqual(['second']);
    expect(selected.querySelector('.crumb a')?.getAttribute('href')).toBe('/admin?area=me&view=keys');
    expect(selected.querySelector('form[action$="/revoke"]')?.getAttribute('action')).toBe('/me/keys/second/revoke');
    expect(selected.querySelector('form[action$="/rename"],form[action$="/replace"]')).toBeNull();
    for(const task of ['rename','replace']) {
      const href=`${page}&task=${task}`;
      expect(selected.querySelector(`main a[href="${href}"]`),task).not.toBeNull();
      expect(consoleReturnTarget(href)).toBe(href);
      const open=await f.open(href,'member'), form=open.querySelector(`form[action="/me/keys/second/${task}"]`)!;
      expect(form.querySelector<HTMLInputElement>('input[name="return"]')?.value).toBe(page);
      expect(form.querySelector(`a[href="${page}"]`)).not.toBeNull();
      expect(open.querySelectorAll('form[action$="/rename"],form[action$="/replace"]')).toHaveLength(1);
    }
    const absent=await f.open('/admin?area=me&view=keys&key=foreign','member');
    expect(absent.querySelector('[data-key-state="missing"]')).not.toBeNull();expect(absent.querySelector('[data-key-detail]')).toBeNull();
    // A task without its key, or one key's task mixed with another's fields, is no page.
    for(const suffix of ['&task=rename','&task=replace','&key=second&task=other','&key=second&task=replace&client=codex','&key=second&client=codex']) expect(consoleReturnTarget('/admin?area=me&view=keys'+suffix),suffix).toBeNull();
  });
  it('keeps personal setup local on its own page and task evidence with the exact key',async()=>{
    const f=fixture();
    for (const [selection,client] of [['',''],['&key=second','codex'],['&client=grok','grok']] as const) {
      const doc=await f.open(`/admin?area=me&view=keys${selection}&task=setup`,'member');
      const local=doc.querySelector('form[data-local-config-sync]')!;
      expect(local.getAttribute('action')).toBeNull();
      expect(local.querySelector('input[name="existing_key"]')?.getAttribute('type')).toBe('password');
      expect(local.querySelector('select[name="client"] option[selected]')?.getAttribute('value')??'').toBe(client);
      expect(doc.querySelector('#console-setup-config')?.textContent).toContain('api.trustedtunnel.app');
      expect(doc.documentElement.outerHTML).not.toContain('invalid-display-only-hash');
    }
    // A key without the requested client says so and picks no other client in its place.
    const refused=await f.open('/admin?area=me&view=keys&key=second&client=grok&task=setup','member');
    expect(refused.querySelector('[role=alert][data-setup-client-unavailable="grok"]')).not.toBeNull();
    expect(refused.querySelector('select[name="client"] option[selected]')?.getAttribute('value')??'').toBe('');
    expect((await f.open('/admin?area=me&view=keys&key=foreign&task=setup','member')).querySelector('[data-local-config-sync]')).toBeNull();
    const keys=await f.open('/admin?area=me&view=keys&key=second','member');
    const detail=keys.querySelector('[data-key-detail="second"]')!;
    expect(detail.querySelector('[data-key-task="codex"][data-task-success="none"]')).not.toBeNull();
    expect(detail.textContent).not.toContain('Workstation first');
  });
  it('keeps zero, unlimited and disabled allowance facts without fabricated progress',async()=>{
    const f=fixture();
    setAllowance(f.db,0,{user_id:'member',surface_grant:'surface:codex',at});
    for(const [surface,mode] of [['grok','unlimited'],['xai','disabled']] as const) setAllowance(f.db,mode,{user_id:'member',surface_grant:`surface:${surface}`,at});
    seedCreditUsage(f.db,{user_id:'member',surface_grant:'surface:codex',period_start:'2026-06-01',consumed_credits:7});
    for(const view of ['usage','home']) {
      const doc=await f.open(`/admin?area=me&view=${view}`,'member');
      if(view==='home') {
        const row=(surface:string)=>doc.querySelector(`tr[data-surface="${surface}"]`)!;
        expect(['codex','grok','xai'].map(surface=>row(surface).querySelector('th')?.textContent)).toEqual(['Codex','Grok','xAI API']);
        expect(row('codex').textContent).toContain('7 / 0');
        expect(row('grok').textContent).toContain('0 / 不限');
        expect(row('xai').textContent).toContain('已停用');
        expect(doc.querySelectorAll('tr[data-surface] [role="progressbar"]')).toHaveLength(0);
        continue;
      }
      const table=doc.querySelector('[data-member-quota]')!;
      // Only a limited allowance with a positive cap has a meter.
      expect(table.querySelectorAll('[role="progressbar"]')).toHaveLength(0);
      const row=(surface:string)=>[...table.querySelectorAll(`tr[data-surface="${surface}"]>:is(th,td)`)].map(cell=>cell.textContent);
      expect(row('codex')).toEqual(['Codex','额度为 0','7 / 0']);
      expect(row('grok')).toEqual(['Grok','不限','0']);
      expect(row('xai')).toEqual(['xAI API','已停用','']);
      expect([...table.querySelectorAll('tr[data-surface]')].map(node=>node.getAttribute('data-credit-source'))).toEqual(['personal','personal','personal']);
      expect(table.querySelector('.sheet-head')?.textContent).toContain('2026-07-01');
      expect(table.querySelector('[data-surface="codex"] [data-credit-detail]')?.getAttribute('data-credit-detail')).toBe('zero-allowance');
    }
  });
  it('finds an account key by its current name through the real SQL inventory',async()=>{
    const f=fixture();
    f.db.sqlite.exec("UPDATE api_keys SET name='Renamed second' WHERE id='second'");
    const found=async(q:string)=>[...(await f.open('/admin?view=people&person=member&section=keys&key_q='+q)).querySelectorAll('[data-advanced-keys] [data-key-id]')];
    // The former name no longer matches; the current one finds exactly that key.
    expect(await found('Workstation%20second')).toHaveLength(0);
    const choices=await found('Renamed%20second');
    expect(choices.map(node=>node.getAttribute('data-key-id'))).toEqual(['second']);
    const target=new URL(choices[0]!.querySelector('a')!.getAttribute('href')!,'https://console.invalid');
    expect(Object.fromEntries(target.searchParams)).toEqual({view:'people',person:'member',key:'second'});
  });
  it('visibly distinguishes same-name old and replacement keys by their safe prefixes',async()=>{
    const f=fixture();
    f.db.sqlite.exec("UPDATE api_keys SET name='Workstation', family_id='family:first' WHERE id IN ('first','second')");
    const list=await f.open('/admin?area=me&view=keys','member');
    for(const id of ['first','second']) expect(list.querySelector(`[data-key-id="${id}"]`)?.textContent).toContain(`display_${id}`);
    for(const [id,other] of [['first','second'],['second','first']]) {
      const doc=await f.open(`/admin?area=me&view=keys&key=${id}`,'member');
      expect(doc.querySelector('h1')?.textContent).toBe('Workstation');
      expect(doc.querySelector('.page-head .mono')?.textContent).toBe(`display_${id}`);
      const selected=doc.querySelector(`[data-key-detail="${id}"]`)!;
      const related=selected.querySelector('[data-key-versions] a');
      expect(related?.textContent).toBe(`display_${other}`);
      expect(related?.getAttribute('href')).toBe(`/admin?area=me&view=keys&key=${other}`);
      expect(selected.querySelector('[data-key-task=codex]')).not.toBeNull();
      expect(doc.querySelector('form[action$="/revoke"]')?.getAttribute('action')).toBe(`/me/keys/${id}/revoke`);
      expect(doc.documentElement.outerHTML).not.toContain('invalid-display-only-hash');
    }
  });
  it('distinguishes the assigned owner, a disabled owner and an unassigned service on the correct page',async()=>{
    const f=fixture();
    for(let i=0;i<12;i++) seedUser(f.db,{id:'service-'+String(i).padStart(2,'0'),account_kind:'service',display_name:'Build '+String(i).padStart(2,'0'),at});
    f.db.sqlite.prepare("INSERT INTO service_account_owners VALUES ('service-10','member',1,?)").run(at);
    const page=()=>f.open('/admin?view=people&kind=service&q=Build');
    const owner=(doc:Document,id:string)=>doc.querySelector<HTMLElement>(`[data-user-id=${id}] [data-owner-state]`);
    expect(owner(await page(),'service-10')?.textContent).toContain('member@example.com');
    expect(owner(await page(),'service-10')?.dataset.ownerState).toBe('assigned');
    f.db.sqlite.prepare("UPDATE users SET status='disabled' WHERE id='member'").run();
    const doc=await page();
    expect(owner(doc,'service-10')?.querySelector('[data-tone=warn]')?.textContent).toContain('member@example.com');
    expect(owner(doc,'service-10')?.dataset.ownerState).toBe('missing');
    expect(owner(doc,'service-11')?.dataset.ownerState).toBe('missing');
    expect(owner(doc,'service-11')?.textContent).not.toContain('@');
    expect((await f.open('/admin?view=people&kind=human')).querySelector('[data-user-id=service-10]')).toBeNull();
  });
  it('anchors a renamed member and maps defaults by both provider and stable connection',async()=>{
    const f=fixture();
    for(const email of ['member@example.com','renamed@example.com']){
      f.db.sqlite.prepare("UPDATE users SET email=? WHERE id='member'").run(email);
      const doc=await f.open('/admin?view=people&person=member');
      expect(doc.querySelector('[data-person-detail="member"] .page-head h1')?.textContent).toBe(email);
    }
    seedCredential(f.db,{id:'layout-grok',capability_source:'grok',label:'Display only',at});
    setDefaultCredential(f.db,'surface:xai','layout-grok',at);
    const doc=await f.open('/admin?view=credentials');
    const defaultHref=(surface:string)=>doc.querySelector(`[data-default-surface="${surface}"] a[href*="credential="]`)?.getAttribute('href')??null;
    expect(defaultHref('chatgpt')).toContain('credential=chatgpt%3Alayout-account');
    expect(defaultHref('xai')).toContain('credential=grok%3Alayout-grok');
    expect(defaultHref('grok')).toBeNull();
  });
  it('separates a key’s original binding from account, quota and explicit xAI permission when replacing',async()=>{
    const f=fixture();
    seedCredential(f.db,{id:'team',capability_source:'grok',label:'Team',at});
    f.db.sqlite.prepare("INSERT INTO xai_connection_access (user_id,credential_id,granted,revision,updated_at) VALUES ('member','team',1,1,?)").run(at);
    f.db.sqlite.prepare("INSERT INTO api_key_surface_credentials (api_key_id,surface_grant,credential_id,created_at,updated_at) VALUES ('first','surface:xai','team',?,?)").run(at,at);
    f.db.sqlite.prepare("UPDATE xai_connection_access SET granted=0,revision=2 WHERE user_id='member' AND credential_id='team'").run();
    const doc=await f.open('/admin?view=people&person=member&task=configure-client&key=first');
    const checks=doc.querySelector('[data-configuration-mode="replace"]')!;
    const fact=(name:string)=>checks.querySelector<HTMLElement>(`[data-preflight="${name}"]`)?.dataset.preflightState?.split(' ');
    expect(fact('xai-access')).toEqual(['denied']);
    expect(fact('binding')).toContain('xai:replaceable');
    expect(fact('quota')).toContain('xai:eligible');
    expect(doc.querySelector('[data-issuance-blocker]')?.getAttribute('data-issuance-blocker')).toBe('permission');
    expect(doc.querySelector('[data-action=create-setup-package]')).toBeNull();
    f.db.sqlite.exec("ALTER TABLE xai_connection_access RENAME TO unavailable_connection_access");
    const unknown=await f.open('/admin?view=people&person=member&task=configure-client&key=first');
    expect(unknown.querySelector<HTMLElement>('[data-preflight="xai-access"]')?.dataset.preflightState).toBe('unknown');
  });
  it('counts active inheritors independently for each service and preserves unknown impact',async()=>{
    const f=fixture();
    setAllowance(f.db,0,{user_id:'member',surface_grant:'surface:codex',at});
    setAllowance(f.db,'disabled',{user_id:'admin',surface_grant:'surface:codex',at});
    setAllowance(f.db,'unlimited',{user_id:'member',surface_grant:'surface:grok',at});
    f.db.sqlite.prepare("UPDATE users SET status='disabled' WHERE id='other'").run();
    const doc=await f.open('/admin?view=people&tab=defaults');
    const fact=(service:string)=>{const strong=doc.querySelector<HTMLElement>(`form[action="/admin/ui/credit-defaults"] [data-quota-default="${service}"] [data-inherited]`);return [strong?.dataset.inherited,strong?.dataset.overridden];};
    expect(fact('codex')).toEqual(['0','2']);expect(fact('grok')).toEqual(['1','1']);expect(fact('xai')).toEqual(['2','0']);
    f.db.sqlite.exec("ALTER TABLE user_surface_credit_policies RENAME TO unavailable_policies");
    const partial=await f.open('/admin?view=people&tab=defaults');
    const form=partial.querySelector('form[action="/admin/ui/credit-defaults"]')!;
    expect(form.querySelector('[role=alert][data-read-state=unknown]')).not.toBeNull();
    // Unknown reach is not zero reach, and the defaults themselves stay editable.
    expect(form.querySelector('[data-inherited]')).toBeNull();
    expect(form.querySelector('input[name=codex]')).not.toBeNull();
  });
  it('uses one server request filter and retains exact record details without independent summaries',async()=>{
    const f=fixture(); f.db.sqlite.prepare(`INSERT INTO request_audit (id,request_id,plan_id,user_id,key_id,status,upstream_status,created_at) VALUES ('request-one','correlation','codex.responses','member','first','error',NULL,?)`).run(at);
    const doc=await f.open('/admin?view=requests');
    expect(doc.querySelector('[data-request-record="request-one"] time[datetime]')?.getAttribute('title')).toBe(at);
    expect(doc.querySelectorAll('form[aria-label="筛选请求记录"]')).toHaveLength(1);
    expect(doc.querySelector('input[name="audit_user"]')).not.toBeNull();
    expect(doc.querySelector('select[name="audit_plan"]')).not.toBeNull();
    const record=doc.querySelector('[data-request-record="request-one"]')!;
    const opened=await f.open(record.querySelector('a')!.getAttribute('href')!);
    expect(opened.querySelector('[data-request-detail="request-one"]')).not.toBeNull();
    const personPath=opened.querySelector('[data-request-detail] a[href*="view=people"]')!.getAttribute('href')!;
    // The account's own page links its request records.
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
    seedCredential(db,{id,kind:'personal',label:'Work',at:'t'});
    seedPersonalConnection(db,{credential_id:id,owner_user_id:'member',subject:id,upstream_account_id:id,vault_id:id});
  }
  const form='/admin?area=me&view=keys&client=codex';
  const page=(suffix='')=>open(form+suffix,'member');
  const choice=(doc:Document)=>doc.querySelector('select[name=personal_codex_id] option[selected]')?.getAttribute('value');
  add(first);
  const link=(await open('/admin?area=me&view=credentials','member')).querySelector('a[href*="connection="]')!.getAttribute('href')!;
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
  expect(stale.querySelector('[role=alert] a')?.getAttribute('href')).toBe('/admin?area=me&view=credentials');
  expect(stale.querySelector('[role=alert] a')?.textContent).toBe('重新选择个人订阅');
  expect(stale.querySelector('#member-key-form')?.getAttribute('data-key-creation')).toBe('stale-connection');
  expect(stale.querySelector('[data-member-key-create]')).toBeNull();
  expect(consoleReturnTarget('/me/service-accounts/build?view=keys&client=codex&connection='+first)).toBeNull();
  expect(consoleReturnTarget(form+'&connection='+first+'&connection='+second)).toBeNull();
  const selected=await open('/admin?area=me&view=keys&key=second','member');
  expect(selected.querySelector('[data-key-detail="second"] [data-binding-surface="codex"]')?.getAttribute('data-binding-state')).toBe('paused');
});

it('shows connection ids on demand and separates identical labels',async()=>{
  const {open,db}=fixture();
  const path='/admin?view=credentials&credential=chatgpt%3Alayout-account';
  const single=await open(path);
  expect(single.querySelector('#connection-title')?.textContent).not.toContain('layout-account');
  expect(single.querySelector('#connection-actions [data-runtime-snippet] code')?.textContent).toBe('layout-account');
  seedCredential(db,{id:'another-sample',label:'Display only',at:'t'});
  const rows=[...(await open('/admin?view=credentials')).querySelectorAll('tr[data-credential-key] th[scope=row]')].map(row=>row.textContent);
  expect(rows).toHaveLength(2);
  expect(new Set(rows).size).toBe(2);
});

it('recovers a failed document read without including identity or changing the JSON response',async()=>{
  const f=makeFixture();
  seedUser(f.db, {id:'admin',email:'admin@example.com',role:'admin'});
  const cookie=await createConsoleSession(f.env,{id:'admin',email:'admin@example.com',sessionEpoch:0},new Date(at));
  // The first read of the document is its session.
  const failure=f.db.failReads('console_sessions');
  const read=(accept:string)=>handleRequest(new Request('https://admin.example.test/admin?view=catalog',{headers:{Cookie:'__Host-agency-console='+cookie,Accept:accept}}),f.env,f.ctx,{...f.deps,now:()=>new Date(at)});
  const document=await read('text/html');
  expect(failure.fired).toBeGreaterThan(0);
  expect(document.status).toBe(503);
  const html=await document.text();
  expect(html).not.toContain(failure.message);
  expect(html).not.toContain('admin@example.com');
  expect(html).toContain(document.headers.get('x-request-id'));
  expect(new JSDOM(html).window.document.querySelector('[data-read-state=unavailable] a')?.getAttribute('href')).toBe('/admin?view=catalog');
  const api=await read('application/json');
  expect(api.status).toBe(500);
  expect(api.headers.get('content-type')).toContain('application/json');
});
