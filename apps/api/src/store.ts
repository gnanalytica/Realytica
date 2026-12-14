import type {
  Flow,
  FlowRunRecord,
  StoredCredential,
  LlmCallRecord,
  MemoryFact,
  Membership,
  ProjectGrant,
  DdProject,
  MemWatermark,
  Tenant,
} from '@realytica/shared';
import { deriveHealth, evaluateRevisits, isE164, migrateWorkspaceRole, normalisePhone, soleFirm, syncAlerts, untakeTell, type ProjectAlert } from '@realytica/shared';
import type { PromptStoreData } from '@realytica/agents';
import { storageAdapter } from './storage';
import { StorageConflict } from './storage/types';
import { mergeEntriesLeniently, mergeThreeWay, type DerivedRule } from './storage/merge';
import type { DeviceRecord, PairCode } from './devices';
import type { GraphSettlement, GraphSyncRun, OwedGraph } from './graph/sync';
import type { MemoryLooks } from './graph/mem/sync';
import type { GraphSyncRefused } from './graph/types';
import { finishAfterReply } from './runs/background';
import { membershipIdOf } from './auth/membership-id';

/**
 * The in-memory case store, durably backed by whichever `StorageAdapter` is
 * active (see `./storage/index.ts`) — the filesystem locally, Vercel Blob in
 * a deployment with a Blob store attached.
 *
 * The whole dataset is small (a handful of projects), so it is kept
 * entirely in memory and mirrored to the adapter on every mutation. There is
 * no more debouncing: on serverless the instance can be frozen the moment a
 * response is sent, so a write that hasn't fired yet by then is a write that
 * never happens. Every mutation site now awaits `store.save()` directly.
 */

export interface StoreData {
  /** Due-diligence projects — the operating model this product runs on. */
  projects?: DdProject[];
  nextProjectSeq?: number;
  /**
   * Cross-case agent memory (see `@realytica/agents`'s `memory/`).
   *
   * Kept in the same document as the projects rather than in its own, because
   * one document means one durability path — and durability is the property
   * that matters on serverless, where a write that has only been scheduled is
   * a write that never happens. The cost is that a case mutation rewrites the
   * memory set with it; facts are small and this dataset is small, so that is
   * the cheaper side of the trade. If memory ever outgrows the projects it
   * should move to its own blob, and this comment is the note to do so.
   *
   * Optional so a store written before memory existed still loads.
   */
  memory?: MemoryFact[];
  /**
   * Model-call telemetry (see `@realytica/agents`'s `telemetry/`).
   *
   * Bounded by the sink's own retention rule rather than by anything here —
   * this is the highest-volume collection in the store, and two components
   * trimming it is how records go missing for reasons nobody can reconstruct.
   *
   * Optional so a store written before telemetry existed still loads.
   */
  telemetry?: LlmCallRecord[];
  /**
   * Custom prompt versions and which one is in force (see `@realytica/agents`'s
   * `prompts/`).
   *
   * Built-in versions are never written here — they come from the build, and a
   * persisted copy would shadow the shipped text after an upgrade. So a store
   * with no `prompts` key and one where every prompt is on its built-in are
   * the same state, which is the correct default: unedited.
   *
   * Optional so a store written before the prompt registry existed still loads.
   */
  prompts?: PromptStoreData;
  /**
   * Flows: the agentic pipeline as an operator drew it.
   *
   * Data rather than code by design — see `packages/shared/src/flow`. Kept in
   * the core document because a flow is small and a run has to be able to read
   * one without a second fetch.
   */
  flows?: Flow[];
  /**
   * What happened when a flow ran.
   *
   * Kept because a run that leaves no trace cannot be asked about, and the
   * question people have about automation is always retrospective: why did
   * this fire, what did it decide, what did it cost. A result returned once to
   * whoever happened to be looking is not an answer to any of those.
   *
   * Bounded per flow rather than globally — see `flows/runs.ts`. A global cap
   * would let one busy flow evict the history of every other one, which is the
   * opposite of what a retention rule is for.
   */
  flowRuns?: FlowRunRecord[];
  /**
   * Secrets flow nodes authenticate with.
   *
   * Write-only from every route: stored here, never returned. Holding them at
   * all is a deliberate widening of this deployment's blast radius — a backup
   * of this document now carries credentials — taken so an operator can wire a
   * connector without a deploy.
   */
  credentials?: StoredCredential[];
  /**
   * The ids of the projects held in their own documents.
   *
   * A persistence detail, not domain data: `projects` is the array everything
   * reads, and this is only how the core document remembers which shards to
   * load. Present in the core document, empty in memory after load.
   *
   * Optional so a store written before sharding still loads — such a document
   * carries its projects inline under `projects`, and the first save migrates
   * them out.
   */
  projectIds?: string[];
  /**
   * Workspaces, and who is in them.
   *
   * In the core document rather than sharded: the whole set is read on every
   * authenticated request to resolve a principal, so it must be in memory
   * anyway, and it is two small arrays. They live here for the same reason
   * everything else does — one document, one durability path.
   *
   * Optional so a store written before tenancy still loads. A store with no
   * tenants is a fresh install, and the first person to sign in claims it.
   */
  tenants?: Tenant[];
  memberships?: Membership[];
  /**
   * Who is on which project, and how narrowly.
   *
   * Beside the memberships for the same reason: read on every request that
   * touches a project, and small.
   */
  grants?: ProjectGrant[];
  /**
   * Phones paired for the site app, and the short-lived codes that pair them.
   * Beside the memberships because every request from a phone resolves its
   * person through them.
   */
  devices?: DeviceRecord[];
  pairCodes?: PairCode[];
}

// Re-exported for the routes that still build upload paths directly against
// the filesystem (case document upload/download/delete) rather than going
// through a `StorageAdapter` themselves. Those paths are only meaningful
// when the filesystem adapter is the active one — under Vercel Blob,
// documents live in Blob storage instead, and these three exports describe
// nothing that is actually persisted. See the top-level report for exactly
// which callers still depend on them.
export { DATA_DIR, UPLOADS_DIR, caseUploadDir } from './storage/filesystem';

function emptyStore(): StoreData {
  return { projects: [], nextProjectSeq: 1, tenants: [], memberships: [], grants: [] };
}

/**
 * Coerce whatever was on disk into a usable `StoreData`.
 *
 * This rebuilds the object field by field rather than spreading, so a
 * malformed document cannot smuggle in a shape the app then trusts. That is
 * the right default and it has one trap, which this comment exists to stop
 * anyone falling into again: **a field not named here is silently discarded on
 * load, however faithfully it was saved.** `memory` and `telemetry` were both
 * added to `StoreData` and to the save path without being added here, which
 * made them write-only — persisted on every mutation, gone on every restart,
 * with nothing logged either way.
 *
 * So: adding a collection to `StoreData` means adding it here too. Each is
 * carried through only when it is the right shape and left `undefined`
 * otherwise, since absent and unusable should land in the same state — the
 * one the owning component treats as "nothing stored yet".
 */
/**
 * A row as stored, its phone in the one shape (`phone.ts`): a phone people
 * are found by is exact or absent. One written by hand is read into that
 * shape; one that cannot be read as a phone is not kept.
 */
function withPhoneHeld<T extends { phone?: string }>(row: T): T {
  if (row.phone === undefined || isE164(row.phone)) return row;
  const { phone: written, ...rest } = row;
  const phone = typeof written === 'string' ? normalisePhone(written) : undefined;
  return (phone ? { ...rest, phone } : rest) as T;
}

