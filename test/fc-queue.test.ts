/**
 * Field Companion's dispatch board on Realytica (suite contract §10 R1, R2):
 * the open findings, actions, risks and papers owed it lists, and a row given
 * to a person from it. Giving a row writes no owner: it waits as a change on
 * the row's register until a lead or signer of Construction accepts it.
 *
 * Every project, row, person and phone is invented.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { addAction, addChecklistItems, addFinding, addRisk, createProject, patchRecordStatus, type DdProject } from '@realytica/shared';
import { as, fc, project, refs, sent, settle, start, stop, tenantId } from './fc-batch2-harness';

let tower: DdProject;
let busy: DdProject;
const ids = { action: '', finding: '', risk: '', closed: '', sams: '' };

before(async () => {
  tower = await start((lead) => {
    const p = createProject({ name: 'Tower C', type: 'residential', location: 'Ring Road', city: 'Kadamba', currentStage: 'construction' }, 'RYT-B2Q', lead);
    ids.action = addAction(p, { title: 'Fix the crack in grid C4', kind: 'clarification', owner: 'Ravi Kumar', priority: 'high', dueDate: '2026-12-20' }, lead).id;
    ids.finding = addFinding(p, { title: 'Honeycombing on the raft edge', description: 'Seen on the east edge.', severity: 'medium', discipline: 'technical' }, lead).id;
    ids.risk = addRisk(p, { title: 'Monsoon delay to the podium', category: 'operational', cause: 'Rain', impactType: 'operational', probability: 'possible', impactScore: 3, materiality: 'medium', owner: 'site contractor' }, lead).id;
    ids.closed = addAction(p, { title: 'Old snag', kind: 'clarification', owner: 'Ravi Kumar', priority: 'low' }, lead).id;
    patchRecordStatus(p, p.actions, ids.closed, 'closed', 'action', lead);
    ids.sams = addAction(p, { title: 'Clear the scaffold on level 3', kind: 'clarification', owner: 'sam@site.example', priority: 'medium' }, lead).id;
    addChecklistItems(p, 'construction', [{ title: 'Cube test results', owedBy: 'Hill Builders', targetDate: '2026-12-18' }], lead);
    return p;
  });
  const { store } = await import('../apps/api/src/store');
  busy = createProject({ name: 'Lake Road', type: 'commercial', location: 'Lake Road', city: 'Kadamba', currentStage: 'construction' }, 'RYT-B2R', 'asha@firm.example');
  busy.tenantId = tenantId;
  for (let n = 0; n < 120; n += 1) addAction(busy, { title: `Snag ${String(n).padStart(3, '0')}`, kind: 'clarification', owner: 'Site team', priority: 'low' }, 'asha@firm.example');
  store.data.projects!.push(busy);
  await store.save();
});

after(stop);

const queue = (who: Parameters<typeof as>[0], body: Record<string, unknown> = {}) => fc('queue', { ...as(who), ...body });
const assign = (who: Parameters<typeof as>[0], requestId: string, body: Record<string, unknown>) => fc('act', { ...as(who), requestId, op: 'assign', projectId: tower.id, ...body });

describe('queue', () => {
  it('lists the open rows with who holds each, and the papers a party owes, in the shape §10 R1 fixes', async () => {
    const listed = await queue('asha', { projectId: tower.id });
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.deepEqual(Object.keys(listed.body).sort(), ['items', 'more']);
    const items = listed.body.items as Array<Record<string, any>>;
    const action = items.find((item) => item.id === ids.action)!;
    assert.deepEqual(Object.keys(action).sort(), ['department', 'due', 'id', 'kind', 'mayDecide', 'ownerName', 'ownerRef', 'place', 'projectId', 'severity', 'status', 'title', 'url', 'version']);
    assert.deepEqual([action.kind, action.ownerRef, action.ownerName, action.due, action.department, action.mayDecide], ['action', refs.ravi, 'Ravi Kumar', '2026-12-20', 'construction', true]);
    const risk = items.find((item) => item.id === ids.risk)!;
    assert.deepEqual([risk.ownerRef, risk.ownerName, risk.ownerOutside], [null, 'site contractor', true], 'a name that is nobody of the firm’s: held, not free');
    const finding = items.find((item) => item.id === ids.finding)!;
    assert.deepEqual([finding.ownerRef, finding.ownerName, finding.ownerOutside], [null, null, undefined], 'held by nobody');
    assert.equal(action.ownerOutside, undefined);
    assert.ok(!items.some((item) => item.id === ids.closed), 'a closed row is not listed');
    const paper = items.find((item) => item.kind === 'paper_owed')!;
    assert.match(paper.id, /^l:/);
    assert.deepEqual([paper.title, paper.place, paper.ownerRef, paper.due, paper.status], ['Cube test results', 'Hill Builders', null, '2026-12-18', 'not_asked']);
    assert.ok(items.every((item) => !String(item.id).startsWith('f:')));
    assert.equal(listed.body.more, 0);
  });

  it('says where a person may not decide, and refuses a key it does not have', async () => {
    const cora = await queue('cora', { projectId: tower.id });
    assert.ok(cora.body.items.every((item: { mayDecide: boolean }) => !item.mayDecide));
    assert.equal((await queue('asha', { projectId: tower.id, buyer: 'x' })).status, 400);
    assert.equal((await queue('asha', { projectId: 'prj_nothing' })).status, 404);
  });

  it('lists every project the person may open, at most a hundred, and counts the rest', async () => {
    const all = await queue('asha');
    assert.equal(all.status, 200);
    assert.equal(all.body.items.length, 100);
    assert.equal(all.body.more, 120 + 5 - 100);
    // A grant holder is shown what their own copy holds: the action given to them, and none of the firm's other rows or its list of papers.
    const sam = await queue('sam', { after: 'ignored' });
    assert.deepEqual(
      sam.body.items.map((item: { id: string; ownerRef: string | null }) => [item.id, item.ownerRef]),
      [[ids.sams, refs.sam]],
    );
  });
});

describe('a line the board cannot keep', () => {
  it('is left off the list and counted in more, so the answer stays one the board reads', async () => {
    const { queueAnswer, FC_QUEUE_ID_MOST } = await import('../apps/api/src/fc/queue');
    const p = createProject({ name: 'Long keys', type: 'residential', location: 'Ring Road', city: 'Kadamba', currentStage: 'construction' }, 'RYT-B2L', 'asha@firm.example');
    addChecklistItems(p, 'construction', [{ title: 'Short key', owedBy: 'Hill Builders' }, { title: 'Long key', owedBy: 'Hill Builders' }], 'asha@firm.example');
    p.checklist!.find((item) => item.title === 'Long key')!.id = `chk_${'x'.repeat(FC_QUEUE_ID_MOST)}`;
    const mayDecide = Object.assign(() => true, {});
    const answer = queueAnswer([{ person: undefined as never, project: p, view: p, complete: true, mayDecide }], [], new Date('2026-12-14T06:00:00Z'));
    assert.deepEqual(answer.items.map((item) => item.title), ['Short key']);
    assert.equal(answer.more, 1);
  });
});

describe('act op assign', () => {
  it('suggests the owner, from the exact example body, and gives the row to them only when a lead accepts it', async () => {
    const body = { ...as('asha'), requestId: '5d1c2b3a-0f9e-4e2d-8c1b-0a9f8e7d6c5b', op: 'assign', projectId: tower.id, kind: 'finding', rowId: ids.finding, ownerRef: refs.ravi, expectOwnerRef: null };
    const made = await fc('act', body);
    assert.equal(made.status, 200, JSON.stringify(made.body));
    assert.deepEqual(Object.keys(made.body).sort(), ['suggestionId', 'url']);
    assert.match(made.body.suggestionId, /^prp_fc_[0-9a-f]{24}$/);
    let p = await project(tower.id);
    const card = p.chatProposals.find((held) => held.id === made.body.suggestionId)!;
    assert.deepEqual([card.kind, card.status, card.payload.owner, card.payload.ownerRef, card.rationale], ['patch_record', 'proposed', 'Ravi Kumar', refs.ravi, 'Assigned from Field Companion by Asha Rao.']);
    assert.equal(p.findings.find((row) => row.id === ids.finding)!.owner, undefined, 'nobody holds it yet');

    assert.deepEqual(await fc('act', body), made, 'the same request is the same answer');
    const listed = await fc('suggestions', { ...as('asha'), projectId: tower.id });
    const item = listed.body.items.find((held: { id: string }) => held.id === made.body.suggestionId);
    assert.deepEqual([item.place, item.value], ['Findings', 'Give to Ravi Kumar']);

    const decided = await fc('act', { ...as('asha'), requestId: 'accept-finding', op: 'decide', projectId: tower.id, decisions: [{ suggestionId: made.body.suggestionId, accept: true }] });
    assert.deepEqual(decided.body, { done: [made.body.suggestionId], refused: [] });
    p = await project(tower.id);
    assert.equal(p.findings.find((row) => row.id === ids.finding)!.owner, 'Ravi Kumar');
    const after = (await queue('asha', { projectId: tower.id })).body.items.find((held: { id: string }) => held.id === ids.finding);
    assert.equal(after.ownerRef, refs.ravi);
    assert.deepEqual(await fc('act', body), made, 'asked again once accepted, it is still its own answer, not a conflict');
    assert.equal(p.chatProposals.filter((held) => held.id === made.body.suggestionId).length, 1);
  });

  it('refuses a row somebody else holds now, and nothing waits', async () => {
    const cards = (await project(tower.id)).chatProposals.length;
    const refused = await assign('asha', 'assign-stale', { kind: 'action', rowId: ids.action, ownerRef: refs.cora, expectOwnerRef: null });
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, 'conflict');
    assert.equal((await project(tower.id)).chatProposals.length, cards);
    assert.deepEqual(await assign('asha', 'assign-stale', { kind: 'action', rowId: ids.action, ownerRef: refs.cora, expectOwnerRef: null }), refused, 'kept as the request’s answer');
  });

  it('met by somebody else’s change at the same moment is 503, keeps nothing, and the same request is done when sent again', async () => {
    const { store, StoreConflict } = await import('../apps/api/src/store');
    const { readFc } = await import('../apps/api/src/fc/documents');
    const real = store.save;
    store.save = async () => {
      store.save = real;
      throw new StoreConflict();
    };
    const body = { kind: 'action', rowId: ids.sams, ownerRef: refs.ravi, expectOwnerRef: refs.sam };
    try {
      const busy = await assign('asha', 'assign-store-conflict', body);
      assert.deepEqual([busy.status, busy.body.error], [503, 'unavailable'], 'not a 409, which says somebody else holds the row');
    } finally {
      store.save = real;
    }
    assert.equal((await readFc('fc-acts')).acts.some((act) => act.key.endsWith('/assign-store-conflict')), false, 'no answer and no claim kept');
    const done = await assign('asha', 'assign-store-conflict', body);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.match(done.body.suggestionId, /^prp_fc_/);
  });

  it('refuses a request id that named a card of another op, and keeps the refusal', async () => {
    const paper = await fc('act', { ...as('asha'), requestId: 'reg-then-assign', op: 'register', projectId: tower.id, kind: 'action', title: 'Call the crane supplier' });
    assert.equal(paper.status, 200, JSON.stringify(paper.body));
    const { changeFc } = await import('../apps/api/src/fc/documents');
    await changeFc('fc-acts', (doc) => {
      doc.acts = doc.acts.filter((act) => !act.key.endsWith('/reg-then-assign'));
    });
    const reused = await assign('asha', 'reg-then-assign', { kind: 'risk', rowId: ids.risk, ownerRef: refs.ravi, expectOwnerRef: null });
    assert.deepEqual([reused.status, reused.body.error], [422, 'request_reused']);
    assert.equal((await project(tower.id)).chatProposals.filter((card) => card.id === paper.body.suggestionId).length, 1);
  });

  it('says so where the person holds the row already', async () => {
    const same = await assign('asha', 'assign-same', { kind: 'action', rowId: ids.action, ownerRef: refs.ravi, expectOwnerRef: refs.ravi });
    assert.equal(same.status, 200);
    assert.equal(same.body.suggestionId, null);
    assert.equal(same.body.unchanged, true);
  });

  it('refuses a viewer, a row not there, a person not of the firm, and a key it does not have', async () => {
    assert.equal((await assign('vera', 'assign-vera', { kind: 'risk', rowId: ids.risk, ownerRef: refs.ravi, expectOwnerRef: null })).status, 403);
    assert.equal((await assign('lena', 'assign-lena', { kind: 'risk', rowId: ids.risk, ownerRef: refs.ravi, expectOwnerRef: null })).status, 403, 'Lena only views construction');
    assert.equal((await assign('asha', 'assign-none', { kind: 'risk', rowId: 'risk_nothing', ownerRef: refs.ravi, expectOwnerRef: null })).status, 404);
    const nobody = await assign('asha', 'assign-nobody', { kind: 'risk', rowId: ids.risk, ownerRef: 'm:nobody', expectOwnerRef: null });
    assert.deepEqual([nobody.status, nobody.body.error], [422, 'unknown_person']);
    assert.equal((await assign('asha', 'assign-extra', { kind: 'risk', rowId: ids.risk, ownerRef: refs.ravi, expectOwnerRef: null, owner: 'Ravi' })).status, 400);
  });

  it('tells the leads it waits for when a contributor gives a row', async () => {
    await settle();
    const before = sent.length;
    const made = await assign('cora', 'assign-cora', { kind: 'risk', rowId: ids.risk, ownerRef: refs.ravi, expectOwnerRef: null });
    assert.equal(made.status, 200, JSON.stringify(made.body));
    await settle();
    const told = sent.slice(before).filter((held) => held.path === 'event').map((held) => JSON.parse(held.raw) as { recipients: string[]; notice: { kind: string } });
    const recipients = told.filter((event) => event.notice.kind === 'suggestions_waiting').flatMap((event) => event.recipients);
    assert.ok(recipients.includes(refs.asha), JSON.stringify(told));
    assert.ok(!recipients.includes(refs.cora));
  });
});
