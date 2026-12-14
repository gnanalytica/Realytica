/**
 * Notices for people on WhatsApp: every notice Realytica writes for a person
 * by mail or push (`tell.ts`, `notify.ts`) is also queued for Field
 * Companion, when the person has a phone and their firm a live link, and
 * posted, signed, to `{FC}/webhooks/realytica/event`.
 *
 * Queued once by an id worked out from the notice and the person, so a notice
 * taken twice (given back after a failed mail, and taken again) is one event.
 * Tried at once, then by the often run (every ten minutes) and the daily run,
 * five tries in all, further apart each time. What Field Companion refuses for
 * good (400, 404, 409, 410, 413, 422) is not tried again. A 401 means it holds
 * no such link any more: the link ends here too.
 *
 * A link ended here goes through the same outbox: Field Companion is told
 * with a signed `/unlink` and body `{}`, by that link's own secret, tried
 * again until it takes it (`queueUnlink`).
 *
 * Kinds as the contract names them. A notice of a kind the contract does not
 * name goes as the nearest: a paper owed now in hand as `paper_filed`, a reply
 * to a request as `request_answered`, a period due as `alert`, and an alert
 * about an action past its date as `action_overdue`.
 */

import { createHash } from 'node:crypto';
import {
  papersPlacePath,
  sameEmail,
  soleFirm,
  type DdProject,
  type ProjectAlert,
  type TellLine,
} from '@realytica/shared';
import { changeFc, liveLinkOf, readFc, type FcNoticeKind, type FcOutboxEvent } from './documents';
import { FC_TIMEOUT_MS, FC_URL_ENV, postFc } from './client';
import { firmPeople, type FcPerson } from './people';
import { appUrl, clip, projectUrl } from './shape';
import { endLink, pushSync } from './sync';
import { open } from '../flows/secret-box';
import { finishAfterReply } from '../runs/background';
import { store } from '../store';

export const FC_EVENT_TRIES = 5;
/** Field Companion's answers that say trying again will not help. */
export const FC_FINAL = new Set([400, 404, 409, 410, 413, 422]);
/** How long after each failed try the next is due: a minute, then ten, an hour, six. */
const BACKOFF_MS = [60_000, 600_000, 3_600_000, 21_600_000];
/** Events are kept a fortnight, the decided ones a week, and never more than this many. */
const KEPT_MS = 14 * 86_400_000;
const DECIDED_KEPT_MS = 7 * 86_400_000;
const MOST_KEPT = 5_000;

export interface FcNotice {
  kind: FcNoticeKind;
  title: string;
  detail: string;
  action: string;
  url: string;
}

const TELL_KIND: Record<TellLine['kind'], FcNoticeKind> = {
  paper_filed: 'paper_filed',
  value_accepted: 'value_accepted',
  value_changed: 'value_changed',
  line_answered: 'paper_filed',
  request_answered: 'request_answered',
  request_replied: 'request_answered',
  period_due: 'alert',
};

export function fcEventId(...parts: string[]): string {
  return `rl_${createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32)}`;
}

function tenantOf(project: DdProject): string | undefined {
  return project.tenantId ?? soleFirm(store.data.tenants);
}

/** The person with a phone that an address names in this firm, if any. */
function withPhone(people: readonly FcPerson[], email: string): FcPerson | undefined {
  return people.find((person) => sameEmail(person.email, email));
}

function eventBody(eventId: string, projectId: string, ref: string, notice: FcNotice): string {
  return JSON.stringify({
    eventId,
    type: 'notice',
    projectId,
    recipients: [ref],
    notice: { kind: notice.kind, title: clip(notice.title), detail: clip(notice.detail), action: clip(notice.action, 140), url: notice.url },
  });
}

/**
 * Queue notices for people of one firm, once each, and try them at once with
 * nothing waiting on it: the send goes on past the reply (or the run), so
 * mail and push, and the run's other jobs, are never held up by a slow Field
 * Companion. What does not go is tried again by the often and daily runs.
 * Never throws.
 */