function normalizeStoreData(loaded: StoreData | null): StoreData {
  if (!loaded) return emptyStore();
  return {
    projects: Array.isArray(loaded.projects) ? loaded.projects : [],
    nextProjectSeq:
      typeof loaded.nextProjectSeq === 'number' && Number.isFinite(loaded.nextProjectSeq)
        ? loaded.nextProjectSeq
        : 1,
    memory: Array.isArray(loaded.memory) ? loaded.memory : undefined,
    telemetry: Array.isArray(loaded.telemetry) ? loaded.telemetry : undefined,
    // The prompt store does its own hydration — dropping unusable versions and
    // clearing selections that point at nothing, loudly. Anything object-shaped
    // is handed over so that repair happens there, where it can be reported,
    // rather than here, where it would be a silent discard.
    prompts:
      loaded.prompts && typeof loaded.prompts === 'object' && !Array.isArray(loaded.prompts)
        ? loaded.prompts
        : undefined,
    flows: Array.isArray(loaded.flows) ? loaded.flows : undefined,
    credentials: Array.isArray(loaded.credentials) ? loaded.credentials : undefined,
    projectIds: Array.isArray(loaded.projectIds) ? loaded.projectIds.filter((id): id is string => typeof id === 'string') : undefined,
    // Authorisation data, so the shape check is stricter than elsewhere: a row
    // missing a tenant or a role is a row that cannot be reasoned about, and
    // dropping it is safer than defaulting it to something permissive.
    tenants: Array.isArray(loaded.tenants)
      ? loaded.tenants.filter((t): t is Tenant => Boolean(t && typeof t.id === 'string' && typeof t.name === 'string'))
      : undefined,
    memberships: Array.isArray(loaded.memberships)
      ? loaded.memberships
          .filter(
            (m): m is Membership =>
              Boolean(m && typeof m.tenantId === 'string' && typeof m.email === 'string' && typeof m.role === 'string'),
          )
          // A role written before the reshape is renamed here rather than
          // wherever it is read, so there is one place that knows the old
          // names. An unrecognised one becomes a collaborator, which reaches
          // nothing — authorisation data must not fall back to permissive.
          // Every row has its id, the same one on every instance (`membership-id.ts`).
          .map((m) => withPhoneHeld({ ...m, id: membershipIdOf(m), role: migrateWorkspaceRole(m.role as string) }))
      : undefined,
    grants: Array.isArray(loaded.grants)
      ? loaded.grants
          .filter(
            (g): g is ProjectGrant =>
              Boolean(g && typeof g.tenantId === 'string' && typeof g.projectId === 'string' && typeof g.email === 'string'),
          )
          .map(withPhoneHeld)
      : undefined,
    devices: Array.isArray(loaded.devices)
      ? loaded.devices.filter((d): d is DeviceRecord => Boolean(d && typeof d.id === 'string' && typeof d.tokenHash === 'string' && typeof d.tenantId === 'string'))
      : undefined,
    // Only codes still worth keeping: an expired code is noise in the core document.
    pairCodes: Array.isArray(loaded.pairCodes)
      ? loaded.pairCodes.filter((c): c is PairCode => Boolean(c && typeof c.code === 'string' && typeof c.expiresAt === 'string' && Date.parse(c.expiresAt) > Date.now() - 86_400_000))
      : undefined,
  };
}

/**
 * Where one project's document lives, under its own id.
 *
 * Rides the document path (the same one uploads use) rather than needing a
 * new adapter method, so both backends got sharding for free and a deleted
 * project takes its shard with it through the delete that already existed.
 */
const PROJECT_KEY = 'project.json';

/**
 * The key a project's document carries its revision under.
 *
 * The revision is the store's and not the project's. It is taken off a
 * document as it is read and put on as one is written, so nothing above the
 * store sees it, and nothing above the store, undo included, can put an old
 * one back. A build that predates it loads the key as part of the project and
 * writes it back as it found it.
 */
const REVISION_KEY = 'storeRevision';

/** A project as its document holds it, the revision the document carried, and the document's version in storage. */
interface Shard {
  project: DdProject;
  revision: number;
  /** The storage version of the document this was read from; see `StorageAdapter.getDocumentVersioned`. */
  version: string;
  /** The project as JSON, as it was read: what a later write of it is merged against. */
  base: string;
}

/**
 * A write that could not be made because another person changed the same
 * thing at the same moment. Answered 409: the page reloads the project and
 * the person makes their change again on what is there now.
 */
export class StoreConflict extends Error {
  readonly status = 409;
  /**
   * What a save could not write, where it says: the projects whose change
   * was not written (each now holds what is stored), and whether the
   * workspace document was not. Absent when it is not known, and then
   * nothing may be taken as written.
   */
  readonly unwritten?: { projects: readonly string[]; workspace: boolean };
  /** The projects whose change this save did write, where it says. A project it had nothing to write for is not named. */
  readonly written?: readonly string[];
  constructor(
    message = 'Somebody else changed this at the same moment. Reload to see their change, then make yours again.',
    unwritten?: { projects: readonly string[]; workspace: boolean },
    written?: readonly string[],
  ) {
    super(message);
    this.name = 'StoreConflict';
    if (unwritten) this.unwritten = unwritten;
    if (written) this.written = written;
  }

  /** Whether this project's change was written all the same: the conflict was another project's, or the workspace document's. */
  wrote(projectId: string): boolean {
    return this.unwritten !== undefined && !this.unwritten.projects.includes(projectId);
  }
}

/** How many times a write is tried again after storage refused it as stale. */
const WRITE_ATTEMPTS = 4;

/**
 * How many times the workspace document is tried again, and how long to wait
 * before each: every instance writes it, so a busy moment is waited out, a
 * little longer each time and never in step with another instance.
 */
const CORE_ATTEMPTS = 6;
const coreBackoff = (attempt: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, 20 * 2 ** attempt + Math.floor(Math.random() * 20)));

/**
 * Fields of a project worked out from the rest on every save. Where two
 * writers both moved one, the merged copy works it out again, so neither
 * side's value is a conflict. `tell.through` is the last trail line read for
 * telling people: each side read its own lines, its own are added after
 * theirs, so its own marker is the one that holds for the merged trail. A
 * notice's `batchedAt` is when a save took it to leave the app: two saves
 * that both took it as it fell due each stamp their own time, and the
 * earlier is when it was first taken.
 */
const DERIVED_FIELDS: ReadonlyMap<string, DerivedRule> = new Map<string, DerivedRule>([
  ['updatedAt', 'mine'],
  ['health', 'mine'],
  ['alerts', 'mine'],
  ['tell.through', 'mine'],
  ['tell.notices[].batchedAt', 'earlier'],
]);

/**
 * Workspace fields worked out as people come and go: when a member was last
 * seen is stamped by whichever instance served them that day, and the later
 * stamp is the one that holds. Never a conflict, so a stamp never brings back
 * a member another instance removed, or loses one it invited.
 */
const CORE_DERIVED: ReadonlyMap<string, DerivedRule> = new Map<string, DerivedRule>([['memberships[].lastSeenAt', 'later']]);

/** A time strictly after both, so every instance holding either copy sees the merged one as new. */
function laterThan(a: string, b: string): string {
  const latest = Math.max(Date.parse(a) || 0, Date.parse(b) || 0);
  return new Date(Math.max(Date.now(), latest + 1)).toISOString();
}

/**
 * How often a miss may pay for a re-read of the workspace document.
 *
 * Long enough that a wrong id in a URL cannot turn into a storage read per
 * request; short enough that "create it, then open it" — which is one human
 * click after another — always crosses it.
 */
const REFRESH_MIN_INTERVAL_MS = 2_000;

/** How often one project may be re-read from storage for a request; see `syncProject`. */
const PROJECT_SYNC_INTERVAL_MS = 1_000;

/** How often the workspace document may be re-read for a request; see `syncIndex`. */
const INDEX_SYNC_INTERVAL_MS = 2_000;

/**
 * Every workspace field, as JSON, keyed by name. Projects are sharded and
 * the index is derived, so neither is part of it.
 */
function coreSnapshot(data: StoreData): Map<string, string> {
  const out = new Map<string, string>();
  for (const [key, value] of Object.entries(data)) {
    if (key === 'projects' || key === 'projectIds') continue;
    out.set(key, JSON.stringify(value ?? null));
  }
  return out;
}

export class Store {
  data: StoreData = emptyStore();

  /**
   * Told each project whose held copy has just been replaced, in place, by
   * the one storage has (`pullProject`). The project is the same object and
   * every list on it is a new one, so whoever watches what is written to a
   * project's lists (`chat-changes.ts`) watches the ones that are there now.
   */
  onReplaced: ((project: DdProject) => void) | undefined;

  /**
   * projectId -> the `updatedAt` its shard was last written from.
   *
   * A record that has not moved cannot need rewriting. It is what turns a
   * save from one 700KB rewrite into one small write for the project that
   * actually changed.
   */
  private persistedAt = new Map<string, string>();

  /**
   * projectId -> the highest revision this instance has read or written for
   * that project's document.
   *
   * A revision orders the copies of one project. `updatedAt` cannot: it is
   * set to the time of whatever was read or decided, not to the time of the
   * write, and undo puts an older one back. So every write of a project's
   * document carries a number higher than any this instance has seen for it,
   * and never behind the clock.
   *
   * What that guarantees: a write is numbered above every copy the writing
   * instance has read or written, whatever the project's own fields say, and
   * above the number the graph store last turned it away with. What it does
   * not: between two instances that have not read each other's writes the
   * order is their clocks', so the later write has the higher number only as
   * far as the two clocks agree. Where they do not, the graph store turns
   * the later write away, and `offerAbove` is what puts that right.
   */
  private revisions = new Map<string, number>();

