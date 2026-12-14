/**
 * Two writers of the same document.
 *
 * Before this, two instances writing the same project, or the workspace
 * document, at the same moment resolved last-writer-wins: the second write
 * silently took out the first. Now each write is made only over the copy the
 * writer read. The second writer puts its change on what is stored and tries
 * again, and where both changed the same thing it is refused with a 409 and
 * takes the stored copy.
 *
 * Two `Store` objects over one data directory stand in for two instances, as
 * in `store-sync.test.ts`.
 */

import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { seedDemoProject, type DdProject } from '@realytica/shared';

type StoreModule = typeof import('../apps/api/src/store');
let Store: StoreModule['Store'];
let StoreConflict: StoreModule['StoreConflict'];
let storageAdapter: typeof import('../apps/api/src/storage').storageAdapter;
let StorageConflict: typeof import('../apps/api/src/storage/types').StorageConflict;
let mergeThreeWay: typeof import('../apps/api/src/storage/merge').mergeThreeWay;

before(async () => {
  process.env.REALYTICA_DATA_DIR = await mkdtemp(path.join(tmpdir(), 'realytica-cas-'));
  ({ Store, StoreConflict } = await import('../apps/api/src/store'));
  ({ storageAdapter } = await import('../apps/api/src/storage'));
  ({ StorageConflict } = await import('../apps/api/src/storage/types'));
  ({ mergeThreeWay } = await import('../apps/api/src/storage/merge'));
});

async function twoInstances(projects: DdProject[]): Promise<[InstanceType<StoreModule['Store']>, InstanceType<StoreModule['Store']>]> {
  const seed = new Store();
  await seed.init();
  seed.data.projects = projects;
  await seed.save();
  const a = new Store();
  const b = new Store();
  await a.init();
  await b.init();
  return [a, b];
}

let tick = Date.parse('2026-12-14T09:00:00.000Z');
function touch(project: DdProject): void {
  tick += 1000;
  project.updatedAt = new Date(tick).toISOString();
}

function auditEntry(id: string, what: string) {
  return { id, at: new Date(tick).toISOString(), actor: 'test@example.com', action: what } as never;
}

