/**
 * The signature on every call between Realytica and Field Companion, both
 * ways (suite contract §1).
 *
 *     x-rl-link:      <linkId>
 *     x-rl-timestamp: <unix seconds>
 *     x-rl-signature: sha256=<hex HMAC-SHA256(secret as UTF-8 text, "<timestamp>.<raw body>")>
 *
 * Checked over the raw bytes, before anything is parsed, in constant time,
 * within five minutes either side of now. Every way a check can fail is the
 * same answer to the caller; the reason is for the log.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

/** How far a timestamp may be from now, either way. */
export const FC_SKEW_SECONDS = 300;

export const FC_HEADER = { link: 'x-rl-link', timestamp: 'x-rl-timestamp', signature: 'x-rl-signature' } as const;

function digest(secret: string, timestamp: string, raw: Buffer | string): Buffer {
  return createHmac('sha256', Buffer.from(secret, 'utf8'))
    .update(`${timestamp}.`)
    .update(typeof raw === 'string' ? Buffer.from(raw, 'utf8') : raw)
    .digest();
}

/** `sha256=<hex>` for a body at a time. */
export function signFc(secret: string, timestamp: number | string, raw: Buffer | string): string {
  return `sha256=${digest(secret, String(timestamp), raw).toString('hex')}`;
}

/** The three headers a signed call carries. */
export function fcHeaders(linkId: string, secret: string, raw: string, now = new Date()): Record<string, string> {
  const timestamp = Math.floor(now.getTime() / 1000);
  return { [FC_HEADER.link]: linkId, [FC_HEADER.timestamp]: String(timestamp), [FC_HEADER.signature]: signFc(secret, timestamp, raw) };
}

export type FcVerdict = { ok: true } | { ok: false; why: 'no_time' | 'stale' | 'no_signature' | 'bad_signature' };

/** Whether a call's timestamp and signature hold for this secret. */
export function verifyFc(secret: string, timestamp: string | undefined, signature: string | undefined, raw: Buffer, now = new Date()): FcVerdict {
  if (!timestamp || !/^\d{1,12}$/.test(timestamp)) return { ok: false, why: 'no_time' };
  if (Math.abs(Math.floor(now.getTime() / 1000) - Number(timestamp)) > FC_SKEW_SECONDS) return { ok: false, why: 'stale' };
  const given = /^sha256=([0-9a-f]{64})$/i.exec(signature?.trim() ?? '');
  if (!given) return { ok: false, why: 'no_signature' };
  const wanted = digest(secret, timestamp, raw);
  const sent = Buffer.from(given[1]!.toLowerCase(), 'hex');
  return sent.length === wanted.length && timingSafeEqual(sent, wanted) ? { ok: true } : { ok: false, why: 'bad_signature' };
}