  /**
   * projectId -> the revision the graph store is owed that project at.
   *
   * Every copy this instance writes is owed at the number it was written
   * under, and every copy it reads is owed at the number it was read with,
   * until the graph store is seen to hold it. Owing what is read is what
   * catches a graph up when it was left behind: by a sync lost with its
   * instance, an outage, or new code that draws the same record differently.
   * It is safe because the graph store refuses a copy older than the one it
   * holds, and cheap because it writes nothing for one it has already drawn.
   */
  private graphOwed = new Map<string, number>();

  /**
   * projectId -> the `updatedAt` of the copy this instance last saw the
   * graph store settle, so that reading the same copy again owes nothing.
   */
  private graphSeen = new Map<string, string>();

  /** Projects that have left this instance's list and whose graph has not been seen to go with them. */
  private graphGone = new Set<string>();

  /** Projects offered to the graph store in a call it has not answered yet. */
  private graphOffering = new Set<string>();

  /** The pass now offering the graph store what it is still owed, when there is one. */
  private catchingUp: Promise<void> | undefined;

  /**
   * True from a pass in which the graph store failed every call, until one
   * in which it answers any. While it is, only a save asks: a store that is
   * down is not asked again by every request that reads a project.
   */
  private graphDown = false;

  /** What the graph sync reports back, as each answer lands. */
  private readonly graphSettlement: GraphSettlement = {
    synced: ({ project, revision }, builtAt) => {
      // Only if the copy offered is still the one owed: a save or a read
      // overlapping the offer may have moved the project on since.
      if (this.graphOwed.get(project.id) !== revision) return;
      this.graphOwed.delete(project.id);
      this.graphSeen.set(project.id, builtAt);
    },
    purged: (projectId) => {
      this.graphGone.delete(projectId);
    },
    refused: (owed, answer, builtAt) => this.offerAbove(owed, answer, builtAt),
  };

  /**
   * Projects whose memory may not hold what this instance's copy of them
   * tells: every copy it writes and every copy it reads, until a pass has
   * told memory or found it told. Memory is kept in the graph store, apart
   * from the graph; see `graph/mem/sync.ts`. A copy read again is owed
   * again, which costs the memory store nothing: the pass knows where its
   * memory stands and finds nothing after it.
   */
  private memoryOwed = new Set<string>();

  /** projectId -> where this instance last knew the project's memory to stand. */
  private memoryKnown = new Map<string, MemWatermark>();

  /** Projects that are gone, document and all, whose memory has not been seen to go with them. */
  private memoryGone = new Set<string>();

  /** The pass now telling memory what it is owed, when there is one. */
  private remembering: Promise<void> | undefined;

  /** True when a save asked for a pass while one was running. The pass goes round again before it ends. */
  private rememberAgain = false;

  /** True from a pass in which the memory store failed every call, until one in which it answers any. */
  private memoryDown = false;

  /** True once the memory store has answered this instance, until a pass in which it fails every call. */
  private memoryAnswers = false;

  /** True from a pass the memory store answered that it has no room, until one in which it takes a write. Only a save asks it then. */
  private memoryFull = false;

  /** When this instance next looks for memory whose project is gone, and what it carries from one look to the next. */
  private memorySweepAt = 0;
  private readonly memoryLooks: MemoryLooks = { seenGone: new Set(), from: 0 };

  /**
   * Projects this instance has taken off its list and is removing: from
   * `takeOff` until the removal has ended (`letGo`) or failed (`putBack`).
   * No read of storage lists one of them meanwhile.
   */
  private removing = new Set<string>();

  /**
   * How many removals this instance has ended, and for each project it has
   * removed, the count as its removal ended. It tells a read of storage that
   * began before a project's removal ended from one that began after: what
   * the first found is a document on its way out, and what the second finds
   * is a document that came back.
   */
  private removalsEnded = 0;
  private removedAt = new Map<string, number>();

  /**
   * projectId -> the writes of its document this instance has begun and
   * storage has not answered yet, as one promise that settles when all of
   * them have. A removal waits on it; see `written`.
   */
  private writing = new Map<string, Promise<void>>();
  /** The copy (its `updatedAt`) each write of a project's document that is out right now is writing. */
  private outCopy = new Map<string, string>();

  /**
   * projectId -> how many times the held copy was put back to the stored one
   * over a change that could not be written (`takeStored`). A save that
   * began before such a time, and finds its project already "written", was
   * not: what it was to write went with the held copy, and it says so.
   */
  private replaced = new Map<string, number>();

  /**
   * projectId -> the storage version of the document the held copy came
   * from, or null when this instance knows there is no document yet. A write
   * of the project is made only if storage still holds that version; see
   * `writeShard`. Set only where a stored copy is taken as the held one (or
   * written from it): a version read beside a held change of this
   * instance's own would let a stale write through.
   */
  private shardVersion = new Map<string, string | null>();

  /** projectId -> the stored copy the held one came from, as JSON: what this instance's change is told apart from. */
  private shardBase = new Map<string, string>();

  /** Load persisted state via the active adapter. Must be awaited once at
   * boot, before any route handler runs — after that, `data` is
   * synchronously readable exactly as it always was. */
  async init(): Promise<void> {
    const loaded = await storageAdapter.readStore();
    this.data = normalizeStoreData(loaded);

    /*
     * Load the project shards named by the core document.
     *
     * A legacy document carries its projects inline and names no ids; those
     * are already in `data.projects` and the first save migrates them out. A
     * sharded document names ids and holds none, so they are fetched here —
     * in parallel, because on Blob this is one network round trip per project
     * and doing them in sequence would put the whole set on the cold-start
     * path end to end.
     *
     * A shard that will not load is skipped with a warning rather than
     * failing the boot: one unreadable project must not take the other
     * projects and the prompt store down with it. It is loud
     * because a project silently missing from the list looks exactly like a
     * project somebody deleted.
     */
    const ids = this.data.projectIds ?? [];
    if (ids.length > 0) {
      const read = await Promise.all(ids.map(id => this.readShard(id)));
      const shards = read.filter((shard): shard is Shard => shard !== null);
      const missing = ids.length - shards.length;
      if (missing > 0) console.warn(`[store] ${missing} project shard(s) named in the store could not be read`);
      // Inline projects win only when there are no shards at all, which is
      // the legacy shape; otherwise a half-migrated document would duplicate.
      const byId = new Map<string, DdProject>();
      for (const project of [...(this.data.projects ?? []), ...shards.map(shard => shard.project)]) byId.set(project.id, project);
      this.data.projects = [...byId.values()];
      for (const shard of shards) {
        this.owe(shard.project, shard.revision);
        if (this.data.projects.includes(shard.project)) this.adopt(shard);
      }
    }
    this.data.projectIds = undefined;
    // Everything loaded is by definition already persisted, so nothing is
    // rewritten until it actually changes.
    for (const project of this.data.projects ?? []) this.persistedAt.set(project.id, project.updatedAt);
    // Only what loaded. An id the index names and this instance could not
    // read is not this instance's to drop from the index on its next save.
    const held = new Set((this.data.projects ?? []).map(project => project.id));
    this.indexed = new Set(ids.filter(id => held.has(id)));
    this.coreBaseline = coreSnapshot(this.data);
  }

  /**
   * Take what other instances have written to the workspace since this one
   * last looked: projects created or removed there, and the workspace fields
   * this instance has not itself changed — who belongs, what they may reach.
   *
   * Serverless runs several instances, each holding the store it loaded at
   * its own boot. Without this, a project refreshed through one instance was
   * missing from the next list another served, and a member added through
   * one was refused by the other. Called before every request; throttled,
   * and concurrent callers share one read. `force` reads now, for a change
   * that must see every project there is.
   */
  async syncIndex(opts: { force?: boolean } = {}): Promise<void> {
    const now = Date.now();
    if (!opts.force && this.indexSync && now - this.indexSync.at < INDEX_SYNC_INTERVAL_MS) return this.indexSync.promise;
    const promise = this.pullIndex()
      .catch((err: unknown) => {
        console.warn(`[store] could not sync the workspace: ${(err as Error).message}`);
      })
      .then(() => {
        this.catchUpGraph();
        this.remember();
      });
    this.indexSync = { at: now, promise };
    return promise;
  }