describe('a conditional write on disk', () => {
  it('is refused over a version that is no longer stored, and over a document that should not exist', async () => {
    const first = await storageAdapter.putDocumentIf('cas-doc', 'x.json', Buffer.from('one'), 'application/json', null);
    await assert.rejects(storageAdapter.putDocumentIf('cas-doc', 'x.json', Buffer.from('two'), 'application/json', null), StorageConflict);
    const second = await storageAdapter.putDocumentIf('cas-doc', 'x.json', Buffer.from('two'), 'application/json', first);
    await assert.rejects(storageAdapter.putDocumentIf('cas-doc', 'x.json', Buffer.from('three'), 'application/json', first), StorageConflict);
    const held = await storageAdapter.getDocumentVersioned('cas-doc', 'x.json');
    assert.equal(held?.bytes.toString(), 'two');
    assert.equal(held?.version, second);
  });

  it('lets exactly one of two writers over the same version through', async () => {
    const start = await storageAdapter.putDocumentIf('cas-race', 'x.json', Buffer.from('start'), 'application/json', null);
    const results = await Promise.allSettled([
      storageAdapter.putDocumentIf('cas-race', 'x.json', Buffer.from('left'), 'application/json', start),
      storageAdapter.putDocumentIf('cas-race', 'x.json', Buffer.from('right'), 'application/json', start),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.filter((r) => r.status === 'rejected' && r.reason instanceof StorageConflict).length, 1);
  });
});

describe('two instances writing one project', () => {
  it('keep both changes when they changed different fields', async () => {
    const [a, b] = await twoInstances([seedDemoProject()]);
    const onA = a.data.projects![0]!;
    const onB = b.data.projects![0]!;

    onA.name = 'Renamed on A';
    touch(onA);
    await a.save();

    // B never read A's write: its copy is stale, and storage refuses it as such.
    onB.description = 'Described on B';
    touch(onB);
    await b.save();
    assert.equal(onB.name, 'Renamed on A', 'B put its change on the stored copy');

    const fresh = new Store();
    await fresh.init();
    const stored = fresh.data.projects![0]!;
    assert.equal(stored.name, 'Renamed on A');
    assert.equal(stored.description, 'Described on B');

    await a.syncProject(onA.id, { force: true });
    assert.equal(onA.description, 'Described on B', 'A sees the merged copy as new');
  });

  it('keep both entries when each added one to the same list', async () => {
    const [a, b] = await twoInstances([seedDemoProject()]);
    const onA = a.data.projects![0]!;
    const onB = b.data.projects![0]!;

    onA.audit.push(auditEntry('aud_from_a', 'added on A'));
    touch(onA);
    await a.save();

    onB.audit.push(auditEntry('aud_from_b', 'added on B'));
    touch(onB);
    await b.save();

    const fresh = new Store();
    await fresh.init();
    const ids = fresh.data.projects![0]!.audit.map((entry) => entry.id);
    assert.ok(ids.includes('aud_from_a'));
    assert.ok(ids.includes('aud_from_b'));
  });

  it('refuse the second with a 409 when both changed the same field, and take the stored copy', async () => {
    const [a, b] = await twoInstances([seedDemoProject()]);
    const onA = a.data.projects![0]!;
    const onB = b.data.projects![0]!;

    onA.name = 'A’s name';
    touch(onA);
    await a.save();

    onB.name = 'B’s name';
    touch(onB);
    await assert.rejects(b.save(), (err: unknown) => err instanceof StoreConflict && (err as { status: number }).status === 409);
    assert.equal(onB.name, 'A’s name', 'B now holds what is stored, not a change it can never write');

    // And B is not stuck: its next change is written.
    onB.description = 'After the refusal';
    touch(onB);
    await b.save();
    const fresh = new Store();
    await fresh.init();
    assert.equal(fresh.data.projects![0]!.name, 'A’s name');
    assert.equal(fresh.data.projects![0]!.description, 'After the refusal');
  });
});

describe('two instances writing the workspace document', () => {
  it('keep both when another writes between the read and the write', async () => {
    const [a, b] = await twoInstances([seedDemoProject()]);
    a.data.memberships = [...(a.data.memberships ?? []), { tenantId: 'tnt_x', email: 'from-a@example.com', role: 'staff', createdAt: '2026-12-14T09:00:00.000Z' }];
    b.data.flows = [{ id: 'flw_from_b' } as never];

    // A writes just after B has read the document and before B writes it.
    const read = storageAdapter.readStoreVersioned.bind(storageAdapter);
    let interleaved = false;
    storageAdapter.readStoreVersioned = async () => {
      const held = await read();
      if (!interleaved) {
        interleaved = true;
        storageAdapter.readStoreVersioned = read;
        await a.save();
      }
      return held;
    };
    try {
      await b.save();
    } finally {
      storageAdapter.readStoreVersioned = read;
    }
    assert.equal(interleaved, true);

    const fresh = new Store();
    await fresh.init();
    assert.ok(fresh.data.memberships?.some((m) => m.email === 'from-a@example.com'), 'A’s member is kept');
    assert.ok(fresh.data.flows?.some((f) => f.id === 'flw_from_b'), 'B’s flow is kept');
  });
});

describe('putting one change on another', () => {
  it('takes each side’s own change, merges lists by id, and stops where both changed one thing', () => {
    const base = { name: 'n', note: 'x', list: [{ id: 'a', v: 1 }, { id: 'b', v: 1 }] };
    const mine = { name: 'mine', note: 'x', list: [{ id: 'a', v: 2 }, { id: 'b', v: 1 }, { id: 'c', v: 1 }] };
    const theirs = { name: 'n', note: 'theirs', list: [{ id: 'a', v: 1 }, { id: 'd', v: 1 }] };
    const merged = mergeThreeWay(base, mine, theirs);
    assert.deepEqual(merged, { ok: true, value: { name: 'mine', note: 'theirs', list: [{ id: 'a', v: 2 }, { id: 'd', v: 1 }, { id: 'c', v: 1 }] } });

    assert.deepEqual(mergeThreeWay({ name: 'n' }, { name: 'one' }, { name: 'two' }), { ok: false, field: 'name' });
    const sameEntry = mergeThreeWay({ list: [{ id: 'a', v: 1 }] }, { list: [{ id: 'a', v: 2 }] }, { list: [{ id: 'a', v: 3 }] });
    assert.deepEqual(sameEntry, { ok: false, field: 'list' });
    const changedAndRemoved = mergeThreeWay({ list: [{ id: 'a', v: 1 }] }, { list: [{ id: 'a', v: 2 }] }, { list: [] });
    assert.deepEqual(changedAndRemoved, { ok: false, field: 'list' });
    assert.deepEqual(mergeThreeWay({ updatedAt: '1' }, { updatedAt: '2' }, { updatedAt: '3' }, new Set(['updatedAt'])), { ok: true, value: { updatedAt: '2' } });
  });
});

describe('a refused save in a route', () => {
  it('reaches the error handler as a 409 instead of leaving the request unanswered', async () => {
    // Express as the API resolves it: the tests' own package does not depend on it.
    const { createRequire } = await import('node:module');
    type Next = (err?: unknown) => void;
    type Res = { status: (n: number) => Res; json: (body: unknown) => void };
    type App = {
      use: (fn: (...args: never[]) => void) => void;
      post: (path: string, fn: () => Promise<void>) => void;
      listen: (port: number) => import('node:http').Server;
    };
    const express = createRequire(new URL('../apps/api/package.json', import.meta.url))('express') as () => App;
    const { routeAsyncErrors } = await import('../apps/api/src/http/async-errors');
    const app = express();
    app.use((_req: unknown, _res: unknown, next: Next) => next());
    routeAsyncErrors(app as never);
    app.post('/save', async () => {
      await Promise.resolve();
      throw new StoreConflict();
    });
    app.use((err: unknown, _req: unknown, res: Res, _next: Next) => {
      res.status((err as { status?: number }).status ?? 500).json({ error: (err as Error).message });
    });
    const server = app.listen(0);
    try {
      const { port } = server.address() as import('node:net').AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/save`, { method: 'POST' });
      assert.equal(res.status, 409);
      assert.match(((await res.json()) as { error: string }).error, /Reload/);
    } finally {
      server.close();
    }
  });
});

describe('a change made on this instance while its write was out', () => {
  /** Run a save whose first conditional project write first lets `meanwhile` happen, as a request on the same instance would. */
  async function withChangeWhileOut(meanwhile: () => void, save: () => Promise<void>): Promise<void> {
    const real = storageAdapter.putDocumentIf;
    let once = false;
    storageAdapter.putDocumentIf = async (...args) => {
      if (!once && args[1] === 'project.json') {
        once = true;
        meanwhile();
      }
      return real(...args);
    };
    try {
      await save();
    } finally {
      storageAdapter.putDocumentIf = real;
    }
  }

  it('is put on the stored copy with the rest when the write meets another instance’s, and written', async () => {
    const [a, b] = await twoInstances([seedDemoProject()]);
    const onA = a.data.projects![0]!;
    const onB = b.data.projects![0]!;
    onA.name = 'Renamed on A';
    touch(onA);
    await a.save();

    let second: Promise<void> | undefined;
    onB.description = 'Described on B';
    touch(onB);
    await withChangeWhileOut(
      () => {
        // Another request on B, while B's first write is out: its own change, and its own save.
        onB.location = 'Located while the write was out';
        touch(onB);
        second = b.save();
      },
      () => b.save(),
    );
    await second;

    const fresh = new Store();
    await fresh.init();
    const stored = fresh.data.projects![0]!;
    assert.equal(stored.name, 'Renamed on A');
    assert.equal(stored.description, 'Described on B');
    assert.equal(stored.location, 'Located while the write was out', 'the change made while the write was out is not written over');
  });

  it('is refused, not said to be saved, when the held copy is put back to the stored one', async () => {
    const [a, b] = await twoInstances([seedDemoProject()]);
    const onA = a.data.projects![0]!;
    const onB = b.data.projects![0]!;
    onA.name = 'A’s name';
    touch(onA);
    await a.save();

    let second: Promise<void> | undefined;
    onB.name = 'B’s name';
    touch(onB);
    await assert.rejects(
      withChangeWhileOut(
        () => {
          onB.location = 'Lost with B’s copy';
          touch(onB);
          second = b.save();
        },
        () => b.save(),
      ),
      (err: unknown) => err instanceof StoreConflict,
    );
    await assert.rejects(second!, (err: unknown) => err instanceof StoreConflict, 'its change went with the copy, so it is told so');
  });
});

describe('two instances changing the same workspace field', () => {
  it('keep a member one invited when the other sets a phone on its own', async () => {
    const seed = new Store();
    await seed.init();
    seed.data.memberships = [{ id: 'mem_one', tenantId: 'tnt_ws', email: 'one@example.com', role: 'staff', createdAt: '2026-12-14T09:00:00.000Z' }];
    await seed.save();
    const a = new Store();
    const b = new Store();
    await a.init();
    await b.init();

    a.data.memberships!.push({ id: 'mem_two', tenantId: 'tnt_ws', email: 'two@example.com', role: 'staff', createdAt: '2026-12-14T09:01:00.000Z' });
    await a.save();

    // B has not read A's write.
    b.data.memberships!.find((m) => m.id === 'mem_one')!.phone = '+919800000001';
    await b.save();

    const fresh = new Store();
    await fresh.init();
    const rows = fresh.data.memberships!.filter((m) => m.tenantId === 'tnt_ws');
    assert.deepEqual(rows.map((m) => m.id).sort(), ['mem_one', 'mem_two'], 'A’s member is kept');
    assert.equal(rows.find((m) => m.id === 'mem_one')!.phone, '+919800000001', 'B’s phone is kept');
    assert.ok(b.data.memberships!.some((m) => m.id === 'mem_two'), 'B now holds A’s member too');
  });
});
