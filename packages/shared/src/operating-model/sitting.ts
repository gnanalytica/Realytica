/**
 * The current sitting on a DD file — one check, one pack item, the cards
 * for this turn. History dumps and the 292-row library are not context.
 */

import { CHECK_RESULT_LABEL, SCOPE_LABEL } from './catalogs';
import { portalForCheck, portalObtainLine } from './portals';
import type { ChatChoice, ChatProposal, ChatTurnPlace, CheckInstance, DdAssessment, DdProject, ProjectChatTurn, ScopeInstance } from './types';
import { plural } from './text';
import { CHECK_DEFINITIONS } from './libraries';
import { readCheckFields, worstInsight } from './check-fields';

const DUMP =
  /Wizard for |Evidence gaps \(\d{2,}\)|Request \d{2,} outstanding|292 outstanding|library completeness is a separate/i;

export function isDumpTurn(text: string): boolean {
  return DUMP.test(text) || (text.length > 1400 && /\b(scopes to add|cards in this turn)\b/i.test(text));
}

/** Last eight non-dump turns — what a model may reread. */
export function sittingChatHistory(turns: ProjectChatTurn[], limit = 8): ProjectChatTurn[] {
  return turns.filter((t) => !isDumpTurn(t.text)).slice(-limit);
}

/**
 * The chat a question was asked in: its sitting, when the sitting began, the
 * earlier chat it carries on, and whose it is. The page sends the first three
 * with a question and none of them is kept from here.
 */
export interface ChatSitting {
  sessionId?: string;
  startedAt?: string;
  continues?: string;
  /** The person whose chat this is, as the turns they caused are signed. */
  actor?: string;
  /** Where the person said it, when not in Realytica's own chat: a value it suggests says so (`ChatSaid.via`). */
  via?: 'whatsapp';
}

/**
 * The chat on screen, by the id the list knows it by: the earlier chat this
 * sitting carries on while that chat is still there, otherwise the sitting
 * itself. An earlier chat stops being there when the thread is cleared.
 */
export function liveChatId(sessions: readonly ChatSession[], sitting: ChatSitting): string | undefined {
  return sitting.continues && sessions.some((session) => session.id === sitting.continues) ? sitting.continues : sitting.sessionId;
}

/**
 * The turns of the chat on screen, in the order they were said.
 *
 * It is this sitting's turns, and with them the turns of the earlier chat the
 * sitting carries on, when it carries one on. A turn the server wrote outside
 * a chat request (the note after a filed document was read) names no sitting.
 * It belongs to the chat that was open when it was written, and only to the
 * person who filed the document: a colleague's upload is not something said
 * to this person, and their "approve all" must not find it.
 *
 * One reading for the page and for the chat itself. They each had their own:
 * the page showed the note in the chat on screen with its cards under it,
 * and "approve all" typed there answered some other reply.
 */
export function liveTurns(spoken: readonly ProjectChatTurn[], sessions: readonly ChatSession[], sitting: ChatSitting): ProjectChatTurn[] {
  if (!sitting.sessionId) return [...spoken];
  const live = liveChatId(sessions, sitting);
  const chatOf = new Map<string, string>();
  for (const session of sessions) for (const turn of session.turns) chatOf.set(turn.id, session.id);
  const sinceItBegan = (turn: ProjectChatTurn) =>
    !turn.sessionId && sitting.startedAt !== undefined && turn.at >= sitting.startedAt && turn.actor !== undefined && turn.actor === sitting.actor;
  // This sitting's own turns are on screen whatever chat they were grouped into. The chat it meant to carry on may be gone.
  return spoken.filter((turn) => chatOf.get(turn.id) === live || turn.sessionId === sitting.sessionId || sinceItBegan(turn));
}

/**
 * The tool a reply names when it only says that nothing was done: an
 * instruction to accept or to set aside that took nothing, or a request to
 * read the filed documents when none was left. Such a reply raises nothing
 * and files nothing, so it is not what the next instruction answers. What
 * memory says of itself is the same, the line about what looks wrong in it
 * and the answer to a question put to it: each lists, and offers nothing to
 * accept.
 */
export const NOTHING_ACCEPTED = 'nothing_accepted';
export const NOTHING_SET_ASIDE = 'nothing_set_aside';
export const NOTHING_TO_READ = 'nothing_to_read';
export const MEMORY_LINT = 'memory_lint';
export const MEMORY_ANSWER = 'memory_answer';
/** The reply that lists the meetings kept on the file: it lists, and offers nothing to accept. */
export const MEETINGS_LISTED = 'meetings';
/** The reply that keeps a meeting's notes and raises a card for each thing they say. It is one the next instruction answers. */
export const MEETING_NOTES = 'meeting_notes';
/** The reply that writes a status report, or says in one line that nothing changed. It offers nothing to accept. */
export const STATUS_REPORT = 'status_report';
/** A reply about a plan: one shown, changed, started, stopped, or said how far it has got. It offers no card to accept. */
export const PLAN_SAID = 'plan';
/** The line a plan leaves in the thread for a step it ran, with what the step did. */
export const PLAN_STEP = 'plan_step';
/** The reply that says what an undo put back, and what it left with why. It offers nothing to accept. */
export const UNDO_SAID = 'undo';

const NOTHING_DONE = new Set([NOTHING_ACCEPTED, NOTHING_SET_ASIDE, NOTHING_TO_READ, MEMORY_LINT, MEMORY_ANSWER, MEETINGS_LISTED, STATUS_REPORT, PLAN_SAID, PLAN_STEP, UNDO_SAID]);

const saidNothingWasDone = (turn: ProjectChatTurn): boolean => Boolean(turn.toolCalls?.some((call) => NOTHING_DONE.has(call.name)));

/**
 * The last thing the chat said to this person, in this chat: the reply that
 * "approve all" answers. A caller that keeps no sittings is given the last
 * one on the thread.
 *
 * A work-pane edit writes its own "Recorded." into the thread, and that is
 * not a reply to anybody. A turn of another chat, or of another person's
 * chat, is not this chat's. And a reply that says nothing was accepted and
 * offers what could be is not the reply to accept: read as the last one, it
 * made the instruction that followed take nothing.
 */
export function lastSpokenReply(project: DdProject, chat: ChatSitting = {}): ProjectChatTurn | undefined {
  return liveTurns(splitThread(project.conversation).conversation, chatSessions(project.conversation), chat)
    .reverse()
    .find((turn) => turn.role === 'assistant' && !saidNothingWasDone(turn));
}

