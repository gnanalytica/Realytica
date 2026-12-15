/**
 * A firm linked to Field Companion, over real HTTP, for the batch 2 routes:
 * papers sent from WhatsApp (`document`, `paper_match`), and the dispatch
 * board's list and assignments (`queue`, `assign`). Field Companion and its
 * file storage are stubs at invented addresses; nothing leaves the machine.
 *
 * Six people, all invented, phones fake:
 * - Asha, the owner: a lead everywhere.
 * - Cora, staff: a construction contributor, a viewer in legal.
 * - Lena, staff: the legal lead, a viewer in construction.
 * - Vera, a viewer of the firm.
 * - Sam, a collaborator with a contributor's grant, a construction contributor.
 * - Ravi, staff, with a phone: somebody to give a row to.
 */

import assert from 'node:assert/strict';
import { createHash, createSign, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DdProject, ProjectGrant } from '@realytica/shared';
import { signFc } from '../apps/api/src/fc/sign';

const JWKS_URL = 'https://example.test/jwks-fc-batch2';
const ISSUER = 'https://securetoken.google.com/realytica-fc-batch2';
const AUDIENCE = 'realytica-fc-batch2';
const FC = 'https://fc-batch2.example.test';
export const MEDIA = 'https://media-batch2.example.test';
const SECRET = 'b'.repeat(64);

export const PHONES = { asha: '+919800000100', cora: '+919800000101', lena: '+919800000102', vera: '+919800000103', sam: '+919800000104', ravi: '+919800000105' } as const;
export type Who = keyof typeof PHONES;

/** The shared test vector of suite contract §9.1. */
export const VECTOR = Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1');
export const VECTOR_SHA = '14bcd090baf31edba64e9cbd8cdfc15f943344aa72cb3675ad8e91bfcbce03ad';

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
const ENV = ['REALYTICA_DATA_DIR', 'REALYTICA_AUTH_MODE', 'REALYTICA_AUTH_ISSUER', 'REALYTICA_AUTH_AUDIENCE', 'REALYTICA_AUTH_JWKS_URL', 'REALYTICA_CREDENTIAL_KEY', 'FIELD_COMPANION_URL', 'FIELD_COMPANION_MEDIA_ORIGINS'];

/** What Field Companion was sent (its webhooks), by route. */
export const sent: Array<{ path: string; raw: string }> = [];

/** The files the stub storage serves, by path, and how often each was fetched. */
export const media = { files: new Map<string, Buffer>(), fetched: 0, status: [] as number[] };

export const refs = {} as Record<Who, string>;
export let tenantId = '';

