/**
 * Project chat wizard — the guided, manual-first path through a DD engagement.
 *
 * Proposals are the acting half: the person approves, then registers and the
 * graph update. A model may later paraphrase the same guide; it never commits.
 */

import { attachEvidenceFile, commitAiDraft, createValuationRun, patchProject, snapshotCapabilities } from './capabilities';
import { offerPaperToSheets } from './field-sheets';
import { apartFromChat, chatInHand, saidInChat } from './chat-tag';
import { dropAsItStands, proofOf, proposeOnRow, standingAsRead, waitingAsRead } from './fact-review';
import { screenProject } from './project-screen';
import { SQM_PER_AREA_UNIT } from './units';
import { DD_TYPE_DEFINITIONS } from './libraries';
import {
  recordCheckResult,
  addAction,
  addAsset,
  addDecision,
  addEvidence,
  addFinding,
  addRisk,
  addScopeToAssessment,
  changeStage,
  createAssessment,
  ensureProjectShape,
  generateReport,
  recordAuditEvent,
  recordCheckFields,
  insertReportBlock,
  retuneReportBlock,
  patchAsset,
  assignOwner,
  patchFindingSeverity,
  patchRecordStatus,
  recommendedDdTypes,
  updateEvidenceStatus,
} from './operations';
import { logSiteEntry, setMilestonePercent } from './progress';
import { dayTyped, daySaid } from './said';
import { indiaToday } from './quarters';
import { fieldSourceHeading } from './report-fields';
import { siteEntryInput, type SiteEntryProposal } from './site-notes';
import { LIFECYCLE_STAGES, REPORT_KIND_LABEL, SCOPE_LABEL } from './catalogs';
import { mergeQuoteLists, proposalExtractionNotes, proposalQuotes, sittingCheckOf, type SittingRef } from './sitting';
import type {
  ActionRecord,
  CheckResult,
  ChatIngestFile,
  ChatProposal,
  ChatProposalKind,
  ChatSaid,
  CreateActionInput,
  CreateAssessmentInput,
  CreateAssetInput,
  CreateDecisionInput,
  CreateEvidenceInput,
  CreateFindingInput,
  CreateRiskInput,
  DdProject,
  DdTypeDefinition,
  DdTypeKey,
  EvidenceKind,
  EvidenceRecord,
  FindingRecord,
  LifecycleStage,
  PatchAssetInput,
  PatchProjectInput,
  ProjectArchetype,
  ReportKind,
  ReportBoundSource,
  RiskRecord,
  ScopeKey,
} from './types';
import { connectorEvidenceInput } from './chat-sides';
import { absorbAnsweredGaps, factFillProposals, flagFindingProposals, matchReadToRow } from './document-intake';
import type { DocumentFact } from './document-parse';
import { documentTypeOfKind, kindAsRead, setDocumentWorkstream } from './vault';
import { shownWords } from './chat-places';
import { asksAQuestion, readInstruction, wordsOf } from './instruction';
import { setProjectDepartments, type MayDecide } from './team';
import { decisionRefused } from './review';
import { answerOwedLine, owedRefOf } from './owed-line';
import { addRequest } from './project-requests';
import { DEPARTMENT_KEYS, STAGES, stageAndStep, stageEntryStep, type DepartmentKey } from './departments';

function nowIso(): string {
  return new Date().toISOString();
}

function id(prefix: string): string {
  const uuid = `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}-${Math.random().toString(16).slice(2)}`;
  return `${prefix}_${uuid}`;
}

const ASSET_HINTS: Record<ProjectArchetype, Array<{ name: string; assetType: string }>> = {
  residential: [
    { name: 'Land parcel', assetType: 'Land' },
    { name: 'Tower A', assetType: 'Residential tower' },
    { name: 'Podium / amenities', assetType: 'Podium' },
    { name: 'Clubhouse', assetType: 'Amenity' },
    { name: 'Infrastructure', assetType: 'Infrastructure' },
  ],
  commercial: [
    { name: 'Land parcel', assetType: 'Land' },
    { name: 'Office tower', assetType: 'Office' },
    { name: 'Retail podium', assetType: 'Retail' },
    { name: 'Parking', assetType: 'Parking' },
  ],
  mixed_use: [
    { name: 'Land parcel', assetType: 'Land' },
    { name: 'Residential tower', assetType: 'Residential tower' },
    { name: 'Office / commercial', assetType: 'Office' },
    { name: 'Retail', assetType: 'Retail' },
    { name: 'Podium', assetType: 'Podium' },
  ],
  industrial: [
    { name: 'Land parcel', assetType: 'Land' },
    { name: 'Warehouse / shed', assetType: 'Industrial shed' },
    { name: 'Utility block', assetType: 'Utilities' },
  ],
  logistics: [
    { name: 'Land parcel', assetType: 'Land' },
    { name: 'Warehouse', assetType: 'Warehouse' },
    { name: 'Yard / circulation', assetType: 'Yard' },
  ],
  hospitality: [
    { name: 'Land parcel', assetType: 'Land' },
    { name: 'Hotel building', assetType: 'Hotel' },
    { name: 'F&B / banquet', assetType: 'Amenity' },
  ],
  healthcare: [
    { name: 'Land parcel', assetType: 'Land' },
    { name: 'Hospital block', assetType: 'Hospital' },
    { name: 'Diagnostics / OPD', assetType: 'Clinical' },
  ],
  institutional: [
    { name: 'Land parcel', assetType: 'Land' },
    { name: 'Main building', assetType: 'Institutional' },
    { name: 'Ancillary', assetType: 'Ancillary' },
  ],
  large_campus: [
    { name: 'Land parcel', assetType: 'Land' },
    { name: 'Phase 1 buildings', assetType: 'Campus buildings' },
    { name: 'Infrastructure', assetType: 'Infrastructure' },
  ],
  specialized: [
    { name: 'Land parcel', assetType: 'Land' },
    { name: 'Primary facility', assetType: 'Specialized' },
  ],
};

type FileHint = { keys: string[]; kind: EvidenceKind; scopes: ScopeKey[]; titles: string[] };

const FILE_HINTS: FileHint[] = [
  { keys: ['title', 'deed', 'khata', 'encumbrance', 'mother deed', 'sale deed', 'partition'], kind: 'document', scopes: ['legal'], titles: ['Title extract', 'Sale deeds', 'Title chain', 'Encumbrance certificates'] },
  { keys: ['survey', 'cadastral', 'boundary', 'topo', 'total station'], kind: 'gis', scopes: ['land_site'], titles: ['Survey plans', 'Cadastral maps', 'Boundary survey', 'Topo survey'] },
  { keys: ['master plan', 'rmp', 'zoning', 'land use map', 'town plan'], kind: 'gis', scopes: ['regulatory', 'land_site'], titles: ['Master plan extract', 'Zoning certificate'] },
  { keys: ['soil', 'geotech', 'borelog'], kind: 'test_report', scopes: ['land_site', 'technical'], titles: ['Soil report'] },
  { keys: ['sanction', 'layout plan', 'building plan', 'approved drawing', 'dr-'], kind: 'drawing', scopes: ['regulatory', 'technical'], titles: ['Sanction drawings', 'Sanctioned layout', 'Layout plan'] },
  { keys: ['fire noc', 'fire', 'life safety'], kind: 'approval', scopes: ['regulatory', 'hse'], titles: ['Fire NOC'] },
  { keys: ['ec ', 'environment', 'eia'], kind: 'approval', scopes: ['regulatory', 'esg'], titles: ['EC'] },
  { keys: ['commencement', 'cc ', 'occupancy', 'oc '], kind: 'approval', scopes: ['regulatory'], titles: ['Commencement certificate', 'CC / OC'] },
  { keys: ['boq', 'bill of quantity', 'cost plan', 'budget'], kind: 'boq', scopes: ['cost_quantity'], titles: ['BOQ', 'Cost plans'] },
  { keys: ['programme', 'gantt', 'schedule', 'progress report'], kind: 'schedule', scopes: ['schedule_progress'], titles: ['Contractor programme', 'Progress reports'] },
  { keys: ['photo', 'jpg', 'jpeg', 'png', 'site image'], kind: 'photograph', scopes: ['land_site', 'technical', 'quality'], titles: ['Site photographs', 'Site photos'] },
  { keys: ['invoice', 'payment certificate'], kind: 'invoice', scopes: ['cost_quantity', 'procurement'], titles: ['Invoices', 'Payment certificates'] },
  { keys: ['contract', 'agreement', 'jda', 'jv '], kind: 'contract', scopes: ['legal', 'procurement'], titles: ['Contracts', 'JV/JDA'] },
  { keys: ['inspection', 'ncr', 'itp'], kind: 'inspection', scopes: ['quality', 'hse'], titles: ['Inspection pack'] },
  { keys: ['test report', 'cube', 'ndt'], kind: 'test_report', scopes: ['quality', 'technical'], titles: ['Test reports'] },
];

/**
 * The model reader's version, recorded on each row it reads.
 *
 * 1. Pages only from a verified citation, so a model on a gateway placed
 *    nothing on a page.
 * 2. Pages checked against the page itself: its own text, or the page shown
 *    to a reader alone (`agents/page-check`). Rows version 1 read and could
 *    not place anything on are read again.
 * 3. A model's facts file with the document even when this server's reader
 *    did not recognise it. Version 2 checked them and then left them off the
 *    row of every scan read by the model alone.
 */
export const MODEL_READER_VERSION = 3;

export function createChatProposal(
  kind: ChatProposalKind,
  title: string,
  rationale: string,
  impact: string,
  payload: Record<string, unknown>,
  actor: string,
  extra: Partial<ChatProposal> = {},
): ChatProposal {
  return proposal(kind, title, rationale, impact, payload, actor, extra);
}

function proposal(
  kind: ChatProposalKind,
  title: string,
  rationale: string,
  impact: string,
  payload: Record<string, unknown>,
  actor: string,
  extra: Partial<ChatProposal> = {},
): ChatProposal {
  const chat = extra.chat ?? chatInHand()?.tag;
  return {
    id: id('prp'),
    kind,
    title,
    rationale,
    impact,
    status: 'proposed',
    payload,
    createdAt: nowIso(),
    createdBy: actor,
    citedEvidenceIds: extra.citedEvidenceIds,
    // The page and the page's own words of each paper it cites, where whoever raised it found them.
    ...(extra.cites?.length ? { cites: extra.cites } : {}),
    citedNodeIds: extra.citedNodeIds,
    // The chat message it was raised by: given, or the one the rules are answering now.
    ...(chat ? { chat } : {}),
    ...(extra.said ? { said: extra.said } : {}),
  };
}

function alreadyPresent(project: DdProject, hint: { name: string; assetType: string }): boolean {
  const n = hint.name.toLowerCase();
  const t = hint.assetType.toLowerCase();
  return project.assets.some(
    (a) =>
      a.name.toLowerCase().includes(n.split(' ')[0] ?? n) ||
      a.assetType.toLowerCase().includes(t) ||
      n.includes(a.name.toLowerCase()),
  );
}

