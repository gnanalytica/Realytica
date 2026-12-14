/**
 * A paper sent on WhatsApp through Field Companion (suite contract §9.5):
 * `act` op `document`, the read `paper_match`, and the keys `papers_owed`
 * gains. The paper is fetched from Field Companion's storage by its signed
 * address and waits as a paper to file; nothing is filed, and no line is
 * marked in hand, until a lead or signer of its department accepts it.
 *
 * Every project, party, paper and phone is invented.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { addChecklistItems, addRequest, createProject, ensureWorkstreamChecks, openOwedLine, owedPaperLines, receiveChecklistItem, type DdProject } from '@realytica/shared';
import { as, fc, fileRef, media, project, settle, start, stop } from './fc-batch2-harness';

let tower: DdProject;
const itemId = (p: DdProject, title: string): string => p.checklist!.find((item) => item.title === title)!.id;
const requestId = (p: DdProject, title: string): string => p.requests!.find((request) => request.title === title)!.id;

before(async () => {
  tower = await start((lead) => {
    const p = createProject({ name: 'Tower B', type: 'residential', location: 'Ring Road', city: 'Kadamba', currentStage: 'construction' }, 'RYT-B2D', lead);
    addChecklistItems(p, 'legal', [{ title: 'Fire NOC', owedBy: 'Fire Services Dept', targetDate: '2026-12-20' }, { title: 'Lift licence', owedBy: 'Lift vendor' }], lead);
    addChecklistItems(p, 'construction', [{ title: 'Cube test results', owedBy: 'Hill Builders' }, { title: 'Insurance policy', owedBy: 'Hill Builders' }, { title: 'Structural stability certificate', owedBy: 'Structural consultant' }, { title: 'Soil report', owedBy: 'Geo consultant' }], lead);
    addRequest(p, { title: 'Crane hire quote', recipient: 'Hill Builders', dueAt: '2026-12-22', send: true }, lead);
    addRequest(p, { title: 'Hoist rental invoice', recipient: 'Hill Builders', send: true }, lead);
    receiveChecklistItem(p, itemId(p, 'Insurance policy'), {}, lead);
    ensureWorkstreamChecks(p, ['legal.title'], lead);
    return p;
  });
});

after(stop);

const send = (who: Parameters<typeof as>[0], requestId: string, extra: Record<string, unknown>) => fc('act', { ...as(who), requestId, op: 'document', projectId: tower.id, ...extra });
const cards = async () => (await project(tower.id)).chatProposals.filter((card) => card.kind === 'file_evidence' && card.payload.via === 'whatsapp');

describe('act op document', () => {
  it('waits as a paper to file in construction, from a contributor who named no line; nothing is filed', async () => {
    const evidenceBefore = (await project(tower.id)).evidence.length;
    const fetchedBefore = media.fetched;
    const file = fileRef('B-block_GFC-drawings.pdf');
    const sent = await send('cora', 'doc-cora-1', { file, caption: 'Drawings from the consultant' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.match(sent.body.suggestionId, /^prp_fc_[0-9a-f]{24}$/);
    assert.equal(sent.body.department, 'construction');
    assert.equal(sent.body.owed, null);
    assert.equal(sent.body.selfDecide, false, 'a contributor may not accept it');
    assert.match(sent.body.url, /\/projects\//);
    assert.equal(media.fetched, fetchedBefore + 1);

    const p = await project(tower.id);
    assert.equal(p.evidence.length, evidenceBefore, 'the register is as it was');
    const card = p.chatProposals.find((held) => held.id === sent.body.suggestionId)!;
    assert.equal(card.status, 'proposed');
    assert.equal(card.payload.department, 'construction');
    assert.equal(card.payload.title, 'B block GFC drawings');
    assert.equal(card.payload.sha256, file.sha256);
    assert.equal(card.payload.fcMediaId, file.fcMediaId);
    assert.equal(card.rationale, 'Sent on WhatsApp by Cora Das.');
    assert.equal(card.said?.quote, 'Drawings from the consultant');
    const { storageAdapter } = await import('../apps/api/src/storage');
    assert.deepEqual(await storageAdapter.getDocument(tower.id, String(card.payload.storageKey)), Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1'));
  });

  it('answers the exact example body of §9.5 with the shape it fixes', async () => {
    const p = await project(tower.id);
    const body = {
      ...as('asha'),
      requestId: '7c0e0d43-4a39-4c39-9b2f-2b3d2f1a0a11',
      op: 'document',
      projectId: tower.id,
      file: fileRef('Fire NOC - Tower B.pdf'),
      title: 'Fire NOC',
      department: 'legal',
      owedKey: `l:${itemId(p, 'Fire NOC')}`,
      documentType: 'fire_noc',
      caption: 'Received today from fire office',
    };
    const sent = await fc('act', body);
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.deepEqual(Object.keys(sent.body).sort(), ['department', 'owed', 'selfDecide', 'suggestionId', 'url']);
    assert.deepEqual(sent.body.owed, { key: `l:${itemId(p, 'Fire NOC')}`, title: 'Fire NOC', party: 'Fire Services Dept' });
    assert.equal(sent.body.department, 'legal');
    assert.equal(sent.body.selfDecide, true, 'the owner leads in legal');
    const card = (await project(tower.id)).chatProposals.find((held) => held.id === sent.body.suggestionId)!;
    assert.equal(card.payload.documentType, undefined, 'a kind the register does not know is dropped');
    assert.equal(card.rationale, 'Sent on WhatsApp by Asha Rao. Answers “Fire NOC”, owed by Fire Services Dept.');
    assert.equal((await project(tower.id)).checklist!.find((item) => item.title === 'Fire NOC')!.received, undefined, 'sending it marks nothing in hand');
  });

  it('refuses a line in a department the sender does not edit, and stores nothing', async () => {
    const p = await project(tower.id);
    const before = { fetched: media.fetched, cards: (await cards()).length };
    const refused = await send('cora', 'doc-cora-legal', { file: fileRef('Lift licence.pdf'), owedKey: `l:${itemId(p, 'Lift licence')}` });
    assert.equal(refused.status, 403);
    assert.equal(refused.body.error, 'not_allowed');
    assert.equal(media.fetched, before.fetched, 'nothing was fetched');
    assert.equal((await cards()).length, before.cards);
  });

  it('the same request twice is one card, one file, the same answer; and so after its answer was lost', async () => {
    const file = fileRef('Pour card raft.pdf');
    const first = await send('cora', 'doc-cora-twice', { file });
    const fetched = media.fetched;
    const again = await send('cora', 'doc-cora-twice', { file });
    assert.deepEqual(again, first);
    assert.equal(media.fetched, fetched, 'answered from what was kept');
    // The kept answer is lost; the card on the project answers instead, before the file is fetched again.
    const { changeFc } = await import('../apps/api/src/fc/documents');
    await changeFc('fc-acts', (doc) => {
      doc.acts = doc.acts.filter((act) => !act.key.endsWith('/doc-cora-twice'));
    });
    const lost = await send('cora', 'doc-cora-twice', { file: { ...file, expiresAt: new Date(Date.now() - 1000).toISOString() } });
    assert.deepEqual(lost, first);
    assert.equal(media.fetched, fetched);
    assert.equal((await cards()).filter((card) => card.id === first.body.suggestionId).length, 1);
  });

  it('a file not had is not the kept answer: the same request sent again is done', async () => {
    const file = fileRef('Cube test results.pdf');
    media.status.push(500);
    const failed = await send('cora', 'doc-cora-retry', { file });
    assert.deepEqual(failed, { status: 502, body: { error: 'file_unavailable' } });
    const p = await project(tower.id);
    const done = await send('cora', 'doc-cora-retry', { file, owedKey: `l:${itemId(p, 'Cube test results')}` });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    assert.equal(done.body.owed.title, 'Cube test results');
  });

  it('refuses a file that is not what it was said to be, and an address not on the list', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);
    assert.deepEqual(await send('cora', 'doc-png', { file: fileRef('photo.pdf', png) }), { status: 415, body: { error: 'file_type' } });
    const wrong = { ...fileRef('elsewhere.pdf'), url: 'https://evil.example.test/storage/v1/object/sign/x.pdf?token=t' };
    assert.deepEqual(await send('cora', 'doc-origin', { file: wrong }), { status: 422, body: { error: 'file_refused' } });
    const bent = { ...fileRef('bent.pdf'), sha256: '0'.repeat(64) };
    assert.deepEqual(await send('cora', 'doc-sha', { file: bent }), { status: 422, body: { error: 'file_mismatch' } });
    const big = { ...fileRef('big.pdf'), sizeBytes: 15 * 1024 * 1024 + 1 };
    assert.deepEqual(await send('cora', 'doc-big', { file: big }), { status: 413, body: { error: 'too_large' } });
    assert.equal((await send('cora', 'doc-extra', { file: fileRef('x.pdf'), body: 'a replayed message' })).status, 400, 'a key the op does not have is refused');
    assert.equal((await send('cora', 'doc-media-id', { file: { ...fileRef('y.pdf'), fcMediaId: '../../etc/passwd' } })).status, 400, 'Field Companion’s id of a file is a uuid');
  });

  it('a lead accepts it on WhatsApp: the paper is filed with its file, and the line it was sent for is in hand', async () => {
    const p = await project(tower.id);
    const file = fileRef('Lift licence 2026.pdf');
    const sent = await send('lena', 'doc-lena-lift', { file, owedKey: `l:${itemId(p, 'Lift licence')}`, title: 'Lift licence' });
    assert.equal(sent.status, 200, JSON.stringify(sent.body));
    assert.equal(sent.body.selfDecide, true);
    const listed = await fc('suggestions', { ...as('lena'), projectId: tower.id });
    const item = listed.body.items.find((held: { id: string }) => held.id === sent.body.suggestionId);
    assert.deepEqual([item.place, item.label, item.value], ['Legal › Papers', 'Lift licence', 'Answers “Lift licence” (Lift vendor)']);

    const decided = await fc('act', { ...as('lena'), requestId: 'decide-lift', op: 'decide', projectId: tower.id, decisions: [{ suggestionId: sent.body.suggestionId, accept: true }] });
    assert.deepEqual(decided.body, { done: [sent.body.suggestionId], refused: [] });
    const after = await project(tower.id);
    const card = after.chatProposals.find((held) => held.id === sent.body.suggestionId)!;
    assert.equal(card.status, 'committed');
    const evidence = after.evidence.find((row) => row.id === card.committedRecordId)!;
    assert.equal(evidence.attachments.length, 1);
    assert.deepEqual(evidence.filedFrom, { via: 'whatsapp', fcMediaId: file.fcMediaId, sha256: file.sha256 });
    assert.equal(after.checklist!.find((item) => item.title === 'Lift licence')!.received?.evidenceId, evidence.id);
  });

  it('a request is answered by the paper, and a document the checks expect fills its own row', async () => {
    let p = await project(tower.id);
    const crane = await send('asha', 'doc-crane', { file: fileRef('Crane quote.pdf'), owedKey: `r:${requestId(p, 'Crane hire quote')}` });
    assert.equal(crane.status, 200, JSON.stringify(crane.body));
    assert.equal(crane.body.department, 'construction', 'a request made by hand has no department: the site’s');
    const expected = owedPaperLines(p).find((line) => line.line === 'c' && line.open)!;
    const rows = p.evidence.length;
    const check = await send('asha', 'doc-check', { file: fileRef(`${expected.title}.pdf`), owedKey: expected.key });
    assert.equal(check.status, 200, JSON.stringify(check.body));
    assert.equal(check.body.department, expected.department);
    const decided = await fc('act', { ...as('asha'), requestId: 'decide-two', op: 'decide', projectId: tower.id, decisions: [{ suggestionId: crane.body.suggestionId, accept: true }, { suggestionId: check.body.suggestionId, accept: true }] });
    assert.equal(decided.body.done.length, 2, JSON.stringify(decided.body));
    p = await project(tower.id);
    const craneCard = p.chatProposals.find((held) => held.id === crane.body.suggestionId)!;
    assert.equal(p.requests!.find((request) => request.title === 'Crane hire quote')!.answeredByEvidenceId, craneCard.committedRecordId);
    const row = p.evidence.find((held) => held.id === expected.requirement!.evidenceId)!;
    assert.equal(row.status, 'received');
    assert.equal(p.evidence.length, rows + 1, 'only the request’s paper is a new row');
  });

  it('refuses a line in hand, and a field, which is not a paper', async () => {
    const p = await project(tower.id);
    assert.deepEqual((await send('asha', 'doc-in-hand', { file: fileRef('Insurance.pdf'), owedKey: `l:${itemId(p, 'Insurance policy')}` })).body.error, 'already_in_hand');
    assert.equal((await send('asha', 'doc-in-hand-2', { file: fileRef('Insurance.pdf'), owedKey: `l:${itemId(p, 'Insurance policy')}` })).status, 409);
    assert.deepEqual(await send('asha', 'doc-field', { file: fileRef('x.pdf'), owedKey: 'f:legal.title::fields::survey_no' }), { status: 422, body: { error: 'not_a_paper', detail: 'That line is a value on a sheet, not a paper.' } });
    assert.equal((await send('asha', 'doc-nothing', { file: fileRef('x.pdf'), owedKey: 'l:chk_nothing' })).status, 404);
  });

  it('is refused to a collaborator, and to a viewer', async () => {
    const sam = await send('sam', 'doc-sam', { file: fileRef('vendor.pdf') });
    assert.deepEqual(sam, { status: 403, body: { error: 'not_allowed', detail: 'A collaborator sends papers in reply to a request.' } });
    assert.equal((await send('vera', 'doc-vera', { file: fileRef('vendor.pdf') })).status, 403);
  });

  it('is listed only to the leads and signers of its department, and the others are told it waits', async () => {
    await settle();
    const sent = await send('cora', 'doc-cora-notice', { file: fileRef('Shuttering check.pdf') });
    assert.equal(sent.status, 200);
    const lena = await fc('suggestions', { ...as('lena'), projectId: tower.id });
    assert.ok(!lena.body.items.some((item: { id: string }) => item.id === sent.body.suggestionId), 'the legal lead does not decide construction');
    const asha = await fc('suggestions', { ...as('asha'), projectId: tower.id });
    const item = asha.body.items.find((held: { id: string }) => held.id === sent.body.suggestionId);
    assert.deepEqual([item.place, item.value], ['Engineering › Papers', 'File on the register']);
  });
});

describe('paper_match', () => {
  it('is sure of a title that is one line’s own, and offers nothing for a word every paper carries', async () => {
    const sure = await fc('paper_match', { ...as('asha'), projectId: tower.id, fileName: 'Structural stability certificate.pdf' });
    assert.equal(sure.status, 200, JSON.stringify(sure.body));
    assert.deepEqual(sure.body.candidates[0], { key: `l:${itemId(await project(tower.id), 'Structural stability certificate')}`, title: 'Structural stability certificate', party: 'Structural consultant', department: 'construction', standing: 'not_asked', sure: true });
    assert.deepEqual((await fc('paper_match', { ...as('asha'), projectId: tower.id, fileName: 'report.pdf' })).body, { candidates: [], more: 0 });
  });

  it('answers the exact example body of §9.5', async () => {
    const asked = await fc('paper_match', { ...as('lena'), projectId: tower.id, fileName: 'Fire NOC - Tower B.pdf', title: 'Fire NOC', department: 'legal' });
    assert.equal(asked.status, 200, JSON.stringify(asked.body));
    assert.deepEqual(Object.keys(asked.body).sort(), ['candidates', 'more']);
    const [fire] = asked.body.candidates;
    assert.deepEqual([fire.title, fire.party, fire.department, fire.standing, fire.due, fire.sure], ['Fire NOC', 'Fire Services Dept', 'legal', 'not_asked', '2026-12-20', true]);
  });

  it('offers only lines in departments the person edits, and a request in the site’s department', async () => {
    const cora = await fc('paper_match', { ...as('cora'), projectId: tower.id, fileName: 'Fire NOC.pdf' });
    assert.deepEqual(cora.body.candidates, [], 'Cora is a viewer in legal');
    const lena = await fc('paper_match', { ...as('lena'), projectId: tower.id, fileName: 'Hoist rental invoice.pdf' });
    assert.deepEqual(lena.body.candidates, [], 'a request is construction’s, where Lena only views');
    const asked = await fc('paper_match', { ...as('lena'), projectId: tower.id, fileName: 'Hoist rental invoice.pdf', department: 'legal' });
    assert.equal(asked.body.candidates[0]?.department, 'legal', 'unless she names her own');
  });

  it('offers a collaborator nothing, as `document` takes nothing from them, and refuses a key it does not have', async () => {
    assert.equal((await fc('paper_match', { ...as('cora'), projectId: tower.id, fileName: 'Hoist rental invoice.pdf' })).body.candidates[0]?.key.slice(0, 2), 'r:');
    const sam = await fc('paper_match', { ...as('sam'), projectId: tower.id, fileName: 'Hoist rental invoice.pdf' });
    assert.deepEqual(sam, { status: 403, body: { error: 'not_allowed', detail: 'A collaborator sends papers in reply to a request.' } });
    assert.equal((await fc('paper_match', { ...as('asha'), projectId: tower.id, fileName: 'x.pdf', extra: 1 })).status, 400);
  });
});

describe('papers_owed', () => {
  it('gives each paper its key, department and standing, and lists what it listed before', async () => {
    const owed = await fc('papers_owed', { ...as('asha'), projectId: tower.id });
    assert.equal(owed.status, 200);
    const papers = owed.body.parties.flatMap((party: { papers: unknown[] }) => party.papers) as Array<{ title: string; key?: string; department?: string; standing?: string }>;
    const soil = papers.find((paper) => paper.title === 'Soil report')!;
    assert.deepEqual([soil.key, soil.department, soil.standing], [`l:${itemId(await project(tower.id), 'Soil report')}`, 'construction', 'not_asked']);
    assert.ok(papers.some((paper) => paper.key?.startsWith('c:')), 'a document the checks expect has its key too');
    assert.ok(papers.every((paper) => !paper.key?.startsWith('f:')));
    assert.ok(papers.every((paper) => paper.standing === undefined || ['not_asked', 'asked', 'answered', 'partial'].includes(paper.standing)));
    // Every key it gives is one a paper can be sent for, as `document` reads `owedKey`.
    const p = await project(tower.id);
    for (const paper of papers) if (paper.key) assert.ok(openOwedLine(p, paper.key).ok && paper.key.length <= 400, paper.key);
    // A grant holder's copy holds no list of the firm's, and is read as they are shown it.
    const sam = await fc('papers_owed', { ...as('sam'), projectId: tower.id });
    assert.equal(sam.status, 200);
    assert.ok(!sam.body.parties.flatMap((party: { papers: Array<{ key?: string }> }) => party.papers).some((paper: { key?: string }) => paper.key?.startsWith('l:')));
  });
});
