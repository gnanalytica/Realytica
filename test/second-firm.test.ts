/**
 * A second firm on one deployment.
 *
 * The first sign-in makes the only firm. A second is added by whoever runs
 * the deployment (`REALYTICA_OPERATORS`), with its first owner invited by
 * email. That owner signs in into the new firm, empty, and nothing of the
 * first firm is listed, opened or counted for them. Projects written before
 * tenancy, which name no firm, are given the first firm before the second
 * exists, so they do not change hands or vanish when it does.
 */

import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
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

const asha = () => tokenFor('sub-asha', 'asha@firm-one.in', 'Asha Rao');
const ravi = () => tokenFor('sub-ravi', 'ravi@firm-two.in', 'Ravi Kumar');

describe('adding a second firm', () => {
  let ashasProject = '';
  let ashasNames: string[] = [];
  let firmTwo = '';
  let legacyId = '';

  before(async () => {
    delete process.env.REALYTICA_OPERATORS;
    const made = await call('POST', '/api/projects', {
      token: asha(),
      body: { name: 'Firm One parcel', type: 'residential', location: 'Whitefield', city: 'Bengaluru', owner: 'Asha' },
    });
    assert.equal(made.status, 201);
    ashasProject = (made.body as { id: string }).id;
    // A project written before tenancy, which names no firm.
    const { store } = await import('../apps/api/src/store');
    const { createProject } = await import('@realytica/shared');
    const legacy = createProject({ name: 'Written before firms', type: 'residential', location: 'Yelahanka', city: 'Bengaluru' }, 'RYT-0900');
    delete legacy.tenantId;
    legacyId = legacy.id;
    store.data.projects!.push(legacy);
    await store.save();
    ashasNames = ((await call('GET', '/api/projects', { token: asha() })).body as Array<{ name: string }>).map((p) => p.name).sort();
    assert.ok(ashasNames.includes('Written before firms'), 'a project that names no firm is the only firm’s');
  });

  after(() => {
    delete process.env.REALYTICA_OPERATORS;
  });

  it('is not offered to the owner of the only firm unless they are named as an operator', async () => {
    const res = await call('POST', '/api/operator/firms', { token: asha(), body: { name: 'Firm Two', ownerEmail: 'ravi@firm-two.in' } });
    assert.equal(res.status, 404);
  });

  it('is not made while a project cannot be read, so none is left naming no firm (RLDI-10)', async () => {
    process.env.REALYTICA_OPERATORS = 'asha@firm-one.in';
    const { storageAdapter } = await import('../apps/api/src/storage');
    const { store } = await import('../apps/api/src/store');
    const real = storageAdapter.getDocumentVersioned.bind(storageAdapter);
    storageAdapter.getDocumentVersioned = async (...args: Parameters<typeof real>) => {
      if (args[0] === legacyId) throw new Error('storage did not answer');
      return real(...args);
    };
    let res: { status: number; body: unknown };
    try {
      res = await call('POST', '/api/operator/firms', { token: asha(), body: { name: 'Firm Two', ownerEmail: 'ravi@firm-two.in' } });
    } finally {
      storageAdapter.getDocumentVersioned = real;
    }
    assert.equal(res.status, 503, JSON.stringify(res.body));
    assert.equal((store.data.tenants ?? []).length, 1, 'no second firm');
  });

  it('is made by a named operator, with its first owner invited by email', async () => {
    process.env.REALYTICA_OPERATORS = 'asha@firm-one.in';
    const res = await call('POST', '/api/operator/firms', { token: asha(), body: { name: 'Firm Two', ownerEmail: 'ravi@firm-two.in' } });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const body = res.body as { firm: { id: string; name: string; people: number; projects: number }; owner: { email: string; role: string } };
    firmTwo = body.firm.id;
    assert.equal(body.firm.name, 'Firm Two');
    assert.equal(body.firm.projects, 0);
    assert.deepEqual(body.owner, { email: 'ravi@firm-two.in', role: 'owner', signedIn: false, inOtherFirms: false });

    const list = await call('GET', '/api/operator/firms', { token: asha() });
    assert.deepEqual((list.body as { firms: Array<{ name: string }> }).firms.map((f) => f.name).length, 2);
  });

  it('refuses a name already taken', async () => {
    assert.equal((await call('POST', '/api/operator/firms', { token: asha(), body: { name: 'firm two', ownerEmail: 'new@firm-three.in' } })).status, 409);
  });

  it('leaves the first firm every project it had, those that named no firm included', async () => {
    const names = ((await call('GET', '/api/projects', { token: asha() })).body as Array<{ name: string }>).map((p) => p.name).sort();
    assert.deepEqual(names, ashasNames);
    const { store } = await import('../apps/api/src/store');
    assert.equal((store.data.projects ?? []).filter((p) => !p.tenantId).length, 0, 'every project names its firm now');
  });

  it('signs its owner into the new firm, with nobody from the first in it', async () => {
    const res = await call('GET', '/api/members', { token: ravi() });
    assert.equal(res.status, 200);
    const body = res.body as { tenant: { id: string; name: string }; me: { role: string; tenantId: string }; members: Array<{ email: string }> };
    assert.equal(body.me.role, 'owner');
    assert.equal(body.me.tenantId, firmTwo);
    assert.equal(body.tenant.name, 'Firm Two');
    assert.deepEqual(body.members.map((m) => m.email), ['ravi@firm-two.in']);
  });

  it('shows the new firm nothing of the first, on any page that lists or counts', async () => {
    assert.deepEqual((await call('GET', '/api/projects', { token: ravi() })).body, []);
    assert.equal((await call('GET', `/api/projects/${ashasProject}`, { token: ravi() })).status, 404);
    for (const route of ['/api/work', '/api/portfolio', '/api/tell', '/api/setup', '/api/outside/tray', '/api/analytics/portfolio', '/api/telemetry']) {
      const res = await call('GET', route, { token: ravi() });
      const text = JSON.stringify(res.body);
      assert.ok(!text.includes(ashasProject) && !text.includes('Firm One parcel'), `${route} showed the first firm’s project`);
      for (const name of ashasNames) assert.ok(!text.includes(name), `${route} named ${name}`);
    }
  });

  it('keeps what the new firm makes from the first', async () => {
    const made = await call('POST', '/api/projects', {
      token: ravi(),
      body: { name: 'Firm Two tower', type: 'residential', location: 'Hebbal', city: 'Bengaluru', owner: 'Ravi' },
    });
    assert.equal(made.status, 201);
    const id = (made.body as { id: string }).id;
    assert.equal((await call('GET', `/api/projects/${id}`, { token: asha() })).status, 404);
    const names = ((await call('GET', '/api/projects', { token: asha() })).body as Array<{ name: string }>).map((p) => p.name);
    assert.ok(!names.includes('Firm Two tower'));
  });

  it('is not open to the new firm’s owner, who runs a firm and not the deployment', async () => {
    assert.equal((await call('GET', '/api/operator/firms', { token: ravi() })).status, 404);
    assert.equal((await call('POST', '/api/operator/firms', { token: ravi(), body: { name: 'Firm Four', ownerEmail: 'x@firm-four.in' } })).status, 404);
  });

  it('will not let two firms take people from one domain', async () => {
    assert.equal((await call('PATCH', '/api/members', { token: asha(), body: { autoJoinDomain: 'shared-domain.in' } })).status, 200);
    assert.equal((await call('PATCH', '/api/members', { token: ravi(), body: { autoJoinDomain: 'shared-domain.in' } })).status, 409);
  });
});