export async function queueNotices(tenantId: string, notices: ReadonlyArray<{ key: string; projectId: string; email: string; notice: FcNotice }>, now = new Date()): Promise<number> {
  try {
    // A deployment with no Field Companion reads no link store on every notice.
    if (!notices.length || !process.env[FC_URL_ENV]?.trim() || !(await liveLinkOf(tenantId))) return 0;
    const people = firmPeople(tenantId, now);
    const fresh: FcOutboxEvent[] = [];
    for (const held of notices) {
      const person = withPhone(people, held.email);
      if (!person) continue;
      const eventId = fcEventId(held.key, person.ref);
      fresh.push({ eventId, tenantId, createdAt: now.toISOString(), attempts: 0, status: 'pending', nextAttemptAt: now.toISOString(), body: eventBody(eventId, held.projectId, person.ref, held.notice) });
    }
    if (!fresh.length) return 0;
    const added = await changeFc('fc-outbox', (doc) => {
      const known = new Set(doc.events.map((event) => event.eventId));
      const adding = fresh.filter((event) => !known.has(event.eventId) && known.add(event.eventId));
      doc.events.push(...adding);
      prune(doc.events, now);
      return adding.map((event) => event.eventId);
    });
    if (added.length) finishAfterReply(deliverOutbox({ only: new Set(added) }).catch((err: Error) => console.warn(`[fc] could not send notices for ${tenantId}: ${err.message}`)));
    return added.length;
  } catch (err) {
    console.warn(`[fc] could not queue notices for ${tenantId}: ${(err as Error).message}`);
    return 0;
  }
}

function prune(events: FcOutboxEvent[], now: Date): void {
  const at = now.getTime();
  const kept = events.filter((event) => {
    const age = at - Date.parse(event.createdAt);
    return event.status === 'pending' ? age < KEPT_MS : age < DECIDED_KEPT_MS;
  });
  events.splice(0, events.length, ...kept.slice(-MOST_KEPT));
}

/** The notices a save took for people, as Field Companion is told them. */
export async function queueTold(project: DdProject, messages: ReadonlyArray<{ to: string; lines: readonly TellLine[] }>, now = new Date()): Promise<number> {
  const tenantId = tenantOf(project);
  if (!tenantId || !process.env[FC_URL_ENV]?.trim()) return 0;
  const notices = messages.flatMap((message) =>
    message.lines.map((line) => ({
      key: `tell/${project.id}/${line.id}`,
      projectId: project.id,
      email: message.to,
      notice: {
        kind: TELL_KIND[line.kind],
        title: line.title,
        detail: line.detail ?? '',
        action: line.action,
        url: line.open ? appUrl(papersPlacePath(project.id, line.open)) : projectUrl(project.id),
      },
    })),
  );
  return queueNotices(tenantId, notices, now);
}

/** An alert raised, for the people it is sent to. */
export async function queueAlert(project: DdProject, alert: ProjectAlert, to: readonly string[], now = new Date()): Promise<number> {
  const tenantId = tenantOf(project);
  if (!tenantId || !process.env[FC_URL_ENV]?.trim()) return 0;
  const notice: FcNotice = {
    kind: alert.key.startsWith('action:') ? 'action_overdue' : 'alert',
    title: alert.title,
    detail: alert.detail,
    action: alert.dueOn ? `Due ${alert.dueOn.slice(0, 10)}. Open it in Realytica.` : 'Open it in Realytica.',
    url: projectUrl(project.id),
  };
  return queueNotices(tenantId, to.map((email) => ({ key: `alert/${project.id}/${alert.id}/${alert.raisedAt}`, projectId: project.id, email, notice })), now);
}

/**
 * Post what is due. With `only`, just those events (the try at once); without,
 * every event whose next try has come (the often and daily runs). Returns how
 * many went. Never throws past a store that cannot be read.
 */
export async function deliverOutbox(opts: { now?: Date; only?: ReadonlySet<string> } = {}): Promise<{ sent: number; failed: number; gaveUp: number }> {
  const now = opts.now ?? new Date();
  const counts = { sent: 0, failed: 0, gaveUp: 0 };
  const due = (await readFc('fc-outbox')).events.filter((event) => event.status === 'pending' && (opts.only ? opts.only.has(event.eventId) : Date.parse(event.nextAttemptAt ?? event.createdAt) <= now.getTime()));
  const synced = new Set<string>();
  for (const event of due) {
    const tried = event.kind === 'unlink' ? await deliverUnlink(event) : await deliverNotice(event, now, synced);
    const outcome: Outcome = tried.status === 'pending' && event.attempts + 1 >= FC_EVENT_TRIES ? { ...tried, status: 'gave_up' } : tried;
    await changeFc('fc-outbox', (doc) => {
      const held = doc.events.find((row) => row.eventId === event.eventId);
      if (!held || held.status !== 'pending') return;
      held.attempts += 1;
      held.lastAttemptAt = now.toISOString();
      held.status = outcome.status;
      if (outcome.lastStatus !== undefined) held.lastStatus = outcome.lastStatus;
      if (outcome.lastError) held.lastError = outcome.lastError;
      else delete held.lastError;
      if (held.status === 'pending') held.nextAttemptAt = new Date(now.getTime() + BACKOFF_MS[Math.min(held.attempts - 1, BACKOFF_MS.length - 1)]!).toISOString();
      else {
        delete held.nextAttemptAt;
        delete held.body;
      }
    });
    if (outcome.status === 'sent') counts.sent += 1;
    else if (outcome.status === 'failed') counts.failed += 1;
    else if (outcome.status === 'gave_up') counts.gaveUp += 1;
  }
  return counts;
}

