/**
 * The store after the review of 14 December: what two instances writing at
 * once may and may not lose. Two `Store` objects over one data directory
 * stand in for two instances, as in `store-conditional.test.ts`. The firm,
 * people and projects are invented.
 */

import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { before, describe, it } from 'node:test';
import { seedDemoProject, type DdProject, type Membership } from '@realytica/shared';

type StoreModule = typeof import('../apps/api/src/store');
let Store: StoreModule['Store'];
let StoreConflict: StoreModule['StoreConflict'];
let storageAdapter: typeof import('../apps/api/src/storage').storageAdapter;
let StorageConflict: typeof import('../apps/api/src/storage/types').StorageConflict;
let merge: typeof import('../apps/api/src/storage/merge');

before(async () => {
  process.env.REALYTICA_DATA_DIR = await mkdtemp(path.join(tmpdir(), 'realytica-store-review-'));
  ({ Store, StoreConflict } = await import('../apps/api/src/store'));
  ({ storageAdapter } = await import('../apps/api/src/storage'));
  ({ StorageConflict } = await import('../apps/api/src/storage/types'));
  merge = await import('../apps/api/src/storage/merge');
});

type AStore = InstanceType<StoreModule['Store']>;

async function twoInstances(seed: (store: AStore) => void): Promise<[AStore, AStore]> {
  const first = new Store();
  await first.init();
  seed(first);
  await first.save();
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

const member = (email: string, role: Membership['role'] = 'staff', extra: Partial<Membership> = {}): Membership => ({
  id: `mem_${email.split('@')[0]}`,
  tenantId: 'tnt_review',
  email,
  role,
  createdAt: '2026-12-01T09:00:00.000Z',
  ...extra,
});

async function stored(): Promise<AStore> {
  const fresh = new Store();
  await fresh.init();
  return fresh;
}

describe('RLDI-6: members, when two instances change the list at once', () => {
  it('a member removed on one instance stays removed when the other stamps when they were last seen', async () => {
    const [a, b] = await twoInstances((s) => {
      s.data.tenants = [{ id: 'tnt_review', name: 'Review firm', createdAt: '2026-12-01T09:00:00.000Z' }];
      s.data.memberships = [member('owner@firm.example', 'owner'), member('gone@site.example', 'collaborator')];
    });
    a.data.memberships = a.data.memberships!.filter((m) => m.email !== 'gone@site.example');
    await a.save();

    // B served them a moment before the removal reached it, and invites somebody new.
    b.data.memberships!.find((m) => m.email === 'gone@site.example')!.lastSeenAt = '2026-12-14T10:00:00.000Z';
    b.data.memberships!.push(member('new@firm.example'));
    await b.save();

    const emails = (await stored()).data.memberships!.map((m) => m.email).sort();
    assert.deepEqual(emails, ['new@firm.example', 'owner@firm.example']);
  });

  it('a stamp on both sides is the later one, and is no conflict', async () => {
    const [a, b] = await twoInstances((s) => {
      s.data.tenants = [{ id: 'tnt_review', name: 'Review firm', createdAt: '2026-12-01T09:00:00.000Z' }];
      s.data.memberships = [member('owner@firm.example', 'owner'), member('staff@firm.example')];
    });
    a.data.memberships!.find((m) => m.email === 'staff@firm.example')!.lastSeenAt = '2026-12-14T11:00:00.000Z';
    a.data.memberships!.push(member('from-a@firm.example'));
    await a.save();
    b.data.memberships!.find((m) => m.email === 'staff@firm.example')!.lastSeenAt = '2026-12-14T10:00:00.000Z';
    b.data.memberships!.push(member('from-b@firm.example'));
    await b.save();

    const held = (await stored()).data.memberships!;
    assert.deepEqual(held.map((m) => m.email).sort(), ['from-a@firm.example', 'from-b@firm.example', 'owner@firm.example', 'staff@firm.example']);
    assert.equal(held.find((m) => m.email === 'staff@firm.example')!.lastSeenAt, '2026-12-14T11:00:00.000Z');
  });

  it('where both changed one member, this instance’s copy of that member stands and every other change is kept', async () => {
    const [a, b] = await twoInstances((s) => {
      s.data.tenants = [{ id: 'tnt_review', name: 'Review firm', createdAt: '2026-12-01T09:00:00.000Z' }];
      s.data.memberships = [member('owner@firm.example', 'owner'), member('staff@firm.example'), member('leaving@firm.example')];
    });
    a.data.memberships!.find((m) => m.email === 'staff@firm.example')!.role = 'viewer';
    a.data.memberships = a.data.memberships!.filter((m) => m.email !== 'leaving@firm.example');
    a.data.memberships.push(member('invited-on-a@firm.example'));
    await a.save();
    b.data.memberships!.find((m) => m.email === 'staff@firm.example')!.role = 'manager';
    await b.save();

    const held = (await stored()).data.memberships!;
    assert.deepEqual(held.map((m) => m.email).sort(), ['invited-on-a@firm.example', 'owner@firm.example', 'staff@firm.example']);
    assert.equal(held.find((m) => m.email === 'staff@firm.example')!.role, 'manager');
  });
});

describe('RLDI-5: a notice taken by two saves at once', () => {
  it('is merged, keeping the earlier stamp, and the real edit beside it is written', () => {
    const notice = (batchedAt?: string) => ({ id: 'ntc_1', to: 'a@firm.example', ...(batchedAt ? { batchedAt } : {}) });
    const derived = new Map<string, import('../apps/api/src/storage/merge').DerivedRule>([['tell.notices[].batchedAt', 'earlier']]);
    const result = merge.mergeThreeWay(
      { name: 'n', tell: { notices: [notice()] } },
      { name: 'mine', tell: { notices: [notice('2026-12-14T10:00:05.000Z')] } },
      { name: 'n', tell: { notices: [notice('2026-12-14T10:00:01.000Z')] } },
      derived,
    );
    assert.deepEqual(result, { ok: true, value: { name: 'mine', tell: { notices: [notice('2026-12-14T10:00:01.000Z')] } } });
    // Changed for real on both sides, it is still a conflict.
    const real = merge.mergeThreeWay({ list: [{ id: 'a', v: 1, batchedAt: 'x' }] }, { list: [{ id: 'a', v: 2 }] }, { list: [{ id: 'a', v: 3 }] }, new Map([['list[].batchedAt', 'earlier' as const]]));
    assert.equal(real.ok, false);
  });

  it('two instances that both took it write without a 409', async () => {
    const [a, b] = await twoInstances((s) => {
      const project = seedDemoProject();
      project.tell = { notices: [{ id: 'ntc_due', to: 'a@firm.example' } as never] };
      s.data.projects = [project];
    });
    const onA = a.data.projects![0]!;
    const onB = b.data.projects![0]!;
    (onA.tell!.notices![0] as { batchedAt?: string }).batchedAt = '2026-12-14T10:00:01.000Z';
    touch(onA);
    await a.save();
    (onB.tell!.notices![0] as { batchedAt?: string }).batchedAt = '2026-12-14T10:00:02.000Z';
    onB.description = 'Edited on B';
    touch(onB);
    await b.save();
    const held = (await stored()).data.projects![0]!;
    assert.equal(held.description, 'Edited on B');
    assert.equal((held.tell!.notices![0] as { batchedAt?: string }).batchedAt, '2026-12-14T10:00:01.000Z');
  });
});

describe('RLDI-3: one project refused is that project’s alone', () => {
  it('writes the other projects and the workspace, and says which project was not written', async () => {
    const [a, b] = await twoInstances((s) => {
      const first = seedDemoProject();
      const second = seedDemoProject();
      second.id = `${first.id}-second`;
      s.data.projects = [first, second];
    });
    const [onA, otherOnA] = a.data.projects!;
    const onB = b.data.projects![0]!;
    onB.name = 'Named on B';
    touch(onB);
    await b.save();

    onA!.name = 'Named on A';
    touch(onA!);
    otherOnA!.description = 'Described on A';
    touch(otherOnA!);
    a.data.flows = [{ id: 'flw_from_a' } as never];
    let refused: InstanceType<StoreModule['StoreConflict']> | undefined;
    await a.save().catch((err: unknown) => {
      refused = err as InstanceType<StoreModule['StoreConflict']>;
    });
    assert.ok(refused instanceof StoreConflict, 'the project both changed is refused');
    assert.deepEqual(refused!.unwritten, { projects: [onA!.id], workspace: false });
    assert.equal(refused!.wrote(onA!.id), false);
    assert.equal(refused!.wrote(otherOnA!.id), true);
    assert.deepEqual(refused!.written, [otherOnA!.id], 'it names the projects it wrote');

    const held = await stored();
    assert.equal(held.data.projects!.find((p) => p.id === onA!.id)!.name, 'Named on B');
    assert.equal(held.data.projects!.find((p) => p.id === otherOnA!.id)!.description, 'Described on A', 'the other project is written');
    assert.ok(held.data.flows?.some((flow) => flow.id === 'flw_from_a'), 'the workspace is written');
  });

  it('a conflict that says nothing of what was written is taken as nothing written', () => {
    assert.equal(new StoreConflict().wrote('prj_any'), false);
  });

  it('waits out a busy workspace document rather than refusing at once', async () => {
    const [a] = await twoInstances(() => undefined);
    a.data.flows = [{ id: 'flw_busy' } as never];
    const real = storageAdapter.writeStoreIf.bind(storageAdapter);
    let refusals = 5;
    storageAdapter.writeStoreIf = async (...args: Parameters<typeof real>) => {
      if (refusals > 0) {
        refusals -= 1;
        throw new StorageConflict('The workspace document');
      }
      return real(...args);
    };
    try {
      await a.save();
    } finally {
      storageAdapter.writeStoreIf = real;
    }
    assert.ok((await stored()).data.flows?.some((flow) => flow.id === 'flw_busy'));
  });
});

describe('RLDI-3: the workspace document refused', () => {
  it('names the projects the save wrote all the same', async () => {
    const [a] = await twoInstances((s) => {
      s.data.projects = [seedDemoProject()];
    });
    const onA = a.data.projects![0]!;
    onA.description = 'Written though the workspace is busy';
    touch(onA);
    a.data.flows = [{ id: 'flw_always_busy' } as never];
    const real = storageAdapter.writeStoreIf.bind(storageAdapter);
    storageAdapter.writeStoreIf = async () => {
      throw new StorageConflict('The workspace document');
    };
    let refused: InstanceType<StoreModule['StoreConflict']> | undefined;
    try {
      await a.save().catch((err: unknown) => {
        refused = err as InstanceType<StoreModule['StoreConflict']>;
      });
    } finally {
      storageAdapter.writeStoreIf = real;
    }
    assert.ok(refused instanceof StoreConflict);
    assert.deepEqual(refused!.unwritten, { projects: [], workspace: true });
    assert.deepEqual(refused!.written, [onA.id]);
  });
});

describe('RLDI-9: a document that keeps changing while it is read', () => {
  it('is read again, for a project and for the workspace, instead of failing the save', async () => {
    const [a, b] = await twoInstances((s) => {
      s.data.projects = [seedDemoProject()];
    });
    const onB = b.data.projects![0]!;
    onB.name = 'Named on B';
    touch(onB);
    await b.save();

    const onA = a.data.projects![0]!;
    onA.description = 'Described on A';
    touch(onA);
    a.data.flows = [{ id: 'flw_read_busy' } as never];
    const readProject = storageAdapter.getDocumentVersioned.bind(storageAdapter);
    const readCore = storageAdapter.readStoreVersioned.bind(storageAdapter);
    let projectBusy = 1;
    let coreBusy = 1;
    storageAdapter.getDocumentVersioned = async (...args: Parameters<typeof readProject>) => {
      if (args[0] === onA.id && projectBusy > 0) {
        projectBusy -= 1;
        throw new StorageConflict(`${args[0]} kept changing while it was read`);
      }
      return readProject(...args);
    };
    storageAdapter.readStoreVersioned = async () => {
      if (coreBusy > 0) {
        coreBusy -= 1;
        throw new StorageConflict('the workspace kept changing while it was read');
      }
      return readCore();
    };
    try {
      await a.save();
    } finally {
      storageAdapter.getDocumentVersioned = readProject;
      storageAdapter.readStoreVersioned = readCore;
    }
    assert.equal(projectBusy, 0);
    assert.equal(coreBusy, 0);
    const held = await stored();
    assert.equal(held.data.projects![0]!.name, 'Named on B');
    assert.equal(held.data.projects![0]!.description, 'Described on A');
    assert.ok(held.data.flows?.some((flow) => flow.id === 'flw_read_busy'));
  });
});

describe('RLDI-3: a project whose write failed for another reason', () => {
  it('is not named in the index, nor offered to the graph, while the rest is written', async () => {
    const [a] = await twoInstances((s) => {
      s.data.projects = [seedDemoProject()];
    });
    const old = a.data.projects![0]!;
    const fresh = seedDemoProject();
    fresh.id = `${old.id}-new`;
    a.data.projects!.push(fresh);
    old.description = 'Written';
    touch(old);
    const offered: string[] = [];
    const spied = a as unknown as { offerGraph: (owed: Array<{ project: DdProject }>, gone: string[]) => Promise<unknown> };
    const realOffer = spied.offerGraph.bind(a);
    spied.offerGraph = async (owed, gone) => {
      offered.push(...owed.map(({ project }) => project.id));
      return realOffer(owed, gone);
    };
    const realPut = storageAdapter.putDocumentIf.bind(storageAdapter);
    storageAdapter.putDocumentIf = async (...args: Parameters<typeof realPut>) => {
      if (args[0] === fresh.id) throw new Error('storage is down');
      return realPut(...args);
    };
    try {
      await assert.rejects(a.save(), /storage is down/);
    } finally {
      storageAdapter.putDocumentIf = realPut;
    }
    const core = (await storageAdapter.readStore())!;
    assert.ok(!core.projectIds!.includes(fresh.id), 'a project with no document is not in the index');
    assert.ok(core.projectIds!.includes(old.id));
    assert.ok(!offered.includes(fresh.id), 'nor offered to the graph');
    assert.equal((await stored()).data.projects!.find((p) => p.id === old.id)!.description, 'Written');
  });
});

describe('A save that finds its copy already on its way, written by another save on this instance', () => {
  async function overlapping(fail: () => Error): Promise<{ first: unknown; second: unknown; id: string }> {
    const [a] = await twoInstances((s) => {
      s.data.projects = [seedDemoProject()];
    });
    const project = a.data.projects![0]!;
    project.description = 'Changed while another save is out';
    touch(project);
    const realPut = storageAdapter.putDocumentIf.bind(storageAdapter);
    let reached!: () => void;
    const atStorage = new Promise<void>((resolve) => (reached = resolve));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    storageAdapter.putDocumentIf = async (...args: Parameters<typeof realPut>) => {
      if (args[0] === project.id) {
        reached();
        await gate;
        throw fail();
      }
      return realPut(...args);
    };
    try {
      const first = a.save().then(() => 'resolved', (err: unknown) => err);
      await atStorage;
      // The same copy, saved again while the first write is out.
      const second = a.save().then(() => 'resolved', (err: unknown) => err);
      await new Promise((resolve) => setTimeout(resolve, 20));
      release();
      return { first: await first, second: await second, id: project.id };
    } finally {
      storageAdapter.putDocumentIf = realPut;
    }
  }

  it('is not answered as written when that write failed (store.ts outCopy)', async () => {
    const { first, second } = await overlapping(() => new Error('storage is down'));
    assert.match(String((first as Error).message), /storage is down/);
    assert.ok(second instanceof Error, `the second save does not answer that the change was written: ${String(second)}`);
  });

  it('names the project as not written when that write lost to another instance (store.ts outCopy)', async () => {
    const { first, second, id } = await overlapping(() => new StorageConflict('moved under it'));
    assert.ok(first instanceof StoreConflict);
    assert.ok(second instanceof StoreConflict, 'the second save does not answer that the change was written');
    assert.equal((second as InstanceType<StoreModule['StoreConflict']>).wrote(id), false);
  });
});
