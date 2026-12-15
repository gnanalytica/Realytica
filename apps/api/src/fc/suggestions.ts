/**
 * The suggestions a person may accept on a project, one by one, and their
 * decisions on them: what Field Companion lists and what `decide` settles.
 *
 * A suggestion here is one value waiting on a field of a sheet (offered on
 * an empty field, or beside the value held), one card of values waiting on a
 * check, one milestone reading, or one finding, risk or action waiting to go
 * on its register. Each is a department's to decide: a sheet's by its
 * function's department, a check's by the check's, a reading and a row by
 * Construction. Only a lead or a signer there may accept one, and that is
 * asked again on every decision.
 *
 * A value's id is worked out from where it waits and what it is, so a list
 * read a minute ago names the same value when a decision comes back, and a
 * value that changed in between is not found rather than decided by mistake.
 */

import { createHash } from 'node:crypto';
import {
  DEPARTMENT_KEYS,
  DEPARTMENT_SHORT,
  DecisionRefused,
  FC_ASSIGN_DEPARTMENT,
  FieldRefused,
  acceptWaiting,
  decideField,
  departmentOfCheck,
  departmentOfFunction,
  departmentRole,
  fieldCatalogFor,
  fieldState,
  formatFieldValue,
  functionLabel,
  optionSetById,
  owedRefOf,
  personSaid,
  roleCanEdit,
  setAsideWaiting,
  waitingFieldKeys,
  type ChatProposal,
  type CheckFieldValue,
  type DdProject,
  type DepartmentKey,
  type FieldOrigin,
  type MayDecide,
} from '@realytica/shared';
import { clip } from './shape';

export interface FcSource {
  kind: 'paper' | 'said' | 'public';
  title: string;
  page?: number;
  quote?: string;
}

export interface FcSuggestion {
  id: string;
  place: string;
  label: string;
  value: string;
  source: FcSource;
  by: string;
  at: string;
  department: DepartmentKey;
  /** The chat turn whose words it came from, where it was said. */
  turnId?: string;
  target: { kind: 'field'; fn: string; set: string; record?: string; field: string; pick?: number; beside: number } | { kind: 'card'; cardId: string };
}

/** The registers a row card goes on, and where Field Companion is told it waits. */
const ROW_CARDS: Record<string, string> = { add_finding: 'Findings', add_risk: 'Risks', add_action: 'Actions' };
/** The same registers, by the name a change to one of their rows carries. */
const ROW_REGISTERS: Record<string, string> = { finding: 'Findings', risk: 'Risks', action: 'Actions' };

function sourceOf(project: DdProject, origin: FieldOrigin | undefined): FcSource | undefined {
  if (!origin) return undefined;
  if (origin.kind === 'paper') {
    const paper = project.evidence.find((row) => row.id === origin.evidenceId);
    return { kind: 'paper', title: clip(paper?.title ?? 'A paper on the file', 300), ...(origin.page ? { page: origin.page } : {}), ...(origin.quote ? { quote: clip(origin.quote, 300) } : {}) };
  }
  if (origin.kind === 'chat') return { kind: 'said', title: `Said ${origin.via === 'whatsapp' ? 'on WhatsApp' : 'in chat'} by ${personSaid(project, origin.by) || origin.by}`, quote: clip(origin.quote, 300) };
  if (origin.kind === 'external') return { kind: 'public', title: clip(origin.source, 300), ...(origin.quote ? { quote: clip(origin.quote, 300) } : {}) };
  return undefined;
}

const hashed = (...parts: string[]): string => createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 20);

