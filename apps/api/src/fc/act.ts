/**
 * What Field Companion does on a person's behalf (`/api/fc/act`). Each op is
 * a write the web app already makes, by the same shared function, so a
 * WhatsApp message and a tap on the site app file the same thing:
 *
 * - `photo`: a photograph stored as the site app stores one, for an entry or
 *   a row to carry. One that no entry or row takes up stays in storage only.
 * - `site_log`: a day's entry, filed as reported. A milestone reading in it
 *   waits as a suggestion on its milestone.
 * - `say`: the person's words, read by the chat's rules on a copy of the
 *   project. What they suggest is carried back as the web chat carries it
 *   for somebody working on a copy: values offered on their fields (each
 *   checked against the words), cards waiting. Nothing else is: nothing is
 *   accepted, and no record the rules would have written is.
 * - `decide`: a lead's or signer's decisions on suggestions (`suggestions.ts`).
 *
 * `say` and `decide` keep their answer on the project, by request, written
 * with the change; `site_log` and `register` are named by the request; a
 * photograph is stored under it. So the same request done twice, on any
 * instance, is done once.
 * - `register`: a finding, risk or action, waiting as a suggested row.
 * - `document`: a paper, fetched from Field Companion and stored, waiting as
 *   a paper to file (`file_evidence`) in its department, with the line owed
 *   it answers where the person named one. Nothing is filed until a lead or
 *   signer there accepts it, and only then is the line marked in hand.
 * - `assign`: a finding, risk or action given to a person from Field
 *   Companion's board, waiting as a change of its owner (`ownerSuggestion`).
 *
 * Every op first asks the web's write gate: a viewer of the firm, or somebody
 * whose grant is read-only, writes nothing, whatever a stale team list says.
 * Then each op that writes is a Construction write from site: a lead,
 * contributor or signer of Construction makes it, as on the site app. `say`
 * is anybody's who may write on the project; `decide` asks each suggestion's
 * department.
 */

import { createHash } from 'node:crypto';
import {
  FC_ASSIGN_DEPARTMENT,
  applyProjectChat,
  createChatProposal,
  departmentRole,
  fieldsInReach,
  logSiteEntry,
  noteProjectEdit,
  openOwedLine,
  ownerSuggestion,
  owedRefOf,
  papersOwedOpen,
  placeEntryShots,
  recordChangeProposal,
  refreshProjectDerived,
  roleCanEdit,
  type ChatSaid,
  type CreateActionInput,
  type CreateFindingInput,
  type CreateRiskInput,
  type DdProject,
  type DepartmentKey,
  type FcAssignKind,
  type FindingSeverity,
  type MayDecide,
  type OwedRef,
  type OwnerPerson,
  type ProjectGrant,
  type SiteLogPhoto,
} from '@realytica/shared';
import { mergeConversation } from '../auth/access';
import { DOCUMENT_TYPES } from '../documents/register-read';
import { storageAdapter } from '../storage';
import type { FcAct } from './documents';
import type { FcFileRef } from './files';
import { mayWriteOn, type FcPerson } from './people';
import { personName } from './reads';
import { clip, projectUrl } from './shape';
import { decideSuggestions, waitingSuggestions, type FcDecision, type FcSuggestion } from './suggestions';

export class ActRefused extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The photograph a `photo` op stored, kept with its answer until an entry takes it up. */
export type FcPhoto = NonNullable<FcAct['photo']>;

export interface ActSeat {
  person: FcPerson;
  /** The real project, read afresh. */
  project: DdProject;
  view: DdProject;
  complete: boolean;
  grant?: ProjectGrant;
  mayDecide: MayDecide;
  requestId: string;
  now: Date;
}

/** How the person is named on what they file: as the site app names its author. */
export function authorOf(person: FcPerson): string {
  return person.name ? `${person.name} (${person.email})` : person.email;
}

/** The web's write gate, first on every op: a viewer, or a grant that is not a contributor's, writes nothing, whatever the team list says. */
function mayWrite(seat: ActSeat): void {
  if (mayWriteOn(seat.person, seat)) return;
  if (seat.complete) throw new ActRefused(403, 'not_allowed', 'A viewer writes nothing.');
  throw new ActRefused(403, 'not_allowed', 'This person has read-only access to this project.');
}

