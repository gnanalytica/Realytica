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

const json = (value: unknown): string => JSON.stringify(value ?? null);

type Entry = { id: string; text: string; value: unknown };

/** The entries of a list keyed by `id`, or nothing when it is not such a list. */
function entries(value: unknown): Entry[] | undefined {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) return undefined;
  const out: Entry[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const id = item && typeof item === 'object' ? (item as { id?: unknown }).id : undefined;
    if (typeof id !== 'string' || seen.has(id)) return undefined;
    seen.add(id);
    out.push({ id, text: json(item), value: item });
  }
  return out;
}

/** One list, entry by entry, or nothing when the same entry was changed both ways. */
function mergeList(baseValue: unknown, mineValue: unknown, theirsValue: unknown): unknown[] | undefined {
  const base = entries(baseValue);
  const mine = entries(mineValue);
  const theirs = entries(theirsValue);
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
      if (ours && ours.text !== entry.text) return undefined;
      out.push(entry.value);
      continue;
    }
    if (!ours) {
      // Removed by us: only if they left it as it was.
      if (entry.text !== before.text) return undefined;
      continue;
    }
    if (ours.text === entry.text || ours.text === before.text) out.push(entry.value);
    else if (entry.text === before.text) out.push(ours.value);
    else return undefined;
  }
  // Removed by them and changed by us: no rule says which stands.
  for (const before of base) {
    const ours = m.get(before.id);
    if (!t.has(before.id) && ours && ours.text !== before.text) return undefined;
  }
  // Added by us alone: at the front where we put them at the front, at the end otherwise.
  const added = mine.filter((e) => !b.has(e.id) && !t.has(e.id));
  if (added.length === 0) return out;
  const firstKept = mine.findIndex((e) => b.has(e.id) || t.has(e.id));
  const front = added.filter((e) => firstKept >= 0 && mine.indexOf(e) < firstKept).map((e) => e.value);
  const back = added.filter((e) => !(firstKept >= 0 && mine.indexOf(e) < firstKept)).map((e) => e.value);
  return [...front, ...out, ...back];
}

const plain = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

/**
 * `mine`'s change since `base`, put on `theirs`. An object both sides
 * changed is merged field by field in turn. `derived` names fields, by their
 * dotted path, that the caller works out again after the merge (health,
 * alerts, the time of the change, how far the trail has been read): where
 * both sides moved one of those, `mine`'s is taken for now.
 */
export function mergeThreeWay(
  base: Record<string, unknown>,
  mine: Record<string, unknown>,
  theirs: Record<string, unknown>,
  derived: ReadonlySet<string> = new Set(),
  at = '',
): MergeResult {
  const value: Record<string, unknown> = {};
  for (const field of new Set([...Object.keys(theirs), ...Object.keys(mine), ...Object.keys(base)])) {
    const path = at ? `${at}.${field}` : field;
    const b = json(base[field]);
    const m = json(mine[field]);
    const t = json(theirs[field]);
    let chosen: unknown;
    if (m === t || m === b) chosen = theirs[field];
    else if (t === b) chosen = mine[field];
    else if (derived.has(path)) chosen = mine[field];
    else if (plain(mine[field]) && plain(theirs[field]) && (base[field] === undefined || plain(base[field]))) {
      const inner = mergeThreeWay((base[field] as Record<string, unknown> | undefined) ?? {}, mine[field] as Record<string, unknown>, theirs[field] as Record<string, unknown>, derived, path);
      if (!inner.ok) return inner;
      chosen = inner.value;
    } else {
      const list = mergeList(base[field], mine[field], theirs[field]);
      if (!list) return { ok: false, field: path };
      chosen = list;
    }
    if (chosen !== undefined) value[field] = chosen;
  }
  return { ok: true, value };
}
