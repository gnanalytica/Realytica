/**
 * What Field Companion is told of a firm: its projects and its people with a
 * phone, whole, every time (`POST {FC}/webhooks/realytica/sync`).
 *
 * Sent after linking, on Field Companion's asking (`/api/fc/resync`), and when
 * what it would say has changed: the often run works the snapshot out for
 * every linked firm and sends it only where it differs from the last one
 * sent, so a firm is told at most once a run (every ten minutes, and never
 * more than once a minute however the runs fall).
 */

import { createHash, randomUUID } from 'node:crypto';
import { standingRecords, standingText } from '@realytica/shared';
import { changeFc, liveLinkOf, liveLinks, type FcLink } from './documents';
import { FC_TIMEOUT_MS, postFc } from './client';
import { firmPeople, firmProjects, freshFirm, projectIdsOf } from './people';
import { open } from '../flows/secret-box';
import { store } from '../store';

export interface FcSyncSnapshot {
  projects: Array<{ id: string; name: string; reference: string; stage: string; address: string; city: string; towers: Array<{ id: string; name: string }> }>;
  people: Array<{ ref: string; name: string; phone: string; firmRole: string; professionalRole: string | null; projectIds: string[] }>;
}

/** The snapshot as it stands: every project of the firm, every person with a phone. */
export function syncSnapshot(tenantId: string, now = new Date()): FcSyncSnapshot {
  const projects = firmProjects(tenantId)
    .map((project) => ({
      id: project.id,
      // Field Companion needs a name: a project without one goes by its reference.
      name: project.name?.trim() || project.reference || project.id,
      reference: project.reference,
      stage: project.currentStage,
      address: project.siteAddress?.trim() || project.location,
      city: project.city,
      towers: standingRecords(project, 'shared.buildings')
        .map((record) => ({ id: record.id, name: standingText(record, 'name') ?? '' }))
        .filter((tower) => tower.name),
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const people = firmPeople(tenantId, now)
    .map((person) => ({
      ref: person.ref,
      name: person.name ?? person.email.split('@')[0]!,
      phone: person.phone,
      firmRole: person.firmRole,
      professionalRole: person.professionalRole,
      projectIds: projectIdsOf(person).sort(),
    }))
    .sort((a, b) => a.ref.localeCompare(b.ref));
  return { projects, people };
}

const hashOf = (snapshot: FcSyncSnapshot): string => createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');

/** Least time between two snapshots sent for one firm when nothing asked for it. */
export const SYNC_EVERY_MS = 60_000;

export type SyncOutcome = 'sent' | 'unchanged' | 'not_linked' | 'failed' | 'ended';

/**
 * Send a firm's snapshot. With `force` it goes whatever was sent before (after
 * linking, and on Field Companion's asking); without, only when it differs and
 * the last went more than a minute ago. A 401 answer means Field Companion
 * holds no such link any more: the link is ended here too.
 */
export async function pushSync(tenantId: string, opts: { force?: boolean; now?: Date } = {}): Promise<SyncOutcome> {
  const now = opts.now ?? new Date();
  const link = await liveLinkOf(tenantId);
  if (!link) return 'not_linked';
  await freshFirm(tenantId);
  const snapshot = syncSnapshot(tenantId, now);
  const hash = hashOf(snapshot);
  if (!opts.force) {
    if (link.syncHash === hash && link.lastSyncOk) return 'unchanged';
    if (link.lastSyncAt && now.getTime() - Date.parse(link.lastSyncAt) < SYNC_EVERY_MS) return 'unchanged';
  }
  let status = 0;
  let error: string | undefined;
  try {
    const answer = await postFc('/webhooks/realytica/sync', { syncId: randomUUID(), ...snapshot }, { link: { linkId: link.linkId, secret: open(link.secret) }, timeoutMs: FC_TIMEOUT_MS.sync });
    status = answer.status;
    if (status < 200 || status >= 300) error = `Field Companion answered ${status}.`;
  } catch (err) {
    error = (err as Error).name === 'TimeoutError' ? 'Field Companion did not answer in time.' : (err as Error).message;
  }
  if (status === 401) {
    await endLink(tenantId, link.linkId, 'field-companion', now);
    return 'ended';
  }
  await changeFc('fc-links', (held) => {
    const live = held.links.find((row) => row.linkId === link.linkId && !row.endedAt);
    if (!live) return;
    live.lastSyncAt = now.toISOString();
    live.lastSyncOk = !error;
    if (error) live.lastSyncError = error.slice(0, 300);
    else {
      delete live.lastSyncError;
      live.syncHash = hash;
      live.syncedRefs = snapshot.people.map((person) => person.ref);
    }
  });
  return error ? 'failed' : 'sent';
}

/** Every linked firm whose snapshot changed: the often and daily runs. */
export async function syncChanged(now = new Date()): Promise<Record<string, SyncOutcome>> {
  const out: Record<string, SyncOutcome> = {};
  for (const link of await liveLinks()) {
    if (!(store.data.tenants ?? []).some((tenant) => tenant.id === link.tenantId)) continue;
    out[link.tenantId] = await pushSync(link.tenantId, { now }).catch(() => 'failed' as const);
  }
  return out;
}

/**
 * End one link of a firm's here: the one named, and only while it is still
 * live. Nothing is sent: the caller has told, or been told by, the other
 * side. Named by its id, so an answer about a link that has already ended
 * (a call in flight while the firm unlinked and linked again) never ends the
 * one made since.
 */
export async function endLink(tenantId: string, linkId: string, by: string, now = new Date()): Promise<FcLink | undefined> {
  return changeFc('fc-links', (held) => {
    const live = held.links.find((row) => row.tenantId === tenantId && row.linkId === linkId && !row.endedAt);
    if (!live) return undefined;
    live.endedAt = now.toISOString();
    live.endedBy = by;
    return { ...live };
  });
}