export function suggestedAssets(project: DdProject): Array<{ name: string; assetType: string }> {
  return (ASSET_HINTS[project.type] ?? ASSET_HINTS.specialized).filter((h) => !alreadyPresent(project, h));
}

/** Stage of the project plus any asset that has moved ahead (e.g. a tower already in construction). */
export function recommendedDdTypesForProject(project: DdProject): DdTypeDefinition[] {
  const stages = new Set<LifecycleStage>([project.currentStage, ...project.assets.map((a) => a.currentStage)]);
  const seen = new Set<DdTypeKey>();
  const out: DdTypeDefinition[] = [];
  for (const stage of stages) {
    for (const def of recommendedDdTypes(stage)) {
      if (seen.has(def.key)) continue;
      seen.add(def.key);
      out.push(def);
    }
  }
  return out;
}

function activeAssessments(project: DdProject) {
  return project.assessments.filter((a) => a.status !== 'archived');
}

function openGaps(project: DdProject): EvidenceRecord[] {
  return project.evidence.filter((e) => e.status === 'expected' || e.status === 'missing' || e.status === 'requested');
}

/** The report to generate, where material findings are open: the rules' own suggestion, under no chat message (`apartFromChat`). */
export function proposeReportCard(project: DdProject, actor = 'operator'): ChatProposal | undefined {
  return apartFromChat(() => reportCard(project, actor));
}

function reportCard(project: DdProject, actor: string): ChatProposal | undefined {
  const owner = project.owner || actor;
  const material = project.findings.filter(
    (f) => (f.status === 'open' || f.status === 'under_review') && (f.severity === 'high' || f.severity === 'critical'),
  );
  if (!material.length) return undefined;
  const kind: ReportKind = material.some((f) => f.severity === 'critical') ? 'red_flag' : 'executive_dd';
  return proposal(
    'generate_report',
    `Generate ${REPORT_KIND_LABEL[kind]}`,
    `There are ${material.length} material open finding(s). A ${REPORT_KIND_LABEL[kind].toLowerCase()} pulls live registers and cites the evidence each finding rests on.`,
    'Creates a report from current findings, risks, actions and evidence. It does not freeze the registers.',
    { kind, generatedBy: owner, assessmentIds: activeAssessments(project).map((a) => a.id) },
    actor,
    { citedNodeIds: material.slice(0, 6).map((f) => f.id) },
  );
}

/** What the wizard suggests adding next: the rules' own suggestions, under no chat message (`apartFromChat`). */
export function buildWizardProposals(project: DdProject, actor = 'operator'): ChatProposal[] {
  return apartFromChat(() => wizardCards(project, actor));
}

function wizardCards(project: DdProject, actor: string): ChatProposal[] {
  ensureProjectShape(project);
  const out: ChatProposal[] = [];
  const owner = project.owner || actor;

  const hint = suggestedAssets(project)[0];
  if (hint) {
    out.push(
      proposal(
        'add_asset',
        `Add asset: ${hint.name}`,
        `A ${project.type.replaceAll('_', ' ')} project at ${stageAndStep(project.currentStage)} usually records ${hint.assetType.toLowerCase()} as its own asset so DDs can target it.`,
        'Creates an asset node. Later DDs can target it instead of the whole project.',
        { name: hint.name, assetType: hint.assetType } satisfies CreateAssetInput,
        actor,
      ),
    );
  }

  const running = new Set(activeAssessments(project).map((a) => a.ddType));
  const recommended = recommendedDdTypesForProject(project).filter((d) => d.key !== 'custom' && d.key !== 'full_project_health' && !running.has(d.key));
  for (const dd of recommended.slice(0, 2)) {
    if (out.length >= 3) break;
    out.push(
      proposal(
        'start_dd',
        `Start ${dd.label}`,
        `${dd.purpose} Default scopes: ${dd.defaultScopes.map((k) => SCOPE_LABEL[k]).join(', ')}.`,
        `Instantiates ${dd.defaultScopes.length} scopes and their checks, and seeds expected evidence into the project register. Does not run a model.`,
        {
          ddType: dd.key,
          owner,
          targetType: 'project',
          name: dd.label,
        } satisfies CreateAssessmentInput,
        actor,
      ),
    );
  }

  const report = proposeReportCard(project, actor);
  if (out.length < 3 && report && !project.reports.some((r) => r.kind === 'red_flag' || r.kind === 'executive_dd')) {
    out.push(report);
  }

  return out.slice(0, 3);
}

function scoreHint(haystack: string, hint: FileHint): number {
  let score = 0;
  for (const key of hint.keys) {
    if (haystack.includes(key)) score += key.length > 6 ? 3 : 2;
  }
  return score;
}

export function classifyIngestFile(
  project: DdProject,
  file: ChatIngestFile,
  prefer?: SittingRef,
): { hint: FileHint; evidence?: EvidenceRecord; assessmentIds: string[]; scopeInstanceIds: string[]; checkIds: string[] } {
  // The file's name and the words this server read on its pages. Never a model's notes or the kind it took the paper for: those
  // are an offer for a person, and a row chosen from them is a model filing the paper.
  const hay = `${file.fileName.replace(/[_-]+/g, ' ')} ${file.excerpt ?? ''}`.toLowerCase();
  let best: FileHint = { keys: [], kind: 'document', scopes: [], titles: ['Uploaded document'] };
  let bestScore = 0;
  /*
   * A document that was READ says what it is, and that outranks every guess
   * made from its filename. The hint is built from the reading so the scopes
   * and the evidence kind follow the document's content: a zoning
   * certificate is a regulatory certificate, not a map, whatever it is
   * called.
   */
  const read = file.read && file.read.type !== 'other' && file.read.confidence >= 0.35 ? file.read : undefined;
  if (read) {
    best = { keys: [], kind: read.evidenceKind, scopes: read.scopes, titles: [read.label] };
    bestScore = 99;
  } else {
    for (const hint of FILE_HINTS) {
      const s = scoreHint(hay, hint);
      if (s > bestScore) {
        best = hint;
        bestScore = s;
      }
    }
  }

  const gaps = openGaps(project);
  /*
   * A file nobody could read answers the row its name or its text names,
   * and failing that a row a file of its kind answers. Both as whole words:
   * matched as letters, every text named the rows "OC" and "EC" ("document",
   * "record"), an EC answered "Court records", and a file no hint knew was
   * matched on the stand-in title "Uploaded document", so a paper the reader
   * could make nothing of was filed as the occupancy certificate. A kind's
   * titles are plural where a row's is not ("Survey plans", "Survey plan"),
   * so those two are compared without the plural.
   */
  const named = plainWords(hay);
  const singular = (text: string) => plainWords(text).replace(/(\w{3})s /g, '$1 ');
  const kinds = bestScore > 0 ? best.titles.map(singular) : [];
  const titled = gaps.filter((gap) => plainWords(gap.title).trim());
  let byTitle = read
    ? matchReadToRow(project, read, file.kindHint)
    : (titled.find((gap) => named.includes(plainWords(gap.title)))
      // Only a row titled as that kind is: "Façade maintenance contract" is not waiting for whatever file is some contract.
      ?? titled.find((gap) => kinds.some((kind) => singular(gap.title).trim() === kind.trim())));
  const assessmentIds = new Set<string>(byTitle?.assessmentIds ?? []);
  const scopeInstanceIds = new Set<string>(byTitle?.scopeInstanceIds ?? []);
  const checkIds = new Set<string>(byTitle?.checkIds ?? []);

  const hints = [...best.titles, ...(read?.rowHints ?? [])].map((t) => t.toLowerCase().trim()).filter((t) => t.length > 2);
  const expects = (expected: string[]) =>
    expected.some((t) => {
      const e = t.toLowerCase();
      return (!read && hay.includes(e)) || hints.some((h) => e.includes(h) || h.includes(e));
    });
  for (const assessment of activeAssessments(project)) {
    for (const scope of assessment.scopes) {
      if (best.scopes.includes(scope.scopeKey)) {
        assessmentIds.add(assessment.id);
        scopeInstanceIds.add(scope.id);
        for (const check of scope.checks) {
          if (expects(check.expectedEvidence)) checkIds.add(check.id);
        }
      }
    }
  }

  /*
   * The check somebody has open pulls an unread upload towards itself — they
   * dropped it there for a reason. A document that was READ as something the
   * open check does not ask for goes where it belongs instead: a sale deed
   * dropped while the EC check is open is still a sale deed.
   */
  const sitting = sittingCheckOf(project, prefer);
  if (sitting && (!read || expects(sitting.check.expectedEvidence))) {
    assessmentIds.add(sitting.assessment.id);
    scopeInstanceIds.add(sitting.scope.id);
    const ordered = [sitting.check.id, ...[...checkIds].filter((id) => id !== sitting.check.id)];
    checkIds.clear();
    for (const id of ordered.slice(0, 12)) checkIds.add(id);
    const expected = sitting.check.expectedEvidence.map((t) => t.toLowerCase());
    const sittingGap = gaps.find(
      (e) =>
        sitting.check.evidenceIds.includes(e.id)
        || e.checkIds.includes(sitting.check.id)
        || expected.some((t) => e.title.toLowerCase().includes(t) || t.includes(e.title.toLowerCase())),
    );
    if (sittingGap) byTitle = sittingGap;
  }

  /*
   * A file already on a row is that row's. Reading a filed document again
   * lands on the row it is filed on, not on whichever open gap the reading
   * resembles; a gap it also answers is answered when the card is approved.
   */
  const holder = file.storageKey ? project.evidence.find((e) => e.attachments.some((a) => a.storageKey === file.storageKey)) : undefined;
  if (holder) {
    byTitle = holder;
    for (const id of holder.assessmentIds) assessmentIds.add(id);
    for (const id of holder.scopeInstanceIds) scopeInstanceIds.add(id);
    for (const id of holder.checkIds) checkIds.add(id);
  }

  return {
    hint: best,
    evidence: byTitle,
    assessmentIds: [...assessmentIds],
    scopeInstanceIds: [...scopeInstanceIds],
    checkIds: [...checkIds].slice(0, 12),
  };
}

/**
 * Cut to a length, at a word boundary, and say that it was cut.
 *
 * A hard `slice` ends a sentence mid-word — real cards read "…so only the" and
 * "…every survey number in the parcel (50/2, 50/4, 51/2C1, 53/1," — which
 * looks less like an abridgement than like the app losing its place.
 */
