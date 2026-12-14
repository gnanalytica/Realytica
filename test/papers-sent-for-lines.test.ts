/**
 * A paper sent from Field Companion for a line that is owed.
 *
 * The paper is matched to the lines still owed by its names alone, offered
 * sure only where its name is one line's own; the key it was sent for is
 * checked before anything is stored; and the line is answered only when a
 * person accepts the card, never when the paper is sent. A line that changed
 * in between does not stop the paper being filed.
 *
 * Every project, party, paper and id is invented.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  addChecklistItems,
  addRequest,
  answerOwedLine,
  checklistSheet,
  commitChatProposal,
  createChatProposal,
  createProject,
  ensureWorkstreamChecks,
  foldFileName,
  matchFilesToEvidence,
  namesShareEnough,
  OWED_KEY_MOST,
  openOwedLine,
  owedPaperLines,
  owedPaperMatches,
  owedRefOf,
  papersOwed,
  patchRequest,
  receiveChecklistItem,
  removeChecklistItem,
  rowsForFile,
  type DdProject,
  type OwedRef,
} from '@realytica/shared';

const LEAD = 'lead@example.com';
const NOW = '2026-12-14T06:00:00.000Z';

function project(): DdProject {
  return createProject({ name: 'Tower B', type: 'residential', location: 'Ring Road', city: 'Kadamba', currentStage: 'construction' }, 'RYT-FC1', LEAD);
}

/** A legal list, a construction list, a request made by hand, and the checks' expected documents. */
function worked(): DdProject {
  const p = project();
  addChecklistItems(p, 'legal', [{ title: 'Fire NOC', owedBy: 'Fire Services Dept', targetDate: '2026-12-20' }, { title: 'Structural stability certificate', owedBy: 'Structural consultant' }], LEAD);
  addChecklistItems(p, 'construction', [{ title: 'Cube test results', owedBy: 'Hill Builders' }, { title: 'Pour cards for the raft', owedBy: 'Hill Builders' }, { title: 'Insurance policy', owedBy: 'Hill Builders' }], LEAD);
  addRequest(p, { title: 'Crane hire quote', recipient: 'Hill Builders', dueAt: '2026-12-22', send: true }, LEAD);
  receiveChecklistItem(p, itemId(p, 'Insurance policy'), {}, LEAD);
  return p;
}

const itemId = (p: DdProject, title: string): string => p.checklist!.find((item) => item.title === title)!.id;
const requestId = (p: DdProject, title: string): string => p.requests!.find((request) => request.title === title)!.id;

/** The card the `document` op adds, as Realytica's API builds it. */
function sentCard(p: DdProject, input: { title: string; owed?: OwedRef; evidenceId?: string; fileName?: string }) {
  const card = createChatProposal(
    'file_evidence',
    `File paper: ${input.title}`,
    'Sent on WhatsApp by Asha.',
    'Files the paper on the register when a person accepts this.',
    {
      storageKey: 'fc-doc-0123456789abcdef01234567.pdf',
      fileName: input.fileName ?? `${input.title}.pdf`,
      mimeType: 'application/pdf',
      sizeBytes: 15,
      title: input.title,
      kind: 'document',
      source: 'whatsapp',
      status: 'received',
      department: 'legal',
      via: 'whatsapp',
      fcMediaId: '0193b0a2-0000-7000-8000-000000000001',
      sha256: '14bcd090baf31edba64e9cbd8cdfc15f943344aa72cb3675ad8e91bfcbce03ad',
      ...(input.owed ? { owed: input.owed } : {}),
      ...(input.evidenceId ? { evidenceId: input.evidenceId } : {}),
    },
    'Asha (asha@example.com)',
  );
  p.chatProposals.push(card);
  return card;
}