/**
 * The papers a reply filed: the ones it cites, when it is a reply that files
 * (a drop, the note after a paper is read on the register, a paper given to a
 * function). An answer cites the papers it quotes and filed none of them, so
 * their values are not this reply's to accept or to count.
 */
export function filedByReply(turn: { toolCalls?: Array<{ name: string }>; citedEvidenceIds?: string[] } | undefined): string[] {
  return turn?.toolCalls?.some((call) => call.name === 'ingest' || call.name === 'assign_document') ? (turn.citedEvidenceIds ?? []) : [];
}

/**
 * The tool named by the line that leads a new chat with what earlier chats
 * left waiting. It is drawn by the page and never stored, and it lists the
 * papers and cards its chips count: none of them is one it filed or raised.
 */
export const WAITING_FROM_EARLIER = 'waiting_from_earlier';

/**
 * Whether a choice under a reply may be pressed.
 *
 * A choice that accepts or sets aside is a button only under the last thing
 * the chat on screen said, and never in an earlier chat being read. It acts
 * on the cards it names whenever it is pressed, so this is not what keeps it
 * safe: it is that a button far up a thread, or in a chat from last week,
 * reads as part of what was said then. Any other choice only asks or opens,
 * and stays a button.
 */
export function choiceMayBePressed(choice: ChatChoice, turn: { id: string }, onScreen: readonly { id: string; role: string }[], readingAnEarlierChat: boolean): boolean {
  // A choice of the chat's asking names its run and question, and the server reads it against the run as it stands now. Not in a chat being read.
  if (choice.sitting?.ask) return !readingAnEarlierChat;
  if (!choice.sitting?.decision) return true;
  if (readingAnEarlierChat) return false;
  return onScreen.filter((t) => t.role === 'assistant').at(-1)?.id === turn.id;
}

/**
 * The cards "approve all" means: the ones the last reply of this chat listed
 * that are still open, and no others. A reply lists the cards it raised, and
 * one that was already waiting when the reply pointed the person at it.
 *
 * It used to fall back to every open card on the project when that reply had
 * raised none, or had none left. So an "approve all" typed after an answer, a
 * page opened, or a paper that only stated a value accepted cards from other
 * replies that nobody was looking at. What waits from other replies is said
 * back with where it waits, and is accepted there.
 */
export function currentTurnProposals(project: DdProject, chat?: ChatSitting): ChatProposal[] {
  const ids = new Set(lastSpokenReply(project, chat)?.proposalIds ?? []);
  return project.chatProposals.filter((p) => p.status === 'proposed' && ids.has(p.id));
}

export function citeLabel(project: DdProject, id: string): string {
  if (project.id === id) return project.name;
  const asset = project.assets.find((a) => a.id === id);
  if (asset) return asset.name;
  for (const a of project.assessments) {
    if (a.id === id) return a.name;
    for (const s of a.scopes) {
      if (s.id === id) return SCOPE_LABEL[s.scopeKey];
      const check = s.checks.find((c) => c.id === id);
      if (check) return `${SCOPE_LABEL[s.scopeKey]} · ${check.title}`;
    }
  }
  const finding = project.findings.find((f) => f.id === id);
  if (finding) return finding.title;
  const evidence = project.evidence.find((e) => e.id === id);
  if (evidence) return evidence.title;
  const risk = project.risks.find((r) => r.id === id);
  if (risk) return risk.title;
  const action = project.actions.find((a) => a.id === id);
  if (action) return action.title;
  const decision = project.decisions.find((d) => d.id === id);
  if (decision) return decision.title;
  const draft = project.aiDrafts.find((d) => d.id === id);
  if (draft) return draft.title;
  const proposal = project.chatProposals.find((p) => p.id === id);
  if (proposal) return proposal.title;
  return id;
}

export function graphNodeLabels(project: DdProject): Array<{ id: string; label: string }> {
  const rows: Array<{ id: string; label: string }> = [{ id: project.id, label: project.name }];
  for (const a of project.assets) rows.push({ id: a.id, label: a.name });
  for (const a of project.assessments) {
    rows.push({ id: a.id, label: a.name });
    for (const s of a.scopes) {
      rows.push({ id: s.id, label: SCOPE_LABEL[s.scopeKey] });
      for (const c of s.checks) rows.push({ id: c.id, label: c.title });
    }
  }
  for (const f of project.findings) rows.push({ id: f.id, label: f.title });
  for (const e of project.evidence) rows.push({ id: e.id, label: e.title });
  for (const r of project.risks) rows.push({ id: r.id, label: r.title });
  for (const a of project.actions) rows.push({ id: a.id, label: a.title });
  return rows;
}