type Outcome = Pick<FcOutboxEvent, 'status' | 'lastStatus' | 'lastError'>;

/** Field Companion's answer to one try, as the outbox keeps it: sent, refused for good, or to be tried again. */
async function tryPost(path: string, body: unknown, link: { linkId: string; secret: string }, done: (status: number) => Outcome | undefined): Promise<Outcome> {
  let status = 0;
  let error: string | undefined;
  try {
    status = (await postFc(path, body, { link: { linkId: link.linkId, secret: open(link.secret) }, timeoutMs: FC_TIMEOUT_MS.event })).status;
  } catch (err) {
    error = (err as Error).name === 'TimeoutError' ? 'Field Companion did not answer in time.' : (err as Error).message;
  }
  const decided = status ? done(status) : undefined;
  if (decided) return decided;
  if (status >= 200 && status < 300) return { status: 'sent', lastStatus: status };
  if (FC_FINAL.has(status)) return { status: 'failed', lastStatus: status, lastError: `Field Companion refused it (${status}).` };
  return { status: 'pending', ...(status ? { lastStatus: status } : {}), lastError: clip(error ?? `Field Companion answered ${status}.`) };
}

/**
 * A link ended here, told to Field Companion: signed with that link's own
 * secret, body `{}`. Until it takes it, Field Companion keeps the link and
 * the firm's people, and refuses a new link as "already linked". A 401 is
 * Field Companion holding no such link: told, in effect.
 */
async function deliverUnlink(event: FcOutboxEvent): Promise<Outcome> {
  const link = (await readFc('fc-links')).links.find((row) => row.linkId === event.linkId && row.tenantId === event.tenantId);
  if (!link) return { status: 'gave_up', lastError: 'The link is no longer on record.' };
  return tryPost('/webhooks/realytica/unlink', {}, link, (status) => (status === 401 ? { status: 'sent', lastStatus: status } : undefined));
}

/**
 * A notice, over the firm's live link. A 401 means Field Companion holds no
 * such link any more: that link ends here too.
 *
 * Field Companion answers 200 to a notice for somebody its roster does not
 * hold yet, and drops it. So a notice for anybody the last snapshot it took
 * did not name (a phone added a moment ago) first has the firm's snapshot
 * sent, once a run.
 */
async function deliverNotice(event: FcOutboxEvent, now: Date, synced: Set<string>): Promise<Outcome> {
  let link = await liveLinkOf(event.tenantId);
  if (!link || !event.body) return { status: 'gave_up', lastError: 'The firm is no longer linked to Field Companion.' };
  const body = JSON.parse(event.body) as { recipients?: string[] };
  if (!synced.has(event.tenantId) && (body.recipients ?? []).some((ref) => !link!.syncedRefs?.includes(ref))) {
    synced.add(event.tenantId);
    await pushSync(event.tenantId, { force: true, now }).catch((err: Error) => console.warn(`[fc] could not send ${event.tenantId}'s snapshot ahead of a notice: ${err.message}`));
    link = await liveLinkOf(event.tenantId);
    if (!link) return { status: 'gave_up', lastError: 'The firm is no longer linked to Field Companion.' };
  }
  const outcome = await tryPost('/webhooks/realytica/event', body, link, (status) =>
    status === 401 ? { status: 'gave_up', lastStatus: status, lastError: 'Field Companion holds no such link any more.' } : undefined,
  );
  // That link, and no other: the firm may have linked again since this was sent.
  if (outcome.lastStatus === 401) await endLink(event.tenantId, link.linkId, 'field-companion', now);
  return outcome;
}

/**
 * Queue the news that a firm's link ended here, for Field Companion to be
 * told again and again until it takes it. One a link: queued twice, it is
 * the same.
 */
export async function queueUnlink(tenantId: string, linkId: string, now = new Date()): Promise<void> {
  const eventId = fcEventId('unlink', tenantId, linkId);
  await changeFc('fc-outbox', (doc) => {
    if (doc.events.some((event) => event.eventId === eventId)) return;
    doc.events.push({ eventId, tenantId, kind: 'unlink', linkId, createdAt: now.toISOString(), attempts: 1, status: 'pending', nextAttemptAt: new Date(now.getTime() + BACKOFF_MS[0]!).toISOString(), body: '{}' });
    prune(doc.events, now);
  });
}
