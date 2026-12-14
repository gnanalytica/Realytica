/**
 * One person in several firms, over real HTTP.
 *
 * Whoever runs the deployment owns its first firm, adds a second (Sukruti
 * Engineering) with himself as its owner, works in either by naming it on
 * the request, and moves a project from the first to the second. Another
 * person is put in both with a different role in each. A paired phone acts
 * in the firm it was paired in, and Field Companion, called over the first
 * firm's link, never sees the second firm's projects for the same person.
 * The firms, the people, the phones and the projects are invented; Field
 * Companion is a stub at an invented address.
 */

import assert from 'node:assert/strict';
import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { ProjectGrant } from '@realytica/shared';
import { signFc } from '../apps/api/src/fc/sign';

const JWKS_URL = 'https://example.test/jwks-multi';
const ISSUER = 'https://securetoken.google.com/realytica-multi';
const AUDIENCE = 'realytica-multi';
const FC = 'https://fc.example.test';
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

const op = () => tokenFor('sub-op', 'op@runs.example');
const ravi = () => tokenFor('sub-ravi', 'ravi@sukruti.example');
const sam = () => tokenFor('sub-sam', 'sam@site.example');

const OP_PHONE = '+919800000000';
const SAM_PHONE = '+919800000002';

let server: Server;
let base: string;
let dataDir: string;
const realFetch = globalThis.fetch;
const sent: Array<{ path: string; raw: string }> = [];

async function call(method: string, route: string, opts: { token?: string; body?: unknown; firm?: string } = {}): Promise<{ status: number; body: any; headers: Headers }> {
  const res = await realFetch(`${base}${route}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
      ...(opts.firm ? { 'x-realytica-firm': opts.firm } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, headers: res.headers };
}

async function fc(route: string, body: unknown): Promise<{ status: number; body: any }> {
  const raw = JSON.stringify(body);
  const at = Math.floor(Date.now() / 1000);
  const res = await realFetch(`${base}/api/fc/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-rl-link': 'lnk-multi-1', 'x-rl-timestamp': String(at), 'x-rl-signature': signFc(SECRET, at, raw) },
    body: raw,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

async function settle(): Promise<void> {
  const { afterReplyWorkDone } = await import('../apps/api/src/runs/background');
  await afterReplyWorkDone();
}

const names = (rows: Array<{ name: string }>) => rows.map((row) => row.name).sort();

let firmOne = '';
let sukruti = '';
let lake = '';
let hill = '';

before(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'realytica-multi-firm-'));
  process.env.REALYTICA_DATA_DIR = dataDir;
  process.env.REALYTICA_AUTH_MODE = 'oidc';
  process.env.REALYTICA_AUTH_ISSUER = ISSUER;
  process.env.REALYTICA_AUTH_AUDIENCE = AUDIENCE;
  process.env.REALYTICA_AUTH_JWKS_URL = JWKS_URL;
  process.env.REALYTICA_OPERATORS = 'op@runs.example';
  process.env.REALYTICA_CREDENTIAL_KEY = randomBytes(32).toString('base64');
  process.env.FIELD_COMPANION_URL = FC;

  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === JWKS_URL) return new Response(JSON.stringify({ keys: [jwkOf(signer.publicKey)] }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.startsWith('http://127.0.0.1')) return realFetch(input as string, init);
    if (url.startsWith(`${FC}/webhooks/realytica/`)) {
      const route = url.slice(`${FC}/webhooks/realytica/`.length);
      sent.push({ path: route, raw: String(init?.body ?? '') });
      if (route === 'link') return new Response(JSON.stringify({ linkId: 'lnk-multi-1', orgName: 'First firm on Field Companion', secret: SECRET }), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response('{}', { status: 200 });
    }
    throw new Error(`this test has no network: ${url}`);
  }) as typeof fetch;

  const { app, initApp } = await import('../apps/api/src/app');
  await initApp();
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  // The first sign-in makes the first firm, and the operator its owner.
  const first = await call('GET', '/api/members', { token: op() });
  assert.equal(first.status, 200);
  firmOne = first.body.tenant.id;
  const made = await call('POST', '/api/projects', { token: op(), body: { name: 'Lake tower', type: 'residential', location: 'Lake Road', city: 'Bengaluru', owner: 'Op' } });
  assert.equal(made.status, 201);
  lake = made.body.id;
});

