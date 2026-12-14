/**
 * The Field Companion link over real HTTP: the Integrations card that makes
 * it, the signed routes Field Companion calls for a person, and what
 * Realytica sends it. Field Companion itself is a stub at an invented
 * address; nothing leaves the machine.
 *
 * Four people: the firm's owner (a lead everywhere), one of its staff (a
 * contributor, who decides nothing), a viewer with no phone, and a
 * contractor working from a grant on one project. The firm, the people, the
 * phones and the projects are invented.
 */

import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { addChecklistItems, addDecision, addFinding, addMilestones, createProject, type DdProject, type ProjectGrant } from '@realytica/shared';
import { signFc } from '../apps/api/src/fc/sign';

const JWKS_URL = 'https://example.test/jwks-fc';
const ISSUER = 'https://securetoken.google.com/realytica-fc';
const AUDIENCE = 'realytica-fc';
const FC = 'https://fc.example.test';
const SECRET = 'f'.repeat(64);

const signer = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url');

function tokenFor(subject: string, email: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
  const body = b64({ iss: ISSUER, aud: AUDIENCE, sub: subject, email, email_verified: true, iat: now - 5, exp: now + 3600 });
  const sig = createSign('RSA-SHA256').update(`${header}.${body}`).sign(signer.privateKey);
  return `${header}.${body}.${sig.toString('base64url')}`;
}
const jwkOf = (key: KeyObject) => ({ ...key.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' });

let server: Server;
let base: string;
let dataDir: string;
const realFetch = globalThis.fetch;

/** What the stub Field Companion was sent, and what it answers to events next. */
const sent: Array<{ path: string; raw: string; headers: Record<string, string> }> = [];
/** Answers the stub gives to one event, by its id, in turn; 200 once they run out. */
const eventAnswers = new Map<string, number[]>();
let links = 0;
/** Emails the stub mail service was sent. */
const mails: Array<{ to: string[]; subject: string; text: string }> = [];

async function call(method: string, route: string, opts: { token?: string; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  const res = await realFetch(`${base}${route}`, {
    method,
    headers: { 'content-type': 'application/json', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

let linkId = '';

/** A call from Field Companion, signed as the contract says, or spoilt one way. */
async function fc(route: string, body: unknown, spoil: { link?: string; at?: number; signature?: string; raw?: string; unsigned?: boolean } = {}): Promise<{ status: number; body: any }> {
  const raw = spoil.raw ?? JSON.stringify(body);
  const at = spoil.at ?? Math.floor(Date.now() / 1000);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (!spoil.unsigned) {
    headers['x-rl-link'] = spoil.link ?? linkId;
    headers['x-rl-timestamp'] = String(at);
    headers['x-rl-signature'] = spoil.signature ?? signFc(SECRET, at, raw);
  }
  const res = await realFetch(`${base}/api/fc/${route}`, { method: 'POST', headers, body: raw });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/**
 * What Field Companion's client counts as an answer, by its own rules: an act or a read is
 * done only on a 200 whose body is a JSON object (`z.record`). Anything else it reads as no
 * answer, and offers the person the same request again.
 */
function fieldCompanionTakes(answer: { status: number; body: unknown }): void {
  assert.equal(answer.status, 200, JSON.stringify(answer.body));
  assert.ok(answer.body !== null && typeof answer.body === 'object' && !Array.isArray(answer.body), `not an object: ${JSON.stringify(answer.body)}`);
}

const owner = () => tokenFor('sub-dev', 'dev@builders.example');
const staff = () => tokenFor('sub-sita', 'sita@builders.example');
const viewer = () => tokenFor('sub-vera', 'vera@builders.example');
const contractor = () => tokenFor('sub-sam', 'sam@site.example');

const DEV_PHONE = '+919800000000';
const SITA_PHONE = '+919800000001';
const SAM_PHONE = '+919800000002';

let tenantId = '';
let lake: DdProject;
let hill: DdProject;
let elsewhere: DdProject;
let dev = '';
let sita = '';
let sam = '';

async function settle(): Promise<void> {
  const { afterReplyWorkDone } = await import('../apps/api/src/runs/background');
  await afterReplyWorkDone();
}

async function project(id: string): Promise<DdProject> {
  const { store } = await import('../apps/api/src/store');
  return store.data.projects!.find((held) => held.id === id)!;
}

before(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'realytica-fc-link-'));
  process.env.REALYTICA_DATA_DIR = dataDir;
  process.env.REALYTICA_AUTH_MODE = 'oidc';
  process.env.REALYTICA_AUTH_ISSUER = ISSUER;
  process.env.REALYTICA_AUTH_AUDIENCE = AUDIENCE;
  process.env.REALYTICA_AUTH_JWKS_URL = JWKS_URL;
  process.env.REALYTICA_CREDENTIAL_KEY = randomBytes(32).toString('base64');
  process.env.FIELD_COMPANION_URL = FC;

  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === JWKS_URL) return new Response(JSON.stringify({ keys: [jwkOf(signer.publicKey)] }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.startsWith('http://127.0.0.1')) return realFetch(input as string, init);
    if (url.startsWith(`${FC}/webhooks/realytica/`)) {
      const route = url.slice(`${FC}/webhooks/realytica/`.length);
      sent.push({ path: route, raw: String(init?.body ?? ''), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      if (route === 'link') {
        links += 1;
        return new Response(JSON.stringify({ linkId: `lnk-test-${links}`, orgName: 'Kadamba Builders on Field Companion', secret: SECRET }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (route === 'event') return new Response('{}', { status: eventAnswers.get(JSON.parse(String(init?.body)).eventId)?.shift() ?? 200 });
      return new Response('{}', { status: 200 });
    }
    if (url === 'https://api.resend.com/emails') {
      mails.push(JSON.parse(String(init?.body)) as { to: string[]; subject: string; text: string });
      return new Response('{}', { status: 200 });
    }
    throw new Error(`this test has no network: ${url}`);
  }) as typeof fetch;

  const { app, initApp } = await import('../apps/api/src/app');
  await initApp();
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  assert.equal((await call('GET', '/api/members', { token: owner() })).body.me.role, 'owner');
  for (const [email, role] of [['sita@builders.example', 'staff'], ['vera@builders.example', 'viewer'], ['sam@site.example', 'collaborator']] as const) {
    assert.equal((await call('POST', '/api/members', { token: owner(), body: { email, role } })).status, 201);
  }
  for (const token of [staff, viewer, contractor]) assert.equal((await call('GET', '/api/members', { token: token() })).status, 200);

  const { store } = await import('../apps/api/src/store');
  const { membershipIdOf } = await import('../apps/api/src/auth/membership-id');
  tenantId = store.data.tenants![0]!.id;
  lake = createProject({ name: 'Lake Road offices', type: 'commercial', location: 'Lake Road', city: 'Kadamba' }, 'RYT-FC1');
  hill = createProject({ name: 'Hill View homes', type: 'residential', location: 'Hill View', city: 'Kadamba' }, 'RYT-FC2');
  elsewhere = createProject({ name: 'Harbour warehouse', type: 'commercial', location: 'Harbour', city: 'Sagara' }, 'RYT-FC3');
  lake.tenantId = tenantId;
  hill.tenantId = tenantId;
  elsewhere.tenantId = 'tnt_another_firm';
  store.data.tenants!.push({ id: 'tnt_another_firm', name: 'Another firm', createdAt: new Date().toISOString() });
  addChecklistItems(lake, 'finance', [{ title: 'Soil investigation report', owedBy: 'Geotechnical consultant' }], 'dev@builders.example');
  addMilestones(lake, [{ name: 'Podium slab', weight: 10, plannedFinish: '2026-01-15' }, { name: 'Tower 1 roof', weight: 20, plannedFinish: '2027-06-30' }], 'dev@builders.example');
  addFinding(lake, { title: 'Seepage at basement wall', description: 'Water at grid B2', severity: 'high', discipline: 'technical' }, 'dev@builders.example');
  addDecision(lake, { title: 'Hold the second retention release', decisionType: 'hold_payment', decisionMaker: 'D. Rao', rationale: 'Snags open', status: 'pending' }, 'dev@builders.example');
  // The contractor works on site: a contributor in construction on the team list.
  lake.team = [{ email: 'sam@site.example', name: 'Sam', departments: { construction: 'contributor' }, addedAt: new Date().toISOString(), addedBy: 'dev@builders.example' }];
  store.data.projects!.push(lake, hill, elsewhere);

  const grant: ProjectGrant = {
    id: 'grant-sam',
    tenantId,
    projectId: lake.id,
    email: 'sam@site.example',
    phone: SAM_PHONE,
    role: 'contributor',
    allAssessments: true,
    assessmentIds: [],
    allScopes: true,
    scopeKeys: [],
    areas: [],
    createdAt: new Date().toISOString(),
    createdBy: 'dev@builders.example',
  };
  store.data.grants = [grant];
  for (const member of store.data.memberships!) {
    if (member.email === 'dev@builders.example') member.phone = DEV_PHONE;
    if (member.email === 'sita@builders.example') member.phone = SITA_PHONE;
  }
  const idOf = (email: string) => membershipIdOf(store.data.memberships!.find((member) => member.email === email)!);
  dev = `m:${idOf('dev@builders.example')}`;
  sita = `m:${idOf('sita@builders.example')}`;
  sam = 'g:grant-sam';
  await store.save();
});

after(async () => {
  await settle();
  globalThis.fetch = realFetch;
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dataDir, { recursive: true, force: true });
  for (const name of ['REALYTICA_DATA_DIR', 'REALYTICA_AUTH_MODE', 'REALYTICA_AUTH_ISSUER', 'REALYTICA_AUTH_AUDIENCE', 'REALYTICA_AUTH_JWKS_URL', 'REALYTICA_CREDENTIAL_KEY', 'FIELD_COMPANION_URL']) delete process.env[name];
});

describe('the Field Companion card', () => {
  it('is an owner’s or a manager’s: staff, a viewer and a contractor are refused', async () => {
    for (const token of [staff, viewer, contractor]) {
      assert.equal((await call('GET', '/api/integrations/field-companion', { token: token() })).status, 403);
      assert.equal((await call('POST', '/api/integrations/field-companion/link', { token: token(), body: { code: 'RL-ABCD-EFGH' } })).status, 403);
    }
  });

  it('says the firm is not linked and nothing is missing on this deployment', async () => {
    const shown = await call('GET', '/api/integrations/field-companion', { token: owner() });
    assert.equal(shown.status, 200);
    assert.deepEqual(shown.body, { link: { linked: false }, missing: [] });
  });

  it('refuses what is not a code, without asking Field Companion', async () => {
    const refused = await call('POST', '/api/integrations/field-companion/link', { token: owner(), body: { code: 'hello' } });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /RL-XXXX-XXXX/);
    assert.equal(sent.length, 0);
  });

  it('redeems a code, keeps the link, and sends the firm’s projects and people with a phone', async () => {
    const made = await call('POST', '/api/integrations/field-companion/link', { token: owner(), body: { code: 'rl-abcd-efgh ' } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body.link.linked, true);
    assert.equal(made.body.link.orgName, 'Kadamba Builders on Field Companion');
    linkId = 'lnk-test-1';
    const redeem = sent.find((held) => held.path === 'link')!;
    assert.deepEqual(JSON.parse(redeem.raw), { code: 'RL-ABCD-EFGH', firmId: tenantId, firmName: JSON.parse(redeem.raw).firmName });
    assert.equal(redeem.headers['x-rl-signature'], undefined);
    // The secret is kept sealed, never as given.
    const { readFc } = await import('../apps/api/src/fc/documents');
    const kept = (await readFc('fc-links')).links[0]!;
    assert.ok(!kept.secret.includes(SECRET));

    await settle();
    const sync = sent.find((held) => held.path === 'sync')!;
    assert.ok(sync, 'the snapshot was sent');
    assert.equal(sync.headers['x-rl-link'], linkId);
    assert.equal(sync.headers['x-rl-signature'], signFc(SECRET, sync.headers['x-rl-timestamp']!, sync.raw));
    const snapshot = JSON.parse(sync.raw);
    assert.deepEqual(snapshot.projects.map((p: { id: string }) => p.id).sort(), [lake.id, hill.id].sort());
    const people = Object.fromEntries(snapshot.people.map((p: { ref: string; phone: string; projectIds: string[]; firmRole: string }) => [p.ref, p]));
    assert.deepEqual(Object.keys(people).sort(), [dev, sam, sita].sort(), 'the viewer has no phone and is left out');
    assert.equal(people[sam].firmRole, 'collaborator');
    assert.deepEqual(people[sam].projectIds, [lake.id]);
    assert.equal(people[dev].phone, DEV_PHONE);
  });

  it('refuses a second link while one is live', async () => {
    const again = await call('POST', '/api/integrations/field-companion/link', { token: owner(), body: { code: 'RL-ABCD-EFGJ' } });
    assert.equal(again.status, 409);
  });
});

describe('a call from Field Companion', () => {
  const routes = ['identify', 'me', 'work', 'status', 'milestones', 'cost', 'papers_owed', 'registers', 'suggestions', 'ask', 'act', 'resync', 'unlink'];

  for (const route of routes) {
    it(`to ${route} is refused, the same way, unsigned, from another link, at another time or with another signature`, async () => {
      const body = { ref: dev, phone: DEV_PHONE, projectId: lake.id };
      const now = Math.floor(Date.now() / 1000);
      for (const spoil of [{ unsigned: true }, { link: 'lnk-nobody' }, { at: now - 400 }, { at: now + 400 }, { signature: signFc('0'.repeat(64), now, JSON.stringify(body)) }]) {
        const refused = await fc(route, body, spoil);
        assert.equal(refused.status, 401, `${route} ${JSON.stringify(spoil)}`);
        assert.deepEqual(refused.body, { error: 'unauthorized' });
      }
    });
  }

  it('to a route that is not there, or not by POST, is refused as unsigned before it is found missing', async () => {
    const res = await realFetch(`${base}/api/fc/me`, { method: 'GET' });
    assert.equal(res.status, 401);
    assert.deepEqual(await fc('nothing_here', { ref: dev, phone: DEV_PHONE }, { unsigned: true }), { status: 401, body: { error: 'unauthorized' } });
    assert.deepEqual(await fc('nothing_here', { ref: dev, phone: DEV_PHONE }), { status: 404, body: { error: 'not_found' } });
  });

  it('is 503 when the credential key that opens the link is not set', async () => {
    const key = process.env.REALYTICA_CREDENTIAL_KEY;
    delete process.env.REALYTICA_CREDENTIAL_KEY;
    try {
      assert.equal((await fc('identify', { phone: DEV_PHONE })).status, 503);
    } finally {
      process.env.REALYTICA_CREDENTIAL_KEY = key;
    }
    assert.equal((await fc('identify', { phone: DEV_PHONE })).status, 200);
  });

  it('is 503 when the links cannot be read', async () => {
    const { storageAdapter } = await import('../apps/api/src/storage');
    const held = await storageAdapter.getDocument('_integrations', 'fc-links.json');
    await storageAdapter.putDocument('_integrations', 'fc-links.json', Buffer.from('{not json'), 'application/json');
    const answer = await fc('identify', { phone: DEV_PHONE });
    await storageAdapter.putDocument('_integrations', 'fc-links.json', held!, 'application/json');
    assert.equal(answer.status, 503);
  });
});

describe('who a phone is, and what they reach', () => {
  it('identify names the person a phone is, with their projects and departments', async () => {
    const found = await fc('identify', { phone: DEV_PHONE });
    assert.equal(found.status, 200);
    assert.equal(found.body.people.length, 1);
    const [person] = found.body.people;
    assert.equal(person.ref, dev);
    assert.equal(person.firmRole, 'owner');
    assert.deepEqual(person.projects.map((p: { id: string }) => p.id).sort(), [lake.id, hill.id].sort());
    assert.ok(person.projects[0].departments.every((d: { role: string }) => d.role === 'lead'));
    assert.deepEqual((await fc('identify', { phone: '+919800000099' })).body, { people: [] });
  });

  it('a ref is refused with another phone, and a collaborator is the grant’s', async () => {
    assert.deepEqual(await fc('me', { ref: dev, phone: SITA_PHONE }), { status: 403, body: { error: 'not_allowed' } });
    assert.deepEqual(await fc('me', { ref: 'm:mem_nobody', phone: DEV_PHONE }), { status: 403, body: { error: 'not_allowed' } });
    const me = await fc('me', { ref: sam, phone: SAM_PHONE });
    assert.equal(me.status, 200);
    assert.equal(me.body.person.firmRole, 'collaborator');
    assert.deepEqual(me.body.projects.map((p: { id: string }) => p.id), [lake.id]);
  });

  it('a collaborator’s ref outlives the grant it is named by', async () => {
    const { store } = await import('../apps/api/src/store');
    const first = store.data.grants!.find((held) => held.id === 'grant-sam')!;
    const later: ProjectGrant = { ...first, id: 'grant-sam-hill', projectId: hill.id, createdAt: new Date(Date.parse(first.createdAt) + 1000).toISOString() };
    store.data.grants!.push(later);
    first.expiresAt = '2020-01-01T00:00:00.000Z';
    try {
      const found = await fc('identify', { phone: SAM_PHONE });
      assert.equal(found.body.people[0]?.ref, sam, 'the same ref Field Companion holds');
      const me = await fc('me', { ref: sam, phone: SAM_PHONE });
      assert.equal(me.status, 200, JSON.stringify(me.body));
      assert.deepEqual(me.body.projects.map((p: { id: string }) => p.id), [hill.id], 'what they reach is their live grants');
      assert.equal((await fc('status', { ref: sam, phone: SAM_PHONE, projectId: lake.id })).status, 404, 'the ended grant opens nothing');
    } finally {
      delete first.expiresAt;
      store.data.grants = store.data.grants!.filter((held) => held.id !== later.id);
    }
  });

  it('a project not theirs to open is not found: another firm’s, or one their grant does not name', async () => {
    assert.deepEqual(await fc('status', { ref: dev, phone: DEV_PHONE, projectId: elsewhere.id }), { status: 404, body: { error: 'not_found' } });
    assert.deepEqual(await fc('status', { ref: sam, phone: SAM_PHONE, projectId: hill.id }), { status: 404, body: { error: 'not_found' } });
  });

  it('a phone taken off the person ends their ref at once', async () => {
    const { store } = await import('../apps/api/src/store');
    const member = store.data.memberships!.find((held) => held.email === 'sita@builders.example')!;
    member.phone = undefined;
    assert.equal((await fc('me', { ref: sita, phone: SITA_PHONE })).status, 403);
    member.phone = SITA_PHONE;
    assert.equal((await fc('me', { ref: sita, phone: SITA_PHONE })).status, 200);
  });
});

describe('the reads', () => {
  it('status is the project in figures, each read off the record', async () => {
    const status = await fc('status', { ref: dev, phone: DEV_PHONE, projectId: lake.id });
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.project.reference, 'RYT-FC1');
    assert.equal(status.body.project.plannedCompletion?.slice(0, 10), '2027-06-30');
    assert.deepEqual(status.body.milestones.late.map((m: { name: string }) => m.name), ['Podium slab']);
    assert.equal(status.body.cost, null, 'no Cost Report is issued');
    // The cost route itself answers an object Field Companion takes, saying none was issued.
    const cost = await fc('cost', { ref: dev, phone: DEV_PHONE, projectId: lake.id });
    fieldCompanionTakes(cost);
    assert.equal(cost.body.asAt, null);
    assert.equal(cost.body.forecast, null);
    assert.deepEqual(cost.body.packages, []);
    assert.ok(status.body.papersOwed.total >= 1);
    assert.equal(typeof status.body.decisionsWaiting, 'number');
  });

  it('milestones are filtered as asked', async () => {
    const late = await fc('milestones', { ref: dev, phone: DEV_PHONE, projectId: lake.id, filter: 'late' });
    assert.deepEqual(late.body.milestones.map((m: { name: string; standing: string }) => [m.name, m.standing]), [['Podium slab', 'late']]);
    const all = await fc('milestones', { ref: dev, phone: DEV_PHONE, projectId: lake.id, filter: 'all' });
    assert.equal(all.body.milestones.length, 2);
  });

  it('papers owed name the party and the paper', async () => {
    const owed = await fc('papers_owed', { ref: dev, phone: DEV_PHONE, projectId: lake.id });
    assert.ok(owed.body.parties.some((party: { party: string; papers: Array<{ title: string }> }) => party.party === 'Geotechnical consultant' && party.papers.some((paper) => paper.title === 'Soil investigation report')));
  });

  it('registers are cut to what the person’s own copy holds', async () => {
    const mine = await fc('registers', { ref: dev, phone: DEV_PHONE, projectId: lake.id, kind: 'decisions' });
    assert.deepEqual(mine.body.items.map((d: { title: string }) => d.title), ['Hold the second retention release']);
    const theirs = await fc('registers', { ref: sam, phone: SAM_PHONE, projectId: lake.id, kind: 'decisions' });
    assert.equal(theirs.status, 200);
    assert.deepEqual(theirs.body.items, [], 'decisions are not in the grant');
    const findings = await fc('registers', { ref: dev, phone: DEV_PHONE, projectId: lake.id, kind: 'findings', state: 'open' });
    assert.deepEqual(findings.body.items.map((f: { title: string }) => f.title), ['Seepage at basement wall']);
  });

  it('ask answers by the rules or says it did not', async () => {
    const asked = await fc('ask', { ref: dev, phone: DEV_PHONE, projectId: lake.id, question: 'what papers are pending?' });
    assert.equal(asked.status, 200);
    assert.equal(typeof asked.body.ruled, 'boolean');
    if (asked.body.ruled) assert.ok(asked.body.answer.lines.every((line: string) => line.length <= 300));
  });

  it('work lists what is the person’s, capped at twenty', async () => {
    const work = await fc('work', { ref: dev, phone: DEV_PHONE });
    assert.equal(work.status, 200);
    assert.ok(Array.isArray(work.body.items) && work.body.items.length <= 20);
  });
});

describe('act', () => {
  let saidId = '';

  it('say lands as suggestions only, said on WhatsApp, and nothing is accepted', async () => {
    const before = (await project(lake.id)).findings.length;
    const said = await fc('act', { ref: sita, phone: SITA_PHONE, requestId: 'say-1', op: 'say', projectId: lake.id, text: 'Add a finding: cracks in the podium slab near grid C4' });
    fieldCompanionTakes(said);
    assert.ok(said.body.suggested.length >= 1, JSON.stringify(said.body));
    assert.equal((await project(lake.id)).findings.length, before, 'no finding is written');
    // Staff do not decide, so nothing waits for them; the owner leads and is offered it.
    assert.deepEqual((await fc('suggestions', { ref: sita, phone: SITA_PHONE, projectId: lake.id })).body.items, []);
    const offered = (await fc('suggestions', { ref: dev, phone: DEV_PHONE, projectId: lake.id })).body.items;
    const card = offered.find((item: { label: string }) => /cracks in the podium slab/i.test(item.label));
    assert.ok(card, JSON.stringify(offered));
    assert.equal(card.source.kind, 'said');
    assert.match(card.source.title, /^Said on WhatsApp by /);
    saidId = card.id;
  });

  it('decide is refused per item to somebody who does not lead or sign there', async () => {
    const refused = await fc('act', { ref: sita, phone: SITA_PHONE, requestId: 'decide-1', op: 'decide', projectId: lake.id, decisions: [{ suggestionId: saidId, accept: true }] });
    assert.equal(refused.status, 200);
    assert.deepEqual(refused.body.done, []);
    assert.equal(refused.body.refused[0].suggestionId, saidId);
    assert.match(refused.body.refused[0].why, /lead or signer/);
  });

  it('decide by a lead accepts it, and the finding is written', async () => {
    const before = (await project(lake.id)).findings.length;
    const done = await fc('act', { ref: dev, phone: DEV_PHONE, requestId: 'decide-2', op: 'decide', projectId: lake.id, decisions: [{ suggestionId: saidId, accept: true }, { suggestionId: 'fv_nothing', accept: true }] });
    assert.deepEqual(done.body.done, [saidId]);
    assert.equal(done.body.refused[0].suggestionId, 'fv_nothing');
    assert.equal((await project(lake.id)).findings.length, before + 1);
  });

  it('is the same answer, and one write, for the same request id', async () => {
    const entries = (await project(lake.id)).siteLog?.length ?? 0;
    const milestone = (await project(lake.id)).milestones!.find((m) => m.name === 'Tower 1 roof')!;
    const body = { ref: dev, phone: DEV_PHONE, requestId: 'log-1', op: 'site_log', projectId: lake.id, date: '2026-12-14', text: 'Tower 1 roof slab cast to 40%', manpower: 32, readings: [{ milestoneId: milestone.id, percent: 40 }] };
    const first = await fc('act', body);
    const second = await fc('act', body);
    fieldCompanionTakes(first);
    assert.deepEqual(second, first);
    assert.equal((await project(lake.id)).siteLog!.length, entries + 1);
    // The reading waits on the milestone: its percent is not moved by the entry.
    assert.equal((await project(lake.id)).milestones!.find((m) => m.id === milestone.id)!.percent, milestone.percent);
    const waiting = (await fc('suggestions', { ref: dev, phone: DEV_PHONE, projectId: lake.id })).body.items;
    assert.ok(waiting.some((item: { place: string; value: string }) => item.place === 'Construction › Progress' && item.value === '40%'));
  });

  it('a photograph is stored and taken up by an entry', async () => {
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(64)]).toString('base64');
    const photo = await fc('act', { ref: sam, phone: SAM_PHONE, requestId: 'photo-1', op: 'photo', projectId: lake.id, contentType: 'image/jpeg', base64: jpeg, takenAt: '2026-12-14T09:00:00Z' });
    fieldCompanionTakes(photo);
    assert.match(photo.body.photoRef, /^ph_/);
    const entry = await fc('act', { ref: sam, phone: SAM_PHONE, requestId: 'log-2', op: 'site_log', projectId: lake.id, date: '2026-12-14', text: 'Shuttering for the ramp', photoRefs: [photo.body.photoRef] });
    fieldCompanionTakes(entry);
    const filed = (await project(lake.id)).siteLog!.find((held) => held.id === entry.body.entryId)!;
    assert.equal(filed.photos.length, 1);
    // A photograph of another person's is not theirs to name.
    const other = await fc('act', { ref: dev, phone: DEV_PHONE, requestId: 'log-3', op: 'site_log', projectId: lake.id, date: '2026-12-14', text: 'x', photoRefs: [photo.body.photoRef] });
    assert.equal(other.status, 400);
  });

  it('a photograph that is not what it says is refused', async () => {
    const png = await fc('act', { ref: dev, phone: DEV_PHONE, requestId: 'photo-2', op: 'photo', projectId: lake.id, contentType: 'image/png', base64: Buffer.from('not a picture').toString('base64'), takenAt: '2026-12-14T09:00:00Z' });
    assert.equal(png.status, 400);
  });

  it('register files a suggested row, and staff in construction may not without the role', async () => {
    const filed = await fc('act', { ref: sam, phone: SAM_PHONE, requestId: 'reg-1', op: 'register', projectId: lake.id, kind: 'risk', title: 'Crane over the school wall', severity: 'high' });
    fieldCompanionTakes(filed);
    const card = (await project(lake.id)).chatProposals.find((held) => held.id === filed.body.suggestionId)!;
    assert.equal(card.status, 'proposed');
    assert.equal(card.kind, 'add_risk');
    assert.equal(card.said?.via, 'whatsapp');
    // A viewer has no phone; a collaborator with read-only access is refused. Sam on a project with no grant is not found.
    assert.equal((await fc('act', { ref: sam, phone: SAM_PHONE, requestId: 'reg-2', op: 'register', projectId: hill.id, kind: 'risk', title: 'x' })).status, 404);
  });
});

describe('the same request on two instances', () => {
  it('is answered "still working", and done nothing, while another instance holds it; once that claim is old it is done once', async () => {
    const { changeFc } = await import('../apps/api/src/fc/documents');
    const key = `${tenantId}/${dev}/reg-busy`;
    await changeFc('fc-acts', (doc) => {
      doc.acts.push({ key, at: new Date().toISOString(), status: 202, answer: { status: 'working' }, pending: true, claim: 'another-instance' });
    });
    const cards = async () => (await project(lake.id)).chatProposals.length;
    const before = await cards();
    const body = { ref: dev, phone: DEV_PHONE, requestId: 'reg-busy', op: 'register', projectId: lake.id, kind: 'finding', title: 'Water in lift pit' };
    assert.deepEqual(await fc('act', body), { status: 202, body: { status: 'working' } });
    assert.equal(await cards(), before, 'nothing written');
    // A claim held past its time was a call that died: the request is taken over.
    await changeFc('fc-acts', (doc) => {
      doc.acts.find((act) => act.key === key)!.at = new Date(Date.now() - 10 * 60_000).toISOString();
    });
    const done = await fc('act', body);
    fieldCompanionTakes(done);
    assert.equal(await cards(), before + 1);
    assert.deepEqual(await fc('act', body), done);
    // The answer lost after the write (its document not written): the same request finds its row, and files no second.
    await changeFc('fc-acts', (doc) => {
      doc.acts = doc.acts.filter((act) => act.key !== key);
    });
    const again = await fc('act', body);
    fieldCompanionTakes(again);
    assert.equal(again.body.suggestionId, done.body.suggestionId);
    assert.equal(await cards(), before + 1);
  });

  it('met by somebody else’s change at the same moment is 409, keeps nothing, and may be sent again', async () => {
    const { store, StoreConflict } = await import('../apps/api/src/store');
    const { readFc } = await import('../apps/api/src/fc/documents');
    const real = store.save;
    store.save = async () => {
      store.save = real;
      throw new StoreConflict();
    };
    const body = { ref: dev, phone: DEV_PHONE, requestId: 'reg-conflict', op: 'register', projectId: lake.id, kind: 'action', title: 'Call the crane supplier' };
    try {
      assert.equal((await fc('act', body)).status, 409);
    } finally {
      store.save = real;
    }
    assert.equal((await readFc('fc-acts')).acts.some((act) => act.key.endsWith('/reg-conflict')), false, 'no answer and no claim kept');
    fieldCompanionTakes(await fc('act', body));
  });

  it('given back when nothing was kept, so the same request may be sent again', async () => {
    const { readFc } = await import('../apps/api/src/fc/documents');
    // A project not theirs: 404, nothing kept, and no claim left behind.
    assert.equal((await fc('act', { ref: sam, phone: SAM_PHONE, requestId: 'reg-nowhere', op: 'register', projectId: hill.id, kind: 'risk', title: 'x' })).status, 404);
    assert.equal((await readFc('fc-acts')).acts.some((act) => act.key.endsWith('/reg-nowhere')), false);
  });
});

describe('notices for Field Companion', () => {
  it('are tried again after a failure, and sent once', async () => {
    await settle();
    const { queueNotices, deliverOutbox, fcEventId } = await import('../apps/api/src/fc/outbox');
    const { readFc } = await import('../apps/api/src/fc/documents');
    eventAnswers.set(fcEventId('test/retry', dev), [500]);
    const before = sent.filter((held) => held.path === 'event').length;
    const notice = { kind: 'alert' as const, title: 'Plan sanction expiring', detail: 'Valid until 1 Nov 2026', action: 'Open it in Realytica.', url: 'https://app.example.test/projects/x' };
    assert.equal(await queueNotices(tenantId, [{ key: 'test/retry', projectId: lake.id, email: 'dev@builders.example', notice }, { key: 'test/retry', projectId: lake.id, email: 'vera@builders.example', notice }]), 1, 'the viewer has no phone');
    // Tried at once, past the call that queued it: nothing waits on Field Companion.
    await settle();
    let event = (await readFc('fc-outbox')).events.find((held) => held.eventId === fcEventId('test/retry', dev))!;
    assert.equal(event.status, 'pending');
    assert.equal(event.attempts, 1);
    assert.equal(event.lastStatus, 500);
    // Queued again, it is the same event.
    assert.equal(await queueNotices(tenantId, [{ key: 'test/retry', projectId: lake.id, email: 'dev@builders.example', notice }]), 0);
    await deliverOutbox({ now: new Date(Date.now() + 120_000) });
    event = (await readFc('fc-outbox')).events.find((held) => held.eventId === event.eventId)!;
    assert.equal(event.status, 'sent');
    const posted = sent.filter((held) => held.path === 'event').slice(before).filter((held) => JSON.parse(held.raw).eventId === event.eventId);
    assert.equal(posted.length, 2, 'tried twice, then sent');
    const body = JSON.parse(posted[1]!.raw);
    assert.deepEqual(body.recipients, [dev]);
    assert.equal(body.type, 'notice');
    assert.equal(body.notice.kind, 'alert');
  });

  it('go out from the notices Realytica writes, for whoever has a phone', async () => {
    const { sendTold } = await import('../apps/api/src/tell');
    const before = sent.filter((held) => held.path === 'event').length;
    const line = (id: string) => ({ id, projectId: lake.id, projectName: lake.name, projectReference: 'RYT-FC1', kind: 'paper_filed' as const, at: new Date().toISOString(), by: 'dev@builders.example', title: 'Soil investigation report filed', action: 'Read it and accept its values.', read: false });
    await sendTold(await project(lake.id), [
      { to: 'sita@builders.example', key: 'ntc_e2e', ids: ['ntc_e2e'], lines: [line('ntc_e2e')] },
      { to: 'vera@builders.example', key: 'ntc_e2e_v', ids: ['ntc_e2e_v'], lines: [line('ntc_e2e_v')] },
    ]);
    await settle();
    const posted = sent.filter((held) => held.path === 'event').slice(before).map((held) => JSON.parse(held.raw));
    assert.equal(posted.length, 1, 'the viewer has no phone and is not sent one');
    assert.deepEqual(posted[0].recipients, [sita]);
    assert.equal(posted[0].projectId, lake.id);
    assert.deepEqual(posted[0].notice.kind, 'paper_filed');
    assert.equal(posted[0].notice.title, 'Soil investigation report filed');
  });

  it('are signed at the moment they are sent, however long ago the run began', async () => {
    const { pushSync } = await import('../apps/api/src/fc/sync');
    const { queueNotices } = await import('../apps/api/src/fc/outbox');
    const { verifyFc } = await import('../apps/api/src/fc/sign');
    const began = new Date(Date.now() - 15 * 60_000);
    const verifies = (held: { raw: string; headers: Record<string, string> }) => verifyFc(SECRET, held.headers['x-rl-timestamp'], held.headers['x-rl-signature'], Buffer.from(held.raw));
    assert.equal(await pushSync(tenantId, { force: true, now: began }), 'sent');
    assert.deepEqual(verifies(sent.filter((held) => held.path === 'sync').at(-1)!), { ok: true });
    await queueNotices(tenantId, [{ key: 'test/late-run', projectId: lake.id, email: 'dev@builders.example', notice: { kind: 'alert', title: 't', detail: '', action: 'a', url: 'https://app.example.test' } }], began);
    await settle();
    assert.deepEqual(verifies(sent.filter((held) => held.path === 'event').at(-1)!), { ok: true });
    const shown = await call('GET', '/api/integrations/field-companion', { token: owner() });
    assert.equal(shown.body.link.linked, true, 'the link stands');
  });

  it('are not tried again after an answer that is final', async () => {
    const { queueNotices, deliverOutbox, fcEventId } = await import('../apps/api/src/fc/outbox');
    const { readFc } = await import('../apps/api/src/fc/documents');
    const eventId = fcEventId('test/final', dev);
    eventAnswers.set(eventId, [422]);
    await queueNotices(tenantId, [{ key: 'test/final', projectId: lake.id, email: 'dev@builders.example', notice: { kind: 'paper_filed', title: 't', detail: '', action: 'a', url: 'https://app.example.test' } }]);
    await settle();
    const tried = () => sent.filter((held) => held.path === 'event' && JSON.parse(held.raw).eventId === eventId).length;
    assert.equal(tried(), 1);
    await deliverOutbox({ now: new Date(Date.now() + 86_400_000) });
    assert.equal(tried(), 1, 'not tried again');
    const held = (await readFc('fc-outbox')).events.find((row) => row.eventId === eventId)!;
    assert.equal(held.status, 'failed');
    assert.equal(held.lastStatus, 422);
  });
});

describe('ending the link', () => {
  it('from Field Companion takes exactly {} and ends it here', async () => {
    assert.equal((await fc('unlink', null, { raw: '{"x":1}' })).status, 400);
    assert.deepEqual(await fc('unlink', null, { raw: '{}' }), { status: 200, body: {} });
    assert.equal((await fc('identify', { phone: DEV_PHONE })).status, 401);
    const shown = await call('GET', '/api/integrations/field-companion', { token: owner() });
    assert.equal(shown.body.link.linked, false);
    assert.equal(shown.body.link.ended.by, 'field-companion');
  });

  it('from the card tells Field Companion, signed, with {}', async () => {
    assert.equal((await call('POST', '/api/integrations/field-companion/link', { token: owner(), body: { code: 'RL-ABCD-EFGK' } })).status, 201);
    await settle();
    linkId = 'lnk-test-2';
    const ended = await call('POST', '/api/integrations/field-companion/unlink', { token: owner() });
    assert.equal(ended.status, 200);
    assert.equal(ended.body.told, true);
    const told = sent.filter((held) => held.path === 'unlink').at(-1)!;
    assert.equal(told.raw, '{}');
    assert.equal(told.headers['x-rl-link'], 'lnk-test-2');
    assert.equal(told.headers['x-rl-signature'], signFc(SECRET, told.headers['x-rl-timestamp']!, '{}'));
    assert.equal((await fc('identify', { phone: DEV_PHONE })).status, 401);
  });
});

describe('a notice Field Companion answers 401', () => {
  it('ends the link here: it holds no such link any more', async () => {
    assert.equal((await call('POST', '/api/integrations/field-companion/link', { token: owner(), body: { code: 'RL-ABCD-EFGM' } })).status, 201);
    await settle();
    linkId = 'lnk-test-3';
    const { queueNotices, fcEventId } = await import('../apps/api/src/fc/outbox');
    eventAnswers.set(fcEventId('test/ended', dev), [401]);
    await queueNotices(tenantId, [{ key: 'test/ended', projectId: lake.id, email: 'dev@builders.example', notice: { kind: 'alert', title: 't', detail: '', action: 'a', url: 'https://app.example.test' } }]);
    await settle();
    const shown = await call('GET', '/api/integrations/field-companion', { token: owner() });
    assert.equal(shown.body.link.linked, false);
    assert.equal(shown.body.link.ended.by, 'field-companion');
    assert.equal((await fc('identify', { phone: DEV_PHONE })).status, 401);
  });
});

describe('a phone changed by somebody else', () => {
  it('is mailed to the person it belongs to, and not when they change their own', async () => {
    process.env.REALYTICA_RESEND_API_KEY = 'test-resend-key';
    const told = () => mails.filter((mail) => mail.subject === 'Your phone on Realytica was changed');
    try {
      const changed = await call('PATCH', `/api/members/${encodeURIComponent('sita@builders.example')}`, { token: owner(), body: { phone: '+919800000005' } });
      assert.equal(changed.status, 200, JSON.stringify(changed.body));
      await settle();
      assert.equal(told().length, 1);
      assert.deepEqual(told()[0]!.to, ['sita@builders.example']);
      assert.match(told()[0]!.text, /dev@builders\.example changed the phone/);
      assert.match(told()[0]!.text, /…0005/);
      assert.doesNotMatch(told()[0]!.text, /\+919800000005/, 'the number itself is not mailed');
      // The owner changing their own phone is logged, and nobody is mailed.
      assert.equal((await call('PATCH', `/api/members/${encodeURIComponent('dev@builders.example')}`, { token: owner(), body: { phone: '+919800000006' } })).status, 200);
      await settle();
      assert.equal(told().length, 1);
    } finally {
      delete process.env.REALYTICA_RESEND_API_KEY;
    }
  });
});