describe('the lines a paper can be sent for', () => {
  it('are lines of a list, requests, and the checks’ documents with a row; never a field, and each says if it is still owed', () => {
    const p = worked();
    ensureWorkstreamChecks(p, ['legal.title'], LEAD);
    const lines = owedPaperLines(p, { now: NOW });
    const kinds = new Set(lines.map((line) => line.key.slice(0, 2)));
    assert.deepEqual([...kinds].sort(), ['c:', 'l:', 'r:']);
    assert.ok(lines.filter((line) => line.line === 'c').every((line) => line.requirement?.evidenceId), 'a check’s document always has its row');
    const fire = lines.find((line) => line.title === 'Fire NOC')!;
    assert.deepEqual([fire.key, fire.line, fire.open, fire.department, fire.party], [`l:${itemId(p, 'Fire NOC')}`, 'l', true, 'legal', 'Fire Services Dept']);
    assert.equal(lines.find((line) => line.title === 'Insurance policy')!.open, false);
    assert.deepEqual(
      [lines.find((line) => line.title === 'Crane hire quote')!.key, lines.find((line) => line.title === 'Crane hire quote')!.department],
      [`r:${requestId(p, 'Crane hire quote')}`, undefined],
    );
  });

  it('opens a key that is owed, and says why it cannot be sent for otherwise', () => {
    const p = worked();
    ensureWorkstreamChecks(p, ['legal.title'], LEAD);
    const fire = openOwedLine(p, `l:${itemId(p, 'Fire NOC')}`, { now: NOW });
    assert.deepEqual(fire, { ok: true, owed: { key: `l:${itemId(p, 'Fire NOC')}`, title: 'Fire NOC', line: 'l', party: 'Fire Services Dept' }, department: 'legal', standing: 'not_asked' });
    const crane = openOwedLine(p, `r:${requestId(p, 'Crane hire quote')}`);
    assert.ok(crane.ok && crane.owed.line === 'r' && crane.department === undefined && crane.standing === 'asked');
    const check = owedPaperLines(p).find((line) => line.line === 'c')!;
    const opened = openOwedLine(p, check.key);
    assert.ok(opened.ok && opened.owed.line === 'c' && opened.expectedEvidenceId === check.requirement!.evidenceId && opened.department === check.department);

    assert.deepEqual(openOwedLine(p, `l:${itemId(p, 'Insurance policy')}`), { ok: false, refused: 'already_in_hand' });
    assert.deepEqual(openOwedLine(p, 'l:chk_nothing'), { ok: false, refused: 'not_found' });
    assert.deepEqual(openOwedLine(p, 'f:legal.title::fields::survey_no'), { ok: false, refused: 'not_a_paper' });
    assert.deepEqual(openOwedLine(p, 'c:legal:Access:Some paper nobody expects'), { ok: false, refused: 'not_found' });
  });

  it('opens only what the copy it is handed holds', () => {
    const p = worked();
    const copy: DdProject = { ...p, checklist: (p.checklist ?? []).filter((item) => item.department !== 'legal') };
    assert.deepEqual(openOwedLine(copy, `l:${itemId(p, 'Fire NOC')}`), { ok: false, refused: 'not_found' });
  });
});

