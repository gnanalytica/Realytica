/**
 * A person's phone.
 *
 * Field Companion finds a person by the phone they write from on WhatsApp,
 * so a phone is kept in one shape (E.164) and names at most one person in a
 * firm. What people type, a 10-digit Indian number or one with spaces, is
 * read into that shape; anything else is refused rather than guessed at. The
 * phone is the person's: it sits on their membership and on every grant they
 * hold in the firm, the same on each. Records written before phones existed
 * have none and stay as they were.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isE164, normalisePhone, phoneHeldByOther, setPhoneOf, soleFirm, type Membership, type ProjectGrant } from '@realytica/shared';
import { createSign, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const JWKS_URL = 'https://example.test/jwks';
const ISSUER = 'https://securetoken.google.com/realytica-test';
const AUDIENCE = 'realytica-test';

const signer = generateKeyPairSync('rsa', { modulusLength: 2048 });
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o), 'utf8').toString('base64url');

function tokenFor(subject: string, email: string, name?: string): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64({ alg: 'RS256', kid: 'k1', typ: 'JWT' });
  const body = b64({
    iss: ISSUER,
    aud: AUDIENCE,
    sub: subject,
    email,
    email_verified: true,
    name,
    iat: now - 5,
    exp: now + 3600,
  });
  const sig = createSign('RSA-SHA256').update(`${header}.${body}`).sign(signer.privateKey);
  return `${header}.${body}.${sig.toString('base64url')}`;
}

let server: Server;
let base: string;
let dataDir: string;
const realFetch = globalThis.fetch;

function jwkOf(key: KeyObject) {
  return { ...key.export({ format: 'jwk' }), kid: 'k1', alg: 'RS256', use: 'sig' };
}

before(async () => {
  dataDir = mkdtempSync(path.join(tmpdir(), 'realytica-auth-'));
  process.env.REALYTICA_DATA_DIR = dataDir;
  process.env.REALYTICA_AUTH_MODE = 'oidc';
  process.env.REALYTICA_AUTH_ISSUER = ISSUER;
  process.env.REALYTICA_AUTH_AUDIENCE = AUDIENCE;
  process.env.REALYTICA_AUTH_JWKS_URL = JWKS_URL;

  // Only the JWKS is stubbed. Everything else — the store, the routers, the
  // middleware chain — is the real thing.
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    if (String(input) === JWKS_URL) {
      return new Response(JSON.stringify({ keys: [jwkOf(signer.publicKey)] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    return realFetch(input as string, init);
  }) as typeof fetch;

  const { app, initApp } = await import('../apps/api/src/app');
  await initApp();
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  globalThis.fetch = realFetch;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dataDir, { recursive: true, force: true });
});

async function call(
  method: string,
  route: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<{ status: number; body: unknown }> {
  const res = await realFetch(`${base}${route}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* a non-JSON body is itself the answer */
  }
  return { status: res.status, body };
}

const owner = () => tokenFor('sub-owner', 'owner@firm-one.in', 'Owner');

describe('reading a phone as typed', () => {
  it('reads a 10-digit Indian number, spaced or not, with its 0 or its 91 or neither', () => {
    for (const written of ['9800000000', '98000 00000', '098000 00000', '91 98000 00000', '+91 98000-00000', '+91 (98000) 00000', '0091 9800000000']) {
      assert.equal(normalisePhone(written), '+919800000000', written);
    }
  });

  it('keeps a number written with another country code', () => {
    assert.equal(normalisePhone('+44 20 7946 0000'), '+442079460000');
  });

  it('refuses what is not a phone, rather than guess', () => {
    for (const written of ['', '   ', 'call me', '12345', '+91 98000', '0800000000', '+0 9800000000', '98000000001234567', '9800000000 ext 2']) {
      assert.equal(normalisePhone(written), undefined, written);
    }
  });

  it('says whether a stored value is already in the one shape', () => {
    assert.equal(isE164('+919800000000'), true);
    assert.equal(isE164('9800000000'), false);
    assert.equal(isE164(undefined), false);
  });
});