after(async () => {
  await settle();
  globalThis.fetch = realFetch;
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dataDir, { recursive: true, force: true });
  for (const name of ['REALYTICA_DATA_DIR', 'REALYTICA_AUTH_MODE', 'REALYTICA_AUTH_ISSUER', 'REALYTICA_AUTH_AUDIENCE', 'REALYTICA_AUTH_JWKS_URL', 'REALYTICA_OPERATORS', 'REALYTICA_CREDENTIAL_KEY', 'FIELD_COMPANION_URL']) delete process.env[name];
});

describe('a person in two firms', () => {
  it('lets the operator make a firm with himself as its owner', async () => {
    const res = await call('POST', '/api/operator/firms', { token: op(), body: { name: 'Sukruti Engineering', ownerEmail: 'OP@runs.example' } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    sukruti = res.body.firm.id;
    assert.equal(res.body.owner.inOtherFirms, true);
    assert.equal(res.body.owner.email, 'op@runs.example', 'the address as he is known already');
  });

  it('lists both firms for him, and acts in the first unless he names another', async () => {
    const plain = await call('GET', '/api/members', { token: op() });
    assert.equal(plain.body.tenant.id, firmOne);
    assert.equal(plain.body.me.runsDeployment, true);
    assert.deepEqual(plain.body.firms.map((f: { id: string; role: string }) => [f.id, f.role]), [[firmOne, 'owner'], [sukruti, 'owner']]);

    const there = await call('GET', '/api/members', { token: op(), firm: sukruti });
    assert.equal(there.body.tenant.id, sukruti);
    assert.equal(there.body.me.role, 'owner');
    assert.deepEqual(there.body.members.map((m: { email: string }) => m.email), ['op@runs.example']);
  });

  it('keeps each firm’s projects to that firm, by the firm named', async () => {
    const made = await call('POST', '/api/projects', { token: op(), firm: sukruti, body: { name: 'Hill plant', type: 'industrial', location: 'Hill Road', city: 'Mysuru', owner: 'Op' } });
    assert.equal(made.status, 201);
    hill = made.body.id;
    assert.deepEqual(names((await call('GET', '/api/projects', { token: op() })).body), ['Lake tower']);
    assert.deepEqual(names((await call('GET', '/api/projects', { token: op(), firm: firmOne })).body), ['Lake tower']);
    assert.deepEqual(names((await call('GET', '/api/projects', { token: op(), firm: sukruti })).body), ['Hill plant']);
    assert.equal((await call('GET', `/api/projects/${hill}`, { token: op(), firm: firmOne })).status, 404);
    assert.equal((await call('GET', `/api/projects/${lake}`, { token: op(), firm: sukruti })).status, 404);
  });

  it('refuses a firm that is not his, the same whether it exists or not, and says to forget it', async () => {
    const { store } = await import('../apps/api/src/store');
    store.data.tenants!.push({ id: 'tnt_not_his', name: 'Not his', createdAt: new Date().toISOString() });
    for (const firm of ['tnt_not_his', 'tnt_nowhere']) {
      const res = await call('GET', '/api/projects', { token: op(), firm });
      assert.equal(res.status, 403);
      assert.equal(res.headers.get('x-realytica-firm-refused'), '1');
      assert.match(res.body.error, /not in that firm/);
    }
    store.data.tenants = store.data.tenants!.filter((t) => t.id !== 'tnt_not_his');
  });

  it('lets the operator put somebody in both firms with a different role in each', async () => {
    const added = await call('POST', `/api/operator/firms/${sukruti}/people`, { token: op(), body: { email: 'ravi@sukruti.example', role: 'manager' } });
    assert.equal(added.status, 201, JSON.stringify(added.body));
    assert.equal(added.body.added, true);
    assert.equal((await call('GET', '/api/projects', { token: ravi(), firm: firmOne })).status, 403);
    assert.deepEqual(names((await call('GET', '/api/projects', { token: ravi() })).body), ['Hill plant'], 'his only firm, without naming it');

    assert.equal((await call('POST', `/api/operator/firms/${firmOne}/people`, { token: op(), body: { email: 'ravi@sukruti.example', role: 'viewer' } })).status, 201);
    const mine = await call('GET', '/api/members', { token: ravi() });
    assert.deepEqual(mine.body.firms.map((f: { id: string; role: string }) => [f.id, f.role]), [[sukruti, 'manager'], [firmOne, 'viewer']]);
    assert.equal((await call('GET', '/api/members', { token: ravi(), firm: firmOne })).body.me.role, 'viewer');
    assert.equal((await call('DELETE', `/api/projects/${lake}`, { token: ravi(), firm: firmOne })).status, 403, 'a viewer there');

    // Already there: the role changes, and a firm is never left without an owner.
    const again = await call('POST', `/api/operator/firms/${firmOne}/people`, { token: op(), body: { email: 'ravi@sukruti.example', role: 'staff' } });
    assert.equal(again.status, 200);
    assert.equal(again.body.role, 'staff');
    assert.equal((await call('POST', `/api/operator/firms/${sukruti}/people`, { token: op(), body: { email: 'op@runs.example', role: 'staff' } })).status, 409);
  });

  it('is the operator’s alone: a firm’s owner is answered as if nothing were there', async () => {
    assert.equal((await call('POST', `/api/operator/firms/${sukruti}/people`, { token: ravi(), body: { email: 'x@else.example', role: 'owner' } })).status, 404);
    assert.equal((await call('POST', `/api/operator/projects/${hill}/move`, { token: ravi(), body: { toFirm: firmOne } })).status, 404);
  });

  it('lets one person carry one phone in both firms, and nobody else take it in either', async () => {
    for (const firm of [firmOne, sukruti]) {
      const res = await call('PATCH', '/api/members/op@runs.example', { token: op(), firm, body: { phone: OP_PHONE } });
      assert.equal(res.status, 200, JSON.stringify(res.body));
      assert.equal(res.body.phone, OP_PHONE);
      assert.equal((await call('PATCH', '/api/members/ravi@sukruti.example', { token: op(), firm, body: { phone: OP_PHONE } })).status, 409);
    }
  });

  it('keeps a paired phone in the firm it was paired in, whatever firm a request names', async () => {
    const code = await call('POST', '/api/devices/pair-code', { token: op(), firm: sukruti });
    assert.equal(code.status, 201);
    const claimed = await call('POST', '/api/devices/claim', { body: { code: code.body.code, name: 'Test phone', platform: 'android' } });
    assert.equal(claimed.status, 201, JSON.stringify(claimed.body));
    assert.equal(claimed.body.workspace.id, sukruti);
    const device = claimed.body.token as string;
    for (const firm of [undefined, firmOne]) {
      const res = await call('GET', '/api/projects', { token: device, firm });
      assert.equal(res.status, 200);
      assert.deepEqual(names(res.body), ['Hill plant']);
    }
  });
});

describe('Field Companion for a person in two firms', () => {
  let opRefOne = '';
  let opRefSukruti = '';

  it('links the first firm, and the snapshot names only its projects', async () => {
    const made = await call('POST', '/api/integrations/field-companion/link', { token: op(), firm: firmOne, body: { code: 'RL-ABCD-EFGH' } });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    await settle();
    const snapshot = JSON.parse(sent.find((held) => held.path === 'sync')!.raw);
    assert.deepEqual(snapshot.projects.map((p: { id: string }) => p.id), [lake]);
    const { store } = await import('../apps/api/src/store');
    const { membershipIdOf } = await import('../apps/api/src/auth/membership-id');
    const refOf = (firm: string) => `m:${membershipIdOf(store.data.memberships!.find((m) => m.tenantId === firm && m.email === 'op@runs.example')!)}`;
    opRefOne = refOf(firmOne);
    opRefSukruti = refOf(sukruti);
    assert.notEqual(opRefOne, opRefSukruti, 'a separate member on each firm');
  });

  it('identifies him over the first firm’s link as its member only, with its projects only', async () => {
    const found = await fc('identify', { phone: OP_PHONE });
    assert.equal(found.status, 200);
    assert.deepEqual(found.body.people.map((p: { ref: string }) => p.ref), [opRefOne]);
    assert.deepEqual(found.body.people[0].projects.map((p: { id: string }) => p.id), [lake]);
    const text = JSON.stringify(found.body);
    assert.ok(!text.includes(hill) && !text.includes('Hill plant'));
  });

  it('never opens the second firm’s project, nor takes his reference there', async () => {
    const me = await fc('me', { ref: opRefOne, phone: OP_PHONE });
    assert.equal(me.status, 200);
    assert.deepEqual(me.body.projects.map((p: { id: string }) => p.id), [lake]);
    for (const route of ['status', 'milestones', 'cost', 'papers_owed', 'registers', 'suggestions']) {
      assert.equal((await fc(route, { ref: opRefOne, phone: OP_PHONE, projectId: hill, ...(route === 'registers' ? { kind: 'findings' } : {}) })).status, 404, route);
    }
    assert.equal((await fc('me', { ref: opRefSukruti, phone: OP_PHONE })).status, 403);
    assert.equal((await fc('status', { ref: opRefSukruti, phone: OP_PHONE, projectId: hill })).status, 403);
    const work = await fc('work', { ref: opRefOne, phone: OP_PHONE });
    assert.ok(!JSON.stringify(work.body).includes(hill));
  });
});

describe('moving a project to another firm', () => {
  it('re-scopes it, its grants and their holders, flags the team, audits it, and has both firms synced again', async () => {
    const { store } = await import('../apps/api/src/store');
    const project = store.data.projects!.find((p) => p.id === lake)!;
    // A contractor on a grant, with a phone, and a firm-one staff member on the team list.
    assert.equal((await call('POST', '/api/members', { token: op(), firm: firmOne, body: { email: 'sita@firm-one.example', role: 'staff' } })).status, 201);
    assert.equal((await call('POST', '/api/members', { token: op(), firm: firmOne, body: { email: 'sam@site.example', role: 'collaborator' } })).status, 201);
    const grant: ProjectGrant = {
      id: 'grant-sam-multi', tenantId: firmOne, projectId: lake, email: 'sam@site.example', phone: SAM_PHONE, role: 'contributor',
      allAssessments: true, assessmentIds: [], allScopes: true, scopeKeys: [], areas: [], createdAt: new Date().toISOString(), createdBy: 'op@runs.example',
    };
    store.data.grants = [...(store.data.grants ?? []), grant];
    const at = new Date().toISOString();
    project.team = [
      { email: 'sita@firm-one.example', departments: { construction: 'lead' }, addedAt: at, addedBy: 'op@runs.example' },
      { email: 'sam@site.example', departments: { construction: 'contributor' }, addedAt: at, addedBy: 'op@runs.example' },
    ];
    project.updatedAt = at;
    await store.save();
    const { readFc } = await import('../apps/api/src/fc/documents');
    assert.ok((await readFc('fc-links')).links.find((l) => l.tenantId === firmOne)!.syncHash, 'synced once already');

    const moved = await call('POST', `/api/operator/projects/${lake}/move`, { token: op(), body: { toFirm: sukruti } });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(moved.body.from, firmOne);
    assert.equal(moved.body.grantsMoved, 1);
    assert.deepEqual(moved.body.addedAsCollaborators, ['sam@site.example']);
    assert.deepEqual(moved.body.teamNotInFirm, ['sita@firm-one.example']);

    assert.deepEqual(names((await call('GET', '/api/projects', { token: op(), firm: firmOne })).body), []);
    assert.deepEqual(names((await call('GET', '/api/projects', { token: op(), firm: sukruti })).body), ['Hill plant', 'Lake tower']);
    assert.deepEqual(names((await call('GET', '/api/projects', { token: sam(), firm: sukruti })).body), ['Lake tower'], 'the grant opens it in the new firm');
    assert.deepEqual(names((await call('GET', '/api/projects', { token: sam(), firm: firmOne })).body), []);

    const line = project.audit.find((l) => l.action === 'project_moved')!;
    assert.equal(line.actor, 'op@runs.example');
    assert.equal(line.newValue, 'Sukruti Engineering');
    assert.match(line.reason ?? '', /sita@firm-one\.example/);
    assert.equal(store.data.grants!.find((g) => g.id === 'grant-sam-multi')!.tenantId, sukruti);
    // A phone written in the first firm is not brought into the second: the new firm sets it (RLSEC-3).
    assert.deepEqual(moved.body.phonesTakenOff, ['sam@site.example']);
    assert.equal(store.data.grants!.find((g) => g.id === 'grant-sam-multi')!.phone, undefined);
    assert.equal(store.data.memberships!.find((m) => m.tenantId === sukruti && m.email === 'sam@site.example')!.phone, undefined);

    assert.equal((await readFc('fc-links')).links.find((l) => l.tenantId === firmOne)!.syncHash, undefined, 'marked to be sent again');
    const found = await fc('identify', { phone: OP_PHONE });
    assert.deepEqual(found.body.people[0].projects, [], 'the first firm’s link no longer names it');
  });

  it('refuses a move to the firm it is already in, or to a firm that is not there', async () => {
    assert.equal((await call('POST', `/api/operator/projects/${lake}/move`, { token: op(), body: { toFirm: sukruti } })).status, 409);
    assert.equal((await call('POST', `/api/operator/projects/${lake}/move`, { token: op(), body: { toFirm: 'tnt_nowhere' } })).status, 404);
  });

  it('a move whose workspace write fails leaves the project, its grants and its trail as they were, in storage too (RLDI-2)', async () => {
    const { store } = await import('../apps/api/src/store');
    const { storageAdapter } = await import('../apps/api/src/storage');
    const { StorageConflict } = await import('../apps/api/src/storage/types');
    const storedProject = async () => JSON.parse((await storageAdapter.getDocument(lake, 'project.json'))!.toString('utf-8')) as { tenantId?: string; audit: Array<{ id: string }> };
    const trail = (await storedProject()).audit.map((line) => line.id);
    const realCore = storageAdapter.writeStoreIf.bind(storageAdapter);
    storageAdapter.writeStoreIf = async () => {
      throw new StorageConflict('The workspace document');
    };
    let moved: { status: number; body: any };
    try {
      moved = await call('POST', `/api/operator/projects/${lake}/move`, { token: op(), body: { toFirm: firmOne } });
    } finally {
      storageAdapter.writeStoreIf = realCore;
    }
    assert.equal(moved.status, 409, JSON.stringify(moved.body));
    assert.equal((await storedProject()).tenantId, sukruti, 'not stored under the other firm');
    assert.deepEqual((await storedProject()).audit.map((line) => line.id), trail);
    const project = store.data.projects!.find((p) => p.id === lake)!;
    assert.equal(project.tenantId, sukruti);
    assert.equal(store.data.grants!.find((g) => g.id === 'grant-sam-multi')!.tenantId, sukruti);
  });

  it('a move whose project write fails puts its grants back in storage, and keeps every other line of the trail (RLDI-2)', async () => {
    const { store } = await import('../apps/api/src/store');
    const { storageAdapter } = await import('../apps/api/src/storage');
    const lines = () => store.data.projects!.find((p) => p.id === lake)!.audit.map((line) => line.id);
    const trail = lines();
    const realPut = storageAdapter.putDocumentIf.bind(storageAdapter);
    storageAdapter.putDocumentIf = async (...args: Parameters<typeof realPut>) => {
      if (args[0] === lake && args[1] === 'project.json') throw new Error('storage is down');
      return realPut(...args);
    };
    let moved: { status: number; body: any };
    try {
      moved = await call('POST', `/api/operator/projects/${lake}/move`, { token: op(), body: { toFirm: firmOne } });
    } finally {
      storageAdapter.putDocumentIf = realPut;
    }
    assert.equal(moved.status, 500);
    const core = (await storageAdapter.readStore())!;
    assert.equal(core.grants!.find((g) => g.id === 'grant-sam-multi')!.tenantId, sukruti, 'the grant is put back in storage');
    assert.equal(store.data.projects!.find((p) => p.id === lake)!.tenantId, sukruti);
    assert.deepEqual(lines(), trail, 'the move’s own line is gone, and no other');
  });

  it('a move whose project write fails, while another request changed the project, takes the move off and keeps that change (RLDI-2)', async () => {
    const { store } = await import('../apps/api/src/store');
    const { storageAdapter } = await import('../apps/api/src/storage');
    const held = () => store.data.projects!.find((p) => p.id === lake)!;
    const trail = held().audit.map((line) => line.id);
    const realPut = storageAdapter.putDocumentIf.bind(storageAdapter);
    storageAdapter.putDocumentIf = async (...args: Parameters<typeof realPut>) => {
      if (args[0] === lake && args[1] === 'project.json') {
        // Another request on this instance changes the project while the move's write is out.
        held().description = 'Changed by somebody else meanwhile';
        held().updatedAt = new Date(Date.now() + 1000).toISOString();
        throw new Error('storage is down');
      }
      return realPut(...args);
    };
    let moved: { status: number; body: any };
    try {
      moved = await call('POST', `/api/operator/projects/${lake}/move`, { token: op(), body: { toFirm: firmOne } });
    } finally {
      storageAdapter.putDocumentIf = realPut;
    }
    assert.equal(moved.status, 500);
    assert.equal(held().description, 'Changed by somebody else meanwhile', 'the other change is kept');
    assert.equal(held().tenantId, sukruti, 'the move is taken off');
    assert.deepEqual(held().audit.map((line) => line.id), trail);
    await store.save();
    const stored = JSON.parse((await storageAdapter.getDocument(lake, 'project.json'))!.toString('utf-8')) as { tenantId?: string; description?: string };
    assert.equal(stored.tenantId, sukruti, 'a later save does not write the move');
    assert.equal(stored.description, 'Changed by somebody else meanwhile');
    assert.equal((await storageAdapter.readStore())!.grants!.find((g) => g.id === 'grant-sam-multi')!.tenantId, sukruti);
  });

  for (const [what, fail] of [
    ['is refused on another project', async () => new (await import('../apps/api/src/storage/types')).StorageConflict('Another project, moved elsewhere')],
    ['meets storage failing on another project', async () => new Error('storage is down')],
  ] as const) {
    it(`a move whose people save ${what} writes its people back, so its collaborators are not shut out (RLDI-2)`, async () => {
      const { store } = await import('../apps/api/src/store');
      const { storageAdapter } = await import('../apps/api/src/storage');
      // Another project changed on this instance and not written yet: the move's first save writes it too.
      const other = store.data.projects!.find((p) => p.id === hill)!;
      other.description = `Changed here as a move ${what}`;
      other.updatedAt = new Date().toISOString();
      const error = await fail();
      let fired = 0;
      const realPut = storageAdapter.putDocumentIf.bind(storageAdapter);
      storageAdapter.putDocumentIf = async (...args: Parameters<typeof realPut>) => {
        if (args[0] === hill && args[1] === 'project.json') {
          fired += 1;
          throw error;
        }
        return realPut(...args);
      };
      let moved: { status: number; body: any };
      try {
        moved = await call('POST', `/api/operator/projects/${lake}/move`, { token: op(), body: { toFirm: firmOne } });
      } finally {
        storageAdapter.putDocumentIf = realPut;
      }
      assert.ok(fired > 0, 'the other project was being written');
      assert.ok(moved.status === 409 || moved.status === 500, JSON.stringify(moved.body));
      const core = (await storageAdapter.readStore())!;
      assert.equal(core.grants!.find((g) => g.id === 'grant-sam-multi')!.tenantId, sukruti, 'the grant is the firm the project is in, in storage');
      assert.equal(store.data.grants!.find((g) => g.id === 'grant-sam-multi')!.tenantId, sukruti);
      const stored = JSON.parse((await storageAdapter.getDocument(lake, 'project.json'))!.toString('utf-8')) as { tenantId?: string };
      assert.equal(stored.tenantId, sukruti);
      // Whatever is left of the other project's change is written now.
      await store.save();
    });
  }

  it('takes what the project taught memory with it: recalled by the firm it is now in, not by the one it left (RLDI-1)', async () => {
    const { memoryStore, memoryReadableBy } = await import('../apps/api/src/memory');
    const now = new Date().toISOString();
    await memoryStore.assert({ scope: 'locality', subject: 'locality:lake-road-moved', subjectLabel: 'Lake Road (moved)', predicate: 'guidance_rate', object: '9000', validFrom: now, assertedAt: now, tenantId: sukruti, sourceCaseId: lake, confidence: 0.9 });
    const recalled = async (firm: string) => (await memoryStore.query({ subjects: ['locality:lake-road-moved'], now, tenants: memoryReadableBy(firm) })).facts.length;
    assert.equal(await recalled(sukruti), 1);
    assert.equal(await recalled(firmOne), 0);

    const moved = await call('POST', `/api/operator/projects/${lake}/move`, { token: op(), body: { toFirm: firmOne } });
    assert.equal(moved.status, 200, JSON.stringify(moved.body));
    assert.equal(await recalled(firmOne), 1, 'the firm it is in now recalls it');
    assert.equal(await recalled(sukruti), 0, 'the firm it left does not');
    const { store } = await import('../apps/api/src/store');
    assert.ok(store.data.memory?.some((fact) => fact.sourceCaseId === lake && fact.tenantId === firmOne), 'and that is written');

    // Back where the rest of this file expects it.
    assert.equal((await call('POST', `/api/operator/projects/${lake}/move`, { token: op(), body: { toFirm: sukruti } })).status, 200);
  });

  it('is recalled by the firm a project is in now even where a fact still carries the old tag, as on an instance that has not reloaded memory (RLDI-1)', async () => {
    const { memoryStore, memoryReadableBy, memoryCaseTenant } = await import('../apps/api/src/memory');
    const now = new Date().toISOString();
    // Learned under the firm it was in, and never retagged on this instance.
    await memoryStore.assert({ scope: 'locality', subject: 'locality:lake-road-stale', subjectLabel: 'Lake Road (stale)', predicate: 'guidance_rate', object: '9100', validFrom: now, assertedAt: now, tenantId: firmOne, sourceCaseId: lake, confidence: 0.9 });
    const recalled = async (firm: string) => (await memoryStore.query({ subjects: ['locality:lake-road-stale'], now, tenants: memoryReadableBy(firm), caseTenant: memoryCaseTenant })).facts.length;
    assert.equal(await recalled(sukruti), 1, 'the firm it is in');
    assert.equal(await recalled(firmOne), 0, 'not the firm it left');
  });

  it('does not give an owner already in another firm the phone they carry there: it may have been written there by somebody else (RLSEC-3)', async () => {
    const res = await call('POST', '/api/operator/firms', { token: op(), body: { name: 'Third Firm', ownerEmail: 'op@runs.example' } });
    assert.equal(res.status, 201);
    const { store } = await import('../apps/api/src/store');
    assert.equal(store.data.memberships!.find((m) => m.tenantId === res.body.firm.id && m.email === 'op@runs.example')!.phone, undefined);
  });

  it('a phone one firm’s admin put on an invite never reaches another firm, and a phone the operator writes is told (RLSEC-3)', async () => {
    const { store } = await import('../apps/api/src/store');
    // The first firm's admin invites the future owner of a fourth firm, with a number of the admin's own.
    assert.equal((await call('POST', '/api/members', { token: op(), firm: firmOne, body: { email: 'ceo@fourth.example', role: 'staff', phone: '+919800000031' } })).status, 201);
    const fourth = await call('POST', '/api/operator/firms', { token: op(), body: { name: 'Fourth Firm', ownerEmail: 'ceo@fourth.example' } });
    assert.equal(fourth.status, 201);
    const firm = fourth.body.firm.id as string;
    assert.equal(store.data.memberships!.find((m) => m.tenantId === firm && m.email === 'ceo@fourth.example')!.phone, undefined);
    // Put in the firm again, or another person added, with no phone given: none is carried over either.
    const again = await call('POST', `/api/operator/firms/${firm}/people`, { token: op(), body: { email: 'ceo@fourth.example', role: 'owner' } });
    assert.equal(again.status, 200);
    assert.equal(again.body.phone, undefined);

    process.env.REALYTICA_RESEND_API_KEY = 'test-resend-key';
    const mails: Array<{ to: string[]; subject: string }> = [];
    const stub = globalThis.fetch;
    globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
      if (String(input) === 'https://api.resend.com/emails') {
        mails.push(JSON.parse(String(init?.body)) as { to: string[]; subject: string });
        return new Response('{}', { status: 200 });
      }
      return stub(input as string, init);
    }) as typeof fetch;
    try {
      const added = await call('POST', `/api/operator/firms/${firm}/people`, { token: op(), body: { email: 'site@fourth.example', role: 'staff', phone: '+919800000032' } });
      assert.equal(added.status, 201);
      const changed = await call('POST', `/api/operator/firms/${firm}/people`, { token: op(), body: { email: 'ceo@fourth.example', role: 'owner', phone: '+919800000033' } });
      assert.equal(changed.status, 200);
      await settle();
    } finally {
      globalThis.fetch = stub;
      delete process.env.REALYTICA_RESEND_API_KEY;
    }
    assert.deepEqual(mails.filter((mail) => mail.subject === 'Your phone on Realytica was changed').map((mail) => mail.to[0]).sort(), ['ceo@fourth.example', 'site@fourth.example']);
  });
});
