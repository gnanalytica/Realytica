/**
 * Giving a finding, an action or a risk to a person from Field Companion's
 * dispatch board, and the open rows that board lists.
 *
 * Fields first: the board never writes an owner. It suggests one, as a
 * change that waits on the row's register (`patch_record` with `owner`), and
 * a lead or signer accepts it there or on WhatsApp. Accepting gives the row
 * to the person the way the register does (`assignOwner`), and is refused if
 * somebody else was given the row meanwhile.
 *
 * Field Companion names a person by a reference (`m:` or `g:`), worked out by
 * the API from the firm's people. A row names its owner as free text: a name
 * or an email, as a person typed it. `ownerRefOf` is the one rule that reads
 * a row's owner as a reference, by the same match "My work" uses (`ownedBy`).
 * The board's list and the check on `expectOwnerRef` both go through it, so
 * what the board was shown is what is checked.
 */
import type { DepartmentKey } from './departments';
import { ownedBy } from './my-work';
import type { ChatProposal, DdProject } from './types';
import { createChatProposal, type RecordChange } from './wizard';

/** The registers the board may give to a person. */
export type FcAssignKind = 'action' | 'finding' | 'risk';

/** A person of the firm as Field Companion names them. */
export interface OwnerPerson {
  ref: string;
  email: string;
  name?: string;
}

/**
 * Where these rows are decided: the registers Field Companion writes to wait
 * in construction, as a row sent on WhatsApp does (`register` op).
 */
export const FC_ASSIGN_DEPARTMENT: DepartmentKey = 'construction';

/**
 * The reference of the one person a row's owner names, or null: for nobody,
 * for a name that is nobody on the list, and for a name two people answer
 * to (nobody can say which).
 */
export function ownerRefOf(owner: string | undefined, people: readonly OwnerPerson[]): string | null {
  if (!owner?.trim()) return null;
  const named = people.filter((person) => ownedBy(owner, person));
  const refs = new Set(named.map((person) => person.ref));
  return refs.size === 1 ? named[0]!.ref : null;
}

/**
 * How a row names a person when they are given it: by name, as the web does,
 * where the name reads back as them (`ownerRefOf`); else by email, so a name
 * two people share never leaves the row held by nobody the board can name.
 */
export function ownerTextOf(person: OwnerPerson, people: readonly OwnerPerson[] = [person]): string {
  const name = person.name?.trim();
  return name && ownerRefOf(name, people) === person.ref ? name : person.email;
}

type AssignRow = { id: string; title: string; owner?: string; status: string; updatedAt: string };

function rowsOf(project: DdProject, kind: FcAssignKind): AssignRow[] {
  return kind === 'finding' ? project.findings : kind === 'action' ? project.actions : project.risks;
}

/** A finding that is closed, rejected, a duplicate or replaced is done with; an action or a risk once closed. */
const CLOSED: Record<FcAssignKind, ReadonlySet<string>> = {
  finding: new Set(['closed', 'rejected', 'duplicate', 'superseded']),
  action: new Set(['closed']),
  risk: new Set(['closed']),
};

/** One open row the board lists. */
export interface FcOpenRow {
  id: string;
  kind: FcAssignKind;
  title: string;
  ownerRef: string | null;
  /** Who holds it, as the row names them; null for nobody. */
  ownerName: string | null;
  due?: string;
  severity?: string;
  status: string;
  /** Changes whenever the row does. */
  version: string;
}

/**
 * The findings, actions and risks still open on a project, each with who
 * holds it. Read off the project it is handed, so a person's own copy lists
 * their own rows and no more.
 */