/** Whether a person may change what a department holds on a project: the write gate, then a lead's, contributor's or signer's role there. */
export function editsIn(seat: Pick<ActSeat, 'person' | 'project' | 'complete' | 'grant'>, department: DepartmentKey): boolean {
  if (!mayWriteOn(seat.person, seat)) return false;
  return roleCanEdit(departmentRole(seat.project, { email: seat.person.email, workspaceRole: seat.person.firmRole }, department));
}

/** The write gate, then a role in the department that edits: `mayEditConstruction` for any department. */
export function mayEditDepartment(seat: ActSeat, department: DepartmentKey): void {
  mayWrite(seat);
  if (!editsIn(seat, department)) throw new ActRefused(403, 'not_allowed', `That needs a lead, contributor or signer in ${department}.`);
}

function mayEditConstruction(seat: ActSeat): void {
  mayEditDepartment(seat, 'construction');
}

/**
 * A card is named by its request, whatever the op. A request id that named a card of another kind was used for something
 * else: refused and kept, rather than answer with that card or put a second card by the same name beside it.
 */
const requestReused = (): ActRefused => new ActRefused(422, 'request_reused', 'That request id was used for something else.');

const keyHash = (seat: ActSeat): string => createHash('sha256').update(`${seat.person.tenantId}/${seat.person.ref}/${seat.requestId}`).digest('hex').slice(0, 24);

/** How long, and how many, requests are remembered on a project: past any retry of Field Companion's. */
const DONE_KEPT_MS = 7 * 86_400_000;
const DONE_MOST = 200;

const doneId = (seat: ActSeat): string => `fca_${keyHash(seat)}`;

/**
 * The answer this request got when it was done on this project before. Kept
 * on the project with the change itself, so a request done again on any
 * instance after its answer was lost (the claim lapsed, the answer never
 * recorded) answers the same and writes nothing twice.
 */
function doneBefore(seat: ActSeat): unknown {
  return (seat.project.fcActs ?? []).find((mark) => mark.id === doneId(seat))?.answer;
}

function markDone(seat: ActSeat, answer: unknown): void {
  const id = doneId(seat);
  const at = seat.now.getTime();
  const kept = (seat.project.fcActs ?? []).filter((mark) => mark.id !== id && at - Date.parse(mark.at) < DONE_KEPT_MS);
  seat.project.fcActs = [...kept.slice(-(DONE_MOST - 1)), { id, at: seat.now.toISOString(), answer }];
}

/* ==================================================================== */
/* photo                                                                 */
/* ==================================================================== */

/** The most a photograph may be, decoded: Field Companion makes it 1600 px on the long side first. */
export const FC_PHOTO_MOST = 3 * 1024 * 1024;

export async function actPhoto(seat: ActSeat, input: { contentType: 'image/jpeg' | 'image/png'; base64: string; takenAt: string; lat?: number; lng?: number; stationId?: string; caption?: string }): Promise<{ answer: { photoRef: string }; photo: FcPhoto }> {
  mayEditConstruction(seat);
  const bytes = Buffer.from(input.base64, 'base64');
  if (!bytes.length) throw new ActRefused(400, 'bad_request', 'The photograph is empty.');
  if (bytes.length > FC_PHOTO_MOST) throw new ActRefused(413, 'too_large', 'A photograph may be 3 MB at most.');
  const jpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const png = bytes.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if ((input.contentType === 'image/jpeg' && !jpeg) || (input.contentType === 'image/png' && !png)) throw new ActRefused(400, 'bad_request', 'The photograph is not the kind it says.');
  const ext = input.contentType === 'image/png' ? '.png' : '.jpg';
  const ref = `ph_${keyHash(seat)}`;
  const storageKey = `site_${seat.project.id}_fc-${ref.slice(3)}${ext}`;
  await storageAdapter.putDocument(seat.project.id, storageKey, bytes, input.contentType);
  const photo: FcPhoto = {
    ref,
    projectId: seat.project.id,
    storageKey,
    fileName: `whatsapp-${ref.slice(3, 11)}${ext}`,
    mimeType: input.contentType,
    takenAt: input.takenAt,
    ...(input.lat !== undefined && input.lng !== undefined ? { point: { lat: input.lat, lng: input.lng } } : {}),
    ...(input.stationId ? { stationId: input.stationId } : {}),
    ...(input.caption ? { caption: clip(input.caption, 400) } : {}),
  };
  return { answer: { photoRef: ref }, photo };
}

