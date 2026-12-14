/**
 * Linking a firm to Field Companion, and ending the link, from this side.
 *
 * An admin of the Field Companion organisation makes a code (`RL-XXXX-XXXX`,
 * 30 minutes, one use); an owner or a manager of the Realytica firm pastes it
 * on Integrations › Field Companion. Realytica redeems it, unsigned, and keeps
 * the link id and its secret, sealed, per firm. One live link a firm.
 *
 * A lost answer can be retried with the same code: Field Companion answers a
 * second redeem of the same code by the same firm, while the link is live and
 * within the 30 minutes, with the same link.
 */

import { envName } from '@realytica/agents';
import { changeFc, liveLinkOf, readFc, type FcLink } from './documents';
import { FC_TIMEOUT_MS, FC_URL_ENV, FcNotSet, fcBase, fcBaseRefused, postFc } from './client';
import { queueUnlink } from './outbox';
import { endLink, pushSync } from './sync';
import { open, seal, sealingAvailable } from '../flows/secret-box';
import { finishAfterReply } from '../runs/background';
import { store } from '../store';

/** `RL-` and two groups of four Crockford symbols: the code as it is sent to Field Companion. */
export const LINK_CODE = /^RL-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/;

const SYMBOLS = /^[0-9A-HJKMNP-TV-Z]{8}$/;

/**
 * A code as a person typed it, read the way Field Companion reads it: case,
 * spaces and dashes do not matter, O is 0, and I and L are 1. The `RL`
 * prefix is taken off only when eight symbols follow it. Sent on as
 * `RL-XXXX-XXXX`.
 */
export function linkCodeOf(raw: string): string | undefined {
  let text = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (text.length === 10 && text.startsWith('RL')) text = text.slice(2);
  text = text.replace(/O/g, '0').replace(/[IL]/g, '1');
  return SYMBOLS.test(text) ? `RL-${text.slice(0, 4)}-${text.slice(4)}` : undefined;
}

/** What is missing on this deployment for a link to be made or used, in words, by setting name. */
export function fcMissing(env: NodeJS.ProcessEnv = process.env): string[] {
  const missing: string[] = [];
  const base = fcBase(env);
  if (!base) missing.push(`${FC_URL_ENV} is not set: Realytica does not know where Field Companion is.`);
  else {
    const refused = fcBaseRefused(base);
    if (refused) missing.push(refused);
  }
  let sealing = false;
  try {
    sealing = sealingAvailable(env);
  } catch {
    sealing = false;
  }
  if (!sealing) missing.push(`${envName('CREDENTIAL_KEY')} is not set: the link's secret cannot be kept safely.`);
  return missing;
}

export interface FcLinkShown {
  linked: boolean;
  orgName?: string;
  linkedAt?: string;
  linkedBy?: string;
  lastSyncAt?: string;
  lastSyncOk?: boolean;
  lastSyncError?: string;
  /** The last link that ended, when none is live: who ended it and when. */
  ended?: { at: string; by: string; orgName: string };
}

export async function fcLinkShown(tenantId: string): Promise<FcLinkShown> {
  const links = (await readFc('fc-links')).links.filter((link) => link.tenantId === tenantId);
  const live = links.find((link) => !link.endedAt);
  if (live) {
    return {
      linked: true,
      orgName: live.orgName,
      linkedAt: live.linkedAt,
      linkedBy: live.linkedBy,
      ...(live.lastSyncAt ? { lastSyncAt: live.lastSyncAt, lastSyncOk: live.lastSyncOk === true } : {}),
      ...(live.lastSyncError ? { lastSyncError: live.lastSyncError } : {}),
    };
  }
  const last = links.filter((link) => link.endedAt).sort((a, b) => b.endedAt!.localeCompare(a.endedAt!))[0];
  return { linked: false, ...(last ? { ended: { at: last.endedAt!, by: last.endedBy ?? '', orgName: last.orgName } } : {}) };
}

export class LinkRefused extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const HEX64 = /^[0-9a-f]{64}$/;