describe('one phone, one person in a firm', () => {
  const membership = (email: string, phone?: string, tenantId = 't1'): Membership => ({
    tenantId,
    email,
    role: 'staff',
    createdAt: '2026-12-01T00:00:00.000Z',
    ...(phone ? { phone } : {}),
  });
  const grant = (email: string, phone?: string): ProjectGrant => ({
    id: `grn_${email}`,
    tenantId: 't1',
    projectId: 'p1',
    email,
    role: 'contributor',
    allAssessments: true,
    assessmentIds: [],
    allScopes: true,
    scopeKeys: [],
    areas: [],
    createdAt: '2026-12-01T00:00:00.000Z',
    createdBy: 'owner@firm-one.in',
    ...(phone ? { phone } : {}),
  });

  it('finds the other person who holds a phone, and not the same person by another case', () => {
    const people = { memberships: [membership('a@firm.in', '+919800000000')], grants: [grant('b@site.in', '+919800000001')] };
    assert.equal(phoneHeldByOther(people, 't1', '+919800000000', 'A@FIRM.IN'), undefined);
    assert.equal(phoneHeldByOther(people, 't1', '+919800000000', 'c@firm.in'), 'a@firm.in');
    assert.equal(phoneHeldByOther(people, 't1', '+919800000001', 'c@firm.in'), 'b@site.in');
    assert.equal(phoneHeldByOther(people, 't2', '+919800000000', 'c@firm.in'), undefined, 'another firm’s people are not this firm’s');
  });

  it('puts a phone on every record of the person in the firm, and takes it off the same way', () => {
    const people = {
      memberships: [membership('a@firm.in'), membership('a@firm.in', undefined, 't2')],
      grants: [grant('a@firm.in'), grant('b@site.in')],
    };
    assert.equal(setPhoneOf(people, 't1', 'A@firm.in', '+919800000000'), 2);
    assert.equal(people.memberships[0]!.phone, '+919800000000');
    assert.equal(people.grants[0]!.phone, '+919800000000');
    assert.equal(people.memberships[1]!.phone, undefined, 'their record in another firm is not touched');
    assert.equal(people.grants[1]!.phone, undefined);
    assert.equal(setPhoneOf(people, 't1', 'a@firm.in', undefined), 2);
    assert.ok(!('phone' in people.memberships[0]!) && !('phone' in people.grants[0]!));
  });

  it('gives a record that names no firm the only firm, and nobody once there are two', () => {
    const at = '2026-12-01T00:00:00.000Z';
    assert.equal(soleFirm([{ id: 't1', name: 'One', createdAt: at }]), 't1');
    assert.equal(soleFirm([{ id: 't1', name: 'One', createdAt: at }, { id: 't2', name: 'Two', createdAt: at }]), undefined);
    assert.equal(soleFirm(undefined), undefined);
  });
});

