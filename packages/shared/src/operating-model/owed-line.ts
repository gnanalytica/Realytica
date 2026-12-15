/**
 * A paper sent for a line that is owed, answering that line once a person
 * accepts it.
 *
 * A paper sent from Field Companion waits as a `file_evidence` card that
 * names the line it was sent for (`owed`). Nothing is marked in hand when it
 * is sent. When a lead or signer accepts the card, the paper is filed, and
 * then the line it names is answered here: a line of a list is marked in hand
 * with that paper, and a request is answered by it. A line the checks expect
 * (`c:`) is answered by the card itself, which fills the expected row.
 *
 * Accepting may come days after the paper was sent. By then the line may
 * have been taken off the list, the request cancelled, or the paper marked in
 * hand some other way. None of that stops the paper being filed: the line is
 * left as it stands, and what happened is returned.
 *
 * Kept apart from `papers-owed.ts`, which re-exports it, so the commit in
 * `wizard.ts` can use it without reading the whole list.
 */
import { receiveChecklistItem } from './checklist';
import { patchRequest } from './project-requests';
import type { DdProject } from './types';

/** The line a paper was sent for, as its card carries it. */
export interface OwedRef {
  /** The line's key on the list of papers owed: `l:<itemId>`, `r:<requestId>` or a `c:` key. */
  key: string;
  title: string;
  party?: string;
  /** Which record says it is owed: a line of a list, a request, or a document the checks expect. */
  line: 'l' | 'r' | 'c';
}

/** What answering a line did: answered it, found it answered already, or found it gone. */
export type OwedAnswer = 'answered' | 'already' | 'gone';

/** The line a card's payload names, where it names one in the shape this module writes. */
export function owedRefOf(value: unknown): OwedRef | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const held = value as Record<string, unknown>;
  const { key, title, party, line } = held;
  if (typeof key !== 'string' || typeof title !== 'string') return undefined;
  if (line !== 'l' && line !== 'r' && line !== 'c') return undefined;
  if (!key.startsWith(`${line}:`) || key.length <= 2) return undefined;
  return { key, title, line, ...(typeof party === 'string' && party ? { party } : {}) };
}

/**
 * Answer the line a paper was sent for, with the evidence row it was filed
 * as. Never throws for a line that changed since: it says so instead.
 */
export function answerOwedLine(project: DdProject, owed: OwedRef, evidenceId: string, actor: string): OwedAnswer {
  if (!project.evidence.some((row) => row.id === evidenceId)) return 'gone';
  const id = owed.key.slice(2);
  if (owed.line === 'l') {
    const item = (project.checklist ?? []).find((held) => held.id === id);
    if (!item) return 'gone';
    // In hand already, with this paper or another a person named: what they said stands.
    if (item.received) return 'already';
    receiveChecklistItem(project, item.id, { evidenceId }, actor);
    return 'answered';
  }
  if (owed.line === 'r') {
    const request = (project.requests ?? []).find((held) => held.id === id);
    if (!request || request.status === 'cancelled') return 'gone';
    if (request.status === 'answered') return 'already';
    patchRequest(project, request.id, { answeredByEvidenceId: evidenceId }, actor);
    return 'answered';
  }
  // A document the checks expect is answered by the card: it names the expected row, which the commit fills.
  return 'answered';
}