function photosOf(seat: ActSeat, refs: readonly string[] | undefined, held: readonly FcPhoto[]): SiteLogPhoto[] {
  return (refs ?? []).map((ref) => {
    const photo = held.find((kept) => kept.ref === ref && kept.projectId === seat.project.id);
    if (!photo) throw new ActRefused(400, 'bad_request', `No photograph ${clip(ref, 40)} was sent for this project.`);
    return {
      storageKey: photo.storageKey,
      fileName: photo.fileName,
      mimeType: photo.mimeType,
      ...(photo.takenAt ? { takenAt: photo.takenAt } : {}),
      ...(photo.point ? { point: photo.point } : {}),
      ...(photo.caption ? { caption: photo.caption } : {}),
      ...(photo.stationId ? { stationId: photo.stationId } : {}),
    };
  });
}

/* ==================================================================== */
/* site_log                                                              */
/* ==================================================================== */

const SITE_LOG_PLACE = { workstream: 'construction.progress', section: 'progress' } as const;

function saidOnWhatsApp(seat: ActSeat, quote: string, turnId: string): ChatSaid {
  return { kind: 'chat', by: authorOf(seat.person), quote: clip(quote, 1000), turnId, at: seat.now.toISOString(), via: 'whatsapp' };
}

export function actSiteLog(
  seat: ActSeat,
  input: { date: string; text: string; manpower?: number | Array<{ trade: string; count: number }>; weather?: string; readings?: Array<{ milestoneId: string; percent: number }>; photoRefs?: string[] },
  held: readonly FcPhoto[],
): { answer: { entryId: string; url: string }; suggested: FcSuggestion[] } {
  mayEditConstruction(seat);
  const photos = photosOf(seat, input.photoRefs, held);
  const milestones = new Map((seat.view.milestones ?? []).map((m) => [m.id, m] as const));
  const unknown = (input.readings ?? []).find((reading) => !milestones.has(reading.milestoneId));
  if (unknown) throw new ActRefused(404, 'not_found', 'No such milestone on this project.');
  const manpower = typeof input.manpower === 'number' ? [{ trade: 'All trades', count: input.manpower }] : input.manpower;
  const author = authorOf(seat.person);
  // The reading is not written on the milestone by the entry: it waits for a lead or signer, so the entry carries none.
  const { entry, duplicate } = logSiteEntry(seat.project, { clientId: `fc:${seat.requestId}`, date: input.date, workDone: input.text, ...(input.weather ? { weather: input.weather } : {}), ...(manpower ? { manpower } : {}), photos }, author);
  const suggested: FcSuggestion[] = [];
  if (!duplicate) {
    placeEntryShots(seat.project, entry);
    const cards = (input.readings ?? []).map((reading) => {
      const milestone = milestones.get(reading.milestoneId)!;
      return recordChangeProposal({ id: milestone.id, title: milestone.name }, { register: 'milestone', percent: reading.percent, on: input.date }, author, saidOnWhatsApp(seat, input.text, entry.id));
    });
    seat.project.chatProposals = [...(seat.project.chatProposals ?? []), ...cards];
    const ids = new Set(cards.map((card) => card.id));
    suggested.push(...waitingSuggestions(seat.project).filter((item) => ids.has(item.id)));
    noteProjectEdit(seat.project, `Site log for ${entry.date}, sent on WhatsApp: ${entry.workDone.slice(0, 120) || 'entry filed'}${cards.length ? ` · ${cards.length} reading${cards.length === 1 ? '' : 's'} waiting` : ''}.`, { actor: seat.person.email });
  }
  return { answer: { entryId: entry.id, url: projectUrl(seat.project.id, 'workstream', SITE_LOG_PLACE) }, suggested };
}

/* ==================================================================== */
/* say                                                                   */
/* ==================================================================== */