export function isoDaysFromNow(days: number, from = new Date()): string {
  const d = new Date(from);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function sittingCheckOf(
  project: DdProject,
  extra?: { ddId?: string; scopeId?: string; checkId?: string },
) {
  if (!extra?.checkId) return undefined;
  for (const a of project.assessments) {
    if (extra.ddId && a.id !== extra.ddId) continue;
    for (const s of a.scopes) {
      if (extra.scopeId && s.id !== extra.scopeId) continue;
      const check = s.checks.find((c) => c.id === extra.checkId);
      if (check) return { assessment: a, scope: s, check };
    }
  }
  return undefined;
}

export type SittingCheck = NonNullable<ReturnType<typeof sittingCheckOf>>;

function evidenceHolds(status: string): boolean {
  return status === 'received' || status === 'validated' || status === 'used';
}

function evidenceOnCheck(project: DdProject, check: { id: string; evidenceIds: string[] }) {
  return project.evidence.filter((e) => check.evidenceIds.includes(e.id) || e.checkIds.includes(check.id));
}

function pickCheckOnScope(scope: ScopeInstance) {
  return (
    scope.checks.find((c) => c.result === 'pending')
    ?? scope.checks.find((c) => c.result === 'missing_evidence')
    ?? scope.checks[0]
  );
}

function pickFieldOnAssessment(assessment: DdAssessment): SittingCheck | undefined {
  for (const scope of assessment.scopes) {
    const check = scope.checks.find((c) => c.result === 'pending');
    if (check) return { assessment, scope, check };
  }
  for (const scope of assessment.scopes) {
    const check = scope.checks.find((c) => c.result === 'missing_evidence');
    if (check) return { assessment, scope, check };
  }
  for (const scope of assessment.scopes) {
    if (scope.checks[0]) return { assessment, scope, check: scope.checks[0] };
  }
  return undefined;
}

/** Next field to sit on for a named DD or scope — including completed assessments. */
export function fieldOnSitting(project: DdProject, talk: TalkSitting): SittingCheck | undefined {
  if (talk.kind === 'check') return sittingCheckOf(project, talk.extra);
  if (talk.kind === 'scope') {
    for (const assessment of project.assessments) {
      if (talk.extra.ddId && assessment.id !== talk.extra.ddId) continue;
      const scope = assessment.scopes.find((s) => s.id === talk.extra.scopeId);
      if (!scope) continue;
      const check = pickCheckOnScope(scope);
      if (check) return { assessment, scope, check };
    }
    return undefined;
  }
  if (talk.kind === 'dd') {
    const assessment = project.assessments.find((a) => a.id === talk.extra.ddId);
    return assessment ? pickFieldOnAssessment(assessment) : undefined;
  }
  if (talk.extra.checkId) return sittingCheckOf(project, talk.extra);
  return undefined;
}

/**
 * When chat names a DD or scope, still sit on a field so the right pane can
 * tick/cross. A named check is left as-is. Does not skip completed DDs.
 */
export function sittingWithField(project: DdProject, talk: TalkSitting | null): TalkSitting | null {
  if (!talk) return null;
  if (talk.kind === 'check') return talk;
  if (talk.kind !== 'scope' && talk.kind !== 'dd') return talk;
  const field = fieldOnSitting(project, talk);
  if (!field) return talk;
  return checkTalk(field.assessment, field.scope, field.check, talk.highlightIds);
}

export type CheckAdviseLean = 'tick' | 'cross' | 'none';

export interface CheckAdvise {
  lean: CheckAdviseLean;
  why: string;
}

/** Deterministic lean for a person — not a model verdict, not an auto-record. */
export function checkAdvise(project: DdProject, check: { id: string; title: string; result: string; expectedEvidence: string[]; evidenceIds: string[] }): CheckAdvise {
  if (check.result === 'not_applicable') {
    return { lean: 'none', why: 'This check is marked not applicable.' };
  }
  if (check.result === 'compliant') {
    return { lean: 'tick', why: 'Already recorded as compliant.' };
  }
  if (check.result !== 'pending') {
    return {
      lean: 'cross',
      why: `Recorded as ${CHECK_RESULT_LABEL[check.result as keyof typeof CHECK_RESULT_LABEL] ?? check.result}. Cross only if you are restating that proof is still missing.`,
    };
  }
  const quotes = quotesForCheck(project, check.id);
  const held = evidenceOnCheck(project, check).filter((e) => evidenceHolds(e.status));
  const expectedGap = check.expectedEvidence.filter((title) => {
    const n = fold(title);
    return !held.some((e) => {
      const t = fold(e.title);
      return t === n || t.includes(n) || n.includes(t);
    });
  });
  /*
   * The numbers outrank the paperwork. A check whose recorded values the
   * engine has found out of tolerance — a khata extent 1.3% short of the deed
   * — used to lean "tick" because a file and quotes were on it. Having the
   * documents is not the same as the documents agreeing.
   */
  const definitionId = (check as { definitionId?: string }).definitionId;
  const def = definitionId ? CHECK_DEFINITIONS.find((d) => d.id === definitionId) : undefined;
  if (def?.fields?.length) {
    const reading = readCheckFields(check as unknown as CheckInstance, def.fields, def.insightRules ?? []);
    const worst = worstInsight(reading.insights);
    if (worst && worst !== 'low') {
      const lead = reading.insights.find((i) => i.severity === worst)!;
      return { lean: 'cross', why: `${lead.text} Cross, or record it partially compliant with the reason.` };
    }
  }
  if (held.length && quotes.length) {
    return { lean: 'tick', why: 'A file and quotes are on this check. Tick if they hold.' };
  }
  if (held.length) {
    return { lean: 'tick', why: 'Evidence is on file for this check. Tick if it is enough to close as compliant.' };
  }
  if (quotes.length) {
    return { lean: 'tick', why: 'Quotes are pinned to this check. Tick if they hold; attach the file if it is not on the register yet.' };
  }
  if (expectedGap.length) {
    const portal = portalForCheck(check);
    const missing = `Expected proof is still missing: ${expectedGap.slice(0, 3).join(', ')}.`;
    if (portal) {
      return { lean: 'cross', why: `${missing} ${portalObtainLine(portal)}` };
    }
    return { lean: 'cross', why: missing };
  }
  return { lean: 'cross', why: 'No evidence is linked yet. Cross to record missing evidence, or attach a file in chat.' };
}

export function wantsCritic(question: string): boolean {
  return /\bcritic\b|\bunevidenced\b|\breview findings\b|\bchallenge (the )?findings?\b|\bfindings? without (proof|evidence)\b/i.test(
    question,
  );
}

export type SittingRef = { ddId?: string; scopeId?: string; checkId?: string };

/** Query extras the cockpit URL can carry so a named record is the thing on screen. */
export type CockpitPathExtra = SittingRef & {
  node?: string;
  evidenceId?: string;
  findingId?: string;
  riskId?: string;
  actionId?: string;
  assetId?: string;
  page?: string;
  /** A department (`legal`) or a workstream inside one (`legal.title`). */
  department?: string;
  workstream?: string;
  /** The stage the page is looked at in, by its key. Absent leaves the stage in view as it is. */
  stage?: string;
  /** On a function's page: the section to bring into view, and the record to mark in it. */
  section?: string;
  item?: string;
};

export type TalkKind = 'check' | 'scope' | 'dd' | 'evidence' | 'finding' | 'risk' | 'action' | 'asset';

export interface TalkSitting {
  kind: TalkKind;
  extra: CockpitPathExtra;
  highlightIds: string[];
  label: string;
}

export function paneForTalk(kind: TalkKind): 'scope' | 'dd' | 'evidence' | 'findings' | 'risks' | 'actions' | 'assets' {
  if (kind === 'check' || kind === 'scope') return 'scope';
  if (kind === 'dd') return 'dd';
  if (kind === 'evidence') return 'evidence';
  if (kind === 'finding') return 'findings';
  if (kind === 'risk') return 'risks';
  if (kind === 'action') return 'actions';
  return 'assets';
}

export function proposalQuotes(payload: Record<string, unknown> | undefined): Array<{ text: string; page?: number }> {
  const raw = payload?.quotes;
  if (!Array.isArray(raw)) return [];
  const out: Array<{ text: string; page?: number }> = [];
  for (const row of raw) {
    if (!row || typeof row !== 'object') continue;
    const text = (row as { text?: unknown }).text;
    if (typeof text !== 'string' || !text.trim()) continue;
    const page = (row as { page?: unknown }).page;
    out.push({ text: text.trim(), page: typeof page === 'number' ? page : undefined });
  }
  return out;
}

export function proposalExtractionNotes(payload: Record<string, unknown> | undefined): string | undefined {
  const notes = payload?.extractionNotes;
  return typeof notes === 'string' && notes.trim() ? notes.trim() : undefined;
}

export function mergeQuoteLists(
  a: Array<{ text: string; page?: number }> | undefined,
  b: Array<{ text: string; page?: number }> | undefined,
): Array<{ text: string; page?: number }> {
  const out: Array<{ text: string; page?: number }> = [];
  const seen = new Set<string>();
  for (const row of [...(a ?? []), ...(b ?? [])]) {
    const text = row.text.trim();
    if (!text || seen.has(text)) continue;
    seen.add(text);
    out.push({ text, page: row.page });
  }
  return out;
}

function pushQuote(
  out: Array<{ text: string; page?: number; from: string }>,
  seen: Set<string>,
  q: { text: string; page?: number },
  from: string,
) {
  if (seen.has(q.text)) return;
  seen.add(q.text);
  out.push({ ...q, from });
}

/** Quotes on the evidence row plus any ingest cards still pinned to this check. */
export function quotesForCheck(project: DdProject, checkId: string): Array<{ text: string; page?: number; from: string }> {
  const out: Array<{ text: string; page?: number; from: string }> = [];
  const seen = new Set<string>();
  const linkedIds = new Set<string>();
  for (const a of project.assessments) {
    for (const s of a.scopes) {
      const check = s.checks.find((c) => c.id === checkId);
      if (check) for (const id of check.evidenceIds) linkedIds.add(id);
    }
  }
  for (const e of project.evidence) {
    if (!e.checkIds.includes(checkId) && !linkedIds.has(e.id)) continue;
    for (const q of e.quotes ?? []) pushQuote(out, seen, q, e.title);
  }
  for (const p of project.chatProposals) {
    if (p.kind !== 'file_evidence') continue;
    const pl = p.payload;
    const ids = [
      typeof pl.checkId === 'string' ? pl.checkId : undefined,
      ...(Array.isArray(pl.checkIds) ? pl.checkIds.filter((id): id is string => typeof id === 'string') : []),
    ];
    if (!ids.includes(checkId) && !(p.citedNodeIds ?? []).includes(checkId)) continue;
    for (const q of proposalQuotes(pl)) pushQuote(out, seen, q, p.title);
  }
  return out;
}

export function quotesForEvidence(project: DdProject, evidenceId: string): Array<{ text: string; page?: number }> {
  const evidence = project.evidence.find((e) => e.id === evidenceId);
  const fromCards: Array<{ text: string; page?: number }> = [];
  for (const p of project.chatProposals) {
    const pl = p.payload;
    const ids = [
      typeof pl.evidenceId === 'string' ? pl.evidenceId : undefined,
      ...(Array.isArray(pl.evidenceIds) ? pl.evidenceIds.filter((id): id is string => typeof id === 'string') : []),
      p.committedRecordId,
    ];
    if (!ids.includes(evidenceId)) continue;
    fromCards.push(...proposalQuotes(pl));
  }
  return mergeQuoteLists(evidence?.quotes, fromCards);
}

function paneTurn(role: ProjectChatTurn['role'], text: string, extra: Partial<ProjectChatTurn> = {}): ProjectChatTurn {
  const uuid = `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
  return {
    id: `cht_${uuid}`,
    role,
    text,
    at: new Date().toISOString(),
    citedEvidenceIds: extra.citedEvidenceIds ?? [],
    citedNodeIds: extra.citedNodeIds,
    toolCalls: extra.toolCalls,
    proposalIds: extra.proposalIds,
  };
}

/**
 * A work-pane write belongs in the same thread the copilot reads.
 *
 * `actor` is who made the write. A note is written whole, here, and nothing
 * comes back later to say whose it was, so the caller that knows says so now:
 * both turns of the pair carry it. Left out, the note is nobody's.
 */
export function noteProjectEdit(
  project: DdProject,
  summary: string,
  extra?: { citedNodeIds?: string[]; citedEvidenceIds?: string[]; actor?: string },
): void {
  const text = summary.trim();
  if (!text) return;
  const cited = extra?.citedNodeIds ?? [];
  const evidenceIds = extra?.citedEvidenceIds ?? [];
  const user = paneTurn('user', text, { citedNodeIds: cited, citedEvidenceIds: evidenceIds });
  const assistant = paneTurn(
    'assistant',
    // One word. The citation chips and the tool-call row below it already say
    // where this landed; repeating that on every pane edit fills the thread
    // with the same three lines and buries the edits themselves.
    'Recorded.',
    {
      citedNodeIds: cited,
      citedEvidenceIds: evidenceIds,
      toolCalls: [{ name: 'pane_write', summary: text }],
    },
  );
  if (extra?.actor) {
    user.actor = extra.actor;
    assistant.actor = extra.actor;
  }
  project.conversation.push(user, assistant);
  project.updatedAt = assistant.at;
}

/**
 * Whether a person has actually said anything here.
 *
 * Not the same question as "is the thread empty", and the difference is worth
 * three hundred pixels on every pane. `noteProjectEdit` writes a synthetic
 * user turn and a one-word reply for every work-pane edit, so a file where
 * nobody has ever opened the copilot still has a conversation in it — on the
 * seeded project, two turns reading "Ran the project screen." and "Recorded."
 *
 * The cockpit gives an empty thread less room, correctly, and then gave the
 * full width to a thread containing nothing but its own bookkeeping. The
 * `pane_write` tool call on the reply is what marks a pair as an echo rather
 * than an exchange.
 */
export function hasSpokenConversation(project: DdProject): boolean {
  // Through `splitThread`, so "has anybody spoken" and "what goes in the chat
  // tab" cannot answer the same question differently.
  return splitThread(project.conversation ?? []).conversation.length > 0;
}

/**
 * One turn's place: something a person said, or something the file did.
 *
 * `noteProjectEdit` writes a synthetic user turn and a one-word reply for
 * every work-pane edit, so the thread is two logs wearing one shape. Measured
 * on the seeded file: twenty-four turns, twenty-four of them echoes, nothing
 * anybody typed — a conversation panel holding a quarter of the screen to
 * replay your own clicks back at you.
 *
 * The split is what canvas-style tools get right and this did not: editing the
 * document does not post a message. The document keeps a history; the
 * conversation keeps what was asked and answered. Two logs, two lifetimes, two
 * places to look.
 *
 * Derived rather than stored, so nothing has to be migrated and a turn written
 * before this existed lands in the right half on its own.
 */
export interface ThreadSplit {
  /** What a person asked, and what came back. */
  conversation: ProjectChatTurn[];
  /** What the file recorded, newest last, one entry per edit. */
  activity: { at: string; summary: string; turn: ProjectChatTurn }[];
}

/** Whether an assistant turn is the acknowledgement half of a pane write. */
export function isPaneWriteReply(turn: ProjectChatTurn | undefined): boolean {
  return turn?.role === 'assistant' && (turn.toolCalls ?? []).some((call) => call.name === 'pane_write');
}

/**
 * Consecutive entries that say the same thing, said once.
 *
 * Filling one card of the input sheet writes a turn per field, so the log
 * showed "Recorded 1 value on “Residual land value carries profit, finance and
 * fees”" eight times in a row — eight lines carrying one fact, which is the
 * activity-log version of the problem the split was meant to solve.
 *
 * Only CONSECUTIVE runs collapse. Two edits to the same check either side of
 * an edit to another one are two occasions, and merging them would misreport
 * the order somebody worked in.
 */
export function groupActivity(entries: readonly ThreadSplit['activity'][number][]): {
  at: string;
  summary: string;
  count: number;
  turn: ProjectChatTurn;
}[] {
  const out: { at: string; summary: string; count: number; turn: ProjectChatTurn }[] = [];
  for (const entry of entries) {
    const last = out[out.length - 1];
    if (last && last.summary === entry.summary) {
      last.count += 1;
      // The run is stamped with its most recent member: "what happened last"
      // is the question a log is read for.
      last.at = entry.at;
      continue;
    }
    out.push({ at: entry.at, summary: entry.summary, count: 1, turn: entry.turn });
  }
  return out;
}

export function splitThread(turns: readonly ProjectChatTurn[]): ThreadSplit {
  const conversation: ProjectChatTurn[] = [];
  const activity: ThreadSplit['activity'] = [];

  for (let i = 0; i < turns.length; i += 1) {
    const turn = turns[i]!;
    const reply = turns[i + 1];
    if (turn.role === 'user' && isPaneWriteReply(reply)) {
      /*
       * The pair collapses to one line. The user half carries what changed —
       * "Recorded 1 value on Replacement cost" — and the assistant half is the
       * word "Recorded", which adds nothing a timestamp does not.
       */
      activity.push({ at: turn.at, summary: turn.text, turn: reply! });
      i += 1;
      continue;
    }
    conversation.push(turn);
  }

  return { conversation, activity };
}

function fold(s: string): string {
  return s.toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

// Asked as a question too: "What's next?" names no record, though a check called "What the site is next to" shares a word with it.
// With whichever apostrophe it is typed: the product's own replies print the curly one, and people copy them.
const TALK_SKIP =
  /^(guide me|what.?s next|what should we do( next)?|hello|hi|hey|help|brief(ing)?|approve( all)?|skip|reject|yes|ok|okay)([.!? ]|$)/i;

const TALK_STOP = new Set([
  'this',
  'that',
  'with',
  'from',
  'have',
  'been',
  'were',
  'does',
  'into',
  'open',
  'show',
  'tell',
  'about',
  'what',
  'when',
  'status',
  'check',
  'scope',
  'evidence',
  'finding',
  'tracked',
  'required',
  'current',
  'please',
  'where',
  'which',
  'should',
]);

function tokenHits(haystack: string, needle: string): number {
  const tokens = fold(haystack)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !TALK_STOP.has(t));
  const q = fold(needle);
  return tokens.filter((t) => q.includes(t)).length;
}

/**
 * A crude English stem — enough to stop a plural missing its singular.
 *
 * "boundary" did not reach "Physical boundaries match the sanctioned plan",
 * and "litigation" did not reach "Litigation and disputes are disclosed",
 * because matching was exact-token. Deliberately shallow: this decides
 * whether something becomes a CANDIDATE to offer, never whether it is acted
 * on, so being generous costs a suggestion and being clever costs trust.
 */
function stem(token: string): string {
  if (token.length > 4 && token.endsWith('ies')) return `${token.slice(0, -3)}y`;
  if (token.length > 4 && (token.endsWith('ses') || token.endsWith('ches') || token.endsWith('shes'))) {
    return token.slice(0, -2);
  }
  if (token.length > 3 && token.endsWith('s') && !token.endsWith('ss')) return token.slice(0, -1);
  return token;
}

function meaningfulTokens(text: string): string[] {
  return fold(text)
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 4 && !TALK_STOP.has(t))
    .map(stem);
}

/**
 * How well a title matches, on the loose reading used to build candidates.
 *
 * `titleScore` answers "is this certainly the thing they named". This answers
 * "could they have meant this", and returns a deliberately small score so a
 * loose hit can never outrank a confident one — it exists to be offered, not
 * to be chosen.
 */
function looseScore(title: string, question: string): number {
  const t = meaningfulTokens(title);
  const q = meaningfulTokens(question);
  if (!t.length || !q.length) return 0;
  const shared = t.filter((token) => q.includes(token));
  if (!shared.length) return 0;
  // Longest shared token carries the signal: one distinctive word ("khata",
  // "rajakaluve") means more than two generic ones.
  const longest = Math.max(...shared.map((x) => x.length));
  return Math.min(6, shared.length * 2 + Math.floor(longest / 4));
}

function titleScore(title: string, question: string, minLen = 5): number {
  const t = fold(title);
  const q = fold(question);
  if (t.length >= minLen && q.includes(t)) return t.length;
  const quoted = question.match(/["“]([^"”]+)["”]/);
  if (quoted) {
    const n = fold(quoted[1]);
    if (n.length >= 4 && t.includes(n)) return n.length;
  }
  const hits = tokenHits(title, question);
  const tokens = fold(title)
    .split(/[^a-z0-9]+/)
    .filter((x) => x.length >= 4 && !TALK_STOP.has(x));
  if (hits >= 2 || (hits === 1 && tokens.length === 1)) return hits * 8;
  return 0;
}

function checkTalk(assessment: DdAssessment, scope: ScopeInstance, check: { id: string; title: string }, extraIds: string[] = []): TalkSitting {
  return {
    kind: 'check',
    extra: { ddId: assessment.id, scopeId: scope.id, checkId: check.id },
    highlightIds: [...new Set([check.id, scope.id, assessment.id, ...extraIds])],
    label: `${SCOPE_LABEL[scope.scopeKey]} · ${check.title}`,
  };
}

export function sittingFromCitedId(project: DdProject, id: string): TalkSitting | null {
  if (!id) return null;
  for (const a of project.assessments) {
    if (a.id === id) {
      return { kind: 'dd', extra: { ddId: a.id }, highlightIds: [a.id], label: a.name };
    }
    for (const s of a.scopes) {
      if (s.id === id) {
        return { kind: 'scope', extra: { ddId: a.id, scopeId: s.id }, highlightIds: [s.id, a.id], label: SCOPE_LABEL[s.scopeKey] };
      }
      const check = s.checks.find((c) => c.id === id);
      if (check) return checkTalk(a, s, check);
    }
  }
  const evidence = project.evidence.find((e) => e.id === id);
  if (evidence) {
    const extra: CockpitPathExtra = { evidenceId: evidence.id };
    const linked = sittingCheckOf(project, { checkId: evidence.checkIds[0] });
    if (linked) {
      extra.ddId = linked.assessment.id;
      extra.scopeId = linked.scope.id;
      extra.checkId = linked.check.id;
    }
    return { kind: 'evidence', extra, highlightIds: [evidence.id], label: evidence.title };
  }
  const finding = project.findings.find((f) => f.id === id);
  if (finding) {
    return { kind: 'finding', extra: { findingId: finding.id }, highlightIds: [finding.id], label: finding.title };
  }
  const risk = project.risks.find((r) => r.id === id);
  if (risk) return { kind: 'risk', extra: { riskId: risk.id }, highlightIds: [risk.id], label: risk.title };
  const action = project.actions.find((a) => a.id === id);
  if (action) return { kind: 'action', extra: { actionId: action.id }, highlightIds: [action.id], label: action.title };
  const asset = project.assets.find((a) => a.id === id);
  if (asset) return { kind: 'asset', extra: { assetId: asset.id }, highlightIds: [asset.id], label: asset.name };
  const proposal = project.chatProposals.find((p) => p.id === id);
  if (proposal?.committedRecordId && proposal.committedRecordId !== id) {
    return sittingFromCitedId(project, proposal.committedRecordId);
  }
  return null;
}

const KIND_RANK: Record<TalkKind, number> = {
  check: 80,
  evidence: 70,
  finding: 60,
  scope: 50,
  dd: 40,
  risk: 30,
  action: 25,
  asset: 20,
};

export function sittingFromCitedIds(project: DdProject, ids: string[]): TalkSitting | null {
  let best: TalkSitting | null = null;
  let bestRank = -1;
  for (const id of ids) {
    const hit = sittingFromCitedId(project, id);
    if (!hit) continue;
    const rank = KIND_RANK[hit.kind];
    if (rank > bestRank) {
      best = hit;
      bestRank = rank;
    }
  }
  return best;
}

/** A chat turn that opened a named sitting — the field the peek should show. */
export function sittingFromTurn(project: DdProject, turn: ProjectChatTurn): TalkSitting | null {
  if (turn.role !== 'assistant') return null;
  const fromIds = sittingFromCitedIds(project, turn.citedNodeIds ?? []);
  const opened = turn.toolCalls?.some((t) => t.name === 'open_sitting' || t.name === 'navigate');
  const raw = opened
    ? fromIds
    : fromIds && (fromIds.kind === 'check' || fromIds.kind === 'scope' || fromIds.kind === 'dd')
      ? fromIds
      : null;
  return sittingWithField(project, raw);
}

/**
 * When chat names a DD, scope, check (field), evidence row, or register title,
 * return the sitting that should open on the right.
 */
/**
 * A subject the text might mean, with how strongly it matched.
 *
 * `confident` is the old behaviour: the whole title appeared, or a quoted
 * phrase, or two distinctive words. `loose` is a near-miss — one stemmed word
 * in common — and exists so that "boundary" produces something to OFFER
 * rather than nothing to say. A loose candidate is never acted on by itself.
 */
export interface TalkCandidate {
  score: number;
  confident: boolean;
  sitting: TalkSitting;
}

/**
 * Everything the text could plausibly mean, best first.
 *
 * This ranking was always computed and all but the winner thrown away, which
 * is why a near-miss became silence and silence became an answer about
 * something else. Callers that want the old single answer still get it from
 * `talkSittingFromText`; callers that need to ask the person which one they
 * meant use this.
 */
export function rankTalkSittings(project: DdProject, text: string, limit = 5): TalkCandidate[] {
  const q = fold(text);
  if (!q || TALK_SKIP.test(q)) return [];
  type Cand = { score: number; confident: boolean; sitting: TalkSitting };
  const cands: Cand[] = [];
  const push = (score: number, sitting: TalkSitting, confident = true) => {
    if (score <= 0) return;
    cands.push({ score: score + KIND_RANK[sitting.kind] / 100, confident, sitting });
  };

  for (const a of project.assessments) {
    for (const s of a.scopes) {
      for (const c of s.checks) {
        const byTitle = titleScore(c.title, text, 5);
        const ev = project.evidence.find((e) => c.expectedEvidence.some((t) => fold(e.title) === fold(t)) || c.evidenceIds.includes(e.id));
        if (byTitle) {
          push(byTitle + 20, checkTalk(a, s, c, ev ? [ev.id] : []));
        } else {
          const loose = looseScore(c.title, text);
          if (loose) push(loose, checkTalk(a, s, c, ev ? [ev.id] : []), false);
        }
        for (const expected of c.expectedEvidence) {
          const n = fold(expected);
          if (n.length >= 5 && q.includes(n)) {
            const ev = project.evidence.find((e) => fold(e.title) === n);
            push(n.length + 18, checkTalk(a, s, c, ev ? [ev.id] : []));
          }
        }
      }
      const sl = SCOPE_LABEL[s.scopeKey];
      const folded = fold(sl);
      const short = folded.length < 8;
      const named =
        q.includes(folded) ||
        (!short && /\bscope\b/.test(q) && folded.split(/[^a-z0-9]+/).some((t) => t.length >= 6 && q.includes(t)));
      if (named && (!short || /\bscope\b|\bchecks?\b/.test(q))) {
        push(Math.max(folded.length, 8) + 10, {
          kind: 'scope',
          extra: { ddId: a.id, scopeId: s.id },
          highlightIds: [s.id, a.id],
          label: sl,
        });
      }
    }
    const nameScore = titleScore(a.name, text, 6);
    if (nameScore) {
      push(nameScore + 8, { kind: 'dd', extra: { ddId: a.id }, highlightIds: [a.id], label: a.name });
    } else {
      const stripped = fold(a.name).replace(/\s+dd(\s+#?\d+.*)?$/, '').trim();
      if (stripped.length >= 6 && q.includes(stripped)) {
        push(stripped.length + 8, { kind: 'dd', extra: { ddId: a.id }, highlightIds: [a.id], label: a.name });
      }
    }
  }

  for (const e of project.evidence) {
    const score = titleScore(e.title, text, 5);
    if (score) {
      const extra: CockpitPathExtra = { evidenceId: e.id };
      const linked = sittingCheckOf(project, { checkId: e.checkIds[0] });
      if (linked) {
        extra.ddId = linked.assessment.id;
        extra.scopeId = linked.scope.id;
        extra.checkId = linked.check.id;
      }
      push(score + 12, { kind: 'evidence', extra, highlightIds: [e.id], label: e.title });
    }
  }
  for (const f of project.findings) {
    const score = titleScore(f.title, text, 6);
    if (score) push(score + 6, { kind: 'finding', extra: { findingId: f.id }, highlightIds: [f.id], label: f.title });
  }
  for (const r of project.risks) {
    const score = titleScore(r.title, text, 6);
    if (score) push(score + 4, { kind: 'risk', extra: { riskId: r.id }, highlightIds: [r.id], label: r.title });
  }
  for (const a of project.actions) {
    const score = titleScore(a.title, text, 6);
    if (score) push(score + 4, { kind: 'action', extra: { actionId: a.id }, highlightIds: [a.id], label: a.title });
  }
  for (const a of project.assets) {
    const score = titleScore(a.name, text, 5);
    if (score) push(score + 3, { kind: 'asset', extra: { assetId: a.id }, highlightIds: [a.id], label: a.name });
  }

  if (!cands.length) return [];
  cands.sort((a, b) => b.score - a.score);
  const seen = new Set<string>();
  const out: TalkCandidate[] = [];
  for (const row of cands) {
    const key = `${row.sitting.kind}:${JSON.stringify(row.sitting.extra)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(row);
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * The single best CONFIDENT reading, or nothing.
 *
 * Unchanged in behaviour, deliberately: every existing caller acts on what
 * this returns, and a loose candidate is a guess. A guess is something to
 * offer, not something to act on, so loose hits never come out of here — they
 * come out of `rankTalkSittings` and are put to the person by `resolveSubject`.
 */
export function talkSittingFromText(project: DdProject, text: string): TalkSitting | null {
  return rankTalkSittings(project, text, 8).find((row) => row.confident)?.sitting ?? null;
}

/** A check title is written as a spec; lower-cased it reads as speech. */
function lowerFirst(text: string): string {
  return text.length > 1 && text[1] === text[1]?.toLowerCase() ? text[0]!.toLowerCase() + text.slice(1) : text;
}

export function sittingBrief(project: DdProject, talk: TalkSitting): string {
  if (talk.kind === 'check') {
    const hit = sittingCheckOf(project, talk.extra);
    if (!hit) return `Opened ${talk.label}.`;
    /*
     * Said, not filed.
     *
     * This opened with a database breadcrumb — "Regulatory & Planning ·
     * Approval conditions are tracked to evidence — Not started." — which is
     * the path to a row read out loud, with the check's own spec sentence in
     * the middle of it. Nobody speaks in middots. The scope is already on the
     * right, so the reply names the check, says what it wants, and stops.
     *
     * "You close the check — the model does not" went with it. It is a true
     * and important rule, and it belonged in the interface once rather than
     * appended to every remark about every check.
     */
    return [
      `“${hit.check.title}” — ${lowerFirst(CHECK_RESULT_LABEL[hit.check.result])}.`,
      hit.check.purpose,
      hit.check.expectedEvidence.length ? `Wants ${hit.check.expectedEvidence.join(', ')}.` : null,
      'Tick or cross it on the right.',
    ]
      .filter(Boolean)
      .join('\n');
  }
  if (talk.kind === 'scope') {
    for (const a of project.assessments) {
      const s = a.scopes.find((row) => row.id === talk.extra.scopeId);
      if (!s) continue;
      const pending = s.checks.filter((c) => c.result === 'pending').length;
      return `${SCOPE_LABEL[s.scopeKey]} is open on the right — ${plural(pending, 'check')} still pending.`;
    }
  }
  if (talk.kind === 'dd') {
    const a = project.assessments.find((row) => row.id === talk.extra.ddId);
    if (a) {
      return `${a.name} is open on the right, with ${plural(a.scopes.length, 'scope')}. Pick one to record a check.`;
    }
  }
  if (talk.kind === 'evidence') {
    const e = project.evidence.find((row) => row.id === talk.extra.evidenceId);
    if (e) {
      const files = e.attachments.length;
      return `“${e.title}” is on the right — ${e.status}${files ? `, ${plural(files, 'file')} attached` : ', no file yet'}.`;
    }
  }
  if (talk.kind === 'finding') {
    const f = project.findings.find((row) => row.id === talk.extra.findingId);
    if (f) {
      return `“${f.title}” is on the right — ${f.severity}, ${f.evidenceIds.length ? `${plural(f.evidenceIds.length, 'source')} linked` : 'nothing linked yet'}.`;
    }
  }
  return `${talk.label} is open on the right.`;
}

function extraHasFocus(extra?: CockpitPathExtra): boolean {
  if (!extra) return false;
  // A department's or a function's page asked for by name is as particular as a record: what the answer cites does not take its place.
  if (extra.department || extra.workstream) return true;
  return Boolean(extra.checkId || extra.evidenceId || extra.findingId || extra.riskId || extra.actionId || extra.assetId || (extra.ddId && extra.scopeId));
}

/**
 * Keep an already-specific sitting (Guide me). Fill a generic pane from talk/cites.
 *
 * `placed` says where a document in hand lives: the page of the function that
 * holds it, at its documents. The caller gives it, because the menu is not
 * this file's to read. With it a document a model's reply cites opens where a
 * typed sentence and a pressed chip open it; without it, in the register of
 * every document. So does a document the model's own tools opened first:
 * they name it by the register's address, and it is placed the same way.
 */
export function withTalkNavigation(
  project: DdProject,
  navigations: Array<{ target: string } & CockpitPathExtra>,
  talk: TalkSitting | null,
  placed?: (evidenceId: string) => { pane: string; extra: CockpitPathExtra } | undefined,
): Array<{ target: string } & CockpitPathExtra> {
  const seated = navigations.map((nav) => {
    const at = nav.target === 'evidence' && nav.evidenceId ? placed?.(nav.evidenceId) : undefined;
    return at ? { ...nav, ...at.extra, target: at.pane } : nav;
  });
  const sitting = sittingWithField(project, talk);
  if (!sitting) return seated;
  const at = sitting.kind === 'evidence' && sitting.extra.evidenceId ? placed?.(sitting.extra.evidenceId) : undefined;
  const pane = at?.pane ?? paneForTalk(sitting.kind);
  const opened = { target: pane, ...sitting.extra, ...at?.extra };
  const last = seated.at(-1);
  if (!last) return [opened];
  if (extraHasFocus(last) && last.target !== 'overview') return seated;
  return [...seated.slice(0, -1), { ...last, ...opened, target: pane }];
}

/* ==================================================================== */
/* Sittings                                                              */
/* ==================================================================== */

/**
 * How long a silence has to be before it reads as a new sitting.
 *
 * Only used for turns written before `sessionId` existed. Four hours is a
 * lunch and a site visit: long enough that two exchanges either side of it
 * were separate pieces of work, short enough not to weld a morning and an
 * afternoon on the same file into one blob.
 */
const SITTING_GAP_MS = 4 * 60 * 60 * 1000;

export interface ChatSession {
  /** The stored `sessionId`, or one derived from the first turn's timestamp. */
  id: string;
  /** In the order they were said. */
  turns: ProjectChatTurn[];
  startedAt: string;
  lastAt: string;
  /** What the person opened with, trimmed — the only honest name for a sitting. */
  title: string;
  /** The name a person gave it. Where there is one it is shown in place of the title. */
  name?: string;
  /** The page the person was on when it began. */
  place?: ChatTurnPlace;
}

/** The longest name a chat carries: a line in a list. */
export const CHAT_NAME_MAX = 80;

/**
 * What a turn is kept as saying when papers were dropped in with no words.
 * The stored words stay as they are: older code reads the same turns.
 */
export const DROPPED_WITHOUT_WORDS = 'I attached documents';

/**
 * The first thing a person actually said, which is what they will recognise.
 *
 * A chat that opens with papers dropped in has no question to be known by,
 * and every such chat would carry the same stand-in words. It is known by
 * what was read, which is the first line of the reply to the drop.
 */
function sessionTitle(turns: readonly ProjectChatTurn[]): string {
  const at = turns.findIndex((t) => t.role === 'user' && t.text.trim().length > 0);
  let text = turns[at]?.text.trim() ?? '';
  // Papers dropped with no words, or filed on the register with nobody asking, are named by what was read.
  if (!text || text === DROPPED_WITHOUT_WORDS) {
    const reply = turns.slice(at + 1).find((t) => t.role === 'assistant');
    const read = reply?.toolCalls?.some((call) => call.name === 'ingest') ? (reply.text.split('\n')[0] ?? '').trim() : '';
    // A reply that opens on why the papers could not be read is no name for a chat.
    if (/^Read /.test(read)) text = read.replace(/\.$/, '');
    else if (text) text = 'Documents dropped in';
    else return 'Untitled';
  }
  const oneLine = text.replace(/\s+/g, ' ');
  return oneLine.length > 60 ? `${oneLine.slice(0, 59).trimEnd()}…` : oneLine;
}

/**
 * A project's conversation, cut into sittings, newest first.
 *
 * Echoes are excluded before grouping — a session whose every turn is the
 * work pane recording its own edits is not a conversation anybody had, and
 * listing it in a history picker would bury the ones they did.
 *
 * Turns carrying a `sessionId` group by it. Turns written before that field
 * existed group by the silences between them, so a project that predates this
 * still shows a usable history rather than one unbounded scrollback.
 *
 * A sitting that carries on an earlier chat (`continues`) is read as the end
 * of that chat, not as one of its own, so a chat picked up a week later is
 * one entry in the list. The newest is the one last spoken in.
 */
export function chatSessions(turns: readonly ProjectChatTurn[]): ChatSession[] {
  const { conversation } = splitThread(turns);
  // Which chat each sitting carries on. Read before grouping, so every turn of a sitting lands in the same chat.
  const carries = new Map<string, string>();
  for (const turn of conversation) {
    if (turn.sessionId && turn.continues && turn.continues !== turn.sessionId && !carries.has(turn.sessionId)) carries.set(turn.sessionId, turn.continues);
  }
  const chatOf = (sessionId: string): string => {
    let id = sessionId;
    // A chat can be carried on more than once. The count is there for a stored loop, which would otherwise never end.
    for (let hops = 0; carries.has(id) && hops < 32; hops += 1) id = carries.get(id)!;
    return id;
  };
  const groups: ChatSession[] = [];
  const byId = new Map<string, ChatSession>();
  let last: ChatSession | undefined;
  for (const turn of conversation) {
    const id = turn.sessionId ? chatOf(turn.sessionId) : undefined;
    let group = id ? byId.get(id) : undefined;
    if (!id && last?.id.startsWith('ses:') && Date.parse(turn.at) - Date.parse(last.lastAt) < SITTING_GAP_MS) group = last;
    if (!group) {
      group = { id: id ?? `ses:${turn.at}`, turns: [], startedAt: turn.at, lastAt: turn.at, title: '' };
      groups.push(group);
      byId.set(group.id, group);
    }
    group.turns.push(turn);
    group.lastAt = turn.at;
    last = group;
  }
  for (const group of groups) {
    group.title = sessionTitle(group.turns);
    const name = group.turns.find((t) => t.sessionName?.trim())?.sessionName?.trim();
    if (name) group.name = name;
    const place = group.turns.find((t) => t.role === 'user' && t.place)?.place;
    if (place) group.place = place;
  }
  return groups
    .map((group, at) => ({ group, at }))
    .sort((a, b) => b.group.lastAt.localeCompare(a.group.lastAt) || b.at - a.at)
    .map((row) => row.group);
}

/**
 * Give a chat a name, or with an empty one hand it back to its first question.
 *
 * The name is kept on the chat's first turn. Whoever may read that turn may
 * read the name, and nobody else: a name beside the project would reach every
 * reader of the project, a collaborator included, for a chat that is not
 * theirs. `turns` is the thread as the person renaming it sees it, so a chat
 * they cannot see is one they cannot name.
 */
export function renameChatSession(turns: readonly ProjectChatTurn[], sessionId: string, name: string): ChatSession | undefined {
  const session = chatSessions(turns).find((s) => s.id === sessionId);
  const first = session?.turns[0];
  if (!session || !first) return undefined;
  const next = name.replace(/\s+/g, ' ').trim().slice(0, CHAT_NAME_MAX);
  for (const turn of session.turns) delete turn.sessionName;
  if (next) first.sessionName = next;
  const { name: _was, ...rest } = session;
  return next ? { ...rest, name: next } : rest;
}