/** Every suggestion waiting on this copy of the project, whoever may decide it. */
export function waitingSuggestions(project: DdProject): FcSuggestion[] {
  const out: FcSuggestion[] = [];
  const catalog = fieldCatalogFor(project);
  const options = (id: string) => optionSetById(id, catalog);
  for (const [setId, sheet] of Object.entries(project.fieldSheets ?? {})) {
    const set = catalog.sets.get(setId);
    if (!set || !sheet || catalog.checks.has(setId)) continue;
    const department = departmentOfFunction(set.fn);
    if (!department) continue;
    const holders = [{ record: undefined as string | undefined, values: sheet.values ?? {} }, ...(sheet.records ?? []).filter((held) => !held.removed && !held.issued).map((held) => ({ record: held.id as string | undefined, values: held.values ?? {} }))];
    for (const holder of holders) {
      for (const [key, held] of Object.entries(holder.values)) {
        const def = set.fields.find((field) => field.key === key);
        if (!def || !held) continue;
        const state = fieldState(held);
        if (state === 'disputed') continue;
        const offers: Array<{ value: CheckFieldValue; origin?: FieldOrigin; by?: string; at?: string; pick?: number; turnId?: string }> = [];
        if (state === 'proposed') offers.push({ value: held, origin: held.origin, by: held.proposedBy ?? held.by, at: held.at, turnId: held.chat?.turnId });
        (held.other ?? []).forEach((other, pick) => offers.push({ value: { value: other.value, at: other.at ?? held.at, by: other.proposedBy ?? '', ...(other.entered ? { entered: other.entered } : {}) }, origin: other.origin, by: other.proposedBy, at: other.at, pick, turnId: other.chat?.turnId }));
        for (const offer of offers) {
          const source = sourceOf(project, offer.origin);
          if (!source) continue;
          const value = formatFieldValue(def, offer.value, options);
          out.push({
            id: `fv_${hashed(setId, holder.record ?? '', key, JSON.stringify(offer.value.value), JSON.stringify(offer.origin))}`,
            place: clip(`${functionLabel(set.fn)} › ${set.title}`, 300),
            label: clip(def.label, 300),
            value: clip(value, 300),
            source,
            by: personSaid(project, offer.by) || offer.by || '',
            at: offer.at ?? held.at,
            department,
            ...(offer.turnId ? { turnId: offer.turnId } : {}),
            target: { kind: 'field', fn: set.fn, set: setId, ...(holder.record ? { record: holder.record } : {}), field: key, ...(offer.pick !== undefined ? { pick: offer.pick } : {}), beside: (held.other ?? []).length },
          });
        }
      }
    }
  }
  for (const card of project.chatProposals ?? []) {
    if (card.status !== 'proposed') continue;
    const item = cardSuggestion(project, card);
    if (item) out.push(item);
  }
  return out;
}

function cardSuggestion(project: DdProject, card: ChatProposal): FcSuggestion | undefined {
  const common = { id: card.id, by: personSaid(project, card.said?.by ?? card.createdBy) || card.createdBy, at: card.createdAt, ...(card.chat?.turnId ? { turnId: card.chat.turnId } : {}), target: { kind: 'card' as const, cardId: card.id } };
  const said = card.said ? sourceOf(project, card.said) : undefined;
  if (card.kind === 'record_check_fields') {
    const checkId = String(card.payload.checkId);
    let department: DepartmentKey;
    try {
      department = departmentOfCheck(project, checkId);
    } catch {
      return undefined;
    }
    const keys = waitingFieldKeys(card);
    if (!keys.length) return undefined;
    const values = (card.payload.values ?? {}) as Record<string, unknown>;
    const origins = (card.payload.origins ?? {}) as Record<string, FieldOrigin>;
    const evidenceId = typeof card.payload.sourceEvidenceId === 'string' ? card.payload.sourceEvidenceId : undefined;
    const source = sourceOf(project, origins[keys[0]!]) ?? said ?? (evidenceId ? sourceOf(project, { kind: 'paper', evidenceId, page: 0, quote: '', reader: 'parser' }) : undefined);
    if (!source) return undefined;
    return { ...common, place: 'A check', label: clip(card.title, 300), value: clip(keys.map((key) => `${key}: ${String(values[key])}`).join('; '), 300), source, department };
  }
  if (card.kind === 'patch_record' && card.payload?.register === 'milestone') {
    if (!said) return undefined;
    return { ...common, place: 'Construction › Progress', label: clip(card.title, 300), value: `${String(card.payload.percent)}%`, source: said, department: 'construction' };
  }
  if (card.kind === 'patch_record' && typeof card.payload?.owner === 'string' && ROW_REGISTERS[String(card.payload.register)]) {
    // A row given to a person from Field Companion's board: Construction decides it, as it does the rows sent on WhatsApp.
    const source = said ?? { kind: 'said' as const, title: clip(card.rationale || `Suggested by ${common.by}`, 300) };
    return { ...common, place: ROW_REGISTERS[String(card.payload.register)]!, label: clip(card.title, 300), value: clip(`Give to ${card.payload.owner}`, 300), source, department: FC_ASSIGN_DEPARTMENT };
  }
  if (card.kind === 'file_evidence') return paperSuggestion(card, common, said);
  const register = ROW_CARDS[card.kind];
  if (register) {
    const source = said ?? { kind: 'said' as const, title: `Suggested by ${common.by}` };
    return { ...common, place: register, label: clip(String(card.payload.title ?? card.title), 300), value: clip(String(card.payload.description ?? card.payload.cause ?? card.title), 300), source, department: 'construction' };
  }
  return undefined;
}