const NEVER_DECIDES: MayDecide = Object.assign(() => false, {});

type SayAnswer = { suggested: Array<{ place: string; label: string; value: string }>; url: string };

export function actSay(seat: ActSeat, text: string): { answer: SayAnswer; suggested: FcSuggestion[] } {
  mayWrite(seat);
  const before = doneBefore(seat);
  if (before) return { answer: before as SayAnswer, suggested: [] };
  const { project } = seat;
  const actor = seat.person.email;
  const canvas = structuredClone(seat.view);
  const turnsBefore = project.conversation.length;
  const onCanvas = new Set(canvas.conversation.map((turn) => turn.id));
  const cardsBefore = new Set((project.chatProposals ?? []).map((card) => card.id));
  applyProjectChat(canvas, text, { actor, mayDecide: NEVER_DECIDES, outside: !seat.complete, chat: { actor, via: 'whatsapp' } });
  // Only what waits comes back: a card the rules settled on the copy has no record behind it on the file.
  canvas.chatProposals = (canvas.chatProposals ?? []).filter((card) => card.status === 'proposed' || cardsBefore.has(card.id));
  const turnIds = new Set(canvas.conversation.filter((turn) => !onCanvas.has(turn.id)).map((turn) => turn.id));
  const reach = seat.complete ? () => true : seat.grant ? fieldsInReach(seat.grant) : () => false;
  mergeConversation(project, canvas, actor, turnsBefore, reach);
  const suggested = waitingSuggestions(project).filter((item) => item.turnId && turnIds.has(item.turnId) && (item.target.kind === 'field' || !cardsBefore.has(item.id)));
  const answer = { suggested: suggested.map(({ place, label, value }) => ({ place, label, value })), url: projectUrl(project.id, 'overview') };
  markDone(seat, answer);
  return { answer, suggested };
}

/* ==================================================================== */
/* decide                                                                */
/* ==================================================================== */

type DecideAnswer = { done: string[]; refused: Array<{ suggestionId: string; why: string }> };

export function actDecide(seat: ActSeat, decisions: readonly FcDecision[]): DecideAnswer {
  mayWrite(seat);
  const before = doneBefore(seat);
  if (before) return before as DecideAnswer;
  const out = decideSuggestions(seat.project, seat.view, decisions, { email: seat.person.email, actor: seat.person.email, mayDecide: seat.mayDecide, workspaceRole: seat.person.firmRole });
  if (out.done.length) {
    const accepted = out.done.filter((item) => item.accepted).length;
    const aside = out.done.length - accepted;
    const reasons = decisions.flatMap((decision) => (!decision.accept && out.done.some((done) => done.suggestionId === decision.suggestionId) ? [clip(decision.reason, 200)] : []));
    noteProjectEdit(
      seat.project,
      `Decided on WhatsApp: ${[accepted ? `${accepted} accepted` : '', aside ? `${aside} set aside` : ''].filter(Boolean).join(', ')}.${reasons.length ? ` Reasons given: ${reasons.join('; ')}.` : ''}`,
      { actor: seat.person.email },
    );
    refreshProjectDerived(seat.project);
  }
  const answer: DecideAnswer = { done: out.done.map((item) => item.suggestionId), refused: out.refused };
  markDone(seat, answer);
  return answer;
}

/* ==================================================================== */
/* register                                                              */
/* ==================================================================== */

const REGISTER_PANE = { finding: 'findings', risk: 'risks', action: 'actions' } as const;
const REGISTER_CARD = { finding: 'add_finding', risk: 'add_risk', action: 'add_action' } as const;