describe('matching a paper to the lines owed, by name', () => {
  it('is sure of a name that is one line’s own title', () => {
    const p = worked();
    const { candidates, more } = owedPaperMatches(p, ['Fire NOC.pdf'], { now: NOW });
    assert.equal(more, 0);
    assert.deepEqual(candidates, [{ key: `l:${itemId(p, 'Fire NOC')}`, title: 'Fire NOC', party: 'Fire Services Dept', department: 'legal', standing: 'not_asked', due: '2026-12-20', sure: true }]);
    // What the person called it counts as a name too.
    assert.equal(owedPaperMatches(p, ['IMG_2041.pdf', 'fire noc'], { now: NOW }).candidates[0]?.sure, true);
  });

  it('is never sure where two lines owed share the name, and offers both', () => {
    const p = worked();
    addChecklistItems(p, 'construction', [{ title: 'Fire NOC', owedBy: 'Hill Builders', stage: 'Handover' }], LEAD);
    const { candidates } = owedPaperMatches(p, ['Fire NOC.pdf'], { now: NOW });
    assert.equal(candidates.length, 2);
    assert.ok(candidates.every((candidate) => !candidate.sure));
    // The department the person named comes first.
    assert.equal(owedPaperMatches(p, ['Fire NOC.pdf'], { now: NOW, department: 'construction' }).candidates[0]?.department, 'construction');
  });

  it('offers a likeness that is not the name, never sure', () => {
    const p = worked();
    const { candidates } = owedPaperMatches(p, ['Cube test results week 3 signed.pdf'], { now: NOW });
    assert.deepEqual(candidates.map((candidate) => [candidate.title, candidate.sure]), [['Cube test results', false]]);
  });

  it('is sure of a short name that is one line’s own, as “OC”', () => {
    const p = worked();
    addChecklistItems(p, 'legal', [{ title: 'OC', owedBy: 'Municipal corporation' }], LEAD);
    const { candidates } = owedPaperMatches(p, ['OC.pdf'], { now: NOW });
    assert.deepEqual(candidates.map((candidate) => [candidate.title, candidate.sure]), [['OC', true]]);
  });

  it('reads the list as somebody working from a grant is shown it', () => {
    const p = worked();
    addRequest(p, { title: 'Lift licence copy', recipient: 'Lift vendor', send: true }, LEAD);
    assert.equal(owedPaperMatches(p, ['Lift licence copy.pdf'], { now: NOW }).candidates.length, 1);
    assert.deepEqual(owedPaperMatches(p, ['Lift licence copy.pdf'], { now: NOW, outside: true }).candidates, [], 'the firm’s own requests are not on their list');
    assert.deepEqual(openOwedLine(p, `r:${requestId(p, 'Lift licence copy')}`, { outside: true }), { ok: false, refused: 'not_found' });
  });

  it('offers nothing for a word any paper carries', () => {
    const p = worked();
    addChecklistItems(p, 'construction', [{ title: 'Soil report', owedBy: 'Geo consultant' }, { title: 'Report' }], LEAD);
    assert.deepEqual(owedPaperMatches(p, ['report.pdf'], { now: NOW }).candidates, []);
    assert.deepEqual(owedPaperMatches(p, ['Report.pdf'], { now: NOW }).candidates, [], 'a line called only “Report” is not sure either');
  });

  it('leaves out what is in hand, fields, and lines outside what the person may edit', () => {
    const p = worked();
    assert.deepEqual(owedPaperMatches(p, ['Insurance policy.pdf'], { now: NOW }).candidates, []);
    const legalOnly = owedPaperMatches(p, ['Fire NOC.pdf', 'Cube test results.pdf', 'Crane hire quote.pdf'], { now: NOW, mayEdit: (department) => department === 'legal' });
    assert.deepEqual(legalOnly.candidates.map((candidate) => candidate.title), ['Fire NOC']);
    const asked: Array<string | undefined> = [];
    owedPaperMatches(p, ['Crane hire quote.pdf'], { now: NOW, mayEdit: (department) => (asked.push(department), true) });
    assert.ok(asked.includes(undefined), 'a request is asked about with no department');
    const outside: DdProject = { ...p, checklist: (p.checklist ?? []).filter((item) => item.department !== 'legal') };
    assert.deepEqual(owedPaperMatches(outside, ['Fire NOC.pdf'], { now: NOW }).candidates, []);
  });

  it('gives at most five, sure first, and counts the rest', () => {
    const p = project();
    addChecklistItems(p, 'construction', ['Pile load test tower A', 'Pile load test tower B', 'Pile load test tower C', 'Pile load test tower D', 'Pile load test tower E', 'Pile load test tower F', 'Pile load test'].map((title) => ({ title, owedBy: 'Hill Builders' })), LEAD);
    const { candidates, more } = owedPaperMatches(p, ['Pile load test tower.pdf', 'Pile load test'], { now: NOW });
    assert.equal(candidates.length, 5);
    assert.equal(more, 2);
    assert.deepEqual([candidates[0]!.title, candidates[0]!.sure], ['Pile load test', true]);
  });

  it('offers a document two checks expect once', () => {
    const p = project();
    ensureWorkstreamChecks(p, ['legal.title'], LEAD);
    const photos = owedPaperLines(p).filter((line) => line.title === 'Site photographs');
    assert.ok(photos.length > 1, 'the fixture lists it under two groups');
    const { candidates } = owedPaperMatches(p, ['Site photographs.pdf'], { now: NOW });
    assert.equal(candidates.filter((candidate) => candidate.title === 'Site photographs').length, 1);
    assert.equal(candidates[0]?.sure, true);
  });

  it('offers a document two departments’ checks expect through the line the person may send it for', () => {
    const p = project();
    ensureWorkstreamChecks(p, ['legal.title'], LEAD);
    const photos = owedPaperLines(p).filter((line) => line.title === 'Site photographs');
    assert.deepEqual([...new Set(photos.map((line) => line.department))].sort(), ['construction', 'legal'], 'the fixture lists it in two departments');
    const first = photos[0]!.department!;
    const other = first === 'legal' ? 'construction' : 'legal';
    const { candidates } = owedPaperMatches(p, ['Site photographs.pdf'], { now: NOW, mayEdit: (department) => department === other });
    assert.deepEqual(candidates.map((candidate) => [candidate.title, candidate.department, candidate.sure]), [['Site photographs', other, true]]);
    assert.equal(openOwedLine(p, candidates[0]!.key).ok, true, 'and the key it offers is one a paper can be sent for');
  });

  it('offers no line whose key is longer than Field Companion keeps', () => {
    const p = worked();
    p.checklist!.find((item) => item.title === 'Pour cards for the raft')!.id = `chk_${'x'.repeat(OWED_KEY_MOST)}`;
    assert.ok(!owedPaperLines(p).some((line) => line.key.length > OWED_KEY_MOST));
    assert.deepEqual(owedPaperMatches(p, ['Pour cards for the raft.pdf'], { now: NOW }).candidates, []);
    assert.deepEqual(openOwedLine(p, `l:chk_${'x'.repeat(OWED_KEY_MOST)}`), { ok: false, refused: 'not_found' });
  });
});

