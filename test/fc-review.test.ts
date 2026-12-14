/**
 * The Field Companion link, after the review of 14 December: who reaches a
 * firm over WhatsApp once they are out of it, who may write there, and what
 * the routes tell whom. Over real HTTP, with Field Companion a stub at an
 * invented address; nothing leaves the machine.
 *
 * Six people, all invented: the owner, a viewer who is still a lead on the
 * project's team list, and four collaborators working from grants (one who
 * contributes, one with read-only access, one who is about to be removed,
 * and one for whatever a test needs to change). Phones are fake.
 */

import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { addMilestones, createProject, type DdProject, type ProjectGrant } from '@realytica/shared';
import { signFc } from '../apps/api/src/fc/sign';

const JWKS_URL = 'https://example.test/jwks-fc-review';
const ISSUER = 'https://securetoken.google.com/realytica-fc-review';
const AUDIENCE = 'realytica-fc-review';
const FC = 'https://fc-review.example.test';
const SECRET = 'e'.repeat(64);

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

/** What the stub Field Companion was sent, and what it answers next, by route, in turn; 200 once they run out. */
const sent: Array<{ path: string; raw: string; headers: Record<string, string> }> = [];
const answers = new Map<string, number[]>();
/** Run as a call reaches the stub, before it answers: what happens elsewhere while the call is in flight. */
let inFlight: ((route: string) => Promise<void>) | undefined;
let links = 0;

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