export function actRegister(
  seat: ActSeat,
  input: { kind: 'finding' | 'risk' | 'action'; title: string; detail?: string; severity?: FindingSeverity; owner?: string; due?: string; photoRefs?: string[] },
  held: readonly FcPhoto[],
): { answer: { suggestionId: string; url: string }; suggested: FcSuggestion[] } {
  mayEditConstruction(seat);
  const author = authorOf(seat.person);
  const title = clip(input.title, 160);
  const detail = input.detail ? clip(input.detail, 2000) : title;
  const severity = input.severity ?? 'medium';
  // Named by the request, so the same request done twice (its answer lost after the write) finds its row already there.
  // Looked for before anything is written: a request id that named a card of another op is refused with nothing changed.
  const cardId = `prp_fc_${keyHash(seat)}`;
  const named = (seat.project.chatProposals ?? []).find((made) => made.id === cardId);
  if (named && named.kind !== REGISTER_CARD[input.kind]) throw requestReused();
  if (named) return { answer: { suggestionId: named.id, url: projectUrl(seat.project.id, REGISTER_PANE[input.kind]) }, suggested: [] };
  const said = saidOnWhatsApp(seat, [input.title, input.detail].filter(Boolean).join('. '), `fc:${seat.requestId}`);
  const photos = photosOf(seat, input.photoRefs, held);
  let shotsNote = '';
  if (photos.length) {
    // The photographs are kept where the site app keeps photographs: on a site entry of the day, which names the row they were sent with.
    const day = seat.now.toISOString().slice(0, 10);
    const { entry, duplicate } = logSiteEntry(seat.project, { clientId: `fc:${seat.requestId}:photos`, date: day, workDone: `Photographs sent on WhatsApp with the ${input.kind} “${title}”.`, photos }, author);
    if (!duplicate) placeEntryShots(seat.project, entry);
    shotsNote = ` ${photos.length} photograph${photos.length === 1 ? ' is' : 's are'} on the site log of ${day}.`;
  }
  const rationale = `Sent on WhatsApp by ${personName(seat.person)}.${shotsNote}`;
  const card =
    input.kind === 'finding'
      ? createChatProposal('add_finding', `Log finding: ${title}`, rationale, 'Creates an open finding on the register when a person accepts this.', { title, description: detail, severity, discipline: 'technical', ...(input.owner ? { owner: input.owner } : {}) } satisfies CreateFindingInput, author, { said })
      : input.kind === 'risk'
        ? createChatProposal('add_risk', `Log risk: ${title}`, rationale, 'Creates an open risk on the register when a person accepts this.', { title, category: 'operational', cause: detail, impactType: 'operational', probability: 'possible', impactScore: 3, materiality: severity, ...(input.owner ? { owner: input.owner } : {}) } satisfies CreateRiskInput, author, { said })
        : createChatProposal('add_action', `Add action: ${title}`, rationale, 'Creates an open action on the register when a person accepts this.', { title, kind: 'clarification', owner: input.owner ?? seat.person.email, priority: severity, description: detail, ...(input.due ? { dueDate: input.due } : {}) } satisfies CreateActionInput, author, { said });
  card.id = cardId;
  seat.project.chatProposals = [...(seat.project.chatProposals ?? []), card];
  noteProjectEdit(seat.project, `Suggested on WhatsApp: ${card.title}.`, { actor: seat.person.email });
  const suggested = waitingSuggestions(seat.project).filter((item) => item.id === card.id);
  return { answer: { suggestionId: card.id, url: projectUrl(seat.project.id, REGISTER_PANE[input.kind]) }, suggested };
}

/* ==================================================================== */
/* document                                                              */
/* ==================================================================== */

/** The most a paper may be: Field Companion's storage takes no more (suite contract §9.2). */
export const FC_DOCUMENT_MOST = 15 * 1024 * 1024;

/** Where a paper sent with no line and no department waits: the site's own department. */
const DOCUMENT_DEPARTMENT: DepartmentKey = 'construction';

export interface DocumentInput {
  file: FcFileRef;
  title?: string;
  department?: DepartmentKey;
  owedKey?: string;
  documentType?: string;
  caption?: string;
}

export interface DocumentAnswer {
  suggestionId: string;
  department: DepartmentKey;
  owed: { key: string; title: string; party?: string } | null;
  /** The sender may accept it now: a lead or signer of its department. */
  selfDecide: boolean;
  url: string;
}

/** What a `document` op will do, worked out before anything is fetched or written. */
export type DocumentPlan = { held: DocumentAnswer } | { department: DepartmentKey; owed?: OwedRef; expectedEvidenceId?: string };

const paperCardId = (seat: ActSeat): string => `prp_fc_${keyHash(seat)}`;

