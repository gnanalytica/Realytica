/**
 * Fetching a file Field Companion names by a signed address (suite contract
 * §9.1): the shared test vector, and every address or file that is refused.
 * The fetch is a stub; nothing leaves the machine. The address, the bytes and
 * the file's name never reach a log.
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { describe, it } from 'node:test';
import { DOCX, FC_FILE_STATUS, JPEG, PDF, PNG, fetchFcFile, mediaOrigins, shownFileName, sniff, type FcFileRef } from '../apps/api/src/fc/files';

const ORIGIN = 'https://media.example.test';
const NOW = new Date('2026-12-15T10:10:00.000Z');
const VECTOR = Buffer.from('%PDF-1.4\n%%EOF\n', 'latin1');
const TYPES = [PDF, JPEG, PNG, DOCX];

function refOf(bytes: Buffer, over: Partial<FcFileRef> = {}): FcFileRef {
  return {
    fcMediaId: '0193b0a2-0000-7000-8000-000000000001',
    url: `${ORIGIN}/storage/v1/object/sign/field-companion/org-1/doc.pdf?token=secret-token`,
    expiresAt: '2026-12-15T10:20:00.000Z',
    contentType: PDF,
    sizeBytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    fileName: 'Fire NOC - Tower B.pdf',
    ...over,
  };
}

/** A storage that answers with these bytes, or this status, and says how it was asked. */
function storage(answer: { bytes?: Buffer; status?: number; headers?: Record<string, string> }) {
  const asked: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    asked.push({ url: String(input), init });
    return new Response(answer.bytes ?? null, { status: answer.status ?? 200, headers: answer.headers });
  }) as typeof fetch;
  return { asked, fetchImpl };
}

const take = (ref: FcFileRef, fetchImpl: typeof fetch, opts: { maxBytes?: number; origins?: string[] } = {}) =>
  fetchFcFile(ref, { allowedOrigins: opts.origins ?? [ORIGIN], maxBytes: opts.maxBytes ?? 15 * 1024 * 1024, types: TYPES, now: NOW, fetchImpl });