export function openAssignRows(view: DdProject, people: readonly OwnerPerson[]): FcOpenRow[] {
  const out: FcOpenRow[] = [];
  const held = (owner: string | undefined) => {
    const ref = ownerRefOf(owner, people);
    const person = ref ? people.find((p) => p.ref === ref) : undefined;
    return { ownerRef: ref, ownerName: person ? person.name?.trim() || person.email : owner?.trim() || null };
  };
  for (const row of view.actions) {
    if (CLOSED.action.has(row.status)) continue;
    out.push({ id: row.id, kind: 'action', title: row.title, ...held(row.owner), ...(row.dueDate ? { due: row.dueDate.slice(0, 10) } : {}), severity: row.priority, status: row.status, version: row.updatedAt });
  }
  for (const row of view.findings) {
    if (CLOSED.finding.has(row.status)) continue;
    out.push({ id: row.id, kind: 'finding', title: row.title, ...held(row.owner), severity: row.severity, status: row.status, version: row.updatedAt });
  }
  for (const row of view.risks) {
    if (CLOSED.risk.has(row.status)) continue;
    out.push({ id: row.id, kind: 'risk', title: row.title, ...held(row.owner), severity: row.materiality, status: row.status, version: row.updatedAt });
  }
  return out;
}

export type OwnerSuggestion =
  /** A new card, not yet on the project: the caller names it, puts it on, and saves. */
  | { outcome: 'suggested'; card: ChatProposal }
  /** The card `id` names is on the project already, decided or not: the same request made again. */
  | { outcome: 'held'; card: ChatProposal }
  /** The person already holds the row: nothing to suggest. */
  | { outcome: 'unchanged' }
  /** No such row, or not on the copy the person may see. */
  | { outcome: 'not_found' }
  /** The reference names nobody on the firm's list. */
  | { outcome: 'unknown_person' }
  /** The row is held by somebody other than the board expected. */
  | { outcome: 'conflict'; ownerRef: string | null };

/**
 * A suggested change that gives a row to a person, from Field Companion.
 *
 * `expectOwnerRef` is who the board showed holding the row (null for
 * nobody); a row held by anybody else now is a conflict, and nothing is
 * suggested. `view` is the person's own copy: a row they cannot see is not
 * found. `by` names who assigned it, for the card's origin. `id`, where
 * given, names the card, so the same request made twice finds it, before
 * anything is checked: once accepted, the row is held by the new person and
 * the same request would otherwise read as a conflict.
 *
 * The card is returned, not put on the project.
 */
export function ownerSuggestion(
  project: DdProject,
  input: {
    kind: FcAssignKind;
    rowId: string;
    ownerRef: string;
    expectOwnerRef: string | null;
    actor: string;
    people: readonly OwnerPerson[];
    by: string;
    view?: DdProject;
    id?: string;
  },
): OwnerSuggestion {
  const held = input.id ? (project.chatProposals ?? []).find((card) => card.id === input.id) : undefined;
  if (held) return { outcome: 'held', card: held };
  if (input.view && !rowsOf(input.view, input.kind).some((row) => row.id === input.rowId)) return { outcome: 'not_found' };
  const row = rowsOf(project, input.kind).find((held) => held.id === input.rowId);
  if (!row) return { outcome: 'not_found' };
  const person = input.people.find((held) => held.ref === input.ownerRef);
  if (!person) return { outcome: 'unknown_person' };
  const now = ownerRefOf(row.owner, input.people);
  if (now !== input.expectOwnerRef) return { outcome: 'conflict', ownerRef: now };
  if (now === person.ref) return { outcome: 'unchanged' };
  const owner = ownerTextOf(person, input.people);
  const was = row.owner?.trim();
  const change: RecordChange = { register: input.kind, recordId: row.id, owner, ownerWas: was ?? '' };
  const card = createChatProposal(
    'patch_record',
    `Give ${input.kind} “${row.title}” to ${owner}${was ? ` (was ${was})` : ''}`,
    `Assigned from Field Companion by ${input.by}.`,
    `Gives the ${input.kind} to ${owner} on its register when a person accepts this.`,
    { ...change, ownerRef: person.ref, origin: 'field_companion' } as unknown as Record<string, unknown>,
    input.actor,
    { citedNodeIds: [row.id] },
  );
  if (input.id) card.id = input.id;
  return { outcome: 'suggested', card };
}