/**
 * The department of a line that has none of its own (a request made by
 * hand): the one the person named, else the site's. The same for
 * `paper_match` and `document`, so a line offered in a department is sent to
 * it.
 */
export function lineDepartment(own: DepartmentKey | undefined, asked: DepartmentKey | undefined): DepartmentKey {
  return own ?? asked ?? DOCUMENT_DEPARTMENT;
}

function documentAnswer(seat: ActSeat, cardId: string, department: DepartmentKey, owed: OwedRef | undefined): DocumentAnswer {
  const place = papersOwedOpen(department);
  return {
    suggestionId: cardId,
    department,
    owed: owed ? { key: owed.key, title: owed.title, ...(owed.party ? { party: owed.party } : {}) } : null,
    selfDecide: seat.mayDecide(department),
    url: projectUrl(seat.project.id, place.pane, place.extra),
  };
}

/**
 * Steps 1 to 4 of a `document` op (§9.5): who may send it, where it goes,
 * and the line it answers. Throws `ActRefused` for a refusal to keep. The
 * same request sent again, whose card is on the project already, gets its
 * answer back here, before the line is looked at or the file fetched: by
 * then the card may have been accepted and the line marked in hand, and the
 * address the call carries may have run out.
 */
export function planDocument(seat: ActSeat, input: Pick<DocumentInput, 'department' | 'owedKey'>): DocumentPlan {
  if (!seat.complete) throw new ActRefused(403, 'not_allowed', 'A collaborator sends papers in reply to a request.');
  mayWrite(seat);
  const held = (seat.project.chatProposals ?? []).find((card) => card.id === paperCardId(seat));
  if (held && held.kind !== 'file_evidence') throw requestReused();
  if (held) {
    const department = (typeof held.payload.department === 'string' ? held.payload.department : DOCUMENT_DEPARTMENT) as DepartmentKey;
    mayEditDepartment(seat, department);
    return { held: documentAnswer(seat, held.id, department, owedRefOf(held.payload.owed)) };
  }
  if (!input.owedKey) {
    const department = lineDepartment(undefined, input.department);
    mayEditDepartment(seat, department);
    return { department };
  }
  const line = openOwedLine(seat.view, input.owedKey, { now: seat.now.toISOString() });
  // A field is not a paper, and is refused as such whoever asks; a line is looked for only in a department the person edits.
  if (!line.ok && line.refused === 'not_a_paper') throw new ActRefused(422, 'not_a_paper', 'That line is a value on a sheet, not a paper.');
  const department = lineDepartment(line.ok ? line.department : undefined, input.department);
  mayEditDepartment(seat, department);
  if (!line.ok && line.refused === 'already_in_hand') throw new ActRefused(409, 'already_in_hand', 'That paper is in hand already.');
  if (!line.ok) throw new ActRefused(404, 'not_found', 'No such paper is owed on this project.');
  return { department, owed: line.owed, ...(line.expectedEvidenceId ? { expectedEvidenceId: line.expectedEvidenceId } : {}) };
}

/** A paper's title where the person gave none: its file's name, without the extension, with "_" and "-" read as spaces. */
function titleOf(fileName: string): string {
  return clip(fileName.replace(/\.[^.]{1,8}$/, '').replace(/[_-]+/g, ' '), 200) || 'Document';
}

/**
 * Store a fetched paper and add the card that files it when a person
 * accepts it. Stored under a name worked out from the request, so the same
 * request stored twice is stored once.
 */
