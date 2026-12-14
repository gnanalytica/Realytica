/**
 * The signature both sides of the Field Companion link make and check (suite
 * contract §1), pinned to the contract's test vector, and the ways a call is
 * refused: a time too far off, no signature, a wrong one, another body.
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FC_HEADER, fcHeaders, signFc, verifyFc } from '../apps/api/src/fc/sign';

const SECRET = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const BODY = '{"phone":"+919800000000"}';
const AT = 1765700000;
const WANTED = 'sha256=72235bfcb88828fbf2441c773f1d5625a25d664b8bf49039a5be9e5e32f65bd2';
const atSecond = (seconds: number) => new Date(seconds * 1000);

describe('signing a call to or from Field Companion', () => {
  it('gives the contract’s test vector', () => {
    assert.equal(signFc(SECRET, AT, BODY), WANTED);
    assert.equal(signFc(SECRET, String(AT), Buffer.from(BODY, 'utf8')), WANTED);
  });

  it('accepts the test vector within five minutes either side', () => {
    for (const now of [AT, AT - 300, AT + 300]) assert.deepEqual(verifyFc(SECRET, String(AT), WANTED, Buffer.from(BODY), atSecond(now)), { ok: true });
  });

  it('refuses a time further off than five minutes, or none', () => {
    assert.deepEqual(verifyFc(SECRET, String(AT), WANTED, Buffer.from(BODY), atSecond(AT + 301)), { ok: false, why: 'stale' });
    assert.deepEqual(verifyFc(SECRET, String(AT), WANTED, Buffer.from(BODY), atSecond(AT - 301)), { ok: false, why: 'stale' });
    assert.deepEqual(verifyFc(SECRET, undefined, WANTED, Buffer.from(BODY), atSecond(AT)), { ok: false, why: 'no_time' });
    assert.deepEqual(verifyFc(SECRET, '17657e5', WANTED, Buffer.from(BODY), atSecond(AT)), { ok: false, why: 'no_time' });
  });

  it('refuses a missing signature, one for another body, another time or another secret', () => {
    assert.equal(verifyFc(SECRET, String(AT), undefined, Buffer.from(BODY), atSecond(AT)).ok, false);
    assert.equal(verifyFc(SECRET, String(AT), WANTED.slice(7), Buffer.from(BODY), atSecond(AT)).ok, false);
    assert.equal(verifyFc(SECRET, String(AT), WANTED, Buffer.from('{"phone":"+919800000001"}'), atSecond(AT)).ok, false);
    assert.equal(verifyFc(SECRET, String(AT + 1), WANTED, Buffer.from(BODY), atSecond(AT)).ok, false);
    assert.equal(verifyFc(SECRET.replace('0', '1'), String(AT), WANTED, Buffer.from(BODY), atSecond(AT)).ok, false);
  });

  it('puts the link, the time and the signature on the three headers', () => {
    const headers = fcHeaders('link-1', SECRET, BODY, atSecond(AT));
    assert.deepEqual(headers, { [FC_HEADER.link]: 'link-1', [FC_HEADER.timestamp]: String(AT), [FC_HEADER.signature]: WANTED });
  });
});
