/**
 * Putting one writer's change on top of another's.
 *
 * Two instances can each hold a project, each change it, and each go to
 * write it. Storage takes the first write and refuses the second (a
 * conditional write, see `storage/types.ts`). The second writer then has
 * three copies: the one both started from (`base`), its own (`mine`) and the
 * one now stored (`theirs`). What it changed is what differs between `base`
 * and `mine`; that is put on `theirs`, field by field. A list whose entries
 * all carry an `id` (findings, risks, the audit trail) is merged entry by
 * entry, so two people adding to the same register both keep what they added.
 *
 * Where both changed the same field, or the same entry, to different values,
 * there is no answer a rule can give, and the merge says so: the caller
 * refuses the write and the person makes their change again on the stored
 * copy.
 */

export type MergeResult = { ok: true; value: Record<string, unknown> } | { ok: false; field: string };

/**
 * How a field worked out from the rest is settled where both sides moved it:
 * `mine` takes this writer's (it is worked out again after the merge),
 * `earlier` and `later` the earlier or later of two times.
 */
export type DerivedRule = 'mine' | 'earlier' | 'later';

/**
 * Fields worked out from the rest, by dotted path. A field of every entry of
 * a list is named with `[]` after the list's path: `memberships[].lastSeenAt`.
 * A set takes `mine` for each.
 */
export type Derived = ReadonlySet<string> | ReadonlyMap<string, DerivedRule>;

const json = (value: unknown): string => JSON.stringify(value ?? null);

function ruleOf(derived: Derived, path: string): DerivedRule | undefined {
  if (derived instanceof Map) return derived.get(path);
  return (derived as ReadonlySet<string>).has(path) ? 'mine' : undefined;
}

function settleDerived(rule: DerivedRule, mine: unknown, theirs: unknown): unknown {
  if (rule === 'mine') return mine;
  if (typeof mine !== 'string') return theirs;
  if (typeof theirs !== 'string') return mine;
  const earlier = (Date.parse(mine) || 0) <= (Date.parse(theirs) || 0);
  return rule === 'earlier' ? (earlier ? mine : theirs) : earlier ? theirs : mine;
}

type Entry = { id: string; text: string; core: string; value: unknown };

const plain = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/** The fields of each entry of the list at `path` that are worked out from the rest, with their rules. */
function entryDerived(derived: Derived, path: string): Map<string, DerivedRule> {
  const prefix = `${path}[].`;
  const out = new Map<string, DerivedRule>();
  const names = derived instanceof Map ? [...derived.keys()] : [...(derived as ReadonlySet<string>)];
  for (const name of names) if (name.startsWith(prefix) && !name.slice(prefix.length).includes('.')) out.set(name.slice(prefix.length), ruleOf(derived, name)!);
  return out;
}

/** The entries of a list keyed by `id`, or nothing when it is not such a list. `core` is an entry without the fields worked out from the rest. */
function entries(value: unknown, fields: ReadonlyMap<string, DerivedRule>): Entry[] | undefined {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return undefined;
  const out: Entry[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
    if (typeof id !== 'string' || seen.has(id)) return undefined;
    seen.add(id);
    let core = json(item);
    if (fields.size && plain(item)) {
      const rest = { ...item };
      for (const field of fields.keys()) delete rest[field];
      core = json(rest);
    }
    out.push({ id, text: json(item), core, value: item });
  }
  return out;
}

/** `chosen` with each field worked out from the rest settled between the three copies of one entry. */
function withDerived(chosen: unknown, before: Entry | undefined, ours: Entry, theirs: Entry, fields: ReadonlyMap<string, DerivedRule>): unknown {
  if (!fields.size || !plain(chosen) || !plain(ours.value) || !plain(theirs.value)) return chosen;
  const out: Record<string, unknown> = { ...chosen };
  const b = plain(before?.value) ? before!.value : {};
  for (const [field, rule] of fields) {
    const m = ours.value[field];
    const t = theirs.value[field];
    const settled = json(m) === json(t) || json(m) === json(b[field]) ? t : json(t) === json(b[field]) ? m : settleDerived(rule, m, t);
    if (settled === undefined) delete out[field];
    else out[field] = settled;
  }
  return out;
}

/**
 * One list, entry by entry, or nothing when the same entry was changed both
 * ways. An entry is told changed by what is not worked out from the rest:
 * two copies that differ only there are one entry with those fields settled,
 * and an entry removed on one side is removed whatever the other worked out
 * on it meanwhile. `lenient`: where the same entry was changed both ways,
 * this writer's copy of that entry stands and every other entry is merged.
 */