async function call(method: string, route: string, opts: { token?: string; body?: unknown } = {}): Promise<{ status: number; body: any }> {
  const res = await realFetch(`${base}${route}`, {
    method,
    headers: { 'content-type': 'application/json', ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** A call from Field Companion, signed as the contract says. */
export async function fc(route: string, body: unknown): Promise<{ status: number; body: any }> {
  const raw = JSON.stringify(body);
  const at = Math.floor(Date.now() / 1000);
  const res = await realFetch(`${base}/api/fc/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-rl-link': 'lnk-batch2-1', 'x-rl-timestamp': String(at), 'x-rl-signature': signFc(SECRET, at, raw) },
    body: raw,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

/** The person a call names: their reference and phone. */
export const as = (who: Who) => ({ ref: refs[who], phone: PHONES[who] });

/** A file put in the stub storage, and the reference a call names it by. */
export function fileRef(name: string, bytes: Buffer = VECTOR, opts: { contentType?: string; expiresInMs?: number } = {}) {
  const at = `/storage/v1/object/sign/field-companion/org-1/${createHash('sha256').update(name).digest('hex').slice(0, 12)}.bin`;
  media.files.set(at, bytes);
  return {
    fcMediaId: `0193b0a2-0000-7000-8000-${createHash('sha256').update(name).digest('hex').slice(0, 12)}`,
    url: `${MEDIA}${at}?token=tok-${randomBytes(6).toString('hex')}`,
    expiresAt: new Date(Date.now() + (opts.expiresInMs ?? 600_000)).toISOString(),
    contentType: opts.contentType ?? 'application/pdf',
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    fileName: name,
  };
}

export async function settle(): Promise<void> {
  const { afterReplyWorkDone } = await import('../apps/api/src/runs/background');
  await afterReplyWorkDone();
}

export async function project(id: string): Promise<DdProject> {
  const { store } = await import('../apps/api/src/store');
  return store.data.projects!.find((held) => held.id === id)!;
}

/**
 * Start the API with the firm linked and its people in place. `build` makes
 * the project, as the test needs it; the team list is set here.
 */
export async function start(build: (lead: string) => DdProject): Promise<DdProject> {
  dataDir = mkdtempSync(path.join(tmpdir(), 'realytica-fc-batch2-'));
  process.env.REALYTICA_DATA_DIR = dataDir;
  process.env.REALYTICA_AUTH_MODE = 'oidc';
  process.env.REALYTICA_AUTH_ISSUER = ISSUER;
  process.env.REALYTICA_AUTH_AUDIENCE = AUDIENCE;
  process.env.REALYTICA_AUTH_JWKS_URL = JWKS_URL;
  process.env.REALYTICA_CREDENTIAL_KEY = randomBytes(32).toString('base64');
  process.env.FIELD_COMPANION_URL = FC;
  process.env.FIELD_COMPANION_MEDIA_ORIGINS = `${MEDIA}, https://other.example.test`;

  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url === JWKS_URL) return new Response(JSON.stringify({ keys: [jwkOf(signer.publicKey)] }), { status: 200, headers: { 'content-type': 'application/json' } });
    if (url.startsWith('http://127.0.0.1')) return realFetch(input as string, init);
    if (url.startsWith(MEDIA)) {
      media.fetched += 1;
      const status = media.status.shift() ?? 200;
      const bytes = media.files.get(new URL(url).pathname);
      if (status !== 200 || !bytes) return new Response('no', { status: status === 200 ? 404 : status });
      return new Response(bytes, { status: 200 });
    }
    if (url.startsWith(`${FC}/webhooks/realytica/`)) {
      const route = url.slice(`${FC}/webhooks/realytica/`.length);
      sent.push({ path: route, raw: String(init?.body ?? '') });
      if (route === 'link') return new Response(JSON.stringify({ linkId: 'lnk-batch2-1', orgName: 'Firm on Field Companion', secret: SECRET }), { status: 200, headers: { 'content-type': 'application/json' } });
      return new Response('{}', { status: 200 });
    }
    throw new Error(`this test has no network: ${url}`);
  }) as typeof fetch;

  const { app, initApp } = await import('../apps/api/src/app');
  await initApp();
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const owner = tokenFor('sub-asha', 'asha@firm.example');
  assert.equal((await call('GET', '/api/members', { token: owner })).body.me.role, 'owner');
  for (const [email, role] of [
    ['cora@firm.example', 'staff'],
    ['lena@firm.example', 'staff'],
    ['vera@firm.example', 'viewer'],
    ['sam@site.example', 'collaborator'],
    ['ravi@firm.example', 'staff'],
  ] as const) {
    assert.equal((await call('POST', '/api/members', { token: owner, body: { email, role } })).status, 201);
  }

  const { store } = await import('../apps/api/src/store');
  const { membershipIdOf } = await import('../apps/api/src/auth/membership-id');
  tenantId = store.data.tenants![0]!.id;
  const made = build('asha@firm.example');
  made.tenantId = tenantId;
  const at = new Date().toISOString();
  made.team = [
    { email: 'cora@firm.example', name: 'Cora', departments: { construction: 'contributor', legal: 'viewer' }, addedAt: at, addedBy: 'asha@firm.example' },
    { email: 'lena@firm.example', name: 'Lena', departments: { legal: 'lead', construction: 'viewer' }, addedAt: at, addedBy: 'asha@firm.example' },
    { email: 'sam@site.example', name: 'Sam', departments: { construction: 'contributor' }, addedAt: at, addedBy: 'asha@firm.example' },
  ];
  store.data.projects!.push(made);
  const grant: ProjectGrant = { id: 'grant-sam', tenantId, projectId: made.id, email: 'sam@site.example', phone: PHONES.sam, role: 'contributor', allAssessments: true, assessmentIds: [], allScopes: true, scopeKeys: [], areas: [], createdAt: at, createdBy: 'asha@firm.example' };
  store.data.grants = [grant];
  const names: Record<string, string> = { 'asha@firm.example': 'Asha Rao', 'cora@firm.example': 'Cora Das', 'lena@firm.example': 'Lena Iyer', 'vera@firm.example': 'Vera Nair', 'ravi@firm.example': 'Ravi Kumar' };
  for (const member of store.data.memberships!) {
    const who = member.email.split('@')[0] as Who;
    if (who !== 'sam' && PHONES[who]) member.phone = PHONES[who];
    if (names[member.email]) member.name = names[member.email];
  }
  for (const who of ['asha', 'cora', 'lena', 'vera', 'ravi'] as const) {
    refs[who] = `m:${membershipIdOf(store.data.memberships!.find((member) => member.email.startsWith(`${who}@`))!)}`;
  }
  refs.sam = 'g:grant-sam';
  await store.save();

  const linked = await call('POST', '/api/integrations/field-companion/link', { token: owner, body: { code: 'RL-ABCD-EFGH' } });
  assert.equal(linked.status, 201, JSON.stringify(linked.body));
  await settle();
  return made;
}

export async function stop(): Promise<void> {
  await settle();
  globalThis.fetch = realFetch;
  server?.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  rmSync(dataDir, { recursive: true, force: true });
  for (const name of ENV) delete process.env[name];
}