describe('the name helpers it shares with the checklist', () => {
  it('fold a file name and share words as the checklist does', () => {
    assert.equal(foldFileName('Fire_NOC - Tower B.pdf'), 'fire noc tower b');
    assert.equal(foldFileName('Schedule 1.2'), 'schedule 1 2');
    assert.equal(namesShareEnough('Soil investigation report', ['soil investigation.pdf']), true);
    assert.equal(namesShareEnough('Soil report', ['report.pdf']), false);
  });

  it('rank every row for one file by the register’s own rule, and leave the register’s match as it was', () => {
    const rows = [
      { id: 'a', title: 'Site plan', status: 'expected' as const },
      { id: 'b', title: 'Layout plan', status: 'expected' as const },
      { id: 'c', title: 'Encumbrance certificate', status: 'expected' as const },
    ];
    assert.deepEqual(rowsForFile(rows, 'site plan.pdf').map((row) => row.id), ['a']);
    assert.deepEqual(matchFilesToEvidence(rows, ['site plan.pdf', 'x.pdf']), [
      { fileName: 'site plan.pdf', evidenceId: 'a', title: 'Site plan', score: 1 },
      { fileName: 'x.pdf', score: 0 },
    ]);
    assert.deepEqual(rowsForFile(rows, '2019.pdf'), []);
  });
});