describe('a phone on the people of a firm', () => {
  let projectId = '';
  let grantId = '';

  before(async () => {
    // The first sign-in makes the firm and its owner.
    assert.equal((await call('GET', '/api/members', { token: owner() })).status, 200);
    const made = await call('POST', '/api/projects', {
      token: owner(),
      body: { name: 'Phone plot', type: 'residential', location: 'Whitefield', city: 'Bengaluru', owner: 'Owner' },
    });
    projectId = (made.body as { id: string }).id;
  });

  it('is taken when somebody is invited, in the one shape', async () => {
    const res = await call('POST', '/api/members', { token: owner(), body: { email: 'staff@firm-one.in', role: 'staff', phone: '98000 00000' } });
    assert.equal(res.status, 201);
    assert.equal((res.body as { phone?: string }).phone, '+919800000000');
    const listed = (await call('GET', '/api/members', { token: owner() })).body as { members: Array<{ email: string; phone?: string }> };
    assert.equal(listed.members.find((m) => m.email === 'staff@firm-one.in')?.phone, '+919800000000');
    assert.equal(listed.members.find((m) => m.email === 'owner@firm-one.in')?.phone, undefined, 'a person with no phone has none');
  });

  it('refuses a phone that is already somebody else’s in the firm, however it is written', async () => {
    const invite = await call('POST', '/api/members', { token: owner(), body: { email: 'other@firm-one.in', phone: '+91 98000-00000' } });
    assert.equal(invite.status, 409);
    const set = await call('PATCH', `/api/members/${encodeURIComponent('owner@firm-one.in')}`, { token: owner(), body: { phone: '9800000000' } });
    assert.equal(set.status, 409);
  });

  it('refuses what is not a phone', async () => {
    const res = await call('POST', '/api/members', { token: owner(), body: { email: 'other@firm-one.in', phone: 'tomorrow' } });
    assert.equal(res.status, 400);
  });

  it('is changed and taken off from the member list, the role left as it was', async () => {
    const changed = await call('PATCH', `/api/members/${encodeURIComponent('staff@firm-one.in')}`, { token: owner(), body: { phone: '+91 98000 00001' } });
    assert.equal(changed.status, 200);
    assert.deepEqual(changed.body, { email: 'staff@firm-one.in', phone: '+919800000001', role: 'staff', signedIn: false });
    const off = await call('PATCH', `/api/members/${encodeURIComponent('staff@firm-one.in')}`, { token: owner(), body: { phone: '' } });
    assert.deepEqual(off.body, { email: 'staff@firm-one.in', role: 'staff', signedIn: false });
    assert.equal((await call('PATCH', `/api/members/${encodeURIComponent('staff@firm-one.in')}`, { token: owner(), body: {} })).status, 400);
  });

  it('is put on a collaborator added to a project, on the grant and the membership alike', async () => {
    const res = await call('POST', `/api/projects/${projectId}/people`, {
      token: owner(),
      body: { email: 'surveyor@site.in', role: 'contributor', allScopes: true, areas: ['site_record'], phone: '9800000002' },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    grantId = (res.body as { id: string }).id;
    assert.equal((res.body as { phone?: string }).phone, '+919800000002');
    const members = (await call('GET', '/api/members', { token: owner() })).body as { members: Array<{ email: string; phone?: string }> };
    assert.equal(members.members.find((m) => m.email === 'surveyor@site.in')?.phone, '+919800000002');
  });

  it('is changed on every record of the person, from either side', async () => {
    const fromGrant = await call('PATCH', `/api/projects/${projectId}/people/${grantId}`, { token: owner(), body: { phone: '+919800000003' } });
    assert.equal(fromGrant.status, 200);
    assert.equal((fromGrant.body as { phone?: string }).phone, '+919800000003');
    let members = (await call('GET', '/api/members', { token: owner() })).body as { members: Array<{ email: string; phone?: string }> };
    assert.equal(members.members.find((m) => m.email === 'surveyor@site.in')?.phone, '+919800000003');

    assert.equal((await call('PATCH', `/api/members/${encodeURIComponent('surveyor@site.in')}`, { token: owner(), body: { phone: '+919800000004' } })).status, 200);
    const people = (await call('GET', `/api/projects/${projectId}/people`, { token: owner() })).body as { people: Array<{ email: string; phone?: string }> };
    assert.equal(people.people.find((p) => p.email === 'surveyor@site.in')?.phone, '+919800000004');
    members = (await call('GET', '/api/members', { token: owner() })).body as { members: Array<{ email: string; phone?: string }> };
    assert.equal(members.members.find((m) => m.email === 'surveyor@site.in')?.phone, '+919800000004');
  });

  it('refuses on a grant a phone another person in the firm holds', async () => {
    assert.equal((await call('PATCH', `/api/members/${encodeURIComponent('staff@firm-one.in')}`, { token: owner(), body: { phone: '+919800000005' } })).status, 200);
    const res = await call('PATCH', `/api/projects/${projectId}/people/${grantId}`, { token: owner(), body: { phone: '98000 00005' } });
    assert.equal(res.status, 409);
  });

  it('reads a stored phone into the one shape, and keeps none that is not a phone, as the workspace is read', async () => {
    const { store, Store } = await import('../apps/api/src/store');
    const { storageAdapter } = await import('../apps/api/src/storage');
    const stored = (await storageAdapter.readStore())!;
    const tenantId = store.data.tenants![0]!.id;
    stored.memberships = [
      ...(stored.memberships ?? []),
      { tenantId, email: 'old@firm-one.in', role: 'staff', createdAt: '2026-01-01T00:00:00.000Z' },
      { tenantId, email: 'typed@firm-one.in', role: 'staff', phone: '98000 00009', createdAt: '2026-01-01T00:00:00.000Z' },
      { tenantId, email: 'garbled@firm-one.in', role: 'staff', phone: 'ask reception', createdAt: '2026-01-01T00:00:00.000Z' },
    ];
    await storageAdapter.writeStore(stored);
    // Another instance, starting, reads the workspace as stored.
    const other = new Store();
    await other.init();
    const read = (email: string) => other.data.memberships!.find((m) => m.email === email);
    assert.ok(read('old@firm-one.in'), 'a record written before phones is still read');
    assert.equal(read('old@firm-one.in')!.phone, undefined);
    assert.equal(read('typed@firm-one.in')!.phone, '+919800000009', 'one written by hand is read into the one shape');
    assert.ok(read('garbled@firm-one.in'));
    assert.ok(!('phone' in read('garbled@firm-one.in')!), 'and one that is no phone is not kept');
    assert.equal(read('surveyor@site.in')!.phone, '+919800000004');
    assert.equal(other.data.grants!.find((g) => g.email === 'surveyor@site.in')!.phone, '+919800000004');
  });
});