/** Redeem a code for a firm. Refused, in words a person can act on, for anything but a link made. */
export async function linkFirm(tenantId: string, rawCode: string, by: string, now = new Date()): Promise<FcLink> {
  const missing = fcMissing();
  if (missing.length) throw new LinkRefused(missing.join(' '), 400);
  const code = linkCodeOf(rawCode);
  if (!code) throw new LinkRefused('That is not a link code. It looks like RL-XXXX-XXXX.', 400);
  if (await liveLinkOf(tenantId)) throw new LinkRefused('This firm is already linked to Field Companion. Unlink it first.', 409);
  const firm = (store.data.tenants ?? []).find((tenant) => tenant.id === tenantId);
  if (!firm) throw new LinkRefused('No such firm.', 404);

  let answer;
  try {
    answer = await postFc('/webhooks/realytica/link', { code, firmId: tenantId, firmName: firm.name }, { timeoutMs: FC_TIMEOUT_MS.link });
  } catch (err) {
    if (err instanceof FcNotSet) throw new LinkRefused(err.message, 400);
    throw new LinkRefused('Field Companion did not answer. Try again with the same code.', 502);
  }
  if (answer.status === 404) throw new LinkRefused('Field Companion does not know that code, or it was used or has expired. Ask for a new one.', 400);
  if (answer.status === 409) throw new LinkRefused('That Field Companion organisation, or this firm, is already linked. Unlink the other first.', 409);
  if (answer.status === 429) throw new LinkRefused('Too many tries. Wait a minute and try again with the same code.', 429);
  const body = answer.body as { linkId?: unknown; orgName?: unknown; secret?: unknown } | undefined;
  if (answer.status !== 200 || typeof body?.linkId !== 'string' || !body.linkId || typeof body.secret !== 'string' || !HEX64.test(body.secret)) {
    throw new LinkRefused(`Field Companion answered in a way Realytica does not read (${answer.status}). Try again with the same code.`, 502);
  }

  const link: FcLink = {
    tenantId,
    linkId: body.linkId.slice(0, 100),
    secret: seal(body.secret),
    orgName: typeof body.orgName === 'string' ? body.orgName.slice(0, 200) : '',
    linkedAt: now.toISOString(),
    linkedBy: by,
  };
  const made = await changeFc('fc-links', (held) => {
    // Two admins pasting at once: the first link made stands.
    const live = held.links.find((row) => row.tenantId === tenantId && !row.endedAt);
    if (live) return live.linkId === link.linkId ? live : undefined;
    held.links.push(link);
    return link;
  });
  if (!made) throw new LinkRefused('This firm is already linked to Field Companion. Unlink it first.', 409);
  // Field Companion is told the firm's projects and people at once.
  finishAfterReply(pushSync(tenantId, { force: true, now }).catch((err: Error) => console.warn(`[fc] first sync for ${tenantId} failed: ${err.message}`)));
  return made;
}

/**
 * End a firm's link, from this side. Field Companion is told first; whatever
 * it answers (or if it does not), the link ends here: a firm that unlinks is
 * not kept linked by the other side being down. What it answered is said.
 * Where it did not take it, it is told again from the outbox until it does,
 * so it does not keep the firm's people, or refuse the firm's next link.
 */
export async function unlinkFirm(tenantId: string, by: string, now = new Date()): Promise<{ ended: boolean; told: boolean }> {
  const live = await liveLinkOf(tenantId);
  if (!live) return { ended: false, told: false };
  let told = false;
  try {
    const answer = await postFc('/webhooks/realytica/unlink', {}, { link: { linkId: live.linkId, secret: open(live.secret) }, timeoutMs: FC_TIMEOUT_MS.unlink });
    // 401 is Field Companion holding no such link any more: told, in effect.
    told = (answer.status >= 200 && answer.status < 300) || answer.status === 401;
  } catch {
    told = false;
  }
  if (!told) await queueUnlink(tenantId, live.linkId, now).catch((err: Error) => console.warn(`[fc] could not queue telling Field Companion that ${tenantId} unlinked: ${err.message}`));
  await endLink(tenantId, live.linkId, by, now);
  return { ended: true, told };
}