describe('fetching a file Field Companion names', () => {
  it('takes the shared test vector', async () => {
    assert.equal(VECTOR.length, 15);
    assert.equal(createHash('sha256').update(VECTOR).digest('hex'), '14bcd090baf31edba64e9cbd8cdfc15f943344aa72cb3675ad8e91bfcbce03ad');
    const { asked, fetchImpl } = storage({ bytes: VECTOR });
    const got = await take(refOf(VECTOR), fetchImpl);
    assert.deepEqual(got, { ok: true, bytes: VECTOR, contentType: PDF, ext: '.pdf' });
    assert.equal(asked.length, 1);
    assert.equal(asked[0]!.init?.redirect, 'manual', 'a redirect is not followed');
    assert.equal(asked[0]!.init?.headers, undefined, 'nothing but the address is sent');
  });

  it('refuses an address that is not the storage’s, before fetching it', async () => {
    const { asked, fetchImpl } = storage({ bytes: VECTOR });
    const cases: Array<[string, string]> = [
      ['another origin', 'https://evil.example.test/storage/v1/object/sign/field-companion/doc.pdf?token=t'],
      ['another path', `${ORIGIN}/storage/v1/object/public/field-companion/doc.pdf`],
      ['plain http against an https list', 'http://media.example.test/storage/v1/object/sign/field-companion/doc.pdf?token=t'],
      ['credentials in the address', 'https://user:pw@media.example.test/storage/v1/object/sign/field-companion/doc.pdf?token=t'],
      ['not an address', 'storage/v1/object/sign/doc.pdf'],
    ];
    for (const [why, url] of cases) assert.deepEqual(await take(refOf(VECTOR, { url }), fetchImpl), { ok: false, failure: 'file_refused' }, why);
    assert.deepEqual(await fetchFcFile(refOf(VECTOR), { allowedOrigins: mediaOrigins(undefined), maxBytes: 100, types: TYPES, now: NOW, fetchImpl }), { ok: false, failure: 'file_refused' }, 'no list set: every address is refused');
    assert.equal(asked.length, 0);
    // A developer's own machine, listed as plain http, is fetched over plain http.
    const local = storage({ bytes: VECTOR });
    const got = await take(refOf(VECTOR, { url: 'http://127.0.0.1:54321/storage/v1/object/sign/field-companion/doc.pdf?token=t' }), local.fetchImpl, { origins: ['http://127.0.0.1:54321'] });
    assert.equal(got.ok, true);
  });

  it('asks again for a fresh address where this one ran out, or the storage would not give it', async () => {
    const { fetchImpl } = storage({ bytes: VECTOR });
    assert.deepEqual(await take(refOf(VECTOR, { expiresAt: '2026-12-15T10:10:04.000Z' }), fetchImpl), { ok: false, failure: 'file_unavailable' });
    assert.deepEqual(await take(refOf(VECTOR, { expiresAt: 'soon' }), fetchImpl), { ok: false, failure: 'file_unavailable' });
    assert.deepEqual(await take(refOf(VECTOR), storage({ status: 302, headers: { location: 'https://evil.example.test/x' } }).fetchImpl), { ok: false, failure: 'file_unavailable' });
    assert.deepEqual(await take(refOf(VECTOR), storage({ status: 400 }).fetchImpl), { ok: false, failure: 'file_unavailable' });
    const failing = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    assert.deepEqual(await take(refOf(VECTOR), failing), { ok: false, failure: 'file_unavailable' });
  });

  it('refuses a file larger than the op takes, before fetching it', async () => {
    const { asked, fetchImpl } = storage({ bytes: VECTOR });
    assert.deepEqual(await take(refOf(VECTOR), fetchImpl, { maxBytes: 14 }), { ok: false, failure: 'too_large' });
    assert.equal(asked.length, 0);
  });

  it('refuses bytes that are not the ones the call named', async () => {
    const longer = Buffer.concat([VECTOR, Buffer.from('more')]);
    assert.deepEqual(await take(refOf(VECTOR), storage({ bytes: longer }).fetchImpl), { ok: false, failure: 'file_mismatch' }, 'longer than said');
    assert.deepEqual(await take(refOf(VECTOR), storage({ bytes: VECTOR.subarray(0, 10) }).fetchImpl), { ok: false, failure: 'file_mismatch' }, 'shorter than said');
    assert.deepEqual(await take(refOf(VECTOR, { sha256: 'a'.repeat(64) }), storage({ bytes: VECTOR }).fetchImpl), { ok: false, failure: 'file_mismatch' }, 'another hash');
  });

  it('refuses a file that is not the kind it was said to be, or not a kind taken', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    assert.deepEqual(await take(refOf(png, { contentType: PDF }), storage({ bytes: png }).fetchImpl), { ok: false, failure: 'file_type' }, 'a PNG said to be a PDF');
    assert.equal((await take(refOf(png, { contentType: PNG }), storage({ bytes: png }).fetchImpl)).ok, true);
    const zip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);
    assert.deepEqual(await take(refOf(zip, { contentType: 'application/zip' }), storage({ bytes: zip }).fetchImpl), { ok: false, failure: 'file_type' }, 'a ZIP that is not a Word document');
    assert.deepEqual(await take(refOf(zip, { contentType: DOCX }), storage({ bytes: zip }).fetchImpl), { ok: true, bytes: zip, contentType: DOCX, ext: '.docx' });
    const webp = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([4, 0, 0, 0]), Buffer.from('WEBP', 'latin1')]);
    assert.equal(sniff(webp, 'image/webp'), 'image/webp');
    assert.deepEqual(await take(refOf(webp, { contentType: 'image/webp' }), storage({ bytes: webp }).fetchImpl), { ok: false, failure: 'file_type' }, 'Realytica takes no WebP paper');
  });

  it('answers each failure with the status every product uses', () => {
    assert.deepEqual(FC_FILE_STATUS, { file_unavailable: 502, file_refused: 422, too_large: 413, file_type: 415, file_mismatch: 422 });
  });

  it('never logs the address, the token, the bytes or the file’s name', async () => {
    const lines: string[] = [];
    const kept = { warn: console.warn, log: console.log, error: console.error, info: console.info };
    for (const name of ['warn', 'log', 'error', 'info'] as const) console[name] = (...args: unknown[]) => lines.push(args.map(String).join(' '));
    try {
      await take(refOf(VECTOR, { url: 'https://evil.example.test/storage/v1/object/sign/a.pdf?token=secret-token' }), storage({ bytes: VECTOR }).fetchImpl);
      await take(refOf(VECTOR, { sha256: 'a'.repeat(64) }), storage({ bytes: VECTOR }).fetchImpl);
      await take(refOf(VECTOR), storage({ status: 500 }).fetchImpl);
    } finally {
      Object.assign(console, kept);
    }
    assert.equal(lines.length, 3);
    for (const line of lines) {
      assert.ok(!/secret-token|https?:|storage\/v1|Fire NOC|%PDF/.test(line), line);
      assert.match(line, /0193b0a2-0000-7000-8000-000000000001/);
    }
  });
});

describe('the media origins and a shown name', () => {
  it('reads the list of origins, leaving out what is not one', () => {
    assert.deepEqual(mediaOrigins(' https://abc.supabase.co/ , http://127.0.0.1:54321,not a url,ftp://x.example,'), ['https://abc.supabase.co', 'http://127.0.0.1:54321']);
    assert.deepEqual(mediaOrigins(''), []);
  });

  it('keeps a file’s name short, with no slashes or control characters', () => {
    assert.equal(shownFileName('..\\a/b\u0000c.pdf'), '..abc.pdf');
    assert.equal(shownFileName('x'.repeat(300)).length, 180);
    assert.equal(shownFileName('/\u0007'), 'document');
  });
});
