import { JSDOM } from "jsdom";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { setXaiAccess, hasXaiAccess } from "../../src/auth/xai-access";
import { readControlAudit } from "../../src/console/control-audit";
import { ControlAuditPage } from "../../src/console/ui/pages/organization";
import { seedCredential, seedUser } from "../support/rows";
import { createTestD1 } from "../support/sqlite-d1";
import { commitServiceAccount, commitServiceName } from "../../src/auth/service-accounts";
import { commitServiceOwner } from "../../src/auth/service-delegation";

const fixtures: ReturnType<typeof createTestD1>[] = [];
afterEach(() => { for (const db of fixtures.splice(0)) db.close(); });
function fixture() {
  const db = createTestD1(); fixtures.push(db);
  const at = '2026-06-24T12:00:00.000Z';
  seedUser(db, {id: 'person', email: 'current@example.test', role: 'user', at});
  seedCredential(db, {id: 'shared-id', label: 'ChatGPT same label', at});
  seedCredential(db, {id: 'grok-id', capability_source: 'grok', label: 'Grok same label', at});
  const insert = db.sqlite.prepare(`INSERT INTO operator_mutation_audit (id,at,actor_kind,actor_email,actor_role,action,target_type,target_id,result,request_id,meta) VALUES (?,?,'console','historical@example.test','admin',?,?,?,?,'safe-test','{}')`);
  return { db, add(id: string, targetType: string, targetId: string, action = 'user.email', result = 'ok') { insert.run(id,at,action,targetType,targetId,result); }, env: { DB: db.binding } as Env };
}

