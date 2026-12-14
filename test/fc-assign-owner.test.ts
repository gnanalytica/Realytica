/**
 * Giving a finding, an action or a risk to a person from Field Companion's
 * dispatch board.
 *
 * The board never writes an owner: it suggests one, as a change waiting on
 * the row's register, and a person accepts it there. Who holds a row is read
 * by one rule for the board's list and for the check that nobody else was
 * given it meanwhile. Every person, phone-free, and every row is invented.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  FC_ASSIGN_DEPARTMENT,
  addAction,
  addFinding,
  addRisk,
  assignOwner,
  commitChatProposal,
  createProject,
  openAssignRows,
  ownerRefOf,
  ownerSuggestion,
  ownerTextOf,
  patchRecordStatus,
  suggestedRowOf,
  waitsWhereItLands,
  type DdProject,
  type OwnerPerson,
} from '@realytica/shared';

const LEAD = 'lead@example.com';
const PEOPLE: OwnerPerson[] = [
  { ref: 'm:mem_ravi', email: 'ravi@example.com', name: 'Ravi Kumar' },
  { ref: 'm:mem_asha', email: 'asha@example.com', name: 'Asha Rao' },
  { ref: 'g:grt_vendor', email: 'site@vendor.example' },
];

function project(): { p: DdProject; action: string; finding: string; risk: string } {
  const p = createProject({ name: 'Tower B', type: 'residential', location: 'Ring Road', city: 'Kadamba', currentStage: 'construction' }, 'RYT-FC2', LEAD);
  const action = addAction(p, { title: 'Fix the crack in grid C4', kind: 'clarification', owner: 'Asha Rao', priority: 'high', dueDate: '2026-12-20' }, LEAD).id;
  const finding = addFinding(p, { title: 'Honeycombing on the raft edge', description: 'Seen on the east edge.', severity: 'medium', discipline: 'technical' }, LEAD).id;
  const risk = addRisk(p, { title: 'Monsoon delay to the podium', category: 'operational', cause: 'Rain', impactType: 'operational', probability: 'possible', impactScore: 3, materiality: 'medium', owner: 'site contractor' }, LEAD).id;
  return { p, action, finding, risk };
}

const base = { actor: 'priya@example.com', people: PEOPLE, by: 'Priya Shah' };

describe('who holds a row, as a reference', () => {
  it('reads a name or an email as the one person it names, else nobody', () => {
    assert.equal(ownerRefOf('Ravi Kumar', PEOPLE), 'm:mem_ravi');
    assert.equal(ownerRefOf(' ravi@example.com ', PEOPLE), 'm:mem_ravi');
    assert.equal(ownerRefOf('site', PEOPLE), 'g:grt_vendor', 'the part of an email before the @, as My work reads it');
    assert.equal(ownerRefOf('site contractor', PEOPLE), null, 'a name that is nobody on the list');
    assert.equal(ownerRefOf(undefined, PEOPLE), null);
    assert.equal(ownerRefOf('  ', PEOPLE), null);
    const twins = [...PEOPLE, { ref: 'm:mem_ravi2', email: 'ravi.k@example.com', name: 'Ravi Kumar' }];
    assert.equal(ownerRefOf('Ravi Kumar', twins), null, 'a name two people answer to names nobody');
    assert.equal(ownerTextOf(PEOPLE[0]!), 'Ravi Kumar');
    assert.equal(ownerTextOf(PEOPLE[2]!), 'site@vendor.example');
    assert.equal(ownerTextOf(twins[0]!, twins), 'ravi@example.com', 'a name two people share is written as the email, which reads back as them');
    assert.equal(ownerRefOf(ownerTextOf(twins[0]!, twins), twins), 'm:mem_ravi');
  });

  it('lists the open rows with who holds each, and leaves out what is closed', () => {
    const { p, action, finding, risk } = project();
    const closed = addAction(p, { title: 'Old snag', kind: 'clarification', owner: 'Ravi Kumar', priority: 'low' }, LEAD).id;
    patchRecordStatus(p, p.actions, closed, 'closed', 'action', LEAD);
    const rows = openAssignRows(p, PEOPLE);
    assert.deepEqual(
      rows.map((row) => [row.kind, row.id, row.ownerRef, row.ownerName]),
      [
        ['action', action, 'm:mem_asha', 'Asha Rao'],
        ['finding', finding, null, null],
        ['risk', risk, null, 'site contractor'],
      ],
    );
    const fix = rows.find((row) => row.id === action)!;
    assert.deepEqual([fix.due, fix.severity, fix.status, fix.version], ['2026-12-20', 'high', p.actions[0]!.status, p.actions[0]!.updatedAt]);
    assert.equal(FC_ASSIGN_DEPARTMENT, 'construction');
  });
});

describe('suggesting who holds a row', () => {
  it('waits as a change on the register, gives the row only when accepted, and the board then reads the new holder', () => {
    const { p, action } = project();
    const out = ownerSuggestion(p, { ...base, kind: 'action', rowId: action, ownerRef: 'm:mem_ravi', expectOwnerRef: 'm:mem_asha', id: 'prp_fc_000000000000000000000001' });
    assert.equal(out.outcome, 'suggested');
    if (out.outcome !== 'suggested') return;
    const { card } = out;
    assert.equal(card.id, 'prp_fc_000000000000000000000001');
    assert.deepEqual([card.kind, card.status, card.title, card.rationale], ['patch_record', 'proposed', 'Give action “Fix the crack in grid C4” to Ravi Kumar (was Asha Rao)', 'Assigned from Field Companion by Priya Shah.']);
    assert.deepEqual(card.payload, { register: 'action', recordId: action, owner: 'Ravi Kumar', ownerWas: 'Asha Rao', ownerRef: 'm:mem_ravi', origin: 'field_companion' });
    assert.equal(card.said, undefined, 'nobody said it on WhatsApp');
    assert.deepEqual(suggestedRowOf(card), { kind: 'change', pane: 'actions', id: 'actionId' });
    assert.equal(waitsWhereItLands(card), true);
    assert.equal(p.chatProposals.some((held) => held.id === card.id), false, 'handed back, not put on the project');
    assert.equal(p.actions[0]!.owner, 'Asha Rao');

    p.chatProposals.push(card);
    const { recordId } = commitChatProposal(p, card.id, LEAD);
    assert.equal(recordId, action);
    assert.equal(p.actions[0]!.owner, 'Ravi Kumar');
    assert.ok(p.audit.some((entry) => entry.action === 'assign' && entry.entityId === action && entry.newValue === 'Ravi Kumar'));
    assert.equal(openAssignRows(p, PEOPLE).find((row) => row.id === action)!.ownerRef, 'm:mem_ravi', 'what the board is shown next is who it gave it to');
  });

  it('gives a row nobody holds, and one held by a name that is nobody on the list', () => {
    const { p, finding, risk } = project();
    const unowned = ownerSuggestion(p, { ...base, kind: 'finding', rowId: finding, ownerRef: 'g:grt_vendor', expectOwnerRef: null });
    assert.ok(unowned.outcome === 'suggested');
    assert.equal(unowned.card.title, 'Give finding “Honeycombing on the raft edge” to site@vendor.example');
    assert.equal(unowned.card.payload.ownerWas, '');
    p.chatProposals.push(unowned.card);
    commitChatProposal(p, unowned.card.id, LEAD);
    assert.equal(p.findings[0]!.owner, 'site@vendor.example');

    const freeText = ownerSuggestion(p, { ...base, kind: 'risk', rowId: risk, ownerRef: 'm:mem_ravi', expectOwnerRef: null });
    assert.ok(freeText.outcome === 'suggested');
    assert.equal(freeText.card.title, 'Give risk “Monsoon delay to the podium” to Ravi Kumar (was site contractor)');
    p.chatProposals.push(freeText.card);
    commitChatProposal(p, freeText.card.id, LEAD);
    assert.equal(p.risks[0]!.owner, 'Ravi Kumar');
  });

  it('is a conflict where the row is held by somebody the board did not show', () => {
    const { p, action } = project();
    assert.deepEqual(ownerSuggestion(p, { ...base, kind: 'action', rowId: action, ownerRef: 'm:mem_ravi', expectOwnerRef: null }), { outcome: 'conflict', ownerRef: 'm:mem_asha' });
    assert.deepEqual(ownerSuggestion(p, { ...base, kind: 'action', rowId: action, ownerRef: 'm:mem_ravi', expectOwnerRef: 'm:mem_ravi' }), { outcome: 'conflict', ownerRef: 'm:mem_asha' });
    assert.equal(p.chatProposals.length, 0);
  });

  it('suggests nothing to the person who holds it already', () => {
    const { p, action } = project();
    assert.deepEqual(ownerSuggestion(p, { ...base, kind: 'action', rowId: action, ownerRef: 'm:mem_asha', expectOwnerRef: 'm:mem_asha' }), { outcome: 'unchanged' });
  });

  it('finds no row that is not there, not on the person’s copy, or on another register; and nobody the list does not name', () => {
    const { p, action, finding } = project();
    assert.deepEqual(ownerSuggestion(p, { ...base, kind: 'action', rowId: 'act_nothing', ownerRef: 'm:mem_ravi', expectOwnerRef: null }), { outcome: 'not_found' });
    assert.deepEqual(ownerSuggestion(p, { ...base, kind: 'risk', rowId: finding, ownerRef: 'm:mem_ravi', expectOwnerRef: null }), { outcome: 'not_found' });
    const copy: DdProject = { ...p, actions: [] };
    assert.deepEqual(ownerSuggestion(p, { ...base, view: copy, kind: 'action', rowId: action, ownerRef: 'm:mem_ravi', expectOwnerRef: 'm:mem_asha' }), { outcome: 'not_found' });
    assert.deepEqual(ownerSuggestion(p, { ...base, kind: 'finding', rowId: finding, ownerRef: 'm:mem_gone', expectOwnerRef: null }), { outcome: 'unknown_person' });
  });

  it('hands back the same card when the same request comes again, even after it was accepted', () => {
    const { p, action } = project();
    const input = { ...base, kind: 'action' as const, rowId: action, ownerRef: 'm:mem_ravi', expectOwnerRef: 'm:mem_asha', id: 'prp_fc_000000000000000000000002' };
    const first = ownerSuggestion(p, input);
    assert.ok(first.outcome === 'suggested');
    p.chatProposals.push(first.card);
    commitChatProposal(p, first.card.id, LEAD);
    const again = ownerSuggestion(p, input);
    assert.deepEqual([again.outcome, again.outcome === 'held' ? again.card.id : undefined, again.outcome === 'held' ? again.card.status : undefined], ['held', 'prp_fc_000000000000000000000002', 'committed']);
  });

  it('is refused on accept where somebody else was given the row meanwhile, and the row keeps them', () => {
    const { p, action } = project();
    const out = ownerSuggestion(p, { ...base, kind: 'action', rowId: action, ownerRef: 'm:mem_ravi', expectOwnerRef: 'm:mem_asha' });
    assert.ok(out.outcome === 'suggested');
    p.chatProposals.push(out.card);
    assignOwner(p, action, 'site@vendor.example', LEAD);
    assert.throws(() => commitChatProposal(p, out.card.id, LEAD), /Somebody else was given this action since/);
    assert.equal(p.actions[0]!.owner, 'site@vendor.example');
    assert.equal(p.chatProposals.find((held) => held.id === out.card.id)!.status, 'proposed');
  });

  it('accepts a second change that gives the row to the person who holds it now as done, not refused', () => {
    const { p, action } = project();
    const one = ownerSuggestion(p, { ...base, kind: 'action', rowId: action, ownerRef: 'm:mem_ravi', expectOwnerRef: 'm:mem_asha', id: 'prp_fc_000000000000000000000003' });
    const two = ownerSuggestion(p, { ...base, kind: 'action', rowId: action, ownerRef: 'm:mem_ravi', expectOwnerRef: 'm:mem_asha', id: 'prp_fc_000000000000000000000004' });
    assert.ok(one.outcome === 'suggested' && two.outcome === 'suggested');
    p.chatProposals.push(one.card, two.card);
    commitChatProposal(p, one.card.id, LEAD);
    const given = p.actions[0]!.updatedAt;
    assert.equal(commitChatProposal(p, two.card.id, LEAD).recordId, action);
    assert.deepEqual([p.actions[0]!.owner, two.card.status], ['Ravi Kumar', 'committed']);
    assert.equal(p.actions[0]!.updatedAt, given, 'the row is not given again');
  });

  it('leaves every other change to a row as it was', () => {
    const { p, finding } = project();
    p.chatProposals.push({ id: 'prp_sev', kind: 'patch_record', title: 'Grade', rationale: '', impact: '', status: 'proposed', payload: { register: 'finding', recordId: finding, severity: 'critical' }, createdAt: '2026-12-14T06:00:00.000Z', createdBy: LEAD });
    commitChatProposal(p, 'prp_sev', LEAD);
    assert.deepEqual([p.findings[0]!.severity, p.findings[0]!.owner], ['critical', undefined]);
  });
});