describe('answering the line when the paper is accepted', () => {
  it('marks a list’s line in hand with the paper only on accept, and records where the file came from', () => {
    const p = worked();
    const id = itemId(p, 'Fire NOC');
    const card = sentCard(p, { title: 'Fire NOC', owed: { key: `l:${id}`, title: 'Fire NOC', party: 'Fire Services Dept', line: 'l' } });
    const evidenceBefore = p.evidence.length;
    assert.equal(openOwedLine(p, `l:${id}`).ok, true, 'sending marks nothing');
    assert.equal(p.evidence.length, evidenceBefore);

    const { recordId } = commitChatProposal(p, card.id, LEAD);
    const row = p.evidence.find((held) => held.id === recordId)!;
    assert.equal(row.attachments.length, 1);
    assert.deepEqual(row.filedFrom, { via: 'whatsapp', fcMediaId: '0193b0a2-0000-7000-8000-000000000001', sha256: '14bcd090baf31edba64e9cbd8cdfc15f943344aa72cb3675ad8e91bfcbce03ad' });
    const item = p.checklist!.find((held) => held.id === id)!;
    assert.equal(item.received?.evidenceId, recordId);
    assert.equal(item.received?.by, LEAD);
    assert.equal(checklistSheet(p).stages.flatMap((stage) => stage.packages.flatMap((pack) => pack.lines)).find((line) => line.item.id === id)?.status, 'received');
    assert.deepEqual(openOwedLine(p, `l:${id}`), { ok: false, refused: 'already_in_hand' });
  });

  it('answers a request with the paper', () => {
    const p = worked();
    const id = requestId(p, 'Crane hire quote');
    const card = sentCard(p, { title: 'Crane hire quote', owed: { key: `r:${id}`, title: 'Crane hire quote', line: 'r' } });
    const { recordId } = commitChatProposal(p, card.id, LEAD);
    const request = p.requests!.find((held) => held.id === id)!;
    assert.deepEqual([request.status, request.answeredByEvidenceId], ['answered', recordId]);
  });

  it('files a paper as a row of its own where another paper filled the row a check expects since', () => {
    const p = project();
    ensureWorkstreamChecks(p, ['legal.title'], LEAD);
    const opened = openOwedLine(p, owedPaperLines(p).find((line) => line.title === 'Boundary survey')!.key);
    assert.ok(opened.ok);
    const first = sentCard(p, { title: 'Boundary survey', owed: opened.owed, evidenceId: opened.expectedEvidenceId });
    const second = sentCard(p, { title: 'Boundary survey 2', owed: opened.owed, evidenceId: opened.expectedEvidenceId });
    second.payload.storageKey = 'fc-doc-fedcba9876543210fedcba98.pdf';
    assert.equal(commitChatProposal(p, first.id, LEAD).recordId, opened.expectedEvidenceId);
    const rows = p.evidence.length;
    const { recordId } = commitChatProposal(p, second.id, LEAD);
    assert.notEqual(recordId, opened.expectedEvidenceId);
    assert.equal(p.evidence.length, rows + 1);
    assert.deepEqual(p.evidence.find((row) => row.id === opened.expectedEvidenceId)!.attachments.map((a) => a.storageKey), ['fc-doc-0123456789abcdef01234567.pdf']);
    assert.deepEqual(p.evidence.find((row) => row.id === recordId)!.attachments.map((a) => a.storageKey), ['fc-doc-fedcba9876543210fedcba98.pdf']);

    // A row put back to owed after a wrong upload still takes the paper sent for it, beside the file it kept.
    const expected = p.evidence.find((row) => row.id === opened.expectedEvidenceId)!;
    expected.status = 'missing';
    const third = sentCard(p, { title: 'Boundary survey 3', owed: opened.owed, evidenceId: opened.expectedEvidenceId });
    third.payload.storageKey = 'fc-doc-00112233445566778899aabb.pdf';
    assert.equal(commitChatProposal(p, third.id, LEAD).recordId, opened.expectedEvidenceId);
    assert.equal(expected.status, 'received');
  });

  it('fills the row a check expects, adding none', () => {
    const p = project();
    ensureWorkstreamChecks(p, ['legal.title'], LEAD);
    const opened = openOwedLine(p, owedPaperLines(p).find((line) => line.title === 'Boundary survey')!.key);
    assert.ok(opened.ok);
    const rows = p.evidence.length;
    const card = sentCard(p, { title: 'Boundary survey', owed: opened.owed, evidenceId: opened.expectedEvidenceId });
    const { recordId } = commitChatProposal(p, card.id, LEAD);
    assert.equal(recordId, opened.expectedEvidenceId);
    assert.equal(p.evidence.length, rows);
    assert.equal(p.evidence.find((row) => row.id === recordId)!.status, 'received');
    assert.equal(papersOwed(p).expected.some((line) => line.title === 'Boundary survey'), false, 'the line is in hand now');
  });

  it('still files the paper when the line was taken off, answered, or cancelled since', () => {
    const p = worked();
    const fire = itemId(p, 'Fire NOC');
    const stability = itemId(p, 'Structural stability certificate');
    const crane = requestId(p, 'Crane hire quote');
    const gone = sentCard(p, { title: 'Fire NOC', owed: { key: `l:${fire}`, title: 'Fire NOC', line: 'l' } });
    const held = sentCard(p, { title: 'Stability', owed: { key: `l:${stability}`, title: 'Structural stability certificate', line: 'l' } });
    const cancelled = sentCard(p, { title: 'Crane', owed: { key: `r:${crane}`, title: 'Crane hire quote', line: 'r' } });
    removeChecklistItem(p, fire, LEAD);
    receiveChecklistItem(p, stability, {}, LEAD);
    patchRequest(p, crane, { status: 'cancelled' }, LEAD);
    for (const card of [gone, held, cancelled]) {
      const { recordId } = commitChatProposal(p, card.id, LEAD);
      assert.ok(p.evidence.some((row) => row.id === recordId && row.attachments.length === 1), `${card.title} is filed`);
    }
    assert.equal(p.checklist!.find((item) => item.id === stability)!.received?.evidenceId, undefined, 'what a person said stands');
    assert.equal(p.requests!.find((request) => request.id === crane)!.status, 'cancelled');
  });

  it('says what it did, and takes only a well-formed line from a card', () => {
    const p = worked();
    const id = itemId(p, 'Cube test results');
    assert.equal(answerOwedLine(p, { key: `l:${id}`, title: 'Cube test results', line: 'l' }, 'ev_missing', LEAD), 'gone');
    assert.equal(owedRefOf({ key: `l:${id}`, title: 'Cube test results', line: 'r' }), undefined, 'the key must be of its kind');
    assert.equal(owedRefOf({ key: 'l:', title: 'x', line: 'l' }), undefined);
    assert.equal(owedRefOf('l:x'), undefined);
    assert.deepEqual(owedRefOf({ key: `l:${id}`, title: 'Cube test results', line: 'l', party: '', extra: 1 }), { key: `l:${id}`, title: 'Cube test results', line: 'l' });
  });

  it('records no source on a paper that did not come on WhatsApp', () => {
    const p = worked();
    const card = createChatProposal('file_evidence', 'File', 'r', 'i', { storageKey: 'k.pdf', fileName: 'k.pdf', mimeType: 'application/pdf', sizeBytes: 3, title: 'K', fcMediaId: 'x', sha256: 'y' }, LEAD);
    p.chatProposals.push(card);
    const { recordId } = commitChatProposal(p, card.id, LEAD);
    assert.equal(p.evidence.find((row) => row.id === recordId)!.filedFrom, undefined);
  });
});