describe('bounded human control audit', () => {
  it('names committed service lifecycle and owner changes while retaining the exact target', async () => {
    const f = fixture();
    const actor = {actorKind: 'admin_secret' as const, userId: null, email: null, role: null, requestId: 'safe-service-audit'};
    const now = new Date('2026-06-24T12:01:00.000Z');
    const service = await commitServiceAccount(f.env, actor, 'Nightly service', now);
    await commitServiceName(f.env, actor, service.id, 'Renamed service', now);
    await commitServiceOwner(f.env, actor, service.id, {owner_user_id: null, expected_revision: 0}, now);
    const model = await readControlAudit(f.env, '/admin?view=control-audit');
    const doc = new JSDOM(renderToStaticMarkup(createElement(ControlAuditPage, model))).window.document;
    const expected = new Map([
      ['service.create', '创建服务账号'], ['service.rename', '更改服务账号名称'],
      ['service.owner.change', '更改服务管理人']
    ]);
    expect(model.rows).toHaveLength(3);
    expect(new Set(model.rows.map(row => row.action))).toEqual(new Set(expected.keys()));
    for (const [index, row] of model.rows.entries()) {
      expect(row.result).toBe('ok');
      expect(row.target_id).toBe(service.id);
      expect(row.target_href).toBe(`/admin?view=people&person=${encodeURIComponent(row.target_id)}`);
      expect(row.target_label).toBe('Renamed service');
      expect(doc.querySelectorAll('.control-record-object>strong')[index]?.textContent).toBe(expected.get(row.action));
    }
  });
  it('resolves current objects without rewriting actor history or confusing provider IDs', async () => {
    const f = fixture();
    f.add('1','user','person'); f.add('2','credential','shared-id'); f.add('3','credential','grok-id'); f.add('4','user','missing','future.unknown','unconfirmed');
    const model = await readControlAudit(f.env,'/admin?view=control-audit&range=7d');
    expect(model.truncated).toBe(false);
    const person = model.rows.find(row => row.target_type === 'user' && row.target_id === 'person')!;
    expect(person.target_label).toBe('current@example.test');
    expect(person.actor_email).toBe('historical@example.test');
    expect(person.target_href).toBe('/admin?view=people&person=person');
    expect(model.rows.find(row => row.target_id === 'shared-id')?.target_href).toContain('credential=chatgpt%3Ashared-id');
    expect(model.rows.find(row => row.target_id === 'grok-id')?.target_href).toContain('credential=grok%3Agrok-id');
    expect(model.rows.map(row => [row.target_id, row.capability_source])).toEqual(expect.arrayContaining([['shared-id','chatgpt'],['grok-id','grok'],['person',undefined]]));
    expect(model.rows.find(row => row.target_id === 'missing')?.target_href).toBeNull();
    const doc = new JSDOM(renderToStaticMarkup(createElement(ControlAuditPage, model))).window.document;
    expect(doc.querySelectorAll('.control-record')).toHaveLength(4);
    expect(doc.querySelector('[data-audit-action="future.unknown"] [data-audit-result="unconfirmed"]')).not.toBeNull();
    // Current-name labelling is proven on the model above; the page offers the scope help beside the table.
    expect(doc.querySelector('button[popovertarget="management-history-scope"]')?.getAttribute('aria-label')).toBe('记录范围');
    expect(doc.querySelector('.control-record [popover]')?.textContent).toContain('future.unknown');
    expect(doc.querySelectorAll('.control-record [popover]')).toHaveLength(4);
    for (const popup of doc.querySelectorAll('[popover]')) expect(doc.querySelector(`button[popovertarget="${popup.id}"]`)).not.toBeNull();
  });
  it('distinguishes same-name xAI connections and preserves immutable grant decisions after a rename', async () => {
    const f = fixture();
    const actor = {actorKind: 'admin_secret' as const, userId: null, email: null, role: null, requestId: 'test'};
    const at = new Date('2026-06-25T12:00:00.000Z');
    for (const id of ['conn-A','conn-B']) {
      seedCredential(f.db, {id, capability_source: 'grok', label: '同名连接', at: at.toISOString()});
      await setXaiAccess(f.env, actor, {user_id:'person',credential_id:id,granted:true,expected_granted:false,expected_revision:0}, at);
    }
    await setXaiAccess(f.env, actor, {user_id:'person',credential_id:'conn-A',granted:false,expected_granted:true,expected_revision:1}, at);
    f.db.sqlite.exec("UPDATE credentials SET label='已更名' WHERE id='conn-B'");
    f.add('legacy','user','person','xai_access.grant');
    f.add('missing','user','deleted-person','xai_access.grant');
    f.db.sqlite.prepare("UPDATE operator_mutation_audit SET meta=? WHERE id='legacy'").run(JSON.stringify({never_render:"private-canary"}));
    for (let i = 0; i < 105; i++) f.add("unrelated-" + i,"user","other","user.email");
    f.db.sqlite.exec("UPDATE operator_mutation_audit SET at='2026-07-01T00:00:00.000Z' WHERE target_id='other'");
    const organization = await readControlAudit(f.env,'/admin?view=control-audit');
    expect(organization.truncated).toBe(true);
    expect(organization.rows.every(row=>row.target_id === "other")).toBe(true);
    const {rows,truncated} = await readControlAudit(f.env,'/admin?view=control-audit','person');
    expect(truncated).toBe(false);
    expect(rows).toHaveLength(4);
    const changes = rows.map(row => row.xai);
    expect(changes).toEqual([
      {credentialId:'conn-A',currentLabel:'同名连接',before:true,after:false,revision:2},
      {credentialId:'conn-B',currentLabel:'已更名',before:false,after:true,revision:1},
      {credentialId:'conn-A',currentLabel:'同名连接',before:false,after:true,revision:1},
      {credentialId:null,currentLabel:null,before:null,after:null,revision:null}
    ]);
    const doc = new JSDOM(renderToStaticMarkup(createElement(ControlAuditPage, {rows,truncated,person:"person"}))).window.document;
    expect(doc.querySelector('a[href="/admin?view=people&person=person"]')?.textContent).toBe('返回账号');
    expect(doc.querySelector('a[href="/admin?view=control-audit"]')?.textContent).toBe('查看组织记录');
    const records = [...doc.querySelectorAll('.control-record')];
    expect(records[0]?.textContent).toContain('conn-A');
    const grant = (index: number) => { const span = records[index]?.querySelector<HTMLElement>('.control-record-object [data-audit-revision]'); return [span?.dataset.auditGrantBefore, span?.dataset.auditGrantAfter, span?.dataset.auditRevision]; };
    expect(grant(0)).toEqual(['true', 'false', '2']);
    expect(records[0]?.textContent).toContain('2');
    expect(records[1]?.textContent).toContain('conn-B');
    expect(records[1]?.textContent).toContain('已更名');
    expect(grant(3)).toEqual(['null', 'null', 'unrecorded']);
    expect(doc.body.textContent).not.toContain('private-canary');
    expect(JSON.stringify(rows)).not.toContain('private-canary');
    expect(await hasXaiAccess(f.env,'person','conn-A')).toBe(false);
    expect(await hasXaiAccess(f.env,'person','conn-B')).toBe(true);
  });
  it('caps rendering at 100 with explicit truncation and renders an honest empty state', async () => {
    const f = fixture();
    const empty = await readControlAudit(f.env,'/admin?view=control-audit');
    expect(empty).toEqual({ rows: [], truncated: false });
    for (let i=0;i<105;i++) f.add(String(i).padStart(3,'0'),'user','person');
    const model = await readControlAudit(f.env,'/admin?view=control-audit');
    expect(model.rows).toHaveLength(100); expect(model.truncated).toBe(true);
    const doc = new JSDOM(renderToStaticMarkup(createElement(ControlAuditPage, model))).window.document;
    expect(doc.querySelector('[data-truncated]')).not.toBeNull();
    expect(doc.querySelectorAll('.control-record')).toHaveLength(100);
    expect(doc.querySelector('[data-visible-row-filter-scope="page"]')).not.toBeNull();
  });
});
