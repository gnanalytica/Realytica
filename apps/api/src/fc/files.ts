/**
 * A file Field Companion sends: never its bytes in the call, a short-lived
 * signed address of it in Field Companion's own storage (suite contract
 * §9.1). The call names the file's exact size and SHA-256, and the signature
 * covers those, so the bytes fetched here are the ones the person sent even
 * though the address itself is a bearer link.
 *
 * The address is trusted only as far as it must be: an origin on the
 * deployment's list (`FIELD_COMPANION_MEDIA_ORIGINS`), the storage's signed
 * path, not yet expired. It is fetched with no credentials, no redirect
 * followed, a time limit, and read no further than the size it was said to
 * be. Then the size, the hash and the kind its first bytes show must all
 * agree with what the call said.
 *
 * The address, the bytes and the file's name are never logged: only Field
 * Companion's id of the file and why it was refused.
 */

import { createHash } from 'node:crypto';

/** The file as a call names it (suite contract §9.1). */
export interface FcFileRef {
  fcMediaId: string;
  url: string;
  expiresAt: string;
  contentType: string;
  sizeBytes: number;
  sha256: string;
  fileName: string;
}

export const PDF = 'application/pdf';
export const JPEG = 'image/jpeg';
export const PNG = 'image/png';
export const WEBP = 'image/webp';
export const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const EXT: Record<string, string> = { [PDF]: '.pdf', [JPEG]: '.jpg', [PNG]: '.png', [WEBP]: '.webp', [DOCX]: '.docx' };

/**
 * Why a file was not taken. `file_unavailable` may pass: Field Companion
 * signs a fresh address and sends the same request again. The rest are
 * final.
 */
export type FcFileFailure = 'file_refused' | 'file_unavailable' | 'too_large' | 'file_type' | 'file_mismatch';

/** How each failure is answered, the same in every product (§9.1). */
export const FC_FILE_STATUS: Record<FcFileFailure, number> = {
  file_unavailable: 502,
  file_refused: 422,
  too_large: 413,
  file_type: 415,
  file_mismatch: 422,
};

export type FcFileFetched = { ok: true; bytes: Buffer; contentType: string; ext: string } | { ok: false; failure: FcFileFailure };

/** The storage's signed download path: nothing else is fetched. */
const SIGNED_PATH = '/storage/v1/object/sign/';
/** An address that runs out within this is as good as run out: it would by the time it is fetched. */
const EXPIRY_MARGIN_MS = 5_000;
const FETCH_TIMEOUT_MS = 20_000;

/** The origins on the list, as origins: one per comma, anything that is not an address left out. */
export function mediaOrigins(value: string | undefined): string[] {
  const out: string[] = [];
  for (const part of (value ?? '').split(',')) {
    const held = part.trim();
    if (!held) continue;
    try {
      const url = new URL(held);
      if (url.protocol === 'https:' || url.protocol === 'http:') out.push(url.origin);
    } catch {
      // Not an address: it names no origin.
    }
  }
  return out;
}

/** The kind a file's first bytes show, of the kinds taken here; undefined for any other. A ZIP is a Word document only when it was said to be one. */
export function sniff(bytes: Buffer, declared: string): string | undefined {
  if (bytes.length >= 5 && bytes.subarray(0, 5).equals(Buffer.from('%PDF-', 'latin1'))) return PDF;
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return JPEG;
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return PNG;
  if (bytes.length >= 12 && bytes.subarray(0, 4).equals(Buffer.from('RIFF', 'latin1')) && bytes.subarray(8, 12).equals(Buffer.from('WEBP', 'latin1'))) return WEBP;
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])) && declared === DOCX) return DOCX;
  return undefined;
}

/** A file's name as it may be shown: at most 180 characters, no slashes, no control characters. Never a storage path. */
export function shownFileName(name: string): string {
  const kept = name.replace(/[/\\\u0000-\u001f\u007f]/g, '').trim();
  return kept.slice(0, 180) || 'document';
}

const say = (ref: Pick<FcFileRef, 'fcMediaId'>, failure: FcFileFailure): void => {
  console.warn(`[fc] file ${String(ref.fcMediaId).slice(0, 100)} not taken: ${failure}`);
};

/** The body read to its end, or to one byte past `most`: past it is not read on. */
async function readCapped(body: ReadableStream<Uint8Array> | null, most: number): Promise<{ bytes: Buffer; over: boolean }> {
  if (!body) return { bytes: Buffer.alloc(0), over: false };
  const reader = body.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > most) return { bytes: Buffer.alloc(0), over: true };
      chunks.push(Buffer.from(value));
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  return { bytes: Buffer.concat(chunks, total), over: false };
}

/**
 * Fetch a file Field Companion names, checked at every step (§9.1). Never
 * throws: whatever goes wrong is one of the failures, so nothing that
 * carries the address reaches a log.
 */
export async function fetchFcFile(
  ref: FcFileRef,
  opts: { allowedOrigins: readonly string[]; maxBytes: number; types: readonly string[]; now?: Date; fetchImpl?: typeof fetch },
): Promise<FcFileFetched> {
  const refuse = (failure: FcFileFailure): FcFileFetched => {
    say(ref, failure);
    return { ok: false, failure };
  };
  let url: URL;
  try {
    url = new URL(ref.url);
  } catch {
    return refuse('file_refused');
  }
  const allowed = opts.allowedOrigins.find((origin) => origin === url.origin);
  if (!allowed) return refuse('file_refused');
  // Over https only, unless the origin on the list is itself plain http (a developer's own machine).
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && allowed.startsWith('http:'))) return refuse('file_refused');
  if (url.username || url.password || !url.pathname.startsWith(SIGNED_PATH)) return refuse('file_refused');
  const now = (opts.now ?? new Date()).getTime();
  const expires = Date.parse(ref.expiresAt);
  if (!(expires > now + EXPIRY_MARGIN_MS)) return refuse('file_unavailable');
  if (!Number.isSafeInteger(ref.sizeBytes) || ref.sizeBytes < 1) return refuse('file_mismatch');
  if (ref.sizeBytes > opts.maxBytes) return refuse('too_large');

  let res: Response;
  try {
    // No credentials or headers are sent, and Node's fetch keeps no cache, so nothing of it is kept here either.
    res = await (opts.fetchImpl ?? fetch)(url.toString(), { redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch {
    return refuse('file_unavailable');
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => undefined);
    return refuse('file_unavailable');
  }
  let read: { bytes: Buffer; over: boolean };
  try {
    read = await readCapped(res.body, ref.sizeBytes);
  } catch {
    return refuse('file_unavailable');
  }
  if (read.over || read.bytes.length !== ref.sizeBytes) return refuse('file_mismatch');
  if (createHash('sha256').update(read.bytes).digest('hex') !== ref.sha256.toLowerCase()) return refuse('file_mismatch');
  const kind = sniff(read.bytes, ref.contentType);
  if (!kind || kind !== ref.contentType || !opts.types.includes(kind)) return refuse('file_type');
  return { ok: true, bytes: read.bytes, contentType: kind, ext: EXT[kind]! };
}
