/**
 * What the Field Companion link keeps: three small documents beside the
 * integrations' own (`integrations/documents.ts`), outside the workspace
 * document for the same reason theirs are: each has one kind of writer, and a
 * log that gains a line a call would otherwise be rewritten with every save.
 *
 * - `fc-links.json`: a firm's link, its id and its secret sealed with the
 *   deployment's credential key (`flows/secret-box.ts`), how the last sync
 *   went, and when it ended. One live link a firm.
 * - `fc-outbox.json`: the notices waiting to be posted to Field Companion,
 *   and those just sent, by their event id.
 * - `fc-acts.json`: the answer to every `act`, by its request id, for seven
 *   days, so a request sent twice is answered twice and done once.
 *
 * Every change reads the document as storage has it now and writes it
 * straight back, one change at a time a document on an instance.
 */

import { storageAdapter } from '../storage';

const HOLDER = '_integrations';

export interface FcLink {
  tenantId: string;
  linkId: string;
  /** The shared secret, sealed. Never sent back to a browser. */
  secret: string;
  orgName: string;
  linkedAt: string;
  linkedBy: string;
  /** The last full snapshot sent: when, how it went, and a hash of it, so an unchanged one is not sent again. */
  lastSyncAt?: string;
  lastSyncOk?: boolean;
  lastSyncError?: string;
  syncHash?: string;
  /** Set when the link ended, from either side. Nothing is sent or answered after. */
  endedAt?: string;
  endedBy?: string;
}

export type FcNoticeKind = 'paper_filed' | 'value_accepted' | 'value_changed' | 'alert' | 'action_overdue' | 'suggestions_waiting' | 'request_answered';

/** One notice for Field Companion, as the contract's `/event` body, with what the outbox needs to send it again. */
export interface FcOutboxEvent {
  eventId: string;
  tenantId: string;
  createdAt: string;
  attempts: number;
  status: 'pending' | 'sent' | 'failed' | 'gave_up';
  nextAttemptAt?: string;
  lastAttemptAt?: string;
  lastStatus?: number;
  lastError?: string;
  /** What is posted, byte for byte. Dropped once it is sent or given up. */
  body?: string;
}

export interface FcAct {
  /** `<tenantId>/<ref>/<requestId>` */
  key: string;
  at: string;
  status: number;
  answer: unknown;
  /** What a `photo` op stored, for an entry or a row of the same person's to take up later. */
  photo?: {
    ref: string;
    projectId: string;
    storageKey: string;
    fileName: string;
    mimeType: string;
    takenAt?: string;
    point?: { lat: number; lng: number };
    stationId?: string;
    caption?: string;
  };
}

interface Documents {
  'fc-links': { links: FcLink[] };
  'fc-outbox': { events: FcOutboxEvent[] };
  'fc-acts': { acts: FcAct[] };
}

const EMPTY: { [K in keyof Documents]: () => Documents[K] } = {
  'fc-links': () => ({ links: [] }),
  'fc-outbox': () => ({ events: [] }),
  'fc-acts': () => ({ acts: [] }),
};

/** The link store could not be read: every call that needs it is answered 503, never as if no firm were linked. */
export class FcStoreUnreadable extends Error {}

/**
 * A document as storage has it now. One never written reads as empty. One
 * that cannot be parsed throws `FcStoreUnreadable`: an unreadable link store
 * must not read as "no link", which would answer a live link's calls 401.
 */
export async function readFc<K extends keyof Documents>(name: K): Promise<Documents[K]> {
  let bytes: Buffer | null;
  try {
    bytes = await storageAdapter.getDocument(HOLDER, `${name}.json`);
  } catch (err) {
    throw new FcStoreUnreadable(`${name}.json could not be read: ${(err as Error).message}`);
  }
  if (!bytes) return EMPTY[name]();
  try {
    return { ...EMPTY[name](), ...(JSON.parse(bytes.toString('utf-8')) as Documents[K]) };
  } catch {
    throw new FcStoreUnreadable(`${name}.json could not be parsed`);
  }
}

const queues = new Map<string, Promise<unknown>>();

/** Read a document fresh, change it, and write it back. Answers with whatever the change returns. */
export async function changeFc<K extends keyof Documents, T>(name: K, change: (held: Documents[K]) => T): Promise<T> {
  const run = async (): Promise<T> => {
    const held = await readFc(name);
    const out = change(held);
    await storageAdapter.putDocument(HOLDER, `${name}.json`, Buffer.from(JSON.stringify(held)), 'application/json');
    return out;
  };
  const next = (queues.get(name) ?? Promise.resolve()).then(run, run);
  queues.set(name, next.catch(() => undefined));
  return next;
}

/** A firm's live link, or nothing. Throws `FcStoreUnreadable` when the store cannot be read. */
export async function liveLinkOf(tenantId: string): Promise<FcLink | undefined> {
  return (await readFc('fc-links')).links.find((link) => link.tenantId === tenantId && !link.endedAt);
}

/** Every live link. */
export async function liveLinks(): Promise<FcLink[]> {
  return (await readFc('fc-links')).links.filter((link) => !link.endedAt);
}