function clip(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const cut = trimmed.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).replace(/[\s,;:.—-]+$/, '')}…`;
}

/**
 * What the card says when you open it.
 *
 * Only what this particular file produced. The two sentences that used to lead
 * every one of these — what approving a card does, and that no scope matched
 * yet — were identical on every card in every batch, which is the definition
 * of something that belongs in the interface once rather than in the copy N
 * times. Unmatched scopes are now simply absent rather than announced.
 */
function ingestRationale(file: ChatIngestFile, scopeNames: string[]): string {
  /*
   * A document read on this server: what it is, then the handful of things it
   * states that a diligence turns on, each with its page. The quote behind
   * every one is on the card's payload and lands on the evidence row.
   */
  if (file.read && file.read.type !== 'other') {
    const how = file.read.method === 'text' ? '' : ` Read by OCR${file.read.ocrConfidence ? ` (${file.read.ocrConfidence}% confidence)` : ''}.`;
    const said = (list: DocumentFact[], room: number) =>
      list
        .filter((f) => !f.key.startsWith('boundary_'))
        .slice(0, room)
        .map((f) => `${f.label} ${f.display} (p.${f.page})`);
    const stated = said(standingAsRead(file.read), 6);
    // A model's reading, or one two readers differ on, is said as what it is: waiting.
    const waiting = said(waitingAsRead(file.read), 6 - stated.length);
    const facts = `${stated.length ? ` ${stated.join('; ')}.` : ''}${waiting.length ? ` Waiting to be accepted: ${waiting.join('; ')}.` : ''}`;
    const flags = file.read.flags.length ? ` ⚑ ${file.read.flags.map((f) => f.title).join('; ')}.` : '';
    return clip(`${file.read.summary}.${how}${facts}${flags}${scopeNames.length ? ` Links to ${scopeNames.join(', ')}.` : ''}`, 700);
  }
  if (file.readFailure) return file.readFailure;
  const quotes = (file.quotes ?? [])
    .slice(0, 3)
    .map((q) => (q.page ? `“${q.text}” (p.${q.page})` : `“${q.text}”`))
    .join('; ');
  const notes = file.extractionNotes?.trim();
  return (
    [
      notes ? clip(notes, 400) : null,
      quotes ? `From the file: ${quotes}.` : null,
      scopeNames.length ? `Links to ${scopeNames.join(', ')}.` : null,
    ]
      .filter(Boolean)
      .join(' ') || 'Classified from the filename. Nothing was read out of the document itself.'
  );
}

export function proposalsFromIngest(
  project: DdProject,
  files: ChatIngestFile[],
  actor = 'operator',
  prefer?: SittingRef,
): ChatProposal[] {
  ensureProjectShape(project);
  const out: ChatProposal[] = [];
  for (const file of files) {
    const classified = classifyIngestFile(project, file, prefer);
    const scopeNames = [...new Set(
      project.assessments.flatMap((a) =>
        a.scopes.filter((s) => classified.scopeInstanceIds.includes(s.id)).map((s) => SCOPE_LABEL[s.scopeKey]),
      ),
    )];
    /*
     * The title is the whole card when it is collapsed, so it carries the one
     * thing worth knowing at a glance: what this file was taken to be.
     *
     * A file whose text never loaded is given no claimed kind — attaching one
     * would assert a classification made from the filename alone while looking
     * identical to a real extraction. It gets its bare name, and the card's
     * "Unread" badge says the rest. Saying it in the title AS WELL would put
     * the same fact in three places on one card, which is the habit this whole
     * change is about.
     */
    const read = file.read && file.read.type !== 'other' ? file.read : undefined;
    /*
     * What a model read off a document this server's reader did not
     * recognise: a scan read by the model alone has no other reading. Each
     * of these values was found on its page, by a citation or by checking
     * the page itself, so it files with the document whatever type the
     * reader gave it. The type guards a classification made from a filename,
     * not values a page was checked for.
     */
    const modelFacts = read ? [] : waitingAsRead(file.read).filter((f) => f.source === 'model');
    // Every value read goes onto the row, in the order it was read, and each waits there for a person. That is filing the reading, not acting on it.
    const facts = read ? read.facts : modelFacts.length ? modelFacts : undefined;
    const kind = classified.evidence?.title ?? classified.hint.titles[0] ?? 'new evidence';
    /*
     * A read document is named for what it is; a new row gets the document's
     * own label rather than a filename with its underscores turned to
     * spaces. Quotes come from the facts, so the row carries the words its
     * values were read from: words found in the page's own text, never a
     * model's wording that only a second model stands behind.
     */
    const factQuotes = (facts ?? [])
      .filter((f) => !f.key.startsWith('boundary_') && (f.source !== 'model' || proofOf(f) === 'page_text'))
      .slice(0, 6)
      .map((f) => ({ text: `${f.label}: ${f.quote}`.slice(0, 240), page: f.page }));
    out.push(
      proposal(
        'file_evidence',
        file.readFailure && !read ? file.fileName : `${file.fileName} → ${kind}`,
        ingestRationale(file, scopeNames),
        classified.evidence?.attachments.some((a) => a.storageKey === file.storageKey)
          ? 'Records what the document states on the row it is filed on.'
          : classified.evidence
            ? 'Marks the expected item received and attaches the file.'
            : 'Files the document on the evidence register.',
        {
          fileName: file.fileName,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          storageKey: file.storageKey,
          excerpt: file.excerpt?.slice(0, 4000),
          kind: classified.hint.kind,
          title: classified.evidence?.title ?? (read ? read.label : file.fileName.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ')),
          evidenceId: classified.evidence?.id,
          assessmentIds: classified.assessmentIds,
          scopeInstanceIds: classified.scopeInstanceIds,
          checkIds: classified.checkIds,
          checkId: classified.checkIds[0],
          quotes: factQuotes,
          extractionNotes: read ? read.summary : file.extractionNotes,
          readFailure: read || modelFacts.length ? undefined : file.readFailure,
          facts,
          // Typed by what the rules read it as. What only a model, or a hint that came with the file, took it for is an offer:
          // it names nothing and answers no waiting row until a person confirms it on the row.
          documentType: read?.label,
          ...(read || !documentTypeOfKind(file.kindHint) ? {} : { proposedDocumentType: documentTypeOfKind(file.kindHint) }),
          readMethod: read?.method,
          ...(file.modelRead ? { modelRead: true } : {}),
          ...(file.landed ? { landed: true } : {}),
        },
        actor,
        {
          citedEvidenceIds: classified.evidence ? [classified.evidence.id] : undefined,
          citedNodeIds: [...classified.checkIds.slice(0, 2), ...classified.assessmentIds.slice(0, 2)],
        },
      ),
    );
    if (read) {
      const source = { fileName: file.fileName, evidenceId: classified.evidence?.id, storageKey: file.storageKey, documentLabel: read.label };
      // A document as it is read is the one moment its disagreement with what is recorded is worth raising.
      // To the checks go the values that stand. A model's, and one two readers differ on, wait on the row.
      // A paper put on its row as it was read (`landed`) has been in front of people since. A value set aside or corrected there
      // meanwhile is what the paper states now, so its checks are offered the row as it stands, never the reading as it was read.
      out.push(...factFillProposals(project, dropAsItStands(project, file).standing, source, actor, out, { differences: true }));
      // And to the one field that owns each value, where it waits for that function's lead or signer: a model's reading too, which then
      // waits there once with its page and words. Never a value a person set aside on the row.
      const stated = dropAsItStands(project, file);
      offerPaperToSheets(project, classified.evidence?.id, [...stated.standing, ...stated.waiting], undefined, { waiting: true });
      out.push(...flagFindingProposals(project, read.flags, source, actor, out));
    }
  }
  return out;
}

/**
 * Files one read paper on its row now, ahead of the turn that reports the
 * drop it came in: the row, the file on it, what the paper states waiting
 * there, and what it was taken for. Papers dropped together are read a few at
 * a time and each is saved as it finishes, so a turn cut short loses nothing
 * that was read.
 *
 * Done exactly as the turn files it: the file's own card, built and committed
 * as the turn does. That card is the turn's to keep, so it is taken off
 * again here; the turn raises its own and, finding the reading on the row
 * (`landed`), writes no value twice. The cards a reading raises for checks
 * and for the project's own details are the turn's too, and are not raised
 * here.
 *
 * Returns the row's id.
 */
export function landIngestFile(project: DdProject, file: ChatIngestFile, actor = 'operator', prefer?: SittingRef): string | undefined {
  const card = proposalsFromIngest(project, [file], actor, prefer).find((p) => p.kind === 'file_evidence');
  if (!card) return undefined;
  project.chatProposals.push(card);
  try {
    return commitChatProposal(project, card.id, actor).recordId;
  } finally {
    const at = project.chatProposals.indexOf(card);
    if (at >= 0) project.chatProposals.splice(at, 1);
  }
}

function bytesToLatin1(bytes: Uint8Array): string {
  const sample = bytes.length > 80_000 ? bytes.subarray(0, 80_000) : bytes;
  let out = '';
  for (let i = 0; i < sample.length; i += 1) out += String.fromCharCode(sample[i]!);
  return out;
}

export function extractReadableExcerpt(bytes: Uint8Array, mimeType: string, fileName: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.startsWith('text/') || lower.includes('json') || fileName.toLowerCase().endsWith('.csv')) {
    return bytesToLatin1(bytes).slice(0, 4000);
  }
  if (lower.includes('pdf') || fileName.toLowerCase().endsWith('.pdf')) {
    const raw = bytesToLatin1(bytes);
    const parts: string[] = [];
    const re = /\((?:\\.|[^\\)]){4,180}\)/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(raw)) && parts.length < 80) {
      const inner = m[0].slice(1, -1).replace(/\\[nrt]/g, ' ').replace(/\\(.)/g, '$1');
      if (/[A-Za-z]{3}/.test(inner)) parts.push(inner);
    }
    return parts.join(' ').slice(0, 4000);
  }
  return '';
}

/** Cards only a workspace admin may approve, like the controls they stand for. */
export const ADMIN_ONLY_PROPOSALS: ReadonlySet<ChatProposalKind> = new Set<ChatProposalKind>(['set_departments']);

export function commitChatProposal(
  project: DdProject,
  proposalId: string,
  actor = 'operator',
  opts: {
    admin?: boolean;
    /** Where the person accepting leads or signs. A card that gives a paper to another function moves it, and is held to the rule for a move (`moveDocument`). */
    mayDecide?: MayDecide;
  } = {},
): { proposal: ChatProposal; recordId?: string } {
  ensureProjectShape(project);
  const item = project.chatProposals.find((p) => p.id === proposalId);
  if (!item) throw new Error('Proposal not found');
  if (item.status === 'rejected') throw new Error('Rejected proposals cannot be committed');
  if (item.status === 'committed') return { proposal: item, recordId: item.committedRecordId };

  if (ADMIN_ONLY_PROPOSALS.has(item.kind) && !opts.admin) {
    throw new Error('Changing which departments a project runs needs a workspace admin. An admin can approve this card, or change them from Overview.');
  }

  const payload = item.payload;
  let recordId: string | undefined;

  if (item.kind === 'add_asset') {
    const record = addAsset(project, payload as unknown as CreateAssetInput, actor);
    recordId = record.id;
  } else if (item.kind === 'start_dd') {
    const record = createAssessment(project, payload as unknown as CreateAssessmentInput, actor);
    recordId = record.id;
  } else if (item.kind === 'add_scope') {
    const record = addScopeToAssessment(project, String(payload.assessmentId), payload.scopeKey as ScopeKey, actor);
    recordId = record.id;
  } else if (item.kind === 'file_evidence') {
    // A paper sent from Field Companion waits in the department it was sent to, and is filed by a lead or signer there, wherever it is accepted.
    const sentTo = typeof payload.department === 'string' && (DEPARTMENT_KEYS as readonly string[]).includes(payload.department) ? (payload.department as DepartmentKey) : undefined;
    if (sentTo && opts.mayDecide && !opts.mayDecide(sentTo)) throw decisionRefused('Filing a paper sent on WhatsApp', sentTo, opts.mayDecide);
    let existingId = typeof payload.evidenceId === 'string' ? payload.evidenceId : undefined;
    // A paper sent for a document the checks expect fills its row. Where another paper filled that row since (it is in
    // hand, with a file), this one is filed as a row of its own rather than put beside it unasked. A row still owed takes it.
    if (existingId && owedRefOf(payload.owed)?.line === 'c') {
      const expected = project.evidence.find((e) => e.id === existingId);
      const stillOwed = !expected || expected.status === 'expected' || expected.status === 'missing' || expected.status === 'requested';
      if (expected && !stillOwed && expected.attachments.some((a) => a.storageKey !== payload.storageKey)) existingId = undefined;
    }
    let evidence = existingId ? project.evidence.find((e) => e.id === existingId) : undefined;
    if (!evidence) {
      evidence = addEvidence(
        project,
        {
          title: String(payload.title ?? payload.fileName ?? 'Uploaded document'),
          kind: (payload.kind as EvidenceKind) ?? 'document',
          source: String(payload.source ?? 'chat_upload'),
          status: (payload.status as CreateEvidenceInput['status']) ?? 'received',
          description: typeof payload.description === 'string' ? payload.description : undefined,
          fileName: payload.fileName ? String(payload.fileName) : undefined,
          assessmentIds: (payload.assessmentIds as string[]) ?? [],
          scopeInstanceIds: (payload.scopeInstanceIds as string[]) ?? [],
          checkIds: (payload.checkIds as string[]) ?? [],
        } satisfies CreateEvidenceInput,
        actor,
      );
    } else {
      for (const aid of (payload.assessmentIds as string[]) ?? []) {
        if (!evidence.assessmentIds.includes(aid)) evidence.assessmentIds.push(aid);
      }
      for (const sid of (payload.scopeInstanceIds as string[]) ?? []) {
        if (!evidence.scopeInstanceIds.includes(sid)) evidence.scopeInstanceIds.push(sid);
      }
      for (const cid of (payload.checkIds as string[]) ?? []) {
        if (!evidence.checkIds.includes(cid)) evidence.checkIds.push(cid);
      }
      if (evidence.status === 'expected' || evidence.status === 'missing' || evidence.status === 'requested') {
        updateEvidenceStatus(project, evidence.id, 'received', { considered: true }, actor);
      }
    }
    const quotes = proposalQuotes(payload);
    if (quotes.length) evidence.quotes = mergeQuoteLists(evidence.quotes, quotes);
    const notes = proposalExtractionNotes(payload);
    if (notes) evidence.extractionNotes = notes;
    // A row with no kind takes the one the rules read. A row that has one keeps it, and what was read is offered beside it (`kindAsRead`).
    kindAsRead(evidence, {
      known: typeof payload.documentType === 'string' ? payload.documentType : undefined,
      offered: typeof payload.proposedDocumentType === 'string' ? payload.proposedDocumentType : undefined,
    });
    // What the document states travels with it onto the row, so a check
    // started later — and every chat answer — can read it with its page.
    // Each value waits on the row for a person to accept it where it sits;
    // one the row already accepts is not asked again. Put there once the row
    // says what the paper is, so a value its kind does not carry never waits.
    // Not a second time where this very reading was put on the row as the paper was read (`landIngestFile`).
    // Only where the row still holds it: a paper whose row has gone since it landed is filed again here, values and all.
    const landedHere = payload.landed === true && evidence.attachments.some((a) => a.storageKey === payload.storageKey);
    if (Array.isArray(payload.facts) && payload.facts.length && !landedHere) {
      evidence.facts = proposeOnRow(evidence, payload.facts as DocumentFact[]);
      recordAuditEvent(project, { actor, action: 'read', entityType: 'evidence', entityId: evidence.id, newValue: `${payload.facts.length} value(s)` });
    }
    if (payload.readMethod === 'text' || payload.readMethod === 'ocr' || payload.readMethod === 'mixed') evidence.readMethod = payload.readMethod;
    if (payload.modelRead === true) {
      evidence.modelReadAt = nowIso();
      evidence.modelReadVersion = MODEL_READER_VERSION;
    }
    // A document read again is already on its row; attaching it a second
    // time would list the same file twice.
    const held = evidence.attachments.some((a) => a.storageKey === payload.storageKey);
    if (payload.storageKey && payload.fileName && !held) {
      attachEvidenceFile(
        project,
        evidence.id,
        {
          fileName: String(payload.fileName),
          mimeType: String(payload.mimeType ?? 'application/octet-stream'),
          sizeBytes: Number(payload.sizeBytes ?? 0),
          storageKey: String(payload.storageKey),
        },
        actor,
      );
    }
    // A paper sent on WhatsApp through Field Companion says where it came from, so the file can be traced back.
    if (payload.via === 'whatsapp' && typeof payload.fcMediaId === 'string' && typeof payload.sha256 === 'string') {
      evidence.filedFrom = { via: 'whatsapp', fcMediaId: payload.fcMediaId, sha256: payload.sha256 };
    }
    // A paper sent for a line that is owed answers that line now it is filed, and only now: sending it marked nothing in hand.
    const owed = owedRefOf(payload.owed);
    if (owed) answerOwedLine(project, owed, evidence.id, actor);
    // A document that answers other open rows too — the DD's "Title
    // extract" beside the pack's "Sale deed" — answers all of them. Only as
    // the paper the rules read it as: a row typed before, by a person or an
    // earlier reading, answered what it answers then.
    if (typeof payload.documentType === 'string') absorbAnsweredGaps(project, evidence);
    for (const checkId of evidence.checkIds) {
      for (const assessment of project.assessments) {
        for (const scope of assessment.scopes) {
          const check = scope.checks.find((c) => c.id === checkId);
          if (check && !check.evidenceIds.includes(evidence.id)) check.evidenceIds.push(evidence.id);
        }
      }
    }
    recordId = evidence.id;
  } else if (item.kind === 'log_site_entry') {
    // A site entry read from a voice note, accepted by a person: filed on the site log as the note's entry, once.
    const { entry } = logSiteEntry(project, siteEntryInput(payload as unknown as SiteEntryProposal), actor);
    recordId = entry.id;
  } else if (item.kind === 'request_evidence' || item.kind === 'add_action') {
    const record = addAction(project, payload as unknown as CreateActionInput, actor);
    recordId = record.id;
  } else if (item.kind === 'add_finding') {
    // A finding a document raised cites that document — found by its stored
    // file when the row it landed on did not exist when the card was raised.
    const storageKey = typeof payload.sourceStorageKey === 'string' ? payload.sourceStorageKey : undefined;
    const filed = storageKey ? project.evidence.find((e) => e.attachments.some((a) => a.storageKey === storageKey)) : undefined;
    const input = { ...(payload as unknown as CreateFindingInput) };
    if (filed && !(input.evidenceIds ?? []).includes(filed.id)) input.evidenceIds = [...(input.evidenceIds ?? []), filed.id];
    delete (input as unknown as Record<string, unknown>).sourceStorageKey;
    const record = addFinding(project, input, actor);
    // An observation's own three fields: where, what to do, and against which code.
    if (typeof payload.area === 'string' && payload.area.trim()) record.area = payload.area.trim();
    if (typeof payload.mitigation === 'string' && payload.mitigation.trim()) record.mitigation = payload.mitigation.trim();
    if (typeof payload.standardRef === 'string' && payload.standardRef.trim()) record.standardRef = payload.standardRef.trim();
    recordId = record.id;
  } else if (item.kind === 'generate_report') {
    const record = generateReport(
      project,
      {
        kind: payload.kind as ReportKind,
        assessmentIds: (payload.assessmentIds as string[]) ?? [],
        generatedBy: String(payload.generatedBy ?? actor),
      },
      actor,
    );
    recordId = record.id;
  } else if (item.kind === 'record_check_fields') {
    /*
     * Values read off a document cite it. The row is named directly when it
     * existed when the card was raised; a document filed as a NEW row has no
     * id until its own card is approved, so it is found by the stored file.
     * A value with no source is still recordable — it is simply unproven,
     * which is what it is.
     */
    const storageKey = typeof payload.sourceStorageKey === 'string' ? payload.sourceStorageKey : undefined;
    const sourceEvidenceId =
      (typeof payload.sourceEvidenceId === 'string' && project.evidence.some((e) => e.id === payload.sourceEvidenceId) ? payload.sourceEvidenceId : undefined)
      ?? (storageKey ? project.evidence.find((e) => e.attachments.some((a) => a.storageKey === storageKey))?.id : undefined);
    /*
     * A value keeps its page and quote only if it is still the value the page
     * states. A person who corrected it in the card recorded their own figure,
     * and pinning the document's words to that would put a quote beside a
     * number the quote does not say.
     */
    const values = (payload.values ?? {}) as Record<string, unknown>;
    const offered =
      payload.citations && typeof payload.citations === 'object'
        ? (payload.citations as Record<string, { page?: number; quote?: string; value?: unknown }>)
        : {};
    const citations = Object.fromEntries(
      Object.entries(offered).filter(([key, cite]) => key in values && String(values[key]) === String(cite.value)),
    );
    const outcome = recordCheckFields(project, String(payload.checkId), values, actor, sourceEvidenceId, citations);
    // A card whose values will not coerce must not commit silently: the
    // person accepted a set of numbers, and half of them landing is worse
    // than none.
    if (outcome.rejected.length) throw new Error(outcome.rejected.map((r) => r.error).join(' '));
    recordId = outcome.check.id;
  } else if (item.kind === 'edit_report') {
    // A report edit card comes from a model, and a model writes no words into
    // a report. What it may offer is what a section reads: the fields or the
    // register behind it. Accepted, that changes a section's reading or adds
    // a section a person then arranges. A card that carries words (one raised
    // before this rule) is refused when somebody accepts it.
    const reportId = String(payload.reportId);
    const blockId = typeof payload.blockId === 'string' ? payload.blockId : '';
    if (typeof payload.text === 'string' || !payload.source) {
      throw new Error('A report’s words are written by a person, not taken from a card. Write the note on the report yourself; a card may only change what a section reads.');
    }
    const source = payload.source as ReportBoundSource;
    const record = blockId
      ? retuneReportBlock(project, reportId, blockId, source, actor)
      : insertReportBlock(project, reportId, { heading: fieldSourceHeading(source), source, afterBlockId: typeof payload.afterBlockId === 'string' ? payload.afterBlockId : undefined }, actor);
    recordId = record.id;
  } else if (item.kind === 'run_valuation') {
    const record = createValuationRun(project, actor);
    recordId = record.id;
  } else if (item.kind === 'run_screen') {
    const applied = screenProject(project, actor);
    recordId = applied.reportId ?? applied.decisionId ?? project.id;
  } else if (item.kind === 'patch_project') {
    patchProject(project, payload as PatchProjectInput, actor);
    recordId = project.id;
  } else if (item.kind === 'set_departments') {
    const wanted = (Array.isArray(payload.departments) ? payload.departments : []).filter((d): d is DepartmentKey => (DEPARTMENT_KEYS as readonly string[]).includes(String(d)));
    setProjectDepartments(project, wanted, actor);
    recordId = project.id;
  } else if (item.kind === 'request_documents') {
    // One request per document, each tied to the row it will answer, so the
    // sheet shows who was asked and the request closes itself on arrival.
    const ids = (Array.isArray(payload.evidenceIds) ? payload.evidenceIds : []).map(String);
    const recipient = String(payload.recipient ?? '').trim();
    for (const evidenceId of ids) {
      const row = project.evidence.find((e) => e.id === evidenceId);
      if (!row) continue;
      const out = (project.requests ?? []).some((r) => r.evidenceId === evidenceId && (r.status === 'sent' || r.status === 'draft'));
      if (out) continue;
      const made = addRequest(
        project,
        {
          title: row.title,
          detail: typeof payload.detail === 'string' ? payload.detail : undefined,
          recipient,
          recipientRole: typeof payload.recipientRole === 'string' ? payload.recipientRole : undefined,
          dueAt: typeof payload.dueAt === 'string' ? payload.dueAt : undefined,
          evidenceId,
          send: true,
        },
        actor,
      );
      recordId = recordId ?? made.id;
    }
    if (!recordId) throw new Error('None of those documents is still waiting to be asked for.');
  } else if (item.kind === 'assign_document') {
    const moved = setDocumentWorkstream(project, String(payload.evidenceId), typeof payload.workstream === 'string' ? payload.workstream : null, actor, { mayDecide: opts.mayDecide });
    recordId = moved.id;
  } else if (item.kind === 'patch_asset') {
    const record = patchAsset(project, String(payload.assetId), payload as PatchAssetInput, actor);
    recordId = record.id;
  } else if (item.kind === 'patch_record') {
    const change = payload as unknown as RecordChange;
    if (change.owner !== undefined && change.register !== 'milestone') recordId = changeOwner(project, change, actor);
    else if (change.register === 'finding' && change.severity) recordId = patchFindingSeverity(project, change.recordId, change.severity, actor).id;
    else if (change.register === 'finding' && change.status) recordId = patchRecordStatus(project, project.findings, change.recordId, change.status as FindingRecord['status'], 'finding', actor).id;
    else if (change.register === 'action' && change.status) recordId = patchRecordStatus(project, project.actions, change.recordId, change.status as ActionRecord['status'], 'action', actor).id;
    else if (change.register === 'risk' && change.status) recordId = patchRecordStatus(project, project.risks, change.recordId, change.status as RiskRecord['status'], 'risk', actor).id;
    // A milestone's reading for a day, said in the chat: kept at the day it is of, so it lowers nothing read since.
    else if (change.register === 'milestone' && typeof change.percent === 'number' && change.on) recordId = setMilestonePercent(project, change.recordId, change.percent, actor, nowIso(), change.on).id;
    else throw new Error('That change names nothing to change.');
  } else if (item.kind === 'change_stage') {
    const record = changeStage(
      project,
      {
        subject: payload.subject === 'asset' ? 'asset' : 'project',
        assetId: typeof payload.assetId === 'string' ? payload.assetId : undefined,
        stage: payload.stage as LifecycleStage,
        reason: String(payload.reason ?? 'Updated from chat'),
      },
      actor,
    );
    recordId = record.assetId ?? project.id;
  } else if (item.kind === 'add_risk') {
    const record = addRisk(project, payload as unknown as CreateRiskInput, actor);
    recordId = record.id;
  } else if (item.kind === 'add_decision') {
    const record = addDecision(project, payload as unknown as CreateDecisionInput, actor);
    recordId = record.id;
  } else if (item.kind === 'record_check') {
    /*
     * A model's reading of a check, accepted by a person. Goes through the
     * same `recordCheckResult` the scope pane calls, so a chat-accepted result
     * and a ticked one are the same event on the audit trail — and a material
     * result raises its finding either way.
     */
    const record = recordCheckResult(
      project,
      String(payload.checkId),
      {
        result: payload.result as CheckResult,
        comments: typeof payload.comments === 'string' ? payload.comments : undefined,
        owner: typeof payload.owner === 'string' ? payload.owner : undefined,
      },
      actor,
    );
    recordId = record.id;
  } else if (item.kind === 'open_connector') {
    const shaped = connectorEvidenceInput(payload, actor);
    const existingId = typeof payload.evidenceId === 'string' ? payload.evidenceId : undefined;
    let evidence = existingId ? project.evidence.find((e) => e.id === existingId) : undefined;
    if (!evidence) {
      evidence = addEvidence(project, shaped.evidence, actor);
    }
    const action = addAction(project, { ...shaped.action, evidenceIds: [evidence.id] }, actor);
    recordId = action.id;
  } else if (item.kind === 'commit_draft') {
    const ids = (payload.draftIds as string[]) ?? [];
    const last: string[] = [];
    for (const draftId of ids) {
      const committed = commitAiDraft(project, draftId, actor);
      if (committed.recordId) last.push(committed.recordId);
    }
    recordId = last[0];
  } else if (item.kind === 'snapshot_capabilities') {
    snapshotCapabilities(project, actor);
    recordId = project.id;
  }

  item.status = 'committed';
  item.committedRecordId = recordId;
  return { proposal: item, recordId };
}

export function rejectChatProposal(project: DdProject, proposalId: string): ChatProposal {
  ensureProjectShape(project);
  const item = project.chatProposals.find((p) => p.id === proposalId);
  if (!item) throw new Error('Proposal not found');
  if (item.status === 'committed') throw new Error('Committed proposals cannot be rejected');
  item.status = 'rejected';
  return item;
}

export function wantsWizard(question: string): boolean {
  const q = question.trim().toLowerCase();
  if (q.length === 0) return true;
  return /^(hi|hello|hey|help|start|guide|wizard|next)\b/.test(q)
    || /\b(what should (i|we)|what do i|guide me|walk me|set up|next step|what.?s next|how do i start|suggest)\b/.test(q)
    || /\b(assets? to (add|create)|which dd|what scopes?|what.?s missing|gaps?)\b/.test(q);
}

export function wantsAssets(q: string): boolean {
  return /\bassets?\b/.test(q) && /\b(add|create|suggest|should|which|what)\b/.test(q);
}

export function wantsDdTypes(q: string): boolean {
  return /\b(dd types?|assessments?|due diligence)\b/.test(q) && /\b(start|add|create|suggest|which|what|recommend)\b/.test(q);
}

export function wantsScopes(q: string): boolean {
  return /\bscopes?\b/.test(q);
}

export function wantsReport(q: string): boolean {
  return /\breports?\b/.test(q) || /\bred flag\b/.test(q) || /\bexecutive (dd|report)\b/.test(q);
}

export function wantsProofs(q: string): boolean {
  return /\bproofs?\b/.test(q) || /\bcite\b/.test(q) || /\bwhat supports\b/.test(q) || /\bevidence for\b/.test(q);
}

function looksLikeInquiry(question: string): boolean {
  const t = question.trim().toLowerCase();
  if (!t || /\?$/.test(t)) return true;
  if (/^(what|which|who|how|why|where|guide|help|hi|hello|hey|next)\b/.test(t)) return true;
  if (/\b(should i|do i need|can you (guide|suggest|recommend)|what.?s missing|walk me)\b/.test(t)) return true;
  return false;
}

/** A sentence that opens with a verb of showing, or with "when": it looks, and changes nothing. */
const LOOKS = /^(?:please\s+)?(?:open|show|go to|take me|see|view|display|print|bring up|pull up|find|list|when)\b/i;

/** A verb of change. A named field of the project is changed only by a sentence that has one, or that states the field outright ("The owner is Asha Menon"). */
const CHANGES = /\b(?:set|change|update|make|correct|rename|replace|record|put|amend|revise|edit|fix|switch|assign|name)\b/i;

/**
 * What a sentence says a named field of the project now is, or undefined.
 *
 * With a verb of change the field may sit anywhere in the sentence ("set the
 * owner to Priya Shah"). Without one the sentence has to open with the field
 * and state a name: "The owner is Asha Menon" does, and "the owner pack is
 * late" or "the owner is asking about cost" does not.
 */
function fieldStated(q: string, field: string, value: string): string | undefined {
  if (CHANGES.test(q)) return new RegExp(`\\b(?:${field})\\b(?:\\s+is|\\s+as|:|\\s+to)?\\s+(${value})`, 'i').exec(q)?.[1];
  const stated = new RegExp(`^(?:the\\s+)?(?:project(?:'s|’s)?\\s+)?(?:${field})(?:\\s+is|\\s*:|\\s*=)\\s+(${value})`, 'i').exec(q)?.[1];
  return stated && /^["“']?[A-Z0-9]/.test(stated) ? stated : undefined;
}

function isImperative(question: string): boolean {
  const t = question.trim().toLowerCase();
  return /^(set|update|change|add|create|record|patch|put|rename|move|mark|file|log|raise)\b/.test(t)
    || /\bplease (set|add|update|create|record|change)\b/.test(t);
}

function clipPhrase(raw: string): string {
  return raw
    .replace(/["“”']/g, '')
    .replace(/\s+(and then|and also|, and|, then)\b[\s\S]*/i, '')
    .replace(/[.?!;].*/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseNumber(raw: string): number | undefined {
  const n = Number(raw.replace(/,/g, '').replace(/\s/g, ''));
  return Number.isFinite(n) ? n : undefined;
}

function toSqm(n: number, unit?: string): number {
  const u = (unit ?? 'sqm').toLowerCase();
  // Feet and yards before metres: "sq ft" and "sq m" share their first letters.
  if (/f(?:ee|oo)?t|sft/.test(u)) return Math.round(n * SQM_PER_AREA_UNIT.sqft);
  if (/yd|yard/.test(u)) return Math.round(n * SQM_PER_AREA_UNIT.sqyd);
  if (/acre/.test(u)) return Math.round(n * SQM_PER_AREA_UNIT.acre);
  if (/gunta/.test(u)) return Math.round(n * SQM_PER_AREA_UNIT.gunta);
  if (/cent/.test(u)) return Math.round(n * SQM_PER_AREA_UNIT.cent);
  if (/^ha|hectare/.test(u)) return Math.round(n * SQM_PER_AREA_UNIT.hectare);
  return Math.round(n);
}

function toMoney(n: number, unit?: string): number {
  const u = (unit ?? '').toLowerCase();
  if (/cr|crore/.test(u)) return n * 10_000_000;
  if (/lakh/.test(u)) return n * 100_000;
  if (/million|\bmn\b/.test(u)) return n * 1_000_000;
  return n;
}

function inferAssetType(name: string, extra = ''): string {
  const h = `${name} ${extra}`.toLowerCase();
  if (/\bland|parcel|plot\b/.test(h)) return 'Land';
  if (/\btower|block\b/.test(h)) return 'Residential tower';
  if (/\bclubhouse|amenity\b/.test(h)) return 'Amenity';
  if (/\bpodium\b/.test(h)) return 'Podium';
  if (/\bwarehouse|shed\b/.test(h)) return 'Warehouse';
  if (/\boffice\b/.test(h)) return 'Office';
  if (/\bhotel\b/.test(h)) return 'Hotel';
  if (/\bparking\b/.test(h)) return 'Parking';
  if (/\binfra|road|utility\b/.test(h)) return 'Infrastructure';
  return extra.trim() || 'Asset';
}

/** Lower case, with every run of punctuation a single space, padded so a name is found only as whole words. */
export function plainWords(text: string): string {
  return ` ${text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()} `;
}

/**
 * The step a sentence names, by its own name or by the name of its stage,
 * with the words it was named by.
 *
 * A stage's name means the step a project enters it by: "move the project to
 * pre-construction" is Design, the first step of that stage, and never the
 * Mobilisation step, which carried that name before the stages were renamed.
 * Where one name sits inside another the longer one wins, so "under
 * construction" and "pre-construction" are the stages and not the
 * Construction step found inside the words.
 *
 * "Land" and "Completed" are ordinary words ("add the land parcel", "the
 * tower completed in 2019"), so they count as a stage only where the
 * sentence ends on them or calls them a stage.
 *
 * The words come back with the step for a reader that has to know the
 * sentence said nothing else: the chat goes to a stage only when the stage is
 * all that was named.
 */
export function stageNamed(text: string): { step: LifecycleStage; words: string } | undefined {
  const t = plainWords(text);
  const names: Array<{ name: string; step: LifecycleStage; common?: boolean }> = [
    ...STAGES.map((s) => ({ name: s.label, step: stageEntryStep(s.key), common: s.key === 'pre_development' || s.key === 'operations' })),
    ...LIFECYCLE_STAGES.flatMap((s) => [
      { name: s.label, step: s.key },
      { name: s.key.replaceAll('_', ' '), step: s.key },
    ]),
  ];
  let best: { step: LifecycleStage; words: string } | undefined;
  for (const { name, step, common } of names) {
    const plain = plainWords(name);
    const word = plain.trim();
    const said = common ? new RegExp(` (?:to|at|in|is) (?:the )?${word}(?: stage)? $| ${word} stage `).test(t) : t.includes(plain);
    // First found keeps a tie: the stages are listed first, so "pre construction" is the stage.
    if (said && (!best || word.length > best.words.length)) best = { step, words: word };
  }
  return best;
}

/** The step a sentence names. See `stageNamed`. */
export function matchStage(text: string): LifecycleStage | undefined {
  return stageNamed(text)?.step;
}

function matchExistingAsset(project: DdProject, text: string) {
  const t = text.toLowerCase();
  return [...project.assets]
    .sort((a, b) => b.name.length - a.name.length)
    .find((a) => a.name.length >= 3 && t.includes(a.name.toLowerCase()));
}

function sameNumber(a: number | undefined, b: number): boolean {
  if (a == null) return false;
  return Math.abs(a - b) / Math.max(1, Math.abs(b)) < 0.01;
}

/**
 * Read a conversational turn as concrete add/edit work.
 * Returns cards; the caller decides whether to auto-commit (imperative) or wait for approve.
 */
export function interpretConversation(project: DdProject, question: string, actor = 'operator'): {
  proposals: ChatProposal[];
  imperative: boolean;
} {
  ensureProjectShape(project);
  const q = question.trim();
  // A question asks for nothing to be changed, and an instruction to accept or set aside is carried out as itself.
  // So does a sentence that asks to be shown something: "open the owner pack for September" names a place, and changes no owner.
  if (looksLikeInquiry(q) || LOOKS.test(q) || readInstruction(q)) {
    return { proposals: [], imperative: false };
  }

  const out: ChatProposal[] = [];
  const patch: PatchProjectInput = {};
  const patchBits: string[] = [];
  const owner = project.owner || actor;
  // Read off the person's own sentence: where the message is in hand, each card rests on their words, and the row or fact it waits beside says so.
  const said = saidInChat(chatInHand());
  const inWords = said ? { said } : {};

  const ownerHit = fieldStated(q, 'owner|dd lead|diligence lead|project lead', '[^.\\n]+');
  if (ownerHit) {
    const next = clipPhrase(ownerHit);
    if (next.length >= 2 && next.toLowerCase() !== (project.owner ?? '').toLowerCase()) {
      patch.owner = next;
      patchBits.push(`owner “${project.owner || 'blank'}” → “${next}”`);
    }
  }

  const developerHit = fieldStated(q, 'developer', '[^.\\n]+');
  if (developerHit) {
    const next = clipPhrase(developerHit);
    if (next.length >= 2 && next.toLowerCase() !== (project.developer ?? '').toLowerCase()) {
      patch.developer = next;
      patchBits.push(`developer “${project.developer || 'blank'}” → “${next}”`);
    }
  }

  const cityHit = fieldStated(q, 'city', '[A-Za-z .-]{2,40}');
  if (cityHit) {
    const next = clipPhrase(cityHit);
    if (next && next.toLowerCase() !== project.city.toLowerCase()) {
      patch.city = next;
      patchBits.push(`city “${project.city}” → “${next}”`);
    }
  }

  const addressHit = fieldStated(q, 'site address|address', '[^.\\n]+');
  if (addressHit) {
    const next = clipPhrase(addressHit);
    if (next.length >= 6 && next.toLowerCase() !== (project.siteAddress ?? '').toLowerCase()) {
      patch.siteAddress = next;
      patchBits.push('site address');
    }
  }

  const areaHit = q.match(
    /\b(land(?:\s+area)?|plot|site area|bua|built-?up(?:\s+area)?|saleable(?:\s+area)?)\b[^\d]{0,24}([\d,.]+)\s*(sq\.?\s*(?:ft|feet|yd|yards?)|sqft|sft|square\s+(?:feet|foot|yards?)|sq\.?\s*m|sqm|acres?|guntas?|cents?|ha|hectares?)?/i,
  );
  const acresOnly = !areaHit ? q.match(/\b([\d,.]+)\s*(acres?)\b/i) : null;
  const areaSource = areaHit ?? (acresOnly ? (['land', acresOnly[1], acresOnly[2]] as string[]) : null);
  if (areaSource) {
    const label = String(areaSource[1] ?? 'land').toLowerCase();
    const n = parseNumber(String(areaSource[2] ?? ''));
    const unit = areaSource[3];
    if (n != null) {
      const sqm = toSqm(n, unit);
      if (/bua|built/.test(label)) {
        if (!sameNumber(project.builtUpAreaSqm, sqm)) {
          patch.builtUpAreaSqm = sqm;
          patchBits.push(`built-up ${project.builtUpAreaSqm ?? 'blank'} → ${sqm} sqm`);
        }
      } else if (/saleable/.test(label)) {
        if (!sameNumber(project.saleableAreaSqm, sqm)) {
          patch.saleableAreaSqm = sqm;
          patchBits.push(`saleable ${project.saleableAreaSqm ?? 'blank'} → ${sqm} sqm`);
        }
      } else if (!sameNumber(project.landAreaSqm, sqm)) {
        patch.landAreaSqm = sqm;
        patchBits.push(`land ${project.landAreaSqm ?? 'blank'} → ${sqm} sqm`);
      }
    }
  }

  const budgetHit = q.match(/\bbudget\b[^\d]{0,20}([\d,.]+)\s*(cr|crore|crores|lakh|lakhs|million|mn|inr)?/i);
  if (budgetHit) {
    const n = parseNumber(budgetHit[1] ?? '');
    if (n != null) {
      const money = toMoney(n, budgetHit[2]);
      if (!sameNumber(project.budget, money)) {
        patch.budget = money;
        patchBits.push(`budget ${project.budget ?? 'blank'} → ${money.toLocaleString()}`);
      }
    }
  }

  if (patchBits.length) {
    out.push(
      proposal(
        'patch_project',
        `Update ${patchBits.map((b) => b.split(' ')[0]).join(', ')}`,
        patchBits.join('; ') + '.',
        'Patches the project record. Valuation, reports and the work pane read these fields live.',
        patch as Record<string, unknown>,
        actor,
        { citedNodeIds: [project.id], ...inWords },
      ),
    );
  }

  /*
   * "Add a risk: …", "add a note: …", "add evidence: …" name a register, not
   * an asset. The asset patterns below are loose on purpose — "add Tower D"
   * has to work — and so they used to read "a risk" and "a note" as asset
   * names and put both on the asset tree beside the risk they were meant to
   * log. A sentence that names a register is never an asset sentence.
   */
  const namesRegister = /\b(?:add|create|new|log|raise|record|open|request)\s+(?:an?\s+|the\s+)?(?:risks?|findings?|actions?|decisions?|evidence|notes?|reports?|documents?|files?|comments?|tasks?|to-?dos?|checks?|scopes?|drafts?|dd|assessments?|requests?)\b/i.test(q);
  const addAssetHit = namesRegister
    ? null
    : q.match(
        /\b(?:add|create|new)\s+(?:an?\s+)?(?:asset\s+)?(?:called\s+|named\s+)?["']?([A-Za-z0-9][A-Za-z0-9 ./-]{0,40}?)["']?(?:\s+as\s+(?:a\s+)?([A-Za-z ]{2,40}))?(?:\s+at\s+([A-Za-z /]+))?$/i,
      ) ?? q.match(/\badd\s+["']?([A-Za-z0-9][A-Za-z0-9 ./-]{1,40})["']?(?:\s*[—,-]\s*([A-Za-z ]{2,40}))?/i);
  if (addAssetHit) {
    const name = clipPhrase(addAssetHit[1] ?? '').replace(/^(?:an?|the)\s+/i, '');
    const type = inferAssetType(name, addAssetHit[2] ?? '');
    const stage = matchStage(addAssetHit[3] ?? q);
    const reserved = /^(?:risks?|findings?|actions?|decisions?|assets?|evidence|scopes?|reports?|drafts?|notes?|documents?|files?|checks?|tasks?)$/i;
    if (name.length >= 2 && !reserved.test(name) && !project.assets.some((a) => a.name.toLowerCase() === name.toLowerCase())) {
      out.push(
        proposal(
          'add_asset',
          `Add asset: ${name}`,
          `Chat named “${name}” as ${type.toLowerCase()}${stage ? ` at ${stageAndStep(stage)}` : ''}.`,
          'Creates the asset on the project tree. Later DDs can target it.',
          { name, assetType: type, currentStage: stage } satisfies CreateAssetInput,
          actor,
        ),
      );
    }
  }

  const renameHit = q.match(/\brename\s+(.+?)\s+to\s+(.+)/i);
  if (renameHit) {
    const from = matchExistingAsset(project, renameHit[1] ?? '');
    const next = clipPhrase(renameHit[2] ?? '');
    if (from && next && next.toLowerCase() !== from.name.toLowerCase()) {
      out.push(
        proposal(
          'patch_asset',
          `Rename ${from.name} → ${next}`,
          `Asset is currently “${from.name}”.`,
          'Renames the asset everywhere it is linked.',
          { assetId: from.id, name: next },
          actor,
          { citedNodeIds: [from.id] },
        ),
      );
    }
  }

  const responsibleHit = q.match(/\bresponsible(?:\s+for)?\b.{0,24}(?:is|to|:)\s+([^.\n]+)/i)
    ?? q.match(/\b([A-Za-z0-9][A-Za-z0-9 ./-]{1,40})\b.{0,12}\b(?:lead|engineer|owner)\b(?:\s+is|\s+to|:)\s+([^.\n]+)/i);
  if (responsibleHit) {
    const asset = matchExistingAsset(project, q);
    const person = clipPhrase(responsibleHit[responsibleHit.length - 1] ?? '');
    if (asset && person.length >= 2 && person.toLowerCase() !== (asset.responsible ?? '').toLowerCase()) {
      out.push(
        proposal(
          'patch_asset',
          `Set ${asset.name} responsible to ${person}`,
          `${asset.name} responsible is currently “${asset.responsible || 'blank'}”.`,
          'Patches the asset record.',
          { assetId: asset.id, responsible: person },
          actor,
          { citedNodeIds: [asset.id] },
        ),
      );
    }
  }

  const stage = matchStage(q);
  const stagedAsset = matchExistingAsset(project, q);
  // Asking to be shown a stage is looking at it. Looking moves nothing, so it proposes nothing. Read by the reader of places, so the two cannot differ.
  const looking = Boolean(shownWords(q));
  if (stage && !looking && /\b(stage|now|move|moved|at|to)\b/i.test(q)) {
    if (stagedAsset && stagedAsset.currentStage !== stage) {
      out.push(
        proposal(
          'change_stage',
          `Move ${stagedAsset.name} to ${stageAndStep(stage)}`,
          `Currently ${stageAndStep(stagedAsset.currentStage)}.`,
          'Writes a stage history row on the asset.',
          { subject: 'asset', assetId: stagedAsset.id, stage, reason: q.slice(0, 180) },
          actor,
          { citedNodeIds: [stagedAsset.id] },
        ),
      );
    } else if (!stagedAsset && project.currentStage !== stage && /\bproject\b/i.test(q)) {
      out.push(
        proposal(
          'change_stage',
          `Move project to ${stageAndStep(stage)}`,
          `Currently ${stageAndStep(project.currentStage)}.`,
          'Writes a stage history row on the project.',
          { subject: 'project', stage, reason: q.slice(0, 180) },
          actor,
          { citedNodeIds: [project.id] },
        ),
      );
    }
  }

  const findingHit = q.match(/\b(?:add|raise|log|record)\s+(?:a\s+)?finding[:\s]+(.{8,180})/i);
  if (findingHit) {
    const title = clipPhrase(findingHit[1] ?? '').slice(0, 160);
    const severity = /\bcritical\b/i.test(q) ? 'critical' : /\bhigh\b/i.test(q) ? 'high' : 'medium';
    const discipline: ScopeKey = /\blegal|title\b/i.test(q) ? 'legal' : /\bhse|safety|fire\b/i.test(q) ? 'hse' : 'technical';
    out.push(
      proposal(
        'add_finding',
        `Log finding: ${title}`,
        `Severity ${severity}, discipline ${SCOPE_LABEL[discipline]}. No evidence is linked yet.`,
        'Creates an open finding on the register. Attach proof afterwards.',
        { title, description: q, severity, discipline, owner } satisfies CreateFindingInput,
        actor,
        inWords,
      ),
    );
  }

  const actionHit = q.match(/\b(?:add|open|create)\s+(?:an?\s+)?action[:\s]+(.{8,180})/i);
  if (actionHit) {
    const title = clipPhrase(actionHit[1] ?? '').slice(0, 160);
    out.push(
      proposal(
        'add_action',
        `Add action: ${title}`,
        'Opened from chat. Owner defaults to the project lead.',
        'Creates an open action on the register.',
        { title, kind: 'clarification', owner, priority: 'medium', description: q } satisfies CreateActionInput,
        actor,
        inWords,
      ),
    );
  }

  /*
   * "Add evidence: survey sketch", "request the occupancy certificate" — a
   * document the file needs and does not have. It goes on the evidence
   * register as REQUESTED, which is what makes it count as a gap and what the
   * upload matcher looks for when the document later arrives.
   */
  const evidenceHit =
    q.match(/\b(?:add|log|record|create)\s+(?:an?\s+)?(?:evidence|document)(?:\s+request)?\s*[:\-–]\s*(.{3,160})/i)
    ?? q.match(/\b(?:add|log|record|create)\s+(?:an?\s+)?evidence\s+request\s+(?:for\s+)?(.{3,160})/i)
    ?? q.match(/\brequest\s+(?:the\s+|an?\s+)?(.{3,120}?)(?:\s+from\s+.+)?$/i);
  if (evidenceHit && !findingHit && !actionHit) {
    const title = clipPhrase(evidenceHit[1] ?? '').replace(/^(?:the|an?)\s+/i, '');
    const label = title.charAt(0).toUpperCase() + title.slice(1);
    const existing = project.evidence.find((e) => e.title.toLowerCase() === label.toLowerCase());
    if (label.length >= 3 && !existing) {
      out.push(
        proposal(
          'file_evidence',
          `Request: ${label}`,
          'Goes on the evidence register as requested — a gap until the document arrives. Drop it into the chat when it does.',
          'Adds a requested row to the evidence register.',
          { title: label, kind: 'document', status: 'requested', source: 'chat_request', description: q.slice(0, 300) },
          actor,
        ),
      );
    }
  }

  const riskHit = q.match(/\b(?:add|raise|log|record)\s+(?:an?\s+)?risk[:\s]+(.{8,180})/i);
  if (riskHit) {
    const title = clipPhrase(riskHit[1] ?? '').slice(0, 160);
    out.push(
      proposal(
        'add_risk',
        `Log risk: ${title}`,
        'Opened from chat. Probability possible, impact 3 until you edit it.',
        'Creates an open risk on the register.',
        {
          title,
          category: 'operational',
          cause: q,
          impactType: 'operational',
          probability: 'possible',
          impactScore: 3,
          materiality: 'medium',
          owner,
        } satisfies CreateRiskInput,
        actor,
        inWords,
      ),
    );
  }

  const decisionHit = q.match(/\b(?:add|record|log)\s+(?:a\s+)?decision[:\s]+(.{8,180})/i);
  if (decisionHit) {
    const title = clipPhrase(decisionHit[1] ?? '').slice(0, 160);
    out.push(
      proposal(
        'add_decision',
        `Record decision: ${title}`,
        'Opened from chat as proposed. Decision-maker defaults to the project lead.',
        'Creates a proposed decision on the register.',
        {
          title,
          decisionType: 'proceed',
          decisionMaker: owner,
          rationale: q,
          status: 'proposed',
        } satisfies CreateDecisionInput,
        actor,
        inWords,
      ),
    );
  }

  /*
   * "I have the encumbrance certificate": a paper the file is waiting for,
   * said to have arrived. It is read only when the whole sentence says that
   * and nothing else: the person or the firm has it, got it or received it,
   * the paper is named by its title as whole words, and at most "now" or
   * "today" follows.
   *
   * Found anywhere in a sentence, the same words marked a paper received
   * that was needed ("we need to have the OC by June"), promised ("the seller
   * will have the OC next month"), applied for ("we have filed the OC
   * application") or not there at all ("nobody has received the OC"). Found
   * as letters, "I have the documents now" marked the OC received, because
   * "documents" holds "oc". It still only raises a card for a person to
   * accept.
   */
  if (!asksAQuestion(q)) {
    const said = wordsOf(q).join(' ');
    const gaps = project.evidence.filter((e) => e.status === 'expected' || e.status === 'missing' || e.status === 'requested');
    const hit = gaps.find((g) => {
      const title = wordsOf(g.title).join(' ');
      return (
        Boolean(title)
        && new RegExp(`^(?:(?:i|we) (?:have received|have got|have|got|received)|(?:ive|weve) (?:got|received)) (?:(?:the|a|an|our|my) )?${title}(?: (?:now|today))?$`, 'u').test(said)
      );
    });
    if (hit) {
      out.push(
        proposal(
          'file_evidence',
          `Mark “${hit.title}” received`,
          `It is currently ${hit.status}. Chat says it has arrived.`,
          'Marks the expected item received. Attach the file in chat if you have the bytes.',
          { evidenceId: hit.id, title: hit.title },
          actor,
          { citedEvidenceIds: [hit.id] },
        ),
      );
    }
  }

  const startDd = startDdFromQuestion(project, q, actor);
  if (startDd && !isImperative(q) && /\b(should|need|recommend|suggest)\b/i.test(q)) {
    out.push(startDd);
  }

  return { proposals: out, imperative: isImperative(q) && out.length > 0 };
}

/** A change to a row already on a register, as a `patch_record` card carries it. */
export interface RecordChange {
  register: 'finding' | 'action' | 'risk' | 'milestone';
  recordId: string;
  severity?: FindingRecord['severity'];
  status?: string;
  /** On a milestone: how far along it was, and the day that reading is of. */
  percent?: number;
  on?: string;
  /** On a finding, an action or a risk: who it is given to, as a person is named on the row. */
  owner?: string;
  /** Who held it when the change was suggested; empty for nobody. Accepted only while that still stands. */
  ownerWas?: string;
}

const sameOwner = (a: string | undefined, b: string | undefined): boolean => (a ?? '').trim().toLowerCase().replace(/\s+/g, ' ') === (b ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/**
 * Give a row to the person a change names, the way a person assigns it on
 * the register (`assignOwner`). Refused where somebody else was given it
 * since the change was suggested: accepting it then would undo their choice
 * without anybody seeing it.
 */
function changeOwner(project: DdProject, change: RecordChange, actor: string): string {
  const rows: Array<{ id: string; owner?: string }> = change.register === 'finding' ? project.findings : change.register === 'action' ? project.actions : project.risks;
  const row = rows.find((held) => held.id === change.recordId);
  if (!row) throw new Error(`That ${change.register} is no longer on the register.`);
  const owner = (change.owner ?? '').trim();
  if (!owner) throw new Error('That change names nobody to give it to.');
  // Held by that person already, the same change made twice: nothing to do, and nothing to refuse.
  if (sameOwner(row.owner, owner)) return row.id;
  if (change.ownerWas !== undefined && !sameOwner(row.owner, change.ownerWas)) {
    throw new Error(`Somebody else was given this ${change.register} since. Set this aside, and assign it again if it is still wanted.`);
  }
  return assignOwner(project, row.id, owner, actor).id;
}

/**
 * A change to a row on a register, said in the chat, as a card that waits on
 * that register: "Grade “Encroachment” critical (was high)", "Close action
 * “Get the EC”". It rests on the person's own words where a message is in
 * hand, and nothing changes until a person accepts it on the register.
 */
export function recordChangeProposal(record: { id: string; title: string; severity?: string }, change: Omit<RecordChange, 'recordId'>, actor: string, given?: ChatSaid): ChatProposal {
  const said = given ?? saidInChat(chatInHand());
  const name = `“${record.title}”`;
  const title = change.register === 'milestone'
    ? `${name} at ${change.percent}% on ${daySaid(change.on)}`
    : change.severity
    ? `Grade ${name} ${change.severity}${record.severity ? ` (was ${record.severity})` : ''}`
    : change.register === 'risk'
      ? `Mark risk ${name} ${change.status}`
      : `Close ${change.register} ${name}`;
  return proposal(
    'patch_record',
    title,
    'Said in the chat.',
    change.register === 'milestone' ? 'Adds the reading to the milestone on the progress board when a person accepts this.' : `Changes the ${change.register} on its register when a person accepts this.`,
    { ...change, recordId: record.id } satisfies RecordChange as unknown as Record<string, unknown>,
    actor,
    { citedNodeIds: [record.id], ...(said ? { said } : {}) },
  );
}

/* ==================================================================== */
/* A reading or a defect, stated in the chat                             */
/* ==================================================================== */

/** Words that put a reading in the future or deny it: "should be 60% done by December", "is not finished". Such a sentence states no reading. */
const NOT_A_READING = /\b(?:not|never|yet to|will|shall|should|would|could|planned|plan|expected|expect|scheduled|due|target\w*|going to|to be|by when|if)\b|n['’]t\b/i;
const PERCENT_SAID = /(\d{1,3}(?:\.\d+)?)\s*(?:%|percent\b|per\s*cent\b)/i;
const DONE_SAID = /\b(?:done|complete|completed|finished|topped out|cast)\b/i;

/**
 * A milestone's reading in what a person says: the milestone named by its
 * own name as whole words, how far along (a percent, or done, complete or
 * finished for 100%), and the day it is of (a day the words say, else today
 * in India). Undefined for a question, for a sentence that puts the reading
 * in the future or denies it, for a day still to come, and where no
 * milestone on the progress board is named.
 */
export function readingStated(project: DdProject, text: string, now: Date = new Date()): { milestone: { id: string; name: string }; percent: number; on: string } | undefined {
  const q = text.trim();
  if (!q || q.length > 220 || asksAQuestion(q) || /^(?:what|which|how|is|are|has|have|did|does|when|why)\b/i.test(q) || NOT_A_READING.test(q)) return undefined;
  const said = ` ${wordsOf(q).join(' ')} `;
  const milestone = [...(project.milestones ?? [])]
    .filter((held) => wordsOf(held.name).length && said.includes(` ${wordsOf(held.name).join(' ')} `))
    .sort((a, b) => b.name.length - a.name.length)[0];
  if (!milestone) return undefined;
  const pct = PERCENT_SAID.exec(q);
  const percent = pct ? Number(pct[1]) : DONE_SAID.test(q) ? 100 : undefined;
  if (percent === undefined || !Number.isFinite(percent) || percent < 0 || percent > 100) return undefined;
  // The day the words say, as a field reads one, looked for after the milestone's name; "today" and no day at all are today.
  const today = indiaToday(now);
  const tokens = q.replace(/[,;:]+(?=\s|$)/g, '').split(/\s+/);
  let on = today;
  for (let from = 0; from < tokens.length; from += 1) {
    let read: string | null = null;
    for (let to = Math.min(tokens.length, from + 3); to > from && !read; to -= 1) read = dayTyped(tokens.slice(from, to).join(' ').replace(/[.]+$/, ''));
    if (read) {
      on = read;
      break;
    }
    if (/^yesterday[.!]*$/i.test(tokens[from]!)) on = indiaToday(new Date(now.getTime() - 86_400_000));
  }
  if (on > today) return undefined;
  return { milestone: { id: milestone.id, name: milestone.name }, percent: Math.round(percent * 100) / 100, on };
}

/**
 * The reading a person stated, as a change that waits on the milestone's row
 * of Progress until a person accepts it, in their words. `said` where the
 * words are a part of a message a model quoted; otherwise the message in
 * hand.
 */
export function readingFromWords(project: DdProject, text: string, actor: string, now: Date = new Date(), said?: ChatSaid): ChatProposal | undefined {
  const reading = readingStated(project, text, now);
  if (!reading) return undefined;
  return recordChangeProposal({ id: reading.milestone.id, title: reading.milestone.name }, { register: 'milestone', percent: reading.percent, on: reading.on }, actor, said);
}

/** A severity as a person says it, each to the register's own: "treat it as critical", "a major defect", "high severity". */
const SEVERITY_SAID: ReadonlyArray<[RegExp, FindingRecord['severity']]> = [
  [/critical/, 'critical'],
  [/high|major|serious|severe/, 'high'],
  [/medium|moderate/, 'medium'],
  [/low|minor/, 'low'],
];
const SEVERITY_WORDS = 'critical|high|major|serious|severe|medium|moderate|low|minor';
const SEVERITY_PHRASE = new RegExp(`\\b(?:as|it\\s+is|it'?s|this\\s+is|mark(?:ed)?|treat(?:ed)?|severity|priority|rate[ds]?|grade[ds]?|call it|log it)\\s+(?:it\\s+|this\\s+)?(?:as\\s+)?(?:an?\\s+)?(${SEVERITY_WORDS})\\b|\\b(${SEVERITY_WORDS})\\s+(?:severity|priority|defects?|issues?|problems?|findings?|observations?|concerns?)\\b`, 'i');
/** What was seen, by the verb that says it was: found, observed, noticed, or "there is a crack in …". */
const SEEN = /\b(?:found|observed|noticed|noted|spotted|detected|identified|saw|seen)\s+(?:that\s+)?(?:there\s+(?:is|are)\s+)?(.+)|\bthere\s+(?:is|are|was|were)\s+((?:an?\s+|some\s+)?(?:defects?|issues?|problems?|cracks?|cracking|leaks?|leakage|seepage|honeycombing|spalling|corrosion|settlement)\b.*)/i;

/**
 * A defect a person states with its severity, as the finding it is: what was
 * seen, in their words, and the severity they gave. Only a statement: a
 * question states nothing. Undefined where no severity is said, so "we found
 * the khata extract" is never a finding.
 */
export function findingStated(text: string): { title: string; severity: FindingRecord['severity']; discipline: ScopeKey } | undefined {
  const q = text.trim();
  if (!q || q.length > 300 || asksAQuestion(q) || /^(?:what|which|how|is|are|has|have|did|does|was|were|when|why|can|could|should)\b/i.test(q)) return undefined;
  const graded = SEVERITY_PHRASE.exec(q);
  const seen = SEEN.exec(q);
  if (!graded || !seen) return undefined;
  const word = (graded[1] ?? graded[2] ?? '').toLowerCase();
  const severity = SEVERITY_SAID.find(([test]) => test.test(word))?.[1];
  if (!severity) return undefined;
  // What was seen, up to where the severity is said: "honeycombing in column C4".
  const what = (seen[1] ?? seen[2] ?? '')
    .split(/[,;]|\s+[-–—]\s+|\.\s|\b(?:treat|mark|grade|rate|log|call|severity|priority|which is|it is|it's)\b/i)[0]!
    .replace(/[.!\s]+$/, '')
    .trim();
  if (what.length < 4) return undefined;
  const title = clipPhrase(what).slice(0, 160);
  const discipline: ScopeKey = /\blegal|title\b/i.test(q) ? 'legal' : /\bhse|safety|fire\b/i.test(q) ? 'hse' : 'technical';
  return { title: title.charAt(0).toUpperCase() + title.slice(1), severity, discipline };
}

/**
 * The defect a person stated, as a finding that waits as a suggested row of
 * the findings register, in their words. `said` where the words are a part
 * of a message a model quoted; otherwise the message in hand.
 */
export function findingFromWords(project: DdProject, text: string, actor: string, said?: ChatSaid): ChatProposal | undefined {
  const stated = findingStated(text);
  if (!stated) return undefined;
  const given = said ?? saidInChat(chatInHand());
  return proposal(
    'add_finding',
    `Log finding: ${stated.title}`,
    `Severity ${stated.severity}, discipline ${SCOPE_LABEL[stated.discipline]}. Said in the chat; no evidence is linked yet.`,
    'Creates an open finding on the register. Attach proof afterwards.',
    { title: stated.title, description: text.trim().slice(0, 1000), severity: stated.severity, discipline: stated.discipline, owner: project.owner || actor } satisfies CreateFindingInput,
    actor,
    given ? { said: given } : {},
  );
}

export function startDdFromQuestion(project: DdProject, question: string, actor: string): ChatProposal | undefined {
  const q = question.toLowerCase();
  if (!/\b(start|create|open|run)\b/.test(q) || !/\bdd\b|\bdue diligence\b|\bassessment\b/.test(q)) return undefined;
  const hit = DD_TYPE_DEFINITIONS.find((d) => d.key !== 'custom' && (q.includes(d.key.replaceAll('_', ' ')) || q.includes(d.label.toLowerCase())));
  if (!hit) return undefined;
  if (project.assessments.some((a) => a.ddType === hit.key && a.status !== 'archived')) return undefined;
  return proposal(
    'start_dd',
    `Start ${hit.label}`,
    hit.purpose,
    `Instantiates default scopes (${hit.defaultScopes.map((k) => SCOPE_LABEL[k]).join(', ')}) and seeds expected evidence.`,
    { ddType: hit.key as DdTypeKey, owner: project.owner || actor, targetType: 'project', name: hit.label } satisfies CreateAssessmentInput,
    actor,
  );
}