function mergeList(baseValue: unknown, mineValue: unknown, theirsValue: unknown, derived: Derived, path: string, lenient = false): unknown[] | undefined {
  const fields = entryDerived(derived, path);
  const base = entries(baseValue, fields);
  const mine = entries(mineValue, fields);
  const theirs = entries(theirsValue, fields);
  if (!base || !mine || !theirs) return undefined;
  const b = new Map(base.map((e) => [e.id, e]));
  const m = new Map(mine.map((e) => [e.id, e]));
  const t = new Map(theirs.map((e) => [e.id, e]));

  const out: unknown[] = [];
  for (const entry of theirs) {
    const before = b.get(entry.id);
    const ours = m.get(entry.id);
    if (!before) {
      // Added by them. Added by us under the same id too: only if it is the same entry.
      if (ours && ours.core !== entry.core) {
        if (!lenient) return undefined;
        out.push(ours.value);
        continue;
      }
      out.push(ours ? withDerived(entry.value, undefined, ours, entry, fields) : entry.value);
      continue;
    }
    if (!ours) {
      // Removed by us: only if they changed nothing of it but what is worked out from the rest.
      if (entry.core !== before.core && !lenient) return undefined;
      continue;
    }
    if (ours.core === entry.core || ours.core === before.core) out.push(withDerived(entry.value, before, ours, entry, fields));
    else if (entry.core === before.core) out.push(withDerived(ours.value, before, ours, entry, fields));
    else if (lenient) out.push(ours.value);
    else return undefined;
  }
  // Removed by them and changed by us: no rule says which stands.
  for (const before of base) {
    const ours = m.get(before.id);
    if (t.has(before.id) || !ours || ours.core === before.core) continue;
    if (!lenient) return undefined;
    out.push(ours.value);
  }
  // Added by us alone: at the front where we put them at the front, at the end otherwise.
  const added = mine.filter((e) => !b.has(e.id) && !t.has(e.id));
  if (added.length === 0) return out;
  const firstKept = mine.findIndex((e) => b.has(e.id) || t.has(e.id));
  const front = added.filter((e) => firstKept >= 0 && mine.indexOf(e) < firstKept).map((e) => e.value);
  const back = added.filter((e) => !(firstKept >= 0 && mine.indexOf(e) < firstKept)).map((e) => e.value);
  return [...front, ...out, ...back];
}

/**
 * `mine`'s change since `base`, put on `theirs`. An object both sides
 * changed is merged field by field in turn. `derived` names fields, by their
 * dotted path, that the caller works out again after the merge (health,
 * alerts, the time of the change, how far the trail has been read): where
 * both sides moved one of those, it is settled by its rule (`mine`'s, for a
 * set). A field of a list's entries is named with `[]`; see `mergeList`.
 */
export function mergeThreeWay(
  base: Record<string, unknown>,
  mine: Record<string, unknown>,
  theirs: Record<string, unknown>,
  derived: Derived = new Set(),
  at = '',
): MergeResult {
  const value: Record<string, unknown> = {};
  for (const field of new Set([...Object.keys(theirs), ...Object.keys(mine), ...Object.keys(base)])) {
    const path = at ? `${at}.${field}` : field;
    const b = json(base[field]);
    const m = json(mine[field]);
    const t = json(theirs[field]);
    let chosen: unknown;
    const rule = ruleOf(derived, path);
    if (m === t || m === b) chosen = theirs[field];
    else if (t === b) chosen = mine[field];
    else if (rule) chosen = settleDerived(rule, mine[field], theirs[field]);
    else if (plain(mine[field]) && plain(theirs[field]) && (base[field] === undefined || plain(base[field]))) {
      const inner = mergeThreeWay((base[field] as Record<string, unknown> | undefined) ?? {}, mine[field] as Record<string, unknown>, theirs[field] as Record<string, unknown>, derived, path);
      if (!inner.ok) return inner;
      chosen = inner.value;
    } else {
      const list = mergeList(base[field], mine[field], theirs[field], derived, path);
      if (!list) return { ok: false, field: path };
      chosen = list;
    }
    if (chosen !== undefined) value[field] = chosen;
  }
  return { ok: true, value };
}

/**
 * A list both sides changed the same entry of, merged anyway: entry by
 * entry, with this writer's copy standing for each entry changed both ways,
 * so what the other side did to every other entry is kept. Nothing when it
 * is not a list of entries with ids.
 */
export function mergeEntriesLeniently(base: unknown, mine: unknown, theirs: unknown, derived: Derived = new Set(), path = ''): unknown[] | undefined {
  return mergeList(base, mine, theirs, derived, path, true);
}
