/**
 * The Field Companion link's own documents (`fc/documents.ts`), written by
 * more than one instance. Each change is written only over the copy it read:
 * another instance's write in between makes it read again and make the change
 * once more on what that instance wrote, so neither change is lost. A change
 * that changes nothing writes nothing.
 *
 * Another instance is stood in for by writing the document straight to
 * storage between this instance's read and its write.
 */

import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { before, describe, it } from 'node:test';

type Documents = typeof import('../apps/api/src/fc/documents');
let changeFc: Documents['changeFc'];
let readFc: Documents['readFc'];
let storageAdapter: typeof import('../apps/api/src/storage').storageAdapter;

before(async () => {
  process.env.REALYTICA_DATA_DIR = await mkdtemp(path.join(tmpdir(), 'realytica-fc-docs-'));
  ({ changeFc, readFc } = await import('../apps/api/src/fc/documents'));
  ({ storageAdapter } = await import('../apps/api/src/storage'));
});

const event = (eventId: string) => ({ eventId, tenantId: 'tnt_a', createdAt: new Date().toISOString(), attempts: 0, status: 'pending' as const });

/** Run `work` with storage's conditional write first doing `between` once, as another instance writing in that moment would. */
async function withWriteBetween<T>(between: () => Promise<void>, work: () => Promise<T>): Promise<{ out: T; conditionalWrites: number }> {
  const real = storageAdapter.putDocumentIf;
  let conditionalWrites = 0;
  let once = false;
  storageAdapter.putDocumentIf = async (...args) => {
    conditionalWrites += 1;
    if (!once) {
      once = true;
      await between();
    }
    return real(...args);
  };
  try {
    return { out: await work(), conditionalWrites };
  } finally {
    storageAdapter.putDocumentIf = real;
  }
}

/** Another instance's write: the document as storage has it, with its change, written plainly. */
async function elsewhere(eventId: string): Promise<void> {
  const held = await storageAdapter.getDocument('_integrations', 'fc-outbox.json');
  const doc = held ? (JSON.parse(held.toString('utf-8')) as { events: unknown[] }) : { events: [] };
  doc.events.push(event(eventId));
  await storageAdapter.putDocument('_integrations', 'fc-outbox.json', Buffer.from(JSON.stringify(doc)), 'application/json');
}

describe('a change to a Field Companion document', () => {
  it('keeps what another instance wrote between its read and its write, and makes its own change again on it', async () => {
    await changeFc('fc-outbox', (doc) => {
      doc.events.push(event('ev_first'));
    });
    let made = 0;
    const { out, conditionalWrites } = await withWriteBetween(
      () => elsewhere('ev_other'),
      () =>
        changeFc('fc-outbox', (doc) => {
          made += 1;
          doc.events.push(event('ev_mine'));
          return doc.events.length;
        }),
    );
    assert.equal(made, 2, 'made once, refused, and made again on the fresh copy');
    assert.equal(conditionalWrites, 2);
    assert.equal(out, 3);
    const ids = (await readFc('fc-outbox')).events.map((held) => held.eventId).sort();
    assert.deepEqual(ids, ['ev_first', 'ev_mine', 'ev_other']);
  });

  it('writes nothing when it changes nothing', async () => {
    const { out, conditionalWrites } = await withWriteBetween(
      async () => undefined,
      () => changeFc('fc-outbox', (doc) => doc.events.find((held) => held.eventId === 'ev_first')?.eventId),
    );
    assert.equal(out, 'ev_first');
    assert.equal(conditionalWrites, 0);
  });

  it('two changes on two instances at once both land', async () => {
    // The second "instance" writes through the same conditional path while the first is between its read and write.
    const { conditionalWrites } = await withWriteBetween(
      () => changeFc('fc-links', (doc) => {
        doc.links.push({ tenantId: 'tnt_b', linkId: 'lnk_b', secret: 'x', orgName: 'B', linkedAt: new Date().toISOString(), linkedBy: 'b@example.test' });
      }).then(() => undefined),
      () =>
        changeFc('fc-outbox', (doc) => {
          doc.events.push(event('ev_after_links'));
        }),
    );
    assert.ok(conditionalWrites >= 1);
    assert.equal((await readFc('fc-links')).links.length, 1);
    assert.ok((await readFc('fc-outbox')).events.some((held) => held.eventId === 'ev_after_links'));
  });
});