  private async pullIndex(): Promise<void> {
    const raw = await storageAdapter.readStore();
    if (!raw) return;
    const loaded = normalizeStoreData(raw) as Record<string, unknown>;
    const data = this.data as Record<string, unknown>;
    const mine = coreSnapshot(this.data);
    for (const key of new Set([...mine.keys(), ...Object.keys(loaded)])) {
      if (key === 'projects' || key === 'projectIds') continue;
      // Changed here and not yet written: this instance's own, left alone.
      if (mine.has(key) && mine.get(key) !== this.coreBaseline.get(key)) continue;
      const value = key in loaded ? loaded[key] : (raw as Record<string, unknown>)[key];
      data[key] = value;
      this.coreBaseline.set(key, JSON.stringify(value ?? null));
    }

    // A legacy document carries its projects inline and names no ids.
    if (!Array.isArray(raw.projectIds)) return;
    const stored = new Set(raw.projectIds.filter((id): id is string => typeof id === 'string'));
    const projects = this.data.projects ?? (this.data.projects = []);
    const held = new Set(projects.map((project) => project.id));
    const missing = [...stored].filter((id) => !held.has(id));
    const began = this.removalsEnded;
    const shards = (await Promise.all(missing.map((id) => this.readShard(id)))).filter((shard): shard is Shard => shard !== null);
    for (const shard of shards) {
      const { project, revision } = shard;
      if (!this.mayList(project.id, began) || projects.some((other) => other.id === project.id)) continue;
      projects.push(project);
      this.persistedAt.set(project.id, project.updatedAt);
      this.adopt(shard);
      this.owe(project, revision);
    }
    /*
     * A project this instance knew as stored, that the index no longer names,
     * with nothing about it here waiting to be written.
     *
     * Removed through another instance, if its document went too: a removal
     * takes the document first and the index entry after. If the document is
     * still there, nothing removed the project. The index is read, merged and
     * written with nothing between, so two instances writing it at once can
     * lose an entry one of them added. Such a project stays in this
     * instance's list, and because the index does not name it, this
     * instance's next save names it there again.
     */
    const unnamed = projects.filter(
      (project) => !stored.has(project.id) && this.indexed.has(project.id) && this.persistedAt.get(project.id) === project.updatedAt,
    );
    const there = await Promise.all(unnamed.map((project) => this.hasShard(project.id)));
    const removed = new Set(unnamed.filter((_, at) => there[at] === false).map((project) => project.id));
    this.data.projects = projects.filter((project) => !removed.has(project.id));
    const live = new Set(this.data.projects.map((project) => project.id));
    for (const id of [...this.persistedAt.keys()]) if (!live.has(id)) this.forget(id);
    // Only the ids this instance holds. One the index names and this
    // instance could not read is not this instance's to drop from the index.
    // And the ids it is removing, which stay here until the save that ends
    // the removal has taken them out of the index.
    this.indexed = new Set([...stored].filter((id) => live.has(id) || this.removing.has(id)));
  }

  /**
   * A project this instance held as stored has left its list. What was kept
   * about it goes, and its graph is dropped by this instance's next save,
   * whichever instance removed the project: the one that did may not have
   * reached the graph store. By a save and not sooner, and only if the
   * project is still gone then, document and all: a project that left the
   * list and came back, or whose document is still in storage, keeps its
   * graph and the notes written on it.
   */
  private forget(id: string): void {
    this.persistedAt.delete(id);
    this.revisions.delete(id);
    this.graphOwed.delete(id);
    this.graphSeen.delete(id);
    this.graphGone.add(id);
    this.memoryOwed.delete(id);
    this.memoryKnown.delete(id);
    this.shardVersion.delete(id);
    this.shardBase.delete(id);
  }

  /** The stored copy just taken as the held one: later writes are made over its version and merged against it. */
  private adopt(shard: Shard): void {
    this.shardVersion.set(shard.project.id, shard.version);
    this.shardBase.set(shard.project.id, shard.base);
  }

