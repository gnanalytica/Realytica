/**
 * A card Field Companion raised, accepted on the web.
 *
 * The web's accept takes the person's corrections with it and writes them on
 * the card before the commit (`reviewCard`). What a card from Field Companion
 * says about its subject is not a correction: the department a paper waits
 * in, the line owed it answers, where its file came from, and for a change of
 * owner, which row it is for and who held that row when it was suggested.
 * Those are the card's, and a crafted accept changes none of them. And a
 * paper sent from Field Companion is filed only by a lead or signer of its
 * department, wherever it is accepted.
 *
 * Every project, person and paper is invented.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DecisionRefused,
  acceptWaiting,
  addAction,
  addChecklistItems,
  assignOwner,
  createChatProposal,
  createProject,
  ownerSuggestion,
  type DdProject,
  type DepartmentKey,
  type MayDecide,
  type OwnerPerson,
} from '@realytica/shared';
import { PROPOSAL_IDENTITY, reviewCard } from '../apps/api/src/proposal-review';

const LEAD = 'lead@example.com';
const MEDIA_ID = '0193b0a2-0000-7000-8000-000000000009';
const SHA = '14bcd090baf31edba64e9cbd8cdfc15f943344aa72cb3675ad8e91bfcbce03ad';
const PEOPLE: OwnerPerson[] = [
  { ref: 'm:mem_ravi', email: 'ravi@example.com', name: 'Ravi Kumar' },
  { ref: 'm:mem_asha', email: 'asha@example.com', name: 'Asha Rao' },
];

const leadsIn = (...departments: DepartmentKey[]): MayDecide => Object.assign((department: DepartmentKey) => departments.includes(department), {});

function tower(): DdProject {
  const p = createProject({ name: 'Tower W', type: 'residential', location: 'Ring Road', city: 'Kadamba', currentStage: 'construction' }, 'RYT-FCW', LEAD);
  addChecklistItems(p, 'legal', [{ title: 'Fire NOC', owedBy: 'Fire Services Dept' }], LEAD);
  addChecklistItems(p, 'construction', [{ title: 'Cube test results', owedBy: 'Hill Builders' }], LEAD);
  return p;
}

const itemId = (p: DdProject, title: string): string => p.checklist!.find((item) => item.title === title)!.id;

/** A paper sent on WhatsApp for no line, waiting in construction, as the `document` op raises it. */
function paperCard(p: DdProject) {
  const card = createChatProposal(
    'file_evidence',
    'File paper: Pour card',
    'Sent on WhatsApp by Cora.',
    'Files the paper on the register when a person accepts this.',
    { storageKey: 'fc-doc-0123456789abcdef01234567.pdf', fileName: 'Pour card.pdf', mimeType: 'application/pdf', sizeBytes: 15, title: 'Pour card', kind: 'document', source: 'whatsapp', status: 'received', department: 'construction', via: 'whatsapp', fcMediaId: MEDIA_ID, sha256: SHA },
    'Cora (cora@example.com)',
  );
  p.chatProposals.push(card);
  return card;
}

/** The web's accept: the corrections on the card for this commit, then the commit, then put back if it did not happen. */
function acceptOnWeb(p: DdProject, id: string, payload: Record<string, unknown>, mayDecide: MayDecide) {
  const card = p.chatProposals.find((held) => held.id === id)!;
  const reviewed = reviewCard(card, payload);
  try {
    return acceptWaiting(p, id, 'writer@example.com', { mayDecide });
  } finally {
    reviewed.settle();
  }
}

