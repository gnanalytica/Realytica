/**
 * What Field Companion's dispatch board lists of a person's projects
 * (`POST /api/fc/queue`, suite contract §10 R1): the findings, actions and
 * risks still open, each with who holds it, and the papers still owed by a
 * party.
 *
 * Read off the person's own copy of each project, as every read is, so a
 * grant holder sees their own rows and no more. Who holds a row is read by
 * the one rule `assign` checks it by (`ownerRefOf`, through `openAssignRows`),
 * so what the board was shown is what is checked when it gives the row to
 * somebody. A paper is owed by a party, never a person: it carries no owner,
 * its party is its place, and its id is the line's key on the list of papers
 * owed, the same key `papers_owed` and `paper_match` give.
 */

import { createHash } from 'node:crypto';
import {
  FC_ASSIGN_DEPARTMENT,
  openAssignRows,
  paperPlace,
  papersOwed,
  type DepartmentKey,
  type OwnerPerson,
  type PaperLine,
} from '@realytica/shared';
import { lineDepartment } from './act';
import type { FcPerson } from './people';
import type { FcSeat } from './reads';
import { appUrl, clip, projectUrl } from './shape';

/** At most this many items in one answer; `more` counts the rest. */
export const FC_QUEUE_MOST = 100;

/**
 * The longest id the board keeps for an item. A document the checks expect
 * with no row of its own is keyed by its section and title, which can run
 * past it; such a line is left off the list and counted in `more`, rather
 * than make the whole answer one the board cannot read.
 */
export const FC_QUEUE_ID_MOST = 120;

const ROW_PANE = { finding: 'findings', risk: 'risks', action: 'actions' } as const;

export interface QueueItem {
  id: string;
  projectId: string;
  kind: 'action' | 'finding' | 'risk' | 'paper_owed';
  title: string;
  department: DepartmentKey;
  ownerRef: string | null;
  ownerName: string | null;
  /**
   * Held by somebody the firm's people on WhatsApp do not name: a contractor typed on the row, a member with no phone, a
   * name two people answer to. `ownerRef` is null then and `ownerName` says who; the row is not free. Absent otherwise.
   */
  ownerOutside?: true;
  place: string | null;
  due?: string;
  severity?: string;
  status: string;
  version: string;
  mayDecide: boolean;
  url: string;
}

/** The firm's people as a row's owner is read against: everybody Field Companion names by a reference. */
export function ownerPeople(people: readonly FcPerson[]): OwnerPerson[] {
  return people.map((person) => ({ ref: person.ref, email: person.email, ...(person.name ? { name: person.name } : {}) }));
}

/** A line's version: it changes whenever what the board shows of it does. A line of the list keeps no time it was changed. */
function lineVersion(line: PaperLine): string {
  const seen = [line.standing, line.dueAt ?? '', line.party ?? '', line.title, line.request?.status ?? '', line.evidenceId ?? ''];
  return `p_${createHash('sha256').update(JSON.stringify(seen)).digest('hex').slice(0, 16)}`;
}

function paperUrl(projectId: string, line: PaperLine): string {
  const place = paperPlace(line, line.key);
  return 'firm' in place ? appUrl('/requests') : projectUrl(projectId, place.pane, place.extra);
}

/** One project's items, for a person on their own copy of it. */
export function queueItemsOf(seat: FcSeat & { complete: boolean }, people: readonly OwnerPerson[], now: Date): QueueItem[] {
  const { view } = seat;
  const items: QueueItem[] = [];
  for (const row of openAssignRows(view, people)) {
    items.push({
      id: row.id,
      projectId: view.id,
      kind: row.kind,
      title: clip(row.title),
      department: FC_ASSIGN_DEPARTMENT,
      ownerRef: row.ownerRef,
      ownerName: row.ownerName ? clip(row.ownerName, 200) : null,
      ...(row.ownerRef === null && row.ownerName ? { ownerOutside: true as const } : {}),
      place: null,
      ...(row.due ? { due: row.due } : {}),
      ...(row.severity ? { severity: row.severity } : {}),
      status: row.status,
      version: row.version,
      mayDecide: seat.mayDecide(FC_ASSIGN_DEPARTMENT),
      url: projectUrl(view.id, ROW_PANE[row.kind]),
    });
  }
  // Only what a party owes: a document the checks would expect that nobody was asked for is owed by nobody yet.
  const owed = papersOwed(view, { now: now.toISOString(), ...(seat.complete ? {} : { outside: true }) });
  const rows = new Set<string>();
  for (const line of owed.parties.flatMap((party) => party.lines)) {
    if (line.key.startsWith('f:')) continue;
    // A document two checks expect is one row, listed under each: it is one paper to chase.
    const row = line.from === 'checks' && line.requirement?.evidenceId ? `e:${line.requirement.evidenceId}` : line.key;
    if (rows.has(row)) continue;
    rows.add(row);
    const department = lineDepartment(line.department, undefined);
    items.push({
      id: line.key,
      projectId: view.id,
      kind: 'paper_owed',
      title: clip(line.title),
      department,
      ownerRef: null,
      ownerName: null,
      place: line.party ? clip(line.party) : null,
      ...(line.dueAt ? { due: line.dueAt.slice(0, 10) } : {}),
      status: line.standing,
      version: lineVersion(line),
      mayDecide: seat.mayDecide(department),
      url: paperUrl(view.id, line),
    });
  }
  return items;
}

/** The board's list across the projects asked about: what is due first, then what has no day; at most a hundred. */
export function queueAnswer(seats: ReadonlyArray<FcSeat & { complete: boolean }>, people: readonly OwnerPerson[], now: Date): { items: QueueItem[]; more: number } {
  const every = seats.flatMap((seat) => queueItemsOf(seat, people, now));
  const items = every.filter((item) => item.id.length <= FC_QUEUE_ID_MOST);
  const unlisted = every.length - items.length;
  items.sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.projectId.localeCompare(b.projectId) || a.title.localeCompare(b.title));
  return { items: items.slice(0, FC_QUEUE_MOST), more: Math.max(0, items.length - FC_QUEUE_MOST) + unlisted };
}
