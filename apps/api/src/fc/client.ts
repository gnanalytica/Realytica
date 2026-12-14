/**
 * Calls from Realytica to Field Companion (suite contract §1 and §3).
 *
 * Field Companion's address is `FIELD_COMPANION_URL`, set by whoever runs the
 * deployment; nobody types it on a page, so it is not checked the way a
 * webhook's address is. It must be https, except on this machine
 * (`localhost`, `127.0.0.1`), which is how it is developed and tested. A
 * redirect is never followed, an answer is read up to 256 KB and no further,
 * and every call has a deadline.
 */

import { fcHeaders } from './sign';

/** The longest answer read. */
export const FC_ANSWER_MOST = 256 * 1024;

/** Deadlines, by what the call is. */
export const FC_TIMEOUT_MS = { link: 8_000, sync: 20_000, event: 8_000, unlink: 8_000 } as const;

/** The setting that names Field Companion's address. */
export const FC_URL_ENV = 'FIELD_COMPANION_URL';

export class FcNotSet extends Error {}

/** Field Companion's address, without a trailing slash, or nothing where it is not set. */
export function fcBase(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const raw = env[FC_URL_ENV]?.trim();
  return raw ? raw.replace(/\/+$/, '') : undefined;
}

/** Why the address cannot be called, or nothing. */
export function fcBaseRefused(base: string): string | undefined {
  let url: URL;
  try {
    url = new URL(base);
  } catch {
    return `${FC_URL_ENV} is not a URL.`;
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return `${FC_URL_ENV} must begin https://.`;
  if (url.username || url.password) return `${FC_URL_ENV} cannot carry a user name or a password.`;
  return undefined;
}

export interface FcAnswer {
  status: number;
  /** The answer parsed as JSON, or undefined where it is not JSON or was too long. */
  body: unknown;
}

async function readCapped(res: Response): Promise<Buffer | undefined> {
  if (!res.body) return Buffer.alloc(0);
  const reader = res.body.getReader();
  const parts: Buffer[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > FC_ANSWER_MOST) {
      await reader.cancel().catch(() => undefined);
      return undefined;
    }
    parts.push(Buffer.from(value));
  }
  return Buffer.concat(parts);
}

/**
 * Post to Field Companion. Signed with the link's secret where a link is
 * given; unsigned (only the link call itself) where it is not. Throws where
 * the address is not set or not allowed, or nothing answered in time; any
 * answer, a refusal or a redirect included, is returned as it came.
 *
 * Signed at the moment it is sent, by the clock, never by a time a caller
 * carries for its own bookkeeping: a run that began minutes ago would send a
 * time Field Companion refuses (±300 s), and its 401 would end the link.
 */
export async function postFc(path: string, payload: unknown, opts: { link?: { linkId: string; secret: string }; timeoutMs: number }): Promise<FcAnswer> {
  const base = fcBase();
  if (!base) throw new FcNotSet(`${FC_URL_ENV} is not set.`);
  const refused = fcBaseRefused(base);
  if (refused) throw new FcNotSet(refused);
  const raw = JSON.stringify(payload);
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'Realytica-FieldCompanion/1',
      ...(opts.link ? fcHeaders(opts.link.linkId, opts.link.secret, raw, new Date()) : {}),
    },
    body: raw,
    signal: AbortSignal.timeout(opts.timeoutMs),
  });
  const bytes = await readCapped(res);
  let body: unknown;
  if (bytes?.length) {
    try {
      body = JSON.parse(bytes.toString('utf-8'));
    } catch {
      body = undefined;
    }
  }
  return { status: res.status, body };
}