  /** Put a stored copy in place of the held object, keeping the object, so every reference to it stays the live one. */
  private replaceInPlace(held: DdProject, stored: DdProject): void {
    if (held === stored) return;
    const target = held as unknown as Record<string, unknown>;
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, stored);
  }

  /**
   * Whether a project's document is still in storage, or nothing when
   * storage cannot say. A project is taken for gone only on a clear answer,
   * because what follows from gone, dropping its graph, its notes and its
   * memory, is not undone.
   */
  private async hasShard(id: string): Promise<boolean | undefined> {
    try {
      return (await storageAdapter.getDocument(id, PROJECT_KEY)) !== null;
    } catch {
      return undefined;
    }
  }

  /**
   * One project, as storage has it now, before a request about it is served.
   *
   * An approval made through one instance was invisible to the next page
   * another served, and that instance's next save put its older copy back
   * over it. The stored copy replaces the held one in place, so every
   * reference a handler already holds stays the live one — unless this
   * instance holds a change of its own it has not written yet, which its own
   * save is about to do. Throttled per project; concurrent callers share one
   * read; `force` skips the throttle, for a turn that has been running long
   * enough for the file to have moved underneath it.
   */
  async syncProject(id: string, opts: { force?: boolean } = {}): Promise<void> {
    const now = Date.now();
    const last = this.projectSyncs.get(id);
    if (!opts.force && last && now - last.at < PROJECT_SYNC_INTERVAL_MS) return last.promise;
    const promise = this.pullProject(id)
      .catch((err: unknown) => {
        console.warn(`[store] could not sync project ${id}: ${(err as Error).message}`);
      })
      .then(() => {
        this.catchUpGraph();
        this.remember();
      });
    this.projectSyncs.set(id, { at: now, promise });
    return promise;
  }

  /**
   * One project as storage has it now, or a throw when storage did not answer.
   *
   * `syncProject` serves what this instance holds when the read fails, which
   * is right for a page and wrong for the daily timer: it writes the whole
   * project back, and written from a copy that may be old, that takes out
   * what other instances saved since.
   */
  async pullFresh(id: string): Promise<void> {
    await this.pullProject(id, true);
    this.catchUpGraph();
    this.remember();
  }

  private async pullProject(id: string, strict = false): Promise<void> {
    const began = this.removalsEnded;
    const shard = await this.readShard(id, strict);
    if (!shard) return;
    const { project: stored, revision } = shard;
    const projects = this.data.projects ?? (this.data.projects = []);
    let held = projects.find((project) => project.id === id);
    if (!held) {
      if (!this.mayList(id, began)) return;
      held = stored;
      projects.push(stored);
      this.persistedAt.set(id, stored.updatedAt);
    } else if (stored.updatedAt !== held.updatedAt) {
      // A change of this instance's own, not written yet: its save is about to write it.
      if (held.updatedAt !== this.persistedAt.get(id)) return;
      this.replaceInPlace(held, stored);
      this.persistedAt.set(id, stored.updatedAt);
      this.onReplaced?.(held);
    } else if (held.updatedAt !== this.persistedAt.get(id)) {
      // The same time, and a change of this instance's own: not the copy stored.
      return;
    }
    this.adopt(shard);
    // Newly held, replaced or the same: the copy held is the one storage has.
    this.owe(held, revision);
  }

  /**
   * Take a project off this instance's list, to remove it: the project and
   * where it stood, or nothing when the list has none by that id.
   *
   * Removing a project's documents is not done in an instant, and requests
   * about the project go on arriving while it is. Each reads the project
   * from storage first. One that found the document still there put the
   * project back on the list, and the removal ended with the project listed,
   * in the index and served, and no document behind it. So from here until
   * the removal has ended (`letGo`) or failed (`putBack`), no read of storage
   * lists the project on this instance, and no save writes its document.
   */
  takeOff(projectId: string): { project: DdProject; at: number } | undefined {
    const projects = this.data.projects ?? [];
    const at = projects.findIndex((project) => project.id === projectId);
    if (at < 0) return undefined;
    this.removing.add(projectId);
    return { project: projects.splice(at, 1)[0]!, at };
  }

  /**
   * Put back a project that was taken off and could not be removed, where
   * it stood. Storage is read for it again.
   *
   * And it counts as unsaved. A removal that failed may have taken the
   * project's own document before it did, and a project kept on this
   * instance with no document in storage is one no other instance lists:
   * the next save writes it again.
   */
  putBack(taken: { project: DdProject; at: number }): void {
    this.removing.delete(taken.project.id);
    this.persistedAt.delete(taken.project.id);
    // The removal may have taken its document: what storage holds is not known now.
    this.shardVersion.delete(taken.project.id);
    this.shardBase.delete(taken.project.id);
    (this.data.projects ?? (this.data.projects = [])).splice(taken.at, 0, taken.project);
  }

  /**
   * The removal of a project has ended: its documents are out of storage and
   * a save has taken it out of the index. This instance lets go of it.
   *
   * Nothing in storage says a project was removed, so its document can come
   * back: another instance that still held the project, with a change not
   * yet written, saves it. A read of storage that begins from here on lists
   * what it finds, which is how this instance comes to hold such a project
   * again, to serve it and to remove it when asked a second time. A read
   * that began before this does not: what it found was on its way out.
   */
  letGo(projectId: string): void {
    if (!this.removing.delete(projectId)) return;
    this.removalsEnded += 1;
    this.removedAt.set(projectId, this.removalsEnded);
  }

  /** Whether a read of storage that began when `began` removals had ended may put this project on the list; see `letGo`. */
  private mayList(id: string, began: number): boolean {
    return !this.removing.has(id) && (this.removedAt.get(id) ?? 0) <= began;
  }

  /**
   * Settles once storage has answered every write of this project's document
   * that this instance has begun. A removal waits here before it removes the
   * documents: a write already on its way would otherwise land after them,
   * and leave a document in storage for a project nothing lists. It never
   * rejects: whether a write went through is its own save's to know.
   */
  async written(projectId: string): Promise<void> {
    while (this.writing.has(projectId)) await this.writing.get(projectId);
  }

  /**
   * The copy just read from storage is the one this instance holds, so the
   * graph store is owed it at the number it was read with: unless this
   * instance has already seen the graph store settle that very copy.
   * `updatedAt` moves with every write, so the same one is the same copy.
   */
  private owe(project: DdProject, revision: number): void {
    // And memory is owed whatever this copy tells.
    this.memoryOwed.add(project.id);
    if (this.graphSeen.get(project.id) === project.updatedAt) return;
    this.graphOwed.set(project.id, Math.max(this.graphOwed.get(project.id) ?? 0, revision));
  }

  /** When the core document was last re-read, for the throttle below. */
  private lastRefresh = 0;

  /**
   * Each workspace field as this instance last read or wrote it, which is
   * how a change made here is told from one another instance made.
   */
  private coreBaseline = new Map<string, string>();

  /**
   * Of the project ids the stored index held when this instance last read or
   * wrote it, the ones this instance holds.
   *
   * A held project that is not in here was created here and is added to the
   * index by the next save. One that is in here and no longer held was
   * removed here and is taken out by the next save. So it must never name a
   * project this instance does not hold: one whose document would not load,
   * or one another instance created since. It did, and the next save took
   * those out of the index, though nobody had deleted them.
   */
  private indexed = new Set<string>();

  private indexSync: { at: number; promise: Promise<void> } | undefined;

  private projectSyncs = new Map<string, { at: number; promise: Promise<void> }>();

  /**
   * Re-read the workspace-level half of the store from the adapter.
   *
   * `init` runs once at boot and `data` is synchronous from then on, which is
   * exactly right for one long-running process and wrong for a serverless
   * deployment, where "the process" is several instances that each loaded
   * their own snapshot at their own cold start. A flow created on instance A
   * is durable the moment A returns 201, and still absent from instance B's
   * memory — so the very next read, if it lands on B, answers "Flow not
   * found" about something that demonstrably exists. Clicking again lands on
   * A and it works, which is what makes it look intermittent rather than
   * structural.
   *
   * So a handler that is about to 404 on something the caller has good reason
   * to believe exists calls this first, and only then decides.
   *
   * Deliberately narrow. It re-reads the core document — flows, tenants,
   * credentials, the workspace-level lists — and does NOT touch project
   * shards, which are large, numerous, and already reloaded per project where
   * that matters. It also leaves `persistedAt` alone: that map tracks what
   * THIS instance has written, and forgetting it would make the next save
   * rewrite every project.
   *
   * Throttled, because the miss path is reachable by anyone typing a URL and
   * an unthrottled reload would turn a 404 into a storage read per request.
   */
  async refreshWorkspace(): Promise<void> {
    const now = Date.now();
    if (now - this.lastRefresh < REFRESH_MIN_INTERVAL_MS) return;
    this.lastRefresh = now;
    try {
      const raw = await storageAdapter.readStore();
      /*
       * `readStore` answers null for a document that is absent OR unreadable —
       * the adapter logs the parse failure and recovers to an empty store,
       * which is the right call at boot and the wrong one here. Adopting it
       * would blank this instance's flows, tenants and credentials because a
       * document was briefly mid-write, turning a 404 on one flow into the
       * disappearance of all of them. Learning nothing is the safe outcome.
       */
      if (!raw) {
        console.warn('[store] the workspace document could not be read on refresh — keeping the snapshot in memory');
        return;
      }
      const loaded = normalizeStoreData(raw);
      // Projects are sharded and are not in this document; keeping ours
      // avoids emptying the list on every refresh.
      const projects = this.data.projects;
      this.data = { ...loaded, projects };
      this.data.projectIds = undefined;
    } catch (err) {
      // A refresh that fails must not turn a clean 404 into a 500 — the
      // caller carries on with the snapshot it already had.
      console.warn(`[store] could not refresh the workspace document: ${(err as Error).message}`);
    }
  }

  /** One project shard and the revision it was written under, or null when it is absent or unreadable. */
  private async readShard(id: string, strict = false): Promise<Shard | null> {
    try {
      const held = await storageAdapter.getDocumentVersioned(id, PROJECT_KEY);
      if (!held) return null;
      const parsed: unknown = JSON.parse(held.bytes.toString('utf-8'));
      if (typeof parsed !== 'object' || parsed === null) return null;
      const project = parsed as DdProject;
      if (typeof project.id !== 'string') return null;
      // The revision comes off here, the one place a document is read, and
      // is remembered if it is the highest seen for this project. A document
      // written before revisions, or by a build that has none, is the lowest.
      const document = parsed as Record<string, unknown>;
      const stored = document[REVISION_KEY];
      delete document[REVISION_KEY];
      const revision = Number.isSafeInteger(stored) ? (stored as number) : 0;
      if (revision > (this.revisions.get(project.id) ?? 0)) this.revisions.set(project.id, revision);
      return { project, revision, version: held.version, base: JSON.stringify(project) };
    } catch (err) {
      if (strict) throw err;
      console.warn(`[store] could not read project ${id}: ${(err as Error).message}`);
      return null;
    }
  }

  /** Mint the next project reference, e.g. "RYT-0001". */
  nextProjectReference(): string {
    const seq = this.data.nextProjectSeq ?? 1;
    this.data.nextProjectSeq = seq + 1;
    return `RYT-${String(seq).padStart(4, '0')}`;
  }

  /**
   * Persist the current state, resolving only once it is durable.
   *
   * Call this after every mutation of `store.data` and await it before the
   * response is sent — this replaces the old 150ms debounce, which is
   * actively dangerous on serverless (see the module comment above).
   */
  async save(): Promise<void> {
    const projects = this.data.projects ?? [];

    /*
     * Projects are written one document each, and only the ones that moved.
     *
     * The store used to be a single document rewritten in full on every
     * mutation, which made concurrency a whole-workspace problem: two
     * requests that both loaded at the same instant and both saved would have
     * the second silently discard everything the first wrote, including
     * projects it never touched. Sharding removes that entirely for the
     * common case — two people on two projects now write two different
     * documents and cannot collide at all.
     *
     * It also removes the write amplification the screen result introduced:
     * a chat turn on one project no longer re-serialises every other
     * project's evidence ledger to disk.
     *
     * Two writers on the SAME project: each write is made only if storage
     * still holds the copy the writer started from (`writeShard`). The one
     * that finds it moved puts its own change on the stored copy and tries
     * again, or, where both changed the same thing, refuses with a 409.
     *
     * One project refused is that project's alone: every other project, and
     * the workspace document, is still written, and the 409 says which were
     * not (`StoreConflict.unwritten`), so a caller whose own project was
     * written knows its change stands and is not asked to make it again.
     */
    const changed = projects.filter(project => this.persistedAt.get(project.id) !== project.updatedAt);
    // How many times each was put back to the stored copy, as this save began; see `replaced`.
    const generation = new Map(changed.map(project => [project.id, this.replaced.get(project.id) ?? 0] as const));
    // What a change means for people — alerts raised or cleared, certified
    // reports to revisit — is worked out before the write, so it is saved
    // with the change that caused it.
    const raised = new Map<string, ProjectAlert[]>();
    // Who a filing or a decision concerns is written with it too, and what is due to leave the app is taken (`tell.ts`).
    const tell = changed.length ? await import('./tell') : undefined;
    const told = new Map<string, import('./tell').TellOut[]>();
    const refresh = (project: DdProject): void => {
      try {
        evaluateRevisits(project);
        const fresh = syncAlerts(project);
        if (fresh.length) raised.set(project.id, [...(raised.get(project.id) ?? []), ...fresh]);
        // Health reads the alerts, so it is read again once they are settled.
        project.health = deriveHealth(project);
      } catch (err) {
        console.warn(`[store] could not refresh alerts on ${project.id}: ${(err as Error).message}`);
      }
    };
    for (const project of changed) {
      // This very copy is already on its way, by a save that overlaps this one: that save worked out what it means and
      // took what was due, and writes it. Nothing is taken here that its write would not carry.
      if (this.outCopy.get(project.id) === project.updatedAt) continue;
      try {
        const due = tell!.tellOnSave(project);
        if (due.length) told.set(project.id, due);
      } catch (err) {
        console.warn(`[store] could not work out who to tell on ${project.id}: ${(err as Error).message}`);
      }
      refresh(project);
    }
    // The projects whose change this save could not write, and the first failure that was not a conflict.
    const unwritten: string[] = [];
    let failure: unknown;
    for (const project of changed) {
      // Off the list since this save began: it is being removed, or has been, and its document is not written back.
      if (!(this.data.projects ?? []).includes(project)) continue;
      // This very copy is on its way already, by a save that overlaps this one: that save writes it and answers for it.
      // It began after this one took what was due, so its copy carries that: what this save took is sent once that
      // write lands, and given back if it does not.
      // This save answers for it too, so it waits for that write: a copy that did not land is this save's unwritten
      // project as much as that one's, and a caller told it was written would be told wrong.
      if (this.outCopy.get(project.id) === project.updatedAt) {
        const due = told.get(project.id);
        const copy = project.updatedAt;
        const began = generation.get(project.id) ?? 0;
        await this.writing.get(project.id);
        // Off the list meanwhile: being removed, and not written back, as above.
        if (!(this.data.projects ?? []).includes(project)) {
          if (due) untakeTell(project, due.flatMap((message) => message.ids));
          continue;
        }
        // Put back to the stored copy meanwhile, it lost to another instance's write: the held copy looks written and
        // carries none of this change. Otherwise it landed if what is written is this copy, or the copy it became when
        // that write put it on another instance's (as the held one is now).
        const lost = (this.replaced.get(project.id) ?? 0) !== began;
        const at = this.persistedAt.get(project.id);
        const landedHere = !lost && at !== undefined && (at === copy || at === project.updatedAt);
        if (landedHere) {
          if (due) finishAfterReply(tell!.sendAfterSave(project, due));
          continue;
        }
        if (due) untakeTell(project, due.flatMap((message) => message.ids));
        unwritten.push(project.id);
        if (!lost) failure ??= new Error(`The project ${project.id} could not be written.`);
        continue;
      }
      // After any write of the same document this instance already has out, so the two do not refuse each other.
      const prior = this.writing.get(project.id);
      const put = (async () => {
        await prior;
        return this.writeShard(project, refresh, generation.get(project.id) ?? 0);
      })();
      // Said to be on its way until storage answers, with any other write of the same document still out; see `written`.
      const out: Promise<void> = put.then(
        () => undefined,
        () => undefined,
      ).then(() => {
        if (this.writing.get(project.id) === out) this.writing.delete(project.id);
      });
      this.writing.set(project.id, out);
      let wrote: { revision: number; updatedAt: string } | undefined;
      try {
        wrote = await put;
      } catch (err) {
        // What was taken to tell people on a project not written is given back: this copy does not say it left, and the next save takes it again.
        const due = told.get(project.id);
        if (due && this.persistedAt.get(project.id) !== project.updatedAt) untakeTell(project, due.flatMap((message) => message.ids));
        // One project not written is that project's: the others, and the workspace, are written all the same, and the caller is told which.
        unwritten.push(project.id);
        if (!(err instanceof StoreConflict || err instanceof StorageConflict)) failure ??= err;
        continue;
      }
      // Not written: taken off the list meanwhile, or already written by a save that overlapped this one. That save's
      // copy was made after this one took what was due, so it carries it: it is sent. Off the list, it is given back.
      if (wrote === undefined) {
        const due = told.get(project.id);
        if (due && this.persistedAt.get(project.id) === project.updatedAt) finishAfterReply(tell!.sendAfterSave(project, due));
        else if (due) untakeTell(project, due.flatMap((message) => message.ids));
        continue;
      }
      // The copy written, which a request may have moved on from while the write was out: that change is the next save's.
      this.persistedAt.set(project.id, wrote.updatedAt);
      this.graphOwed.set(project.id, wrote.revision);
      this.memoryOwed.add(project.id);
      // Written, so what was taken to tell people may leave. No reply waits for it, and what cannot be sent is given back.
      const due = told.get(project.id);
      if (due) finishAfterReply(tell!.sendAfterSave(project, due));
    }
    // Shards for projects that are gone are dropped from the index here; the
    // documents themselves go with the project's own delete.
    const live = new Set(projects.map(project => project.id));
    for (const id of [...this.persistedAt.keys()]) {
      if (!live.has(id)) this.forget(id);
    }

    let workspace = false;
    try {
      await this.writeCore(live);
    } catch (err) {
      if (!(err instanceof StoreConflict)) throw err;
      workspace = true;
    }

    // After the store is durable, never before: the graph is an index over it,
    // and an index written ahead of the thing it indexes can point at a state
    // that never existed.
    //
    // A save waits, for a bounded time, on two things only: the copies it
    // wrote, and the graphs of projects that are gone. A project is gone only
    // if it is out of this instance's list now and its document is out of
    // storage: one that left the list and came back, or that the index lost
    // while its document stayed, keeps its graph and its notes. Whatever else
    // the graph store is owed is offered once the save is out of the way.
    // A project that is gone takes its memory with it too, once the reply is
    // out. One whose document is still there, or that storage could not
    // answer for, stays as it is and is asked about again by the next save:
    // a delete saves before it removes the documents, and that save must
    // not be the last time the project is looked for. While one stays, each
    // save reads its document to ask.
    const gone: string[] = [];
    for (const id of [...this.graphGone]) {
      if (live.has(id)) {
        this.graphGone.delete(id);
      } else if ((await this.hasShard(id)) === false) {
        gone.push(id);
        this.memoryGone.add(id);
      }
    }
    // Only what was written: a copy whose write failed is not the store's, and the graph is an index over the store.
    const landed = changed.filter((project) => !unwritten.includes(project.id));
    const run = await this.offerGraph(
      landed.flatMap(project => {
        const revision = this.graphOwed.get(project.id);
        return revision === undefined ? [] : [{ project, revision }];
      }),
      gone,
    );
    if (!(await run.waited)) {
      console.warn('[graph] the store had not answered in time: the save went on without it, and what it has not taken stays owed');
    }
    this.catchUpGraph(true);
    this.remember(true);

    // Then tell people of alerts. Sent after the write, so an alert nobody can open is never mailed, and only for what was written.
    if (raised.size) {
      const { notifyRaised } = await import('./notify');
      for (const project of landed) {
        const fresh = raised.get(project.id);
        if (fresh) await notifyRaised(project, fresh);
      }
    }
    // And tell the systems that asked to be told: what the trail and the alerts of each written project say just happened.
    if (landed.length) finishAfterReply(import('./integrations/observe').then(({ observeSaved }) => observeSaved(landed)));

    if (failure !== undefined) throw failure;
    if (unwritten.length || workspace) {
      throw new StoreConflict(
        unwritten.length ? undefined : 'The workspace was being changed from elsewhere at the same moment. Try again.',
        { projects: unwritten, workspace },
        landed.map((project) => project.id),
      );
    }
  }

  /**
   * Write one project's document, only over the copy this instance's held
   * one came from. Resolves to the revision written, or nothing when there
   * was nothing to write: the project was taken off the list meanwhile, or a
   * save that overlapped this one already wrote this very copy.
   *
   * When storage holds another copy, written by another instance since,
   * this instance's change is put on it (`mergeThreeWay`) and the write is
   * tried again. Where both changed the same thing, the stored copy becomes
   * the held one, so this instance is not left holding a change it can never
   * write, and the save throws `StoreConflict`.
   *
   * A project with no known stored copy (created here, or put back after a
   * failed removal) is written only if storage has none either; if it has
   * one, there is nothing to merge against, and this write wins as every
   * write did before.
   */
  private async writeShard(project: DdProject, refresh: (project: DdProject) => void, generation: number): Promise<{ revision: number; updatedAt: string } | undefined> {
    const id = project.id;
    for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
      if (!(this.data.projects ?? []).includes(project)) return undefined;
      if (this.persistedAt.get(id) === project.updatedAt) {
        // Put back to the stored copy since this save began: the change it was to write is gone, not written.
        if ((this.replaced.get(id) ?? 0) !== generation) throw new StoreConflict();
        return undefined;
      }
      const expect = this.shardVersion.get(id) ?? null;
      // See `revisions`. Raised before the write is awaited, so a save that
      // overlaps this one takes a higher number still.
      const revision = Math.max((this.revisions.get(id) ?? 0) + 1, Date.now());
      this.revisions.set(id, revision);
      const body = JSON.stringify(project);
      const updatedAt = project.updatedAt;
      this.outCopy.set(id, updatedAt);
      try {
        const version = await storageAdapter.putDocumentIf(
          id,
          PROJECT_KEY,
          Buffer.from(JSON.stringify({ ...project, [REVISION_KEY]: revision })),
          'application/json',
          expect,
        );
        this.shardVersion.set(id, version);
        this.shardBase.set(id, body);
        return { revision, updatedAt };
      } catch (err) {
        if (!(err instanceof StorageConflict)) throw err;
      } finally {
        if (this.outCopy.get(id) === updatedAt) this.outCopy.delete(id);
      }
      let stored: Shard | null;
      try {
        stored = await this.readShard(id, true);
      } catch (err) {
        // Changing while it was read: another try, as a refused write is.
        if (err instanceof StorageConflict) continue;
        throw err;
      }
      if (!stored) {
        // Gone from storage since: written again, as a project kept here always was.
        this.shardVersion.set(id, null);
        continue;
      }
      const base = this.shardBase.get(id);
      if (base === undefined || !this.shardVersion.has(id)) {
        this.shardVersion.set(id, stored.version);
        continue;
      }
      // The held copy as it is now, not as it was sent: a request on this instance may have changed it while the write
      // was out, and that change is put on the stored copy too rather than written over.
      const merged = mergeThreeWay(
        JSON.parse(base) as Record<string, unknown>,
        JSON.parse(JSON.stringify(project)) as Record<string, unknown>,
        stored.project as unknown as Record<string, unknown>,
        DERIVED_FIELDS,
      );
      if (!merged.ok) {
        console.warn(`[store] project ${id}: ${merged.field} was changed here and by another instance at once; the stored copy stands`);
        this.takeStored(project, stored);
        throw new StoreConflict();
      }
      const mine = project.updatedAt;
      this.replaceInPlace(project, merged.value as unknown as DdProject);
      project.updatedAt = laterThan(mine, stored.project.updatedAt);
      refresh(project);
      this.adopt(stored);
    }
    // Storage moved under every try: the stored copy stands, and the person tries again.
    const stored = await this.readShard(id, true).catch((err: unknown) => {
      if (err instanceof StorageConflict) return null;
      throw err;
    });
    if (stored) this.takeStored(project, stored);
    throw new StoreConflict();
  }

  /**
   * Every project the stored index names, as storage holds it now, each read
   * strictly: throws when the index or any of them cannot be read. For a
   * change that must see every project there is, where one this instance
   * could not read would be left out of it.
   */
  async pullEvery(): Promise<void> {
    const stored = await storageAdapter.readStoreVersioned();
    const named = stored?.data.projectIds;
    const ids = Array.isArray(named) ? named.filter((id): id is string => typeof id === 'string') : [];
    await Promise.all(ids.map((id) => this.pullProject(id, true)));
    this.catchUpGraph();
    this.remember();
  }

  /** A project as storage holds it now, without taking it as the held one; null where there is none. Throws when storage cannot be read. */
  async storedProject(id: string): Promise<DdProject | null> {
    return (await this.readShard(id, true))?.project ?? null;
  }

  /**
   * Drop a change of this instance's own to a project that a save could not
   * write for a reason other than a conflict (storage failing, say): the
   * stored copy is taken as the held one, so the next save does not write the
   * change behind the back of a caller who was told it failed. Whatever the
   * failed write did land is in the stored copy. Throws when storage cannot
   * be read.
   *
   * Only while the held copy is still the one the caller made (`ifAt`, the
   * `updatedAt` it set): once another request on this instance has changed
   * it too, putting it back would drop that request's change unseen, and
   * nothing is done. Says whether the stored copy was taken.
   */
  async revert(id: string, ifAt: string): Promise<boolean> {
    const held = (this.data.projects ?? []).find((project) => project.id === id);
    if (!held || held.updatedAt !== ifAt || this.persistedAt.get(id) === held.updatedAt) return false;
    const stored = await this.readShard(id, true);
    // Moved on while storage was read: another request's change is on it now.
    if (!stored || held.updatedAt !== ifAt) return false;
    this.takeStored(held, stored);
    return true;
  }

  /** The stored copy, taken as the held one in place of a change that could not be written. */
  private takeStored(held: DdProject, stored: Shard): void {
    this.replaced.set(held.id, (this.replaced.get(held.id) ?? 0) + 1);
    this.replaceInPlace(held, stored.project);
    this.persistedAt.set(held.id, held.updatedAt);
    this.adopt(stored);
    this.owe(held, stored.revision);
    this.onReplaced?.(held);
  }

  /**
   * The core document: everything that is not a project, plus the index of
   * which shards to load. `projects` is written empty rather than omitted so
   * an older build reading this document finds a shape it understands
   * instead of a missing key.
   *
   * Written only when this instance changed something in it, and then over
   * what is stored now rather than over this instance's snapshot of it: a
   * field it changed is its own, every other field keeps what another
   * instance wrote, and the index gains the projects created here and loses
   * the ones removed here, whatever else it names. Writing the whole snapshot
   * on every save was how one instance's save undid another's refresh of the
   * samples, or its new member.
   *
   * The write is made only if the stored document is still the one just
   * read and merged over. Another instance writing between the read and the
   * write makes storage refuse it, and the read and merge are done again,
   * so a member or a project another instance added in that moment is kept.
   *
   * A field both this instance and another changed since this one last read
   * it (members, grants, firms) is merged entry by entry, by id, against
   * what this instance last read (`mergeThreeWay`): a member another
   * instance invited stays when this one sets a phone. Only where both
   * changed the same entry, or a field that is not such a list, does it
   * still resolve last-writer-wins.
   */
  private async writeCore(live: Set<string>): Promise<void> {
    const mine = coreSnapshot(this.data);
    const changed = [...mine].filter(([key, json]) => this.coreBaseline.get(key) !== json).map(([key]) => key);
    // Only a project whose document is written: one held here whose write failed is not named in the index, where it
    // would name nothing if this instance went before it was written.
    const created = [...live].filter((id) => !this.indexed.has(id) && this.persistedAt.has(id));
    const removed = [...this.indexed].filter((id) => !live.has(id));
    if (!changed.length && !created.length && !removed.length) return;

    const data = this.data as Record<string, unknown>;
    let merged: Record<string, unknown> = {};
    let ids = new Set<string>();
    for (let attempt = 0; ; attempt += 1) {
      if (attempt > 0) await coreBackoff(attempt - 1);
      // A document that is there and cannot be read throws here rather than reading as absent: written over as absent, it would be lost.
      let stored: Awaited<ReturnType<typeof storageAdapter.readStoreVersioned>>;
      try {
        stored = await storageAdapter.readStoreVersioned();
      } catch (err) {
        // Changing while it was read: another try, as a refused write is.
        if (!(err instanceof StorageConflict)) throw err;
        if (attempt + 1 >= CORE_ATTEMPTS) throw new StoreConflict('The workspace was being changed from elsewhere at the same moment. Try again.');
        continue;
      }
      const raw = (stored?.data ?? {}) as StoreData & Record<string, unknown>;
      ids = new Set([...(Array.isArray(raw.projectIds) ? raw.projectIds : []), ...created]);
      for (const id of removed) ids.delete(id);
      merged = { ...raw };
      const theirs = normalizeStoreData(JSON.parse(JSON.stringify(raw)) as StoreData) as Record<string, unknown>;
      for (const key of changed) merged[key] = this.mergeCoreField(key, data[key], key in theirs ? theirs[key] : raw[key]);
      try {
        await storageAdapter.writeStoreIf({ ...(merged as StoreData), projects: [], projectIds: [...ids] }, stored?.version ?? null);
        break;
      } catch (err) {
        if (!(err instanceof StorageConflict)) throw err;
        if (attempt + 1 >= CORE_ATTEMPTS) throw new StoreConflict('The workspace was being changed from elsewhere at the same moment. Try again.');
      }
    }

    // What another instance wrote is now this one's too: a field this one left alone, and what was merged into one it
    // changed. A field changed here again while the write was out is left as it is: that change is the next save's,
    // which finds it apart from what was written.
    const adopted = normalizeStoreData(merged as StoreData) as Record<string, unknown>;
    const baseline = new Map<string, string>();
    for (const key of mine.keys()) {
      const value = key in adopted ? adopted[key] : merged[key];
      const written = JSON.stringify(value ?? null);
      baseline.set(key, written);
      const held = JSON.stringify(data[key] ?? null);
      if (held !== mine.get(key) || held === written) continue;
      const list = data[key];
      // A list is changed in place, so a request holding it holds the live one.
      if (Array.isArray(list) && Array.isArray(value)) list.splice(0, list.length, ...(value as unknown[]));
      else data[key] = value;
    }
    for (const [key, json] of coreSnapshot(this.data)) if (!baseline.has(key)) baseline.set(key, json);
    this.coreBaseline = baseline;
    // Of what the index now names, only what this instance holds: see `indexed`.
    this.indexed = new Set([...ids].filter((id) => live.has(id)));
  }

  /**
   * A workspace field this instance changed, put on what storage holds now:
   * its change since it last read the field, merged with another
   * instance's, entry by entry where it is a list of entries with ids.
   * Where both changed the same entry, this instance's copy of that entry
   * stands and the rest of the list is merged; a field that is no such list
   * is this instance's, as every write of the field was before.
   */
  private mergeCoreField(key: string, mine: unknown, theirs: unknown): unknown {
    const base = this.coreBaseline.get(key);
    if (base === undefined || JSON.stringify(theirs ?? null) === base) return mine;
    const before = JSON.parse(base) as unknown;
    const merged = mergeThreeWay({ [key]: before }, { [key]: mine }, { [key]: theirs }, CORE_DERIVED);
    if (merged.ok) return merged.value[key];
    // Entry by entry: this instance's copy stands for the entry both changed, and every other entry keeps what the other instance did to it.
    const entries = mergeEntriesLeniently(before, mine, theirs, CORE_DERIVED, key);
    console.warn(`[store] the workspace's ${key} was changed here and by another instance at once; this instance's change stands${entries ? ' for what both changed' : ''}`);
    return entries ?? mine;
  }

  /**
   * One pass of the graph sync over these copies and these departed projects.
   * Imported lazily to keep the store module free of a dependency on the
   * graph layer, which imports it back.
   */
  private async offerGraph(owed: OwedGraph[], gone: string[]): Promise<GraphSyncRun> {
    const { syncGraph } = await import('./graph/sync');
    for (const { project } of owed) this.graphOffering.add(project.id);
    const run = syncGraph(owed, gone, this.graphSettlement);
    void run.finished.then(({ made, failed }) => {
      for (const { project } of owed) this.graphOffering.delete(project.id);
      // Down when every call of the pass failed. One project the graph store
      // will not take must not stop the others being caught up.
      if (made > 0) this.graphDown = failed === made;
    });
    return run;
  }

  /**
   * Offer the graph store the copies it is still owed, with nothing waiting
   * on it: a reply is never held for a graph that some other instance, or an
   * earlier save, left behind. One pass at a time, each going on starting
   * calls for as long as a save would wait, and kept alive past the reply by
   * the platform. What a pass does not reach stays owed for the next read or
   * save.
   *
   * A read asks only while the graph store is answering. A save asks either
   * way, which is how a store that was down is found to be back.
   */
  private catchUpGraph(afterSave = false): void {
    if (this.catchingUp || this.graphOwed.size === 0 || (this.graphDown && !afterSave)) return;
    this.catchingUp = this.catchUp()
      .catch((err: unknown) => {
        console.warn(`[graph] could not catch the graph up: ${(err as Error).message}`);
      })
      .finally(() => {
        this.catchingUp = undefined;
      });
    finishAfterReply(this.catchingUp);
  }

  private async catchUp(): Promise<void> {
    // Not before the code that read the project has gone on with its own work.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const owed = (this.data.projects ?? []).flatMap((project) => {
      const revision = this.graphOwed.get(project.id);
      if (revision === undefined) return [];
      // Only a copy as stored. One with a change not yet written is owed by
      // the save that writes it, at the number that save gives it. And not
      // one whose last offer has yet to be answered.
      if (this.persistedAt.get(project.id) !== project.updatedAt || this.graphOffering.has(project.id)) return [];
      return [{ project, revision }];
    });
    await (await this.offerGraph(owed, [])).finished;
  }

  /**
   * Tell memory what it is owed, with nothing waiting on it: once the reply
   * is out, one pass at a time, each for a bounded time of its own and kept
   * alive past the reply by the platform. A failure is logged by the pass
   * and leaves the copy owed, for the next save or read of it on any
   * instance. A read asks only while the memory store is answering; a save
   * asks either way, and a save that finds a pass running has it go round
   * again, because what the save wrote may have missed it.
   */
  private remember(afterSave = false): void {
    if (this.remembering) {
      if (!afterSave) return;
      this.rememberAgain = true;
      finishAfterReply(this.remembering);
      return;
    }
    if ((this.memoryDown || this.memoryFull) && !afterSave) return;
    if (this.memoryOwed.size === 0 && this.memoryGone.size === 0 && !this.lookDue()) return;
    const rounds = async (): Promise<void> => {
      do {
        this.rememberAgain = false;
        await this.tellMemory().catch((err: unknown) => {
          console.warn(`[memory] could not tell memory: ${(err as Error).message}`);
        });
      } while (this.rememberAgain);
    };
    this.remembering = rounds().finally(() => {
      this.remembering = undefined;
    });
    finishAfterReply(this.remembering);
  }

  /**
   * Whether it is time to look for memory left behind by a project that is
   * gone: now and then, and only once the memory store has answered this
   * instance. One that holds no project has asked it nothing, and does not
   * start by asking it this; one it is failing does not ask it more.
   */
  private lookDue(): boolean {
    return this.memoryAnswers && Date.now() >= this.memorySweepAt;
  }

  private async tellMemory(): Promise<void> {
    // Not before the code that read or wrote the project has gone on with its own work.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const { syncMemory, sweepMemory, MEMORY_SWEEP_MS } = await import('./graph/mem/sync');
    const projects = this.data.projects ?? [];
    const sole = soleFirm(this.data.tenants) ?? '';
    // Only a copy as stored: a change this instance has not written yet is not in the project store.
    const owed = projects.flatMap((project) =>
      this.memoryOwed.has(project.id) && this.persistedAt.get(project.id) === project.updatedAt ? [{ project, tenantId: project.tenantId ?? sole }] : [],
    );
    const passed = await syncMemory({
      owed,
      gone: [...this.memoryGone],
      known: this.memoryKnown,
      stillStored: async (projectId, updatedAt) => (await this.readShard(projectId))?.project.updatedAt === updatedAt,
    });
    for (const { projectId, builtAt } of passed.settled) {
      // Only if the copy told is still the copy stored here: a save or a read may have moved the project on since.
      if (this.persistedAt.get(projectId) === builtAt) this.memoryOwed.delete(projectId);
    }
    for (const projectId of passed.purged) this.memoryGone.delete(projectId);
    if (passed.made > 0) {
      this.memoryDown = passed.failed === passed.made;
      this.memoryAnswers = !this.memoryDown;
      this.memoryFull = passed.full === true;
    }

    if (!this.lookDue()) return;
    this.memorySweepAt = Date.now() + MEMORY_SWEEP_MS;
    try {
      await sweepMemory({
        tenantIds: new Set((this.data.tenants ?? []).map((tenant) => tenant.id)),
        held: new Set((this.data.projects ?? []).map((project) => project.id)),
        gone: async (projectId) => (await this.hasShard(projectId)) === false,
        looks: this.memoryLooks,
      });
    } catch (err) {
      console.warn(`[memory] could not look for memory left behind: ${(err as Error).message}`);
    }
  }

  /**
   * Settles when the passes now catching the graph up and telling memory, if
   * there are any, have finished. For a caller that has to see the graph
   * store as this instance leaves it: a script, a test.
   */
  async graphCaughtUp(): Promise<void> {
    await this.catchingUp;
    await this.remembering;
  }

  /**
   * The graph store turned a copy away: what it holds was built from a later
   * revision, and is a different drawing.
   *
   * Usually the graph store is right. Another instance wrote the project
   * since, this copy is the older one, and the refusal stands. But a later
   * number is not always a later copy: an instance whose clock runs behind
   * numbers its write below one made before it, and a build that does not
   * raise the number can put an older copy back. The project store keeps
   * whichever copy was written last, so storage is asked. If it still holds
   * the copy that was offered, the graph is of a copy the project store no
   * longer has, and this one is owed again above the number held.
   */
  private async offerAbove({ project, revision }: OwedGraph, { held, drawn }: GraphSyncRefused, builtAt: string): Promise<number | undefined> {
    // Whatever this instance next writes of the project is numbered above it.
    if (held > (this.revisions.get(project.id) ?? 0)) this.revisions.set(project.id, held);
    if (drawn) return undefined;
    const stored = await this.readShard(project.id);
    // Against the copy as it was offered, not as the project stands now: a
    // request may have changed the project in memory since it was drawn.
    if (!stored || stored.project.updatedAt !== builtAt || this.graphOwed.get(project.id) !== revision) return undefined;
    const above = held + 1;
    this.revisions.set(project.id, Math.max(this.revisions.get(project.id) ?? 0, above));
    this.graphOwed.set(project.id, above);
    return above;
  }

  /** Alias for `save()`, kept for the SIGINT/SIGTERM shutdown path. */
  async flush(): Promise<void> {
    await this.save();
  }
}

export const store = new Store();

/**
 * Load the store at boot. `apps/api/src/index.ts` must `await` this before
 * serving any request (and before the empty-store auto-seed check), so that
 * `store.data` is populated by the time a route handler reads it.
 */
export async function initStore(): Promise<void> {
  await store.init();
}