export async function actDocument(
  seat: ActSeat,
  input: DocumentInput,
  plan: Exclude<DocumentPlan, { held: DocumentAnswer }>,
  file: { bytes: Buffer; contentType: string; ext: string; fileName: string },
): Promise<{ answer: DocumentAnswer; suggested: FcSuggestion[]; storageKey: string }> {
  const storageKey = `fc-doc-${keyHash(seat)}${file.ext}`;
  await storageAdapter.putDocument(seat.project.id, storageKey, file.bytes, file.contentType);
  const title = input.title?.trim() ? clip(input.title, 200) : titleOf(file.fileName);
  const owed = plan.owed;
  const rationale = `Sent on WhatsApp by ${personName(seat.person)}.${owed ? ` Answers “${owed.title}”${owed.party ? `, owed by ${owed.party}` : ''}.` : ''}`;
  const documentType = input.documentType && DOCUMENT_TYPES.includes(input.documentType) ? input.documentType : undefined;
  const card = createChatProposal(
    'file_evidence',
    `File paper: ${title}`,
    rationale,
    'Files the paper on the register when a person accepts this.',
    {
      storageKey,
      fileName: file.fileName,
      mimeType: file.contentType,
      sizeBytes: file.bytes.length,
      title,
      kind: 'document',
      source: 'whatsapp',
      status: 'received',
      department: plan.department,
      via: 'whatsapp',
      fcMediaId: input.file.fcMediaId,
      sha256: input.file.sha256.toLowerCase(),
      ...(documentType ? { documentType } : {}),
      ...(owed ? { owed, ...(owed.line === 'c' && plan.expectedEvidenceId ? { evidenceId: plan.expectedEvidenceId } : {}) } : {}),
    },
    authorOf(seat.person),
    { said: saidOnWhatsApp(seat, input.caption?.trim() || file.fileName, `fc:${seat.requestId}`) },
  );
  card.id = paperCardId(seat);
  seat.project.chatProposals = [...(seat.project.chatProposals ?? []), card];
  noteProjectEdit(seat.project, `Paper sent on WhatsApp: ${title}.`, { actor: seat.person.email });
  const suggested = waitingSuggestions(seat.project).filter((item) => item.id === card.id);
  return { answer: documentAnswer(seat, card.id, plan.department, owed), suggested, storageKey };
}

/* ==================================================================== */
/* assign                                                                */
/* ==================================================================== */

const ASSIGN_PANE = { finding: 'findings', risk: 'risks', action: 'actions' } as const;

export type AssignAnswer = { suggestionId: string; url: string } | { suggestionId: null; unchanged: true; url: string };

/**
 * A finding, risk or action given to a person from Field Companion's board:
 * a change of its owner, waiting for a lead or signer of Construction
 * (fields first). `expectOwnerRef` is who the board showed holding it; a row
 * held by anybody else now is refused, 409, and nothing waits. Named by the
 * request, so the same request made again finds its card, even after it was
 * accepted.
 */
export function actAssign(
  seat: ActSeat,
  input: { kind: FcAssignKind; rowId: string; ownerRef: string; expectOwnerRef: string | null },
  people: readonly OwnerPerson[],
): { answer: AssignAnswer; suggested: FcSuggestion[] } {
  mayEditDepartment(seat, FC_ASSIGN_DEPARTMENT);
  const url = projectUrl(seat.project.id, ASSIGN_PANE[input.kind]);
  const made = ownerSuggestion(seat.project, { ...input, actor: authorOf(seat.person), people, by: personName(seat.person), view: seat.view, id: paperCardId(seat) });
  if (made.outcome === 'held') {
    if (made.card.kind !== 'patch_record' || typeof made.card.payload?.owner !== 'string') throw requestReused();
    return { answer: { suggestionId: made.card.id, url }, suggested: [] };
  }
  if (made.outcome === 'unchanged') return { answer: { suggestionId: null, unchanged: true, url }, suggested: [] };
  if (made.outcome === 'not_found') throw new ActRefused(404, 'not_found', `No such ${input.kind} on this project.`);
  if (made.outcome === 'unknown_person') throw new ActRefused(422, 'unknown_person', 'That person is not one of the firm’s people on WhatsApp.');
  if (made.outcome === 'conflict') {
    const holder = made.ownerRef ? people.find((person) => person.ref === made.ownerRef) : undefined;
    throw new ActRefused(409, 'conflict', `Somebody else holds this ${input.kind} now${holder ? `: ${holder.name ?? holder.email}` : ''}.`);
  }
  seat.project.chatProposals = [...(seat.project.chatProposals ?? []), made.card];
  noteProjectEdit(seat.project, `Suggested from Field Companion: ${made.card.title}.`, { actor: seat.person.email });
  const suggested = waitingSuggestions(seat.project).filter((item) => item.id === made.card.id);
  return { answer: { suggestionId: made.card.id, url }, suggested };
}