/**
 * A paper sent from Field Companion, waiting to be filed: only a card that
 * names its department, which is how one sent on WhatsApp is told from a
 * paper dropped on the web and not read yet (that one stays on the web).
 */
function paperSuggestion(card: ChatProposal, common: Omit<FcSuggestion, 'place' | 'label' | 'value' | 'source' | 'department'>, said: FcSource | undefined): FcSuggestion | undefined {
  const department = card.payload?.department;
  if (typeof department !== 'string' || !(DEPARTMENT_KEYS as readonly string[]).includes(department)) return undefined;
  const dept = department as DepartmentKey;
  const owed = owedRefOf(card.payload.owed);
  const fileName = String(card.payload.fileName ?? '');
  return {
    ...common,
    place: `${DEPARTMENT_SHORT[dept]} › Papers`,
    label: clip(String(card.payload.title ?? fileName ?? card.title), 300),
    value: owed ? clip(`Answers “${owed.title}”${owed.party ? ` (${owed.party})` : ''}`, 300) : 'File on the register',
    source: said ?? { kind: 'said', title: clip(`Sent on WhatsApp by ${common.by}`, 300), quote: clip(fileName, 300) },
    department: dept,
  };
}

/** The suggestions this person may accept: those of the departments they lead or sign in. */
export function suggestionsFor(view: DdProject, mayDecide: MayDecide): FcSuggestion[] {
  return waitingSuggestions(view).filter((item) => mayDecide(item.department));
}

export type FcDecision = { suggestionId: string; accept: true } | { suggestionId: string; accept: false; reason: string };

export interface DecideOutcome {
  done: Array<{ suggestionId: string; accepted: boolean }>;
  refused: Array<{ suggestionId: string; why: string }>;
}

/**
 * Settle each decision on the real project, one at a time; one refused does
 * not stop the rest. A suggestion is found by its id among those on the
 * person's own copy of the project, and again on the real one, so nothing
 * outside their reach is decided, and asked again of the department.
 */
export function decideSuggestions(project: DdProject, view: DdProject, decisions: readonly FcDecision[], person: { email: string; actor: string; mayDecide: MayDecide; workspaceRole: Parameters<typeof departmentRole>[1]['workspaceRole'] }): DecideOutcome {
  const out: DecideOutcome = { done: [], refused: [] };
  const seen = new Set(waitingSuggestions(view).map((item) => item.id));
  const options = {
    mayDecide: person.mayDecide,
    mayEdit: (department: DepartmentKey) => roleCanEdit(departmentRole(project, { email: person.email, workspaceRole: person.workspaceRole }, department)),
    roleIn: (department: DepartmentKey) => departmentRole(project, { email: person.email, workspaceRole: person.workspaceRole }, department),
  };
  for (const decision of decisions) {
    const refuse = (why: string) => out.refused.push({ suggestionId: decision.suggestionId, why: clip(why, 300) });
    const item = seen.has(decision.suggestionId) ? waitingSuggestions(project).find((held) => held.id === decision.suggestionId) : undefined;
    if (!item) {
      refuse('Nothing waits by that id: it was decided, or it changed.');
      continue;
    }
    if (!person.mayDecide(item.department)) {
      refuse(`Only a lead or signer of ${item.department} may decide this.`);
      continue;
    }
    try {
      if (item.target.kind === 'field') {
        const address = { fn: item.target.fn, set: item.target.set, field: item.target.field, ...(item.target.record ? { record: item.target.record } : {}) };
        if (decision.accept) decideField(project, address, 'accept', person.actor, item.target.pick !== undefined ? { pick: item.target.pick } : {}, options);
        else if (item.target.pick === undefined) decideField(project, address, 'set_aside', person.actor, { reason: decision.reason }, options);
        else if (item.target.beside === 1) decideField(project, address, 'keep', person.actor, {}, options);
        else {
          refuse('Several values wait on this field. Decide it on the web.');
          continue;
        }
      } else if (decision.accept) acceptWaiting(project, item.target.cardId, person.actor, { mayDecide: person.mayDecide });
      else setAsideWaiting(project, item.target.cardId, person.actor, { mayDecide: person.mayDecide });
      out.done.push({ suggestionId: decision.suggestionId, accepted: decision.accept });
    } catch (err) {
      if (err instanceof DecisionRefused || err instanceof FieldRefused || err instanceof Error) refuse(err.message);
      else refuse('It could not be decided.');
    }
  }
  return out;
}