/** A call from Field Companion, signed as the contract says. */
async function fc(route: string, body: unknown): Promise<{ status: number; body: any }> {
  const raw = JSON.stringify(body);
  const at = Math.floor(Date.now() / 1000);
  const res = await realFetch(`${base}/api/fc/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-rl-link': linkId, 'x-rl-timestamp': String(at), 'x-rl-signature': signFc(SECRET, at, raw) },
    body: raw,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

const owner = () => tokenFor('sub-asha', 'asha@firm.example');
const contractor = () => tokenFor('sub-sam', 'sam@site.example');

const ASHA = '+919800000000';
const VERA = '+919800000011';
const SAM = '+919800000012';
const RITA = '+919800000013';
const GUS = '+919800000014';

let tenantId = '';
let lake: DdProject;
let asha = '';
let vera = '';

async function settle(): Promise<void> {
  const { afterReplyWorkDone } = await import('../apps/api/src/runs/background');
  await afterReplyWorkDone();
}

async function project(id: string): Promise<DdProject> {
  const { store } = await import('../apps/api/src/store');
  return store.data.projects!.find((held) => held.id === id)!;
}

function grantOf(id: string, email: string, phone: string, role: ProjectGrant['role'], projectId: string): ProjectGrant {
  return { id, tenantId, projectId, email, phone, role, allAssessments: true, assessmentIds: [], allScopes: true, scopeKeys: [], areas: [], createdAt: new Date().toISOString(), createdBy: 'asha@firm.example' };
}

before(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'realytica-fc-review-'));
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
        return new Response(JSON.stringify({ linkId: `lnk-review-${links}`, orgName: 'Firm on Field Companion', secret: SECRET }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (inFlight) await inFlight(route);
      const status = answers.get(route)?.shift() ?? 200;
      if (status === 0) throw new TypeError('fetch failed');
      return new Response('{}', { status });
    }
    throw new Error(`this test has no network: ${url}`);
  }) as typeof fetch;

  const { app, initApp } = await import('../apps/api/src/app');
  await initApp();
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  assert.equal((await call('GET', '/api/members', { token: owner() })).body.me.role, 'owner');
  for (const [email, role] of [['vera@firm.example', 'viewer'], ['sam@site.example', 'collaborator'], ['rita@site.example', 'collaborator'], ['gus@site.example', 'collaborator']] as const) {
    assert.equal((await call('POST', '/api/members', { token: owner(), body: { email, role } })).status, 201);
  }

  const { store } = await import('../apps/api/src/store');
  const { membershipIdOf } = await import('../apps/api/src/auth/membership-id');
  tenantId = store.data.tenants![0]!.id;
  lake = createProject({ name: 'Lake Road offices', type: 'commercial', location: 'Lake Road', city: 'Kadamba' }, 'RYT-RV1');
  lake.tenantId = tenantId;
  addMilestones(lake, [{ name: 'Podium slab', weight: 10, plannedFinish: '2026-01-15' }], 'asha@firm.example');
  const at = new Date().toISOString();
  // A stale team list: the viewer and the read-only collaborator are still named construction leads on it.
  lake.team = [
    { email: 'vera@firm.example', name: 'Vera', departments: { construction: 'lead' }, addedAt: at, addedBy: 'asha@firm.example' },
    { email: 'rita@site.example', name: 'Rita', departments: { construction: 'lead' }, addedAt: at, addedBy: 'asha@firm.example' },
    { email: 'sam@site.example', name: 'Sam', departments: { construction: 'contributor' }, addedAt: at, addedBy: 'asha@firm.example' },
    { email: 'gus@site.example', name: 'Gus', departments: { construction: 'contributor' }, addedAt: at, addedBy: 'asha@firm.example' },
  ];
  store.data.projects!.push(lake);
  store.data.grants = [
    grantOf('grant-sam', 'sam@site.example', SAM, 'contributor', lake.id),
    grantOf('grant-rita', 'rita@site.example', RITA, 'reviewer', lake.id),
    grantOf('grant-gus', 'gus@site.example', GUS, 'contributor', lake.id),
  ];
  for (const member of store.data.memberships!) {
    if (member.email === 'asha@firm.example') member.phone = ASHA;
    if (member.email === 'vera@firm.example') member.phone = VERA;
  }
  const idOf = (email: string) => membershipIdOf(store.data.memberships!.find((member) => member.email === email)!);
  asha = `m:${idOf('asha@firm.example')}`;
  vera = `m:${idOf('vera@firm.example')}`;
  await store.save();

  const made = await call('POST', '/api/integrations/field-companion/link', { token: owner(), body: { code: 'RL-ABCD-EFGH' } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  linkId = 'lnk-review-1';
  await settle();
});

after(async () => {
  await settle();
  globalThis.fetch = realFetch;
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dataDir, { recursive: true, force: true });
  for (const name of ['REALYTICA_DATA_DIR', 'REALYTICA_AUTH_MODE', 'REALYTICA_AUTH_ISSUER', 'REALYTICA_AUTH_AUDIENCE', 'REALYTICA_AUTH_JWKS_URL', 'REALYTICA_CREDENTIAL_KEY', 'FIELD_COMPANION_URL']) delete process.env[name];
});

describe('RLSEC-2: somebody taken out of the firm', () => {
  it('loses WhatsApp at once, and their grants end with the membership', async () => {
    const gus = 'g:grant-gus';
    assert.equal((await fc('me', { ref: gus, phone: GUS })).status, 200, 'reaches the project before');
    const removed = await call('DELETE', `/api/members/${encodeURIComponent('gus@site.example')}`, { token: owner() });
    assert.equal(removed.status, 204);

    assert.deepEqual(await fc('me', { ref: gus, phone: GUS }), { status: 403, body: { error: 'not_allowed' } });
    assert.deepEqual((await fc('identify', { phone: GUS })).body, { people: [] });
    const filed = await fc('act', { ref: gus, phone: GUS, requestId: 'gus-log', op: 'site_log', projectId: lake.id, date: '2026-12-14', text: 'Still here' });
    assert.equal(filed.status, 403);
    assert.equal((await project(lake.id)).siteLog?.some((entry) => entry.workDone === 'Still here') ?? false, false);

    const { store } = await import('../apps/api/src/store');
    const grant = store.data.grants!.find((held) => held.id === 'grant-gus')!;
    assert.ok(grant.expiresAt && Date.parse(grant.expiresAt) <= Date.now(), 'the grant is ended, and kept on record');
    const { syncSnapshot } = await import('../apps/api/src/fc/sync');
    assert.equal(syncSnapshot(tenantId).people.some((person) => person.ref === gus), false, 'Field Companion is not sent them');
  });

  it('a grant left with no membership names nobody', async () => {
    const { store } = await import('../apps/api/src/store');
    store.data.grants!.push(grantOf('grant-ghost', 'ghost@site.example', '+919800000019', 'contributor', lake.id));
    try {
      assert.deepEqual((await fc('identify', { phone: '+919800000019' })).body, { people: [] });
      assert.equal((await fc('me', { ref: 'g:grant-ghost', phone: '+919800000019' })).status, 403);
    } finally {
      store.data.grants = store.data.grants!.filter((held) => held.id !== 'grant-ghost');
    }
  });
});

describe('RLSEC-1 and XR-10: the web’s write gate, on WhatsApp too', () => {
  const rita = 'g:grant-rita';
  const sam = 'g:grant-sam';
  const jpeg = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(32)]).toString('base64');

  it('a viewer, and a read-only grant, file nothing, though a stale team list names them leads', async () => {
    for (const [ref, phone] of [[vera, VERA], [rita, RITA]] as const) {
      const ops = [
        { op: 'site_log', date: '2026-12-14', text: 'Slab poured' },
        { op: 'register', kind: 'finding', title: 'Crack at grid C4' },
        { op: 'photo', contentType: 'image/jpeg', base64: jpeg(), takenAt: '2026-12-14T09:00:00Z' },
        { op: 'decide', decisions: [{ suggestionId: 'fv_any', accept: true }] },
        { op: 'say', text: 'Add a finding: cracks in the podium slab' },
      ];
      for (const [n, op] of ops.entries()) {
        const refused = await fc('act', { ref, phone, requestId: `gate-${ref}-${n}`, projectId: lake.id, ...op });
        assert.equal(refused.status, 403, `${ref} ${op.op}: ${JSON.stringify(refused.body)}`);
      }
    }
    // A contributor's grant still files.
    assert.equal((await fc('act', { ref: sam, phone: SAM, requestId: 'gate-sam', op: 'site_log', projectId: lake.id, date: '2026-12-14', text: 'Shuttering for the ramp' })).status, 200);
  });

  it('me and identify show them as viewers in every department, so Field Companion offers them nothing to file', async () => {
    for (const [ref, phone] of [[vera, VERA], [rita, RITA]] as const) {
      const me = await fc('me', { ref, phone });
      assert.equal(me.status, 200);
      const departments = me.body.projects.find((p: { id: string }) => p.id === lake.id).departments as Array<{ department: string; role: string }>;
      assert.ok(departments.length > 0);
      assert.ok(departments.every((d) => d.role === 'viewer'), JSON.stringify(departments));
      const found = await fc('identify', { phone });
      assert.ok(found.body.people[0].projects[0].departments.every((d: { role: string }) => d.role === 'viewer'));
    }
    const owner = await fc('me', { ref: asha, phone: ASHA });
    assert.ok(owner.body.projects[0].departments.some((d: { role: string }) => d.role === 'lead'));
    const contributor = await fc('me', { ref: sam, phone: SAM });
    assert.ok(contributor.body.projects[0].departments.some((d: { department: string; role: string }) => d.department === 'construction' && d.role === 'contributor'));
  });

  it('nothing waits for them, and the daily notice of what waits goes to those who may accept it', async () => {
    const filed = await fc('act', { ref: sam, phone: SAM, requestId: 'gate-row', op: 'register', projectId: lake.id, kind: 'risk', title: 'Crane over the school wall' });
    assert.equal(filed.status, 200, JSON.stringify(filed.body));
    await settle();
    for (const [ref, phone] of [[vera, VERA], [rita, RITA]] as const) {
      assert.deepEqual((await fc('suggestions', { ref, phone, projectId: lake.id })).body.items, []);
      assert.equal((await fc('status', { ref, phone, projectId: lake.id })).body.suggestionsWaiting, 0);
    }
    assert.ok((await fc('suggestions', { ref: asha, phone: ASHA, projectId: lake.id })).body.items.length >= 1);

    const before = sent.length;
    const { queueDailyWaiting } = await import('../apps/api/src/fc/waiting');
    await queueDailyWaiting(new Date());
    await settle();
    const told = sent.slice(before).filter((held) => held.path === 'event').map((held) => JSON.parse(held.raw) as { recipients: string[]; notice: { kind: string } });
    const recipients = told.filter((event) => event.notice.kind === 'suggestions_waiting').flatMap((event) => event.recipients);
    assert.ok(recipients.includes(asha), JSON.stringify(recipients));
    assert.ok(!recipients.includes(vera) && !recipients.includes(rita), JSON.stringify(recipients));
  });
});

describe('RLSEC-4: the member list', () => {
  it('gives an admin every phone, and anybody else only their own', async () => {
    const byOwner = (await call('GET', '/api/members', { token: owner() })).body.members as Array<{ email: string; phone?: string }>;
    assert.equal(byOwner.find((m) => m.email === 'vera@firm.example')?.phone, VERA);
    assert.equal(byOwner.find((m) => m.email === 'asha@firm.example')?.phone, ASHA);

    const { store } = await import('../apps/api/src/store');
    store.data.memberships!.find((m) => m.email === 'sam@site.example')!.phone = SAM;
    await store.save();
    for (const [token, own, phone] of [[contractor(), 'sam@site.example', SAM], [tokenFor('sub-vera', 'vera@firm.example'), 'vera@firm.example', VERA]] as const) {
      const listed = await call('GET', '/api/members', { token });
      assert.equal(listed.status, 200);
      const members = listed.body.members as Array<{ email: string; phone?: string }>;
      assert.ok(members.length > 1, 'the roster is still theirs to read');
      assert.deepEqual(members.filter((m) => m.phone).map((m) => [m.email, m.phone]), [[own, phone]]);
    }
    // The project's people, phones and all, are the firm's own: a collaborator is not answered.
    assert.equal((await call('GET', `/api/projects/${lake.id}/people`, { token: contractor() })).status, 404);
  });
});

describe('RLSEC-6: a 401 about a link that has ended', () => {
  it('ends that link only, never the one the firm made since', async () => {
    const { pushSync } = await import('../apps/api/src/fc/sync');
    const { changeFc, liveLinkOf } = await import('../apps/api/src/fc/documents');
    const old = (await liveLinkOf(tenantId))!;
    // While the snapshot is on its way, the firm unlinks and links again; Field Companion then answers 401 for the old link.
    inFlight = async (route) => {
      if (route !== 'sync') return;
      inFlight = undefined;
      await changeFc('fc-links', (held) => {
        const live = held.links.find((row) => row.linkId === old.linkId)!;
        live.endedAt = new Date().toISOString();
        live.endedBy = 'asha@firm.example';
        held.links.push({ ...old, linkId: 'lnk-review-relinked', linkedAt: new Date().toISOString(), endedAt: undefined, endedBy: undefined });
      });
    };
    answers.set('sync', [401]);
    try {
      assert.equal(await pushSync(tenantId, { force: true }), 'ended');
    } finally {
      inFlight = undefined;
      answers.delete('sync');
    }
    assert.equal((await liveLinkOf(tenantId))?.linkId, 'lnk-review-relinked', 'the new link stands');
    linkId = 'lnk-review-relinked';
    assert.equal((await fc('me', { ref: asha, phone: ASHA })).status, 200);
  });
});

describe('XR-11: a link code as a person types it', () => {
  it('is read as Field Companion reads it', async () => {
    const { linkCodeOf } = await import('../apps/api/src/fc/link');
    assert.equal(linkCodeOf('RL-ABCD-EFGH'), 'RL-ABCD-EFGH');
    assert.equal(linkCodeOf(' rl abcd efgh '), 'RL-ABCD-EFGH');
    assert.equal(linkCodeOf('RLABCDEFGH'), 'RL-ABCD-EFGH', 'without dashes');
    assert.equal(linkCodeOf('ABCDEFGH'), 'RL-ABCD-EFGH', 'without the prefix');
    assert.equal(linkCodeOf('RL-OOOO-IIII'), 'RL-0000-1111', 'O read as 0, I as 1');
    assert.equal(linkCodeOf('rl-ab1l-efgh'), 'RL-AB11-EFGH', 'L read as 1, after the prefix is off');
    assert.equal(linkCodeOf('hello'), undefined);
    assert.equal(linkCodeOf('RL-ABCD-EFGU'), undefined, 'U is no symbol');
    assert.equal(linkCodeOf('RL-ABC'), undefined);
  });
});

describe('A-1 and XR-5: the same act done again, its answer lost', () => {
  const said = (requestId: string, text = 'Add a finding: water seeping at the lift pit wall') => ({ ref: asha, phone: ASHA, requestId, op: 'say', projectId: lake.id, text });
  const forget = async (requestId: string) => {
    const { changeFc } = await import('../apps/api/src/fc/documents');
    await changeFc('fc-acts', (doc) => {
      doc.acts = doc.acts.filter((act) => !act.key.endsWith(`/${requestId}`));
    });
  };
  const counts = async () => {
    const held = await project(lake.id);
    return { cards: held.chatProposals.length, turns: held.conversation.length };
  };

  it('say, done again after its answer was lost, answers the same and suggests nothing twice', async () => {
    const first = await fc('act', said('say-again'));
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.ok(first.body.suggested.length >= 1);
    const after = await counts();
    await forget('say-again');
    const again = await fc('act', said('say-again'));
    assert.deepEqual(again, first);
    assert.deepEqual(await counts(), after, 'no second turn, no second suggestion');
    // Its mark is the firm's: a grant's copy of the project does not carry it.
    const { projectView } = await import('@realytica/shared');
    const { store } = await import('../apps/api/src/store');
    const grant = store.data.grants!.find((held) => held.id === 'grant-sam')!;
    assert.ok((await project(lake.id)).fcActs?.length);
    assert.equal(projectView(await project(lake.id), { kind: 'granted', grant, email: grant.email }).project.fcActs, undefined);
  });

  it('decide, done again after its answer was lost, answers what it decided, not that everything was refused', async () => {
    const waiting = (await fc('suggestions', { ref: asha, phone: ASHA, projectId: lake.id })).body.items as Array<{ id: string }>;
    assert.ok(waiting.length >= 1);
    const body = { ref: asha, phone: ASHA, requestId: 'decide-again', op: 'decide', projectId: lake.id, decisions: [{ suggestionId: waiting[0]!.id, accept: true }] };
    const first = await fc('act', body);
    assert.deepEqual(first.body.done, [waiting[0]!.id]);
    await forget('decide-again');
    assert.deepEqual(await fc('act', body), first);
  });

  it('written while the save was refused elsewhere, it is answered and kept, and the same request is that answer', async () => {
    const { store, StoreConflict } = await import('../apps/api/src/store');
    const real = store.save.bind(store);
    store.save = async () => {
      await real();
      store.save = real;
      throw new StoreConflict(undefined, { projects: ['prj_somebody_elses'], workspace: true });
    };
    let first: { status: number; body: any };
    try {
      first = await fc('act', said('say-elsewhere', 'Add a finding: honeycombing on the column at grid D2'));
    } finally {
      store.save = real;
    }
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const after = await counts();
    assert.deepEqual(await fc('act', said('say-elsewhere', 'Add a finding: honeycombing on the column at grid D2')), first);
    assert.deepEqual(await counts(), after);
  });

  it('its answer not kept, it is answered all the same, and done once when the claim lapses', async () => {
    const { store } = await import('../apps/api/src/store');
    const { storageAdapter } = await import('../apps/api/src/storage');
    const { StorageConflict } = await import('../apps/api/src/storage/types');
    const { changeFc } = await import('../apps/api/src/fc/documents');
    const realSave = store.save.bind(store);
    const realPut = storageAdapter.putDocumentIf.bind(storageAdapter);
    let busy = false;
    storageAdapter.putDocumentIf = async (...args: Parameters<typeof realPut>) => {
      if (busy && args[1] === 'fc-acts.json') throw new StorageConflict('fc-acts.json');
      return realPut(...args);
    };
    store.save = async () => {
      await realSave();
      busy = true;
    };
    let first: { status: number; body: any };
    try {
      first = await fc('act', said('say-unkept', 'Add a finding: rebar exposed at the parapet'));
    } finally {
      busy = false;
      store.save = realSave;
      storageAdapter.putDocumentIf = realPut;
    }
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const after = await counts();
    // Its claim is still held: the same request is "working" until it lapses.
    assert.deepEqual(await fc('act', said('say-unkept', 'Add a finding: rebar exposed at the parapet')), { status: 202, body: { status: 'working' } });
    await changeFc('fc-acts', (doc) => {
      for (const act of doc.acts) if (act.key.endsWith('/say-unkept')) act.at = new Date(Date.now() - 10 * 60_000).toISOString();
    });
    assert.deepEqual(await fc('act', said('say-unkept', 'Add a finding: rebar exposed at the parapet')), first);
    assert.deepEqual(await counts(), after, 'done once');
  });
});

describe('A-1: an act whose write failed for another reason', () => {
  it('leaves nothing of it in memory for a later save to write behind the 500', async () => {
    const { storageAdapter } = await import('../apps/api/src/storage');
    const realPut = storageAdapter.putDocumentIf.bind(storageAdapter);
    const before = (await project(lake.id)).chatProposals.length;
    storageAdapter.putDocumentIf = async (...args: Parameters<typeof realPut>) => {
      if (args[0] === lake.id && args[1] === 'project.json') throw new Error('storage is down');
      return realPut(...args);
    };
    let failed: { status: number; body: any };
    try {
      failed = await fc('act', { ref: asha, phone: ASHA, requestId: 'say-down', op: 'say', projectId: lake.id, text: 'Add a finding: spalling on the retaining wall' });
    } finally {
      storageAdapter.putDocumentIf = realPut;
    }
    assert.equal(failed.status, 500);
    assert.equal((await project(lake.id)).chatProposals.length, before, 'the change is not held to be written later');
    // Sent again, it is done once.
    assert.equal((await fc('act', { ref: asha, phone: ASHA, requestId: 'say-down', op: 'say', projectId: lake.id, text: 'Add a finding: spalling on the retaining wall' })).status, 200);
    assert.equal((await project(lake.id)).chatProposals.length, before + 1);
  });
});

describe('A-1: an act whose write failed while another request changed the project', () => {
  it('leaves that request’s change as it is', async () => {
    const { storageAdapter } = await import('../apps/api/src/storage');
    const realPut = storageAdapter.putDocumentIf.bind(storageAdapter);
    storageAdapter.putDocumentIf = async (...args: Parameters<typeof realPut>) => {
      if (args[0] === lake.id && args[1] === 'project.json') {
        const held = await project(lake.id);
        held.description = 'Changed on the web while the act was being written';
        held.updatedAt = new Date(Date.now() + 1000).toISOString();
        throw new Error('storage is down');
      }
      return realPut(...args);
    };
    let failed: { status: number; body: any };
    try {
      failed = await fc('act', { ref: asha, phone: ASHA, requestId: 'say-beside', op: 'say', projectId: lake.id, text: 'Add a finding: a crack in the plinth beam' });
    } finally {
      storageAdapter.putDocumentIf = realPut;
    }
    assert.equal(failed.status, 500);
    assert.equal((await project(lake.id)).description, 'Changed on the web while the act was being written', 'not dropped for the act’s sake');
    const { store } = await import('../apps/api/src/store');
    await store.save();
  });
});

describe('XR-2: unlinking while Field Companion does not answer', () => {
  it('ends the link here at once, and tells Field Companion again from the outbox, signed by the ended link, until it takes it', async () => {
    const { readFc } = await import('../apps/api/src/fc/documents');
    const { deliverOutbox } = await import('../apps/api/src/fc/outbox');
    const { verifyFc } = await import('../apps/api/src/fc/sign');
    const ended = linkId;
    answers.set('unlink', [503, 0]);
    const unlinked = await call('POST', '/api/integrations/field-companion/unlink', { token: owner() });
    assert.equal(unlinked.status, 200);
    assert.equal(unlinked.body.told, false);
    assert.equal(unlinked.body.link.linked, false, 'ended here whatever Field Companion said');

    const queued = (await readFc('fc-outbox')).events.find((event) => event.kind === 'unlink' && event.linkId === ended)!;
    assert.equal(queued.status, 'pending');
    const tries = () => sent.filter((held) => held.path === 'unlink' && held.headers['x-rl-link'] === ended);
    assert.equal(tries().length, 1);

    // The next run: Field Companion is down (a network failure), then takes it.
    await deliverOutbox({ now: new Date(Date.now() + 2 * 60_000) });
    assert.equal((await readFc('fc-outbox')).events.find((event) => event.eventId === queued.eventId)!.status, 'pending');
    await deliverOutbox({ now: new Date(Date.now() + 60 * 60_000) });
    const held = (await readFc('fc-outbox')).events.find((event) => event.eventId === queued.eventId)!;
    assert.equal(held.status, 'sent');
    const last = tries().at(-1)!;
    assert.equal(last.raw, '{}');
    assert.deepEqual(verifyFc(SECRET, last.headers['x-rl-timestamp'], last.headers['x-rl-signature'], Buffer.from(last.raw)), { ok: true });
    await deliverOutbox({ now: new Date(Date.now() + 86_400_000) });
    assert.equal(tries().length, 3, 'not sent again once taken');
  });
});

describe('XR-4: a notice for somebody Field Companion has not been told of yet', () => {
  it('has the firm’s snapshot sent first, so the notice is not dropped', async () => {
    const made = await call('POST', '/api/integrations/field-companion/link', { token: owner(), body: { code: 'RL-ABCD-EFGJ' } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    linkId = `lnk-review-${links}`;
    await settle();
    // A phone put on somebody a moment ago: the ten-minute run has not sent the snapshot since.
    assert.equal((await call('POST', '/api/members', { token: owner(), body: { email: 'nina@firm.example', role: 'staff', phone: '+919800000021' } })).status, 201);
    const { store } = await import('../apps/api/src/store');
    const { membershipIdOf } = await import('../apps/api/src/auth/membership-id');
    const nina = `m:${membershipIdOf(store.data.memberships!.find((m) => m.email === 'nina@firm.example')!)}`;

    const before = sent.length;
    const { queueNotices } = await import('../apps/api/src/fc/outbox');
    await queueNotices(tenantId, [{ key: 'xr4/new-person', projectId: lake.id, email: 'nina@firm.example', notice: { kind: 'alert', title: 'Plan sanction expiring', detail: '', action: 'Open it in Realytica.', url: 'https://app.example.test' } }]);
    await settle();
    const after = sent.slice(before);
    const event = after.findIndex((held) => held.path === 'event' && (JSON.parse(held.raw) as { recipients: string[] }).recipients.includes(nina));
    const sync = after.findIndex((held) => held.path === 'sync' && (JSON.parse(held.raw) as { people: Array<{ ref: string }> }).people.some((person) => person.ref === nina));
    assert.ok(event >= 0, 'the notice went');
    assert.ok(sync >= 0 && sync < event, 'the snapshot naming them went first');

    // Somebody already named goes without another snapshot.
    const again = sent.length;
    await queueNotices(tenantId, [{ key: 'xr4/known', projectId: lake.id, email: 'nina@firm.example', notice: { kind: 'alert', title: 'Another', detail: '', action: 'Open it.', url: 'https://app.example.test' } }]);
    await settle();
    assert.equal(sent.slice(again).filter((held) => held.path === 'sync').length, 0);
  });
});

describe('XR-3: a site log at Field Companion’s own limits', () => {
  it('is filed, not refused on every retry', async () => {
    const weather = 'Light rain in the morning, clear by noon, strong wind from the west through the afternoon.'.padEnd(100, '.');
    assert.equal(weather.length, 100);
    const filed = await fc('act', { ref: asha, phone: ASHA, requestId: 'xr3-limits', op: 'site_log', projectId: lake.id, date: '2026-12-14', text: 'Raft foundation pour, all hands', weather, manpower: 20_000 });
    assert.equal(filed.status, 200, JSON.stringify(filed.body));
    const entry = (await project(lake.id)).siteLog!.find((held) => held.id === filed.body.entryId)!;
    assert.equal(entry.weather, weather);
    assert.deepEqual(entry.manpower, [{ trade: 'All trades', count: 20_000 }]);
    assert.equal((await fc('act', { ref: asha, phone: ASHA, requestId: 'xr3-over', op: 'site_log', projectId: lake.id, date: '2026-12-14', text: 'x', weather: `${weather}!` })).status, 400);
  });
});

describe('XR-7: a firm with more than 200 projects', () => {
  it('lists 200 of a person’s projects on me and identify, and counts the rest, as Field Companion reads them', async () => {
    const { store } = await import('../apps/api/src/store');
    const many = Array.from({ length: 205 }, (_, n) => {
      const made = createProject({ name: `Plot ${n + 1}`, type: 'residential', location: 'Ring Road', city: 'Kadamba' }, `RYT-XR7-${n}`);
      made.tenantId = tenantId;
      return made;
    });
    store.data.projects!.push(...many);
    try {
      const me = await fc('me', { ref: asha, phone: ASHA });
      assert.equal(me.status, 200);
      assert.equal(me.body.projects.length, 200);
      assert.equal(me.body.more, 206 - 200);
      const found = await fc('identify', { phone: ASHA });
      assert.equal(found.body.people[0].projects.length, 200);
      assert.equal(found.body.people[0].more, 6);
    } finally {
      const added = new Set(many.map((made) => made.id));
      store.data.projects = store.data.projects!.filter((held) => !added.has(held.id));
    }
  });
});

describe('XR-8: a project with more late milestones than a list holds', () => {
  it('says how many there are in all, beside the twenty it lists', async () => {
    const { store } = await import('../apps/api/src/store');
    const busy = createProject({ name: 'Many milestones', type: 'residential', location: 'Ring Road', city: 'Kadamba' }, 'RYT-XR8');
    busy.tenantId = tenantId;
    addMilestones(busy, Array.from({ length: 35 }, (_, n) => ({ name: `Floor ${n + 1} slab`, weight: 1, plannedFinish: '2026-01-15' })), 'asha@firm.example');
    store.data.projects!.push(busy);
    await store.save();
    const status = await fc('status', { ref: asha, phone: ASHA, projectId: busy.id });
    assert.equal(status.status, 200, JSON.stringify(status.body));
    assert.equal(status.body.milestones.late.length, 20);
    assert.equal(status.body.milestones.counts.late, 35);
  });
});

describe('RLDI-3 on the web: a save refused on another project', () => {
  it('tells the person their own change was saved, not to make it again', async () => {
    const { store, StoreConflict } = await import('../apps/api/src/store');
    const real = store.save.bind(store);
    // Every save the request makes (memory's too) is refused elsewhere, after writing.
    store.save = async () => {
      await real();
      throw new StoreConflict(undefined, { projects: ['prj_somebody_elses'], workspace: false });
    };
    let answer: { status: number; body: any };
    try {
      answer = await call('PATCH', `/api/projects/${lake.id}`, { token: owner(), body: { description: 'Saved though another project was not' } });
    } finally {
      store.save = real;
    }
    assert.equal(answer.status, 409);
    assert.equal(answer.body.saved, true);
    assert.match(answer.body.error, /Your change was saved/);
    assert.equal((await project(lake.id)).description, 'Saved though another project was not');
    // Its own project refused, the person is told to make it again, as before.
    store.save = async () => {
      throw new StoreConflict(undefined, { projects: [lake.id], workspace: false });
    };
    try {
      answer = await call('PATCH', `/api/projects/${lake.id}`, { token: owner(), body: { description: 'Refused' } });
    } finally {
      store.save = real;
    }
    assert.equal(answer.status, 409);
    assert.equal(answer.body.saved, undefined);
    assert.match(answer.body.error, /make yours again/);
  });

  it('tells the person their project was saved, and to reload before making it again, when only the workspace was refused', async () => {
    const { store, StoreConflict } = await import('../apps/api/src/store');
    const real = store.save.bind(store);
    store.save = async () => {
      await real();
      throw new StoreConflict('The workspace was being changed from elsewhere at the same moment. Try again.', { projects: [], workspace: true }, [lake.id]);
    };
    let answer: { status: number; body: any };
    try {
      answer = await call('PATCH', `/api/projects/${lake.id}`, { token: owner(), body: { description: 'Saved though the workspace was not' } });
    } finally {
      store.save = real;
    }
    assert.equal(answer.status, 409);
    assert.equal(answer.body.projectSaved, true);
    assert.equal(answer.body.saved, undefined);
    assert.match(answer.body.error, /Your change to this project was saved.*Reload/);
    // A save that wrote nothing of this project, its workspace refused: tried again, as before.
    store.save = async () => {
      throw new StoreConflict('The workspace was being changed from elsewhere at the same moment. Try again.', { projects: [], workspace: true }, []);
    };
    try {
      answer = await call('PATCH', `/api/projects/${lake.id}`, { token: owner(), body: { description: 'Refused' } });
    } finally {
      store.save = real;
    }
    assert.equal(answer.status, 409);
    assert.equal(answer.body.projectSaved, undefined);
    assert.match(answer.body.error, /Try again/);
  });
});

describe('RLSEC-4: the project’s people', () => {
  it('gives an admin every phone, and anybody else in the firm only their own', async () => {
    const vera = () => tokenFor('sub-vera', 'vera@firm.example');
    const byOwner = (await call('GET', `/api/projects/${lake.id}/people`, { token: owner() })).body as { people: Array<{ email: string; phone?: string }>; staff: Array<{ email: string; phone?: string }> };
    assert.equal(byOwner.people.find((p) => p.email === 'sam@site.example')?.phone, SAM);
    assert.equal(byOwner.staff.find((p) => p.email === 'vera@firm.example')?.phone, VERA);

    const listed = await call('GET', `/api/projects/${lake.id}/people`, { token: vera() });
    assert.equal(listed.status, 200);
    const byViewer = listed.body as typeof byOwner;
    assert.ok(byViewer.people.length > 0, 'the people are still theirs to read');
    assert.deepEqual(byViewer.people.filter((p) => p.phone), []);
    assert.deepEqual(byViewer.staff.filter((p) => p.phone).map((p) => [p.email, p.phone]), [['vera@firm.example', VERA]]);
  });
});

describe('Somebody taken out of the firm and put back on the project', () => {
  it('has their ended grant opened again, with only the reach given now, not refused as already there', async () => {
    const { store } = await import('../apps/api/src/store');
    const ended = store.data.grants!.find((held) => held.id === 'grant-gus')!;
    assert.ok(ended.expiresAt && Date.parse(ended.expiresAt) <= Date.now(), 'ended when they were taken out');

    const added = await call('POST', `/api/projects/${lake.id}/people`, { token: owner(), body: { email: 'gus@site.example', role: 'reviewer' } });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.id, 'grant-gus', 'the same record, opened again');
    assert.equal(added.body.expiresAt, undefined);
    assert.equal(added.body.role, 'reviewer');
    assert.equal(added.body.allAssessments, false, 'nothing of the reach it had before');
    assert.equal(added.body.phone, undefined, 'nor the phone it carried');
    assert.equal(store.data.grants!.filter((held) => held.projectId === lake.id && held.email === 'gus@site.example').length, 1);

    const again = await call('POST', `/api/projects/${lake.id}/people`, { token: owner(), body: { email: 'gus@site.example', role: 'reviewer' } });
    assert.equal(again.status, 409, 'a grant that is open is still refused twice');
  });
});