describe('a paper from Field Companion, accepted on the web', () => {
  it('answers no line, in no department, and records no source the accept sends', () => {
    const p = tower();
    const card = paperCard(p);
    const fire = itemId(p, 'Fire NOC');
    const accepted = acceptOnWeb(
      p,
      card.id,
      { title: 'Pour card, raft', owed: { key: `l:${fire}`, title: 'Fire NOC', line: 'l' }, department: 'legal', via: 'whatsapp', fcMediaId: '0193b0a2-0000-7000-8000-00000000beef', sha256: 'f'.repeat(64) },
      leadsIn('construction'),
    );
    const row = p.evidence.find((held) => held.id === accepted.recordId)!;
    assert.equal(row.title, 'Pour card, raft', 'a value is the person’s to correct');
    assert.deepEqual(row.filedFrom, { via: 'whatsapp', fcMediaId: MEDIA_ID, sha256: SHA }, 'where the file came from is the card’s');
    assert.equal(p.checklist!.find((item) => item.id === fire)!.received, undefined, 'a line the card never named is not answered');
    assert.equal(card.payload.department, 'construction');
  });

  it('writes no source on a paper that came from elsewhere', () => {
    const p = tower();
    const card = createChatProposal('file_evidence', 'File', 'r', 'i', { storageKey: 'k.pdf', fileName: 'k.pdf', mimeType: 'application/pdf', sizeBytes: 3, title: 'K' }, LEAD);
    p.chatProposals.push(card);
    const accepted = acceptOnWeb(p, card.id, { via: 'whatsapp', fcMediaId: MEDIA_ID, sha256: SHA }, leadsIn('construction'));
    assert.equal(p.evidence.find((held) => held.id === accepted.recordId)!.filedFrom, undefined);
  });

  it('is filed only by a lead or signer of its department, and is left waiting as it was raised otherwise', () => {
    const p = tower();
    const card = paperCard(p);
    const rows = p.evidence.length;
    assert.throws(() => acceptOnWeb(p, card.id, { title: 'Renamed', department: 'legal' }, leadsIn('legal')), DecisionRefused);
    assert.equal(p.evidence.length, rows);
    assert.deepEqual([card.status, card.payload.title, card.payload.department], ['proposed', 'Pour card', 'construction']);
    acceptOnWeb(p, card.id, {}, leadsIn('construction'));
    assert.equal(card.status, 'committed');
  });
});

describe('a change of owner from Field Companion, accepted on the web', () => {
  function suggested() {
    const p = tower();
    const action = addAction(p, { title: 'Fix the crack in grid C4', kind: 'clarification', owner: 'Asha Rao', priority: 'high' }, LEAD).id;
    const other = addAction(p, { title: 'Clear the scaffold', kind: 'clarification', owner: 'Asha Rao', priority: 'low' }, LEAD).id;
    const out = ownerSuggestion(p, { kind: 'action', rowId: action, ownerRef: 'm:mem_ravi', expectOwnerRef: 'm:mem_asha', actor: LEAD, people: PEOPLE, by: 'Priya Shah' });
    assert.ok(out.outcome === 'suggested');
    p.chatProposals.push(out.card);
    return { p, action, other, card: out.card };
  }

  it('keeps the guard that nobody else was given the row since, whatever the accept says it was', () => {
    const { p, action, card } = suggested();
    assignOwner(p, action, 'site@vendor.example', LEAD);
    assert.throws(() => acceptOnWeb(p, card.id, { ownerWas: 'site@vendor.example' }, leadsIn('construction')), /Somebody else was given this action since/);
    assert.equal(p.actions.find((row) => row.id === action)!.owner, 'site@vendor.example');
    assert.equal(card.payload.ownerWas, 'Asha Rao');
  });

  it('gives the row it was suggested for, not one the accept names', () => {
    const { p, action, other, card } = suggested();
    acceptOnWeb(p, card.id, { recordId: other, register: 'finding', ownerRef: 'm:mem_asha', origin: 'web' }, leadsIn('construction'));
    assert.equal(p.actions.find((row) => row.id === action)!.owner, 'Ravi Kumar');
    assert.equal(p.actions.find((row) => row.id === other)!.owner, 'Asha Rao');
    assert.deepEqual([card.payload.ownerRef, card.payload.origin], ['m:mem_ravi', 'field_companion']);
  });

  it('names every key a card from Field Companion decides by as the card’s own', () => {
    for (const key of ['department', 'owed', 'via', 'fcMediaId', 'sha256', 'recordId', 'register', 'ownerWas', 'ownerRef', 'origin']) assert.ok(PROPOSAL_IDENTITY.has(key), key);
    assert.ok(!PROPOSAL_IDENTITY.has('owner'), 'whom to give it to stays the person’s');
  });
});
