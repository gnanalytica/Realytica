import { Router, type Request, type RequestHandler, type Response } from 'express';
import { needs, principalOf } from '../auth/middleware';
import { fireAndForget } from '../flows/triggers';
import {
  gateWrites,
  redactResponses,
  requireArea,
  withinReach,
  workspaceOnly,
  workspaceWrites,
} from '../auth/project-guard';
import {
  WriteRefused,
  accessTo,
  mergeConversation,
  stampActor,
  assertMayWrite,
  assertWorkspaceWork,
  decidesFor,
  liveGrant,
  projectFor,
  viewFor,
} from '../auth/access';
import { RECORD_AS_OFFERED, actorOf as principalActor, reachesEveryProject, readDocumentTypes, soleFirm } from '@realytica/shared';
import multer from 'multer';
import { createHash, randomUUID } from 'node:crypto';
import {
  runState,
  describeRun,
  CHECK_DEFINITIONS,
  DD_TYPE_DEFINITIONS,
  LIFECYCLE_STAGES,
  PROJECT_ARCHETYPES,
  SCOPE_DEFINITIONS,
  addAction,
  addRequest,
  patchRequest,
  CAPTURE_PURPOSE_LABEL,
  captureConcerns,
  patchSiteVisit,
  recordPhotoObservation,
  unreadPhotographs,
  readSheetFit,
  sheetPlacements,
  visitCoverage,
  removeSheet,
  setActionCost,
  setValuationValuer,
  valuationRule8,
  setAttachmentCapture,
  setSheetControlPoints,
  type CaptureFacts,
  type CapturePurpose,
  addAsset,
  addDecision,
  addEvidence,
  addFinding,
  addSheet,
  addSiteVisit,
  classifyFinding,
  CAPTURE_PURPOSES,
  addRisk,
  attachEvidenceFile,
  buildProjectGraph,
  changeStage,
  changesSincePrevious,
  commitAiDraft,
  createAssessment,
  createProject,
  createValuationRun,
  generateReport,
  linkFindingAcross,
  patchProject,
  patchRecordStatus,
  proposeAiDrafts,
  recordCheckResult,
  refreshProjectDerived,
  checkFieldReading,
  checkFieldsShown,
  fieldCatalogFor,
  snoozeNeed,
  openPeriod,
  issuePeriod,
  revisePeriod,
  setPeriodReason,
  issueSheetPeriod,
  reviseSheetPeriod,
  startSheetPeriod,
  setSheetPeriodReason,
  periodOfKey,
  findCheck,
  recordCheckFields,
  SHARED_FN,
  FieldRefused,
  checkHolding,
  acceptAllFromPaper,
  addFieldRecord,
  decideField,
  departmentRole,
  fieldFunctionsInReach,
  fieldsInReach,
  fieldSourceInReach,
  functionReportTemplate,
  projectView,
  reportTemplateInReach,
  type GeneratedReport,
  type ReportBoundSource,
  fieldSet,
  removeFieldRecord,
  removeParty,
  renameParty,
  mergeParties,
  roleCanEdit,
  setFieldValues,
  setSectionNotApplicable,
  setSituation,
  type FieldValueDecision,
  type FieldWriteOptions,
  type NaReason,
  detachReportBlock,
  editReportBlock,
  insertReportBlock,
  issueReport,
  setReportBlockState,
  moveReportBlock,
  reattachReportBlock,
  removeReportBlock,
  reportDrift,
  retuneReportBlock,
  reviewAiDraft,
  runProjectOrchestrator,
  setAssessmentStatus,
  setValuationSignOff,
  snapshotCapabilities,
  toDashboard,
  toProjectSummary,
  updateEvidenceStatus,
  ADMIN_ONLY_PROPOSALS,
  applyProjectChat,
  can,
  commitChatProposal,
  acceptWaiting,
  assertMayDecideCheck,
  decideCheckFields,
  DecisionRefused,
  departmentOfCheck,
  pickCheckValue,
  recordAuditEvent,
  reviewFacts,
  keepReadings,
  landIngestFile,
  setAsideWaiting,
  assignOwner,
  applyProjectAgentTurn,
  chatTurnId,
  chatWaiting,
  chatAcceptedSaid,
  type ChatAccepted,
  PHOTO_NOTE_MOST,
  setPhotoNote,
  chatPlaceFrom,
  CHOICE_SENTENCE,
  NOTHING_ACCEPTED,
  NOTHING_SET_ASIDE,
  MEMORY_ANSWER,
  MEMORY_LINT,
  MEETINGS_LISTED,
  MEETING_NOTES,
  STATUS_REPORT,
  PLAN_SAID,
  PLAN_STEP,
  UNDO_SAID,
  asksToUndo,
  lastUndoable,
  planChoices,
  planCountSaid,
  NOTHING_TO_READ,
  meetingShown,
  chatSessions,
  clearProjectConversation,
  renameChatSession,
  extractReadableExcerpt,
  projectToIdentity,
  screenProject,
  acceptValueOffers,
  ensureValueChecks,
  comparableSearchIsFresh,
  setAsideValueOffers,
  wantsDeterministicProjectChat,
  plural,
  proposedFacts,
  linkRecordIds,
  memAsksForLint,
  memAsksMemory,
  CHAT_NOT_ANSWERED,
  asksForMissing,
  chatQuestionAsked,
  memContextText,
  memLintLine,
  memSaidUnder,
  memTagsPrinted,
  memUnderAnswer,
  memoryFacts,
  PAPER_WORDS,
  paperWordsAnswer,
  paperWordsAsked,
  saidInPassing,
  unansweredReason,
  failureCause,
  noteProjectEdit,
  CHECK_RESULT_LABEL,
  clampGraphHops,
  projectGraphOf,
  retrieveProjectNeighbourhood,
  traceProjectNode,
  validateProjectGraph,
  withheldAnswer,
  withheldBriefing,
  type ChatIngestFile,
  type ChatPlace,
  type ReadingStreamEvent,
  type DdProject,
  type MemAsk,
  type MemSaid,
  type MeetingGiven,
  type ProjectChatResult,
  type ProjectChatTurn,
  type ProjectView,
  type ProjectGraphEdge,
  type ProjectGraphNode,
  type SittingRef,
  type AgentStep,
} from '@realytica/shared';
import {
  agentCapability,
  describeError,
  enrichIngestWithDocumentIntelligence,
  runPhotoIntelligence,
  extractFactsFromProject,
  recallForProject,
  renderMemoryForPrompt,
  runProjectChat,
  runProjectOrchestratorAgent,
} from '@realytica/agents';
import { readExifCapture } from '../exif';
import { reviewCard } from '../proposal-review';

/**
 * A hard ceiling on one read request.
 *
 * A site visit produces forty photographs and each read is a vision call, so
 * an unbounded run is a bill nobody agreed to. Twelve is roughly one visit's
 * worth of the shots that matter; a caller with more asks again, which is a
 * decision they take with the first bill in front of them.
 */
const PHOTO_READ_CAP = 12;
import { memoryCaseTenant, memoryReadableBy, memoryStore } from '../memory';
import { gatherChatSides, pullWebForProject } from '../project-chat-sides';
import { ensureIdentitySiteContext, projectSiteQuery, refreshSiteContextIfMoved } from '../site-context';
import { beginRun, listRuns } from '../runs/journal';
import { finishAfterReply, startBackgroundRun } from '../runs/background';
import { documentDisposition, resolveServedType } from './document-file';
import { store } from '../store';
import { mergeModelReading, needsModelReading, readIngestLocally } from '../documents/intake';
import { PAPERS_AT_ONCE, together } from '../documents/together';
import { droppedUnread, isNotReadYetCard, noteAsked, notReadYetCard, wasAsked } from '../documents/dropped';
import { droppedAnswer, droppedChoices, takenInSaid, unsureSaid, whatWasDropped, type Dropped } from '../documents/questionnaire-drop';
import { offerModelRowsOfPaper, offerRowsOfPaper, readCostPictures, rowsOfferedSaid } from '../documents/offers';
import type { ReadQuestionnaire } from '../documents/questionnaire-file';
import { wordsOfDocx } from '../documents/docx-outline';
import { capturedFrom, fileSitePhoto, readSitePhoto, takeVoiceNote, type DropCaptured } from '../documents/site-drop';
import { transcriptionCapability } from '@realytica/agents';
import { MODEL_READER_VERSION, isVoiceNote, type ChatProposal, type EvidenceRecord } from '@realytica/shared';
// The questionnaire's own calls, kept beside the reader's: a file dropped in the chat may be one.
import { DROPPED_WITHOUT_WORDS, addQuestionnaire, departmentDefinition, findQuestionnaire, meetingNotesFor as meetingNotesOf, questionnaireDepartment, suggestFromFile } from '@realytica/shared';
import { keepPageTexts, paperPassages } from '../documents/page-text';
import { confirmProposedType, correctProposedType, readOntoRegister, setAsideProposedType, type RegisterUpload } from '../documents/register-read';
import { asksAgain, filedDocumentsToRead, READ_FILED_REQUEST, REREAD_BUDGET_MS, rowsToRead, straightToModel } from '../documents/reread';
import { PROJECT_KEPT, removeProject } from '../project-removal';
import { storageAdapter } from '../storage';
import { documentKey } from '../storage/types';
import { UPLOAD_LIMITS, withSentFileName } from '../uploads';
import { projectSiteContextRouter } from './site-context';
import { projectPeopleRouter } from './project-people';
import { projectGisOverlayRouter } from './gis-overlay';
import { projectComparablesRouter } from './comparables';
import { projectWorkspaceRouter } from './workspace';
import { unblockerConfigured } from '../comparables/search';
import { graphAdapter } from '../graph';
import { PREVIEW_KEEPS_NO_GRAPH, graphAnsweredBy } from '../graph/preview';
import { MEMORY_LINT_WAIT_MS, inTime, memoryAnswer, memoryContext, memoryUnder } from '../graph/mem/context';
import { readLint } from '../graph/mem/read';
import { keepThought } from '../graph/mem/thought';
import { CHAT_MESSAGE_AT_MOST, heldFile, meetingAsk, meetingTurn, meetingWords, readDroppedNotes } from '../meetings';
import { planTurnFor, runPlan, stopPlan, type PlanReply, type PlanTurn } from '../runs/plan-run';
import { runPlanStep, type PlanSetting, type StepDone } from '../runs/plan-steps';
import { planCutShort, planOver, plansOf, readPlan, type PlanRun } from '../runs/plans';
import { asMessage, forgetTurnChanges, keepTurnChanges, recordBefore, undoTurn } from '../chat-changes';
import { outgoingAskedWritten } from './outgoing';
import { ingestOpenReferences, lookupShelf, shelfStatus } from '../reference/shelf-cache';
import {
  changeStageBodySchema,
  createActionBodySchema,
  createRequestBodySchema,
  patchRequestBodySchema,
  createAssessmentBodySchema,
  classifyFindingBodySchema,
  createAssetBodySchema,
  createDecisionBodySchema,
  createEvidenceBodySchema,
  createFindingBodySchema,
  createSheetBodySchema,
  setValuerBodySchema,
  createSiteVisitBodySchema,
  patchSiteVisitBodySchema,
  setActionCostBodySchema,
  setCaptureBodySchema,
  setControlPointsBodySchema,
  createProjectBodySchema,
  createRiskBodySchema,
  editReportBlockBodySchema,
  generateReportBodySchema,
  recordCheckFieldsBodySchema,
  setFieldValuesBodySchema,
  decideFieldBodySchema,
  acceptPaperFieldsBodySchema,
  fieldRecordBodySchema,
  partyCorrectionBodySchema,
  situationBodySchema,
  sectionNaBodySchema,
  snoozeNeedBodySchema,
  fieldPeriodBodySchema,
  insertReportBlockBodySchema,
  moveReportBlockBodySchema,
  retuneReportBlockBodySchema,
  linkFindingBodySchema,
  bulkEvidenceStatusBodySchema,
  patchEvidenceBodySchema,
  patchProjectBodySchema,
  assignBodySchema,
  patchStatusBodySchema,
  patchValuationBodySchema,
  valueOffersBodySchema,
  chatPlaceSchema,
  projectChatBodySchema,
  renameChatBodySchema,
  projectChatProposalBodySchema,
  correctDocumentTypeBodySchema,
  factReviewBodySchema,
  fieldDecisionBodySchema,
  fieldPickBodySchema,
  waitingAcceptBodySchema,
  projectOrchestrateBodySchema,
  proposeDraftsBodySchema,
  recordCheckBodySchema,
  reviewDraftBodySchema,
} from '../project-schemas';

function projects(): DdProject[] {
  if (!store.data.projects) store.data.projects = [];
  return store.data.projects;
}

/**
 * Everything this workspace can see.
 *
 * A project written before tenancy has no `tenantId`; on a deployment with
 * one workspace it is that one's (`soleFirm`), and a second workspace is made
 * only after every such project has been given the first. Adoption happens on
 * first read rather than in a migration script so a store restored from a
 * backup is repaired the same way.
 */
function visible(tenantId: string): DdProject[] {
  const sole = soleFirm(store.data.tenants);
  return projects().filter((p) => (p.tenantId ?? sole) === tenantId);
}

export function findProject(id: string): DdProject | undefined {
  return projects().find((p) => p.id === id);
}

/**
 * A chat message's request is carried out with a mark of its own in scope,
 * so that what it writes to the trail and the cards it raises are told from
 * other work done on the project while it runs (`chat-changes.ts`). It goes
 * after the upload is taken in, where there is one: the reading of a
 * request's body keeps no scope.
 */
const asChatMessage: RequestHandler = (req, _res, next) => asMessage(findProject(req.params.projectId ?? ''), next);

/**
 * Who is doing this, for the audit trail.
 *
 * Reads the verified principal, never the request body. The old version took
 * `body.actor` on trust, which meant the trail recorded whatever the client
 * typed — so it could be anybody, and on a shared deployment it would have
 * been. There is no way to pass an actor in any more, and that is the point.
 */
function actorOf(req: Request): string {
  return principalActor(principalOf(req));
}

function fail(res: { status: (n: number) => { json: (b: unknown) => void } }, err: unknown, fallback = 'Request failed') {
  if (err instanceof WriteRefused) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  // Not a lead or signer where the value belongs. The refusal says which department, and they can see what they asked about, so it is a 403.
  if (err instanceof DecisionRefused) {
    res.status(403).json({ error: err.message });
    return;
  }
  const message = err instanceof Error ? err.message : fallback;
  const notFound = /not found/i.test(message);
  res.status(notFound ? 404 : 400).json({ error: message });
}

export const librariesRouter = Router();

librariesRouter.get('/', (_req, res) => {
  res.json({
    projectArchetypes: PROJECT_ARCHETYPES,
    lifecycleStages: LIFECYCLE_STAGES,
    scopes: SCOPE_DEFINITIONS,
    ddTypes: DD_TYPE_DEFINITIONS,
    checks: CHECK_DEFINITIONS,
  });
});

librariesRouter.get('/references', async (req, res) => {
  const query = typeof req.query.q === 'string' ? req.query.q : '';
  const found = await lookupShelf(query);
  res.json({
    standing: 'reference_not_evidence',
    query,
    hits: found.hits,
    text: found.text,
    shelf: await shelfStatus(),
  });
});

librariesRouter.post('/references/ingest', async (req, res) => {
  const force = Boolean((req.body as { force?: unknown } | undefined)?.force);
  const result = await ingestOpenReferences({ force });
  res.json({
    standing: 'reference_not_evidence',
    fetched: result.fetched,
    failed: result.failed,
    skipped: result.skipped,
    entries: result.entries.map((e) => ({
      workId: e.workId,
      ok: e.ok,
      bytes: e.bytes,
      textChars: e.textChars,
      passages: e.passages.length,
      error: e.error,
    })),
    shelf: await shelfStatus(),
  });
});

export const projectsRouter = Router();

/**
 * Reading is any member's business; changing something is not.
 *
 * Gated by method on the router rather than per handler, because the
 * alternative is fifty-eight separate decisions and the one somebody forgets
 * is a route that silently lets a viewer write.
 */
projectsRouter.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  needs('write')(req, res, next);
});

/**
 * The tenancy gate.
 *
 * Express runs this for every route on this router that names `:projectId`,
 * before the handler — so a route added later is scoped by construction
 * rather than by whoever writes it remembering to check. That is the whole
 * reason it is here and not repeated in forty handlers.
 *
 * A project in another workspace is a 404, not a 403. A 403 would confirm the
 * project exists, which is exactly the fact a stranger is probing for.
 */
projectsRouter.param('projectId', (req, res, next, projectId: string) => {
  const project = findProject(projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  // Adopt a project written before tenancy into the deployment's only workspace.
  const sole = soleFirm(store.data.tenants);
  if (!project.tenantId && sole) project.tenantId = sole;

  // Wrong workspace, or a collaborator who was never put on this project —
  // both are 404. Either way there is nothing here for them, and saying which
  // it is would answer the question they were asking.
  if (!accessTo(req, project).ok) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  next();
});
/*
 * What a collaborator may reach on a project they are on.
 *
 * Mounted by path rather than checked per handler, because a check per handler
 * is a decision per handler and the one somebody forgets is a leak. Order
 * matters: these run before the routes below them.
 *
 * `redactResponses` covers the common shape — a project, or a record beside
 * one. The area gates below cover the routes that answer with an area
 * directly, where there is no project in the body to redact.
 */
projectsRouter.use('/:projectId', redactResponses);
projectsRouter.use('/:projectId', gateWrites);

projectsRouter.use('/:projectId/valuation', requireArea('valuation'));
projectsRouter.use('/:projectId/screen', requireArea('valuation'));
projectsRouter.use('/:projectId/value', requireArea('valuation'));
projectsRouter.use('/:projectId/comparables', requireArea('valuation'));
projectsRouter.use('/:projectId/reports', requireArea('reports'));
projectsRouter.use('/:projectId/decisions', requireArea('decisions'));
projectsRouter.use('/:projectId/visits', requireArea('site_record'));
projectsRouter.use('/:projectId/sheets', requireArea('site_record'));

// The workspace thinking aloud about the whole file. No area ticks these on.
projectsRouter.use('/:projectId/ai', workspaceOnly);
projectsRouter.use('/:projectId/orchestrate', workspaceOnly);
projectsRouter.use('/:projectId/capabilities', workspaceOnly);
projectsRouter.use('/:projectId/runs', workspaceOnly);
projectsRouter.use('/:projectId/graph/stored', workspaceOnly);
// Meetings are the firm's own: what was said in one is not shown to somebody working from a grant.
projectsRouter.use('/:projectId/meetings', workspaceOnly);
// So are plans: a plan works through the whole file.
projectsRouter.use('/:projectId/plans', workspaceOnly);

// Readable by anybody on the project, changeable only by the workspace: the
// shape of the file rather than the work inside it.
projectsRouter.use('/:projectId/assets', workspaceWrites);
projectsRouter.use('/:projectId/stage', workspaceWrites);
projectsRouter.use('/:projectId/assessments', workspaceWrites);
projectsRouter.use('/:projectId/requests', workspaceWrites);
projectsRouter.use('/:projectId/graph', workspaceWrites);

// Staffing the site. Who else is on a file, and on how much of it, is the
// workspace's business — a contractor does not get the roster.
projectsRouter.use('/:projectId/people', workspaceOnly, projectPeopleRouter);

projectsRouter.use('/:projectId/site-context', projectSiteContextRouter);
projectsRouter.use('/:projectId/gis-overlay', projectGisOverlayRouter);
projectsRouter.use('/:projectId/comparables', projectComparablesRouter);
// The departments: their writes, the site app's read, and the graph's answers.
projectsRouter.use('/:projectId', projectWorkspaceRouter);

projectsRouter.get('/', (req, res) => {
  const me = principalOf(req);
  // A collaborator's list is the projects they hold a live grant on, and the
  // summary is built from what they may see — otherwise a finding count would
  // report work they cannot open.
  const rows = reachesEveryProject(me.role)
    ? visible(me.tenantId).map(toProjectSummary)
    : visible(me.tenantId)
        .filter((p) => liveGrant(me.tenantId, p.id, me.email))
        .map((p) => toProjectSummary(projectFor(req, p)));
  res.json(rows.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
});

projectsRouter.post('/', async (req, res) => {
  const parsed = createProjectBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const me = principalOf(req);
  const project = createProject(parsed.data, store.nextProjectReference(), actorOf(req));
  project.tenantId = me.tenantId;
  projects().push(project);
  await rememberProject(project);
  await store.save();
  // After the save, so a flow that reads the project finds it on the file.
  // Fired and forgotten: a drawn automation must never be able to fail the
  // creation of a real project.
  fireAndForget('project_created', { tenantId: me.tenantId, project, actor: actorOf(req) });
  res.status(201).json(project);
});

projectsRouter.get('/:projectId', (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  refreshProjectDerived(project);
  res.json(project);
});

projectsRouter.patch('/:projectId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = patchProjectBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    // The one write on a bare `/:projectId`, so it cannot be mounted by path.
    assertWorkspaceWork(req, project, 'The details of the project');
  } catch (err) {
    fail(res, err);
    return;
  }
  const placeBefore = projectSiteQuery(project);
  patchProject(project, parsed.data, actorOf(req));
  await refreshSiteContextIfMoved(project, placeBefore, new Date().toISOString());
  await persistPaneWrite(req, project, 'Updated project details.', { citedNodeIds: [project.id] });
  res.json(project);
});

projectsRouter.get('/:projectId/dashboard', (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  refreshProjectDerived(project);
  // Counted on the caller's copy: how many checks an assessment has, and how many actions are open, are the whole file's to nobody working from a grant.
  res.json(toDashboard(projectFor(req, project)));
});

projectsRouter.get('/:projectId/runs', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  // State is derived at read time, never stored: a crashed writer cannot
  // record that it crashed, so "interrupted" is an inference from staleness.
  const now = new Date().toISOString();
  const runs = (await listRuns(project.id)).map((run) => ({
    ...run,
    state: runState(run, now),
    line: describeRun(run, now),
  }));
  res.json({ runs });
});

projectsRouter.get('/:projectId/runs/:runId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const run = (await listRuns(project.id)).find((row) => row.id === req.params.runId);
  if (!run) {
    res.status(404).json({ error: 'Run not found' });
    return;
  }
  const now = new Date().toISOString();
  res.json({ ...run, state: runState(run, now), line: describeRun(run, now) });
});

projectsRouter.get('/:projectId/graph', (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  refreshProjectDerived(project);
  // Built from the projection, not the file. The graph answers with nodes and
  // edges rather than a project, so the response redactor never sees it — and
  // a picture of the whole file is a better disclosure of it than the
  // registers are, because it shows what connects to what.
  const built = buildProjectGraph(projectFor(req, project));
  res.json({ ...built, adapter: graphAnsweredBy(graphAdapter) });
});

/**
 * The STORED graph, which is not the same as the one a rebuild produces.
 *
 * It carries the annotations — which exist nowhere else — and `asOf` answers
 * what the file looked like at an instant, neither of which a projection from
 * the current registers can give you. `/graph` above is the projection and is
 * always current; this is the record.
 */
projectsRouter.get('/:projectId/graph/stored', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const asOf = typeof req.query.asOf === 'string' ? req.query.asOf : undefined;
  let stored;
  try {
    stored = await graphAdapter.readProject(project.id, asOf);
  } catch (err) {
    res.status(503).json({ error: `The graph store did not answer: ${(err as Error).message}` });
    return;
  }
  if (!stored) {
    res.status(200).json({ graph: null, reason: 'not_indexed', adapter: graphAnsweredBy(graphAdapter) });
    return;
  }
  res.json({ graph: stored, adapter: graphAdapter.kind, asOf: asOf ?? null });
});

interface AnnotationBody {
  /** The node this is about. Must already be in the stored graph. */
  nodeId?: unknown;
  text?: unknown;
  /** Optional second node, to draw a link rather than leave a note. */
  linkedNodeId?: unknown;
}

/**
 * An analyst's note on a node, and the one thing in this graph a rebuild
 * cannot reproduce.
 *
 * Everything `buildProjectGraph` emits is derived: delete the store and it
 * comes back. A note does not — somebody looked at a check and wrote down why
 * it matters, and that judgement has no other home. So it is written with
 * `origin: 'authored'`, which is what makes a sync leave it alone, and a
 * failure to write it is a 503 rather than a 500: the note was not saved and
 * the caller still has it, so reporting success would lose the only copy.
 */
projectsRouter.post('/:projectId/graph/annotations', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }

  const body = req.body as AnnotationBody;
  const nodeId = typeof body.nodeId === 'string' ? body.nodeId.trim() : '';
  const text = typeof body.text === 'string' ? body.text.trim() : '';
  // The signed-in person, never a name the client sends: a note in the
  // graph is attributed, and an attribution anyone can type is not one.
  const author = actorOf(req);
  const linkedNodeId = typeof body.linkedNodeId === 'string' ? body.linkedNodeId.trim() : '';
  if (!nodeId || !text) {
    res.status(400).json({ error: 'nodeId and text are both required.' });
    return;
  }
  // Said before the lookup, which on a preview would report every node as missing.
  if (graphAdapter.detached) {
    res.status(503).json({ error: PREVIEW_KEEPS_NO_GRAPH });
    return;
  }

  let stored;
  try {
    stored = await graphAdapter.readProject(project.id);
  } catch (err) {
    res.status(503).json({ error: `The graph store did not answer: ${(err as Error).message}` });
    return;
  }
  // Checked against the STORED graph rather than a fresh projection, because
  // an annotation may legitimately hang off another annotation and those are
  // not in a projection. A note on a node that does not exist is the same
  // fabricated connection the projection refuses.
  const present = new Map((stored?.nodes ?? []).map((n) => [n.id, n]));
  if (!present.has(nodeId)) {
    res.status(400).json({ error: `No node "${nodeId}" in this file's graph.` });
    return;
  }
  if (linkedNodeId && !present.has(linkedNodeId)) {
    res.status(400).json({ error: `No node "${linkedNodeId}" in this file's graph.` });
    return;
  }

  const id = `ryt-note-${randomUUID()}`;
  const at = new Date().toISOString();
  const node: ProjectGraphNode = {
    id,
    kind: 'thought',
    layer: 'deliberation',
    // The whole point. This is the one thing in the graph a rebuild cannot
    // produce, so a sync must never touch it.
    origin: 'authored',
    label: text.slice(0, 120),
    detail: [author || null, at.slice(0, 10)].filter(Boolean).join(' · '),
  };
  const edges: ProjectGraphEdge[] = [
    { id: `${id}:cites:${nodeId}`, rel: 'cites', from: id, to: nodeId },
    ...(linkedNodeId ? [{ id: `${id}:cites:${linkedNodeId}`, rel: 'cites' as const, from: id, to: linkedNodeId }] : []),
  ];

  // The ontology is a real gate here, not a test assertion. A person drawing a
  // link by hand is exactly the case a closed vocabulary exists to constrain,
  // and the endpoint rules are what stop a note being stored as something a
  // finding could later be walked out of.
  const problems = validateProjectGraph({
    nodes: [...(stored?.nodes ?? []), node],
    edges,
  });
  if (problems.length > 0) {
    res.status(400).json({ error: problems.map((p) => p.reason).join('; ') });
    return;
  }

  try {
    await graphAdapter.appendProject(project.id, [node], edges);
  } catch (err) {
    res.status(503).json({ error: `The graph store did not accept the note: ${(err as Error).message}` });
    return;
  }
  res.status(201).json({ node, edges });
});

projectsRouter.get('/:projectId/graph/neighbourhood', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  refreshProjectDerived(project);
  const seen = projectFor(req, project);
  const query = typeof req.query.query === 'string' ? req.query.query : typeof req.query.q === 'string' ? req.query.q : '';
  const hops = clampGraphHops(Number(req.query.hops) || 2);
  const live = retrieveProjectNeighbourhood(seen, query, hops);
  if (live.seeds.length === 0) {
    res.json({
      query,
      hops,
      seeds: [],
      nodes: [],
      edges: [],
      source: 'live',
      adapter: graphAnsweredBy(graphAdapter),
      standing: 'this_file',
      error: query.trim() ? `Nothing in this file's graph matches "${query}".` : 'query is required.',
    });
    return;
  }
  let source: 'live' | 'journal' | 'neo4j' = 'live';
  let graph = live.graph;
  try {
    const stored = await graphAdapter.neighbourhood(
      project.id,
      live.seeds.map((s) => s.id),
      hops,
    );
    if (stored && stored.nodes.length > 0) {
      // The stored graph is the whole file's, including nodes for work this
      // reader cannot open. A k-hop walk is exactly how somebody would find
      // those, so it is cut back to what the projection contains — and the
      // live graph above is the floor, so a narrowed reader still gets an
      // answer rather than an empty one.
      const reachable = withinReach(req, project, stored);
      // The live graph, built from the projection, is the floor: a narrowed
      // reader whose stored neighbourhood was entirely withheld still gets the
      // answer their own scope supports rather than an empty one.
      if (reachable.nodes.length > 0) {
        graph = reachable;
        source = graphAdapter.kind;
      }
    }
  } catch {
    source = 'live';
  }
  res.json({
    query,
    hops,
    seeds: live.seeds.map((s) => ({ id: s.id, kind: s.kind, label: s.label })),
    nodes: graph.nodes,
    edges: graph.edges,
    source,
    adapter: graphAnsweredBy(graphAdapter),
    standing: 'this_file',
  });
});

projectsRouter.get('/:projectId/graph/trace/:nodeId', (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  refreshProjectDerived(project);
  const cone = traceProjectNode(projectGraphOf(projectFor(req, project)), req.params.nodeId);
  if (!cone) {
    res.status(404).json({ error: `No node "${req.params.nodeId}" in this file's graph.` });
    return;
  }
  res.json({ ...cone, standing: 'this_file', adapter: graphAnsweredBy(graphAdapter) });
});

projectsRouter.post('/:projectId/screen', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const actor = actorOf(req);
  const now = new Date().toISOString();

  /*
   * `?background=1` starts the work and returns the run id immediately. The
   * screen geocodes, screens and writes six registers; on a slow site-context
   * lookup that is long enough to be worth walking away from.
   */
  if (req.query.background === '1' || req.query.background === 'true') {
    const started = await startBackgroundRun(project.id, 'screen', { actor }, async (journal) => {
      const site = await ensureIdentitySiteContext(project, projectToIdentity(project), now);
      await journal.step('site_context', site ? 'Site context resolved.' : 'No mapping provider; screening without a pin.');
      const applied = screenProject(project, actor, now, site);
      await persistPaneWrite(req, project, 'Ran the project screen.');
      return `Verdict ${applied.snapshot.verdict}.`;
    });
    res.status(202).json({ ...started, pollUrl: `/api/projects/${project.id}/runs/${started.runId}` });
    return;
  }

  const journal = await beginRun(project.id, 'screen', { actor });
  try {
    const site = await ensureIdentitySiteContext(project, projectToIdentity(project), now);
    await journal.step('site_context', site ? 'Site context resolved.' : 'No mapping provider; screening without a pin.');
    const applied = screenProject(project, actor, now, site);
    await persistPaneWrite(req, project, 'Ran the project screen.');
    await journal.finish(`Verdict ${applied.snapshot.verdict}.`);
    res.status(201).json({ snapshot: applied.snapshot, reportId: applied.reportId, project });
  } catch (err) {
    await journal.fail(err instanceof Error ? err.message : String(err));
    throw err;
  }
});

projectsRouter.post('/:projectId/valuation', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const actor = actorOf(req);
  const run = createValuationRun(project, actor);
  await persistPaneWrite(req, project, 'Created a valuation run.');
  res.status(201).json(run);
});

/**
 * Value this property.
 *
 * Checks it against the state's title rules — the screen, minus the red flag
 * report it writes when run on its own — and makes sure there is a valuation
 * DD to record inputs on. The inputs themselves are offered on read, from
 * the file as it stands, so this hands the file back and the page fills them.
 */
projectsRouter.post('/:projectId/value', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const actor = actorOf(req);
  const now = new Date().toISOString();
  const journal = await beginRun(project.id, 'screen', { actor });
  try {
    const site = await ensureIdentitySiteContext(project, projectToIdentity(project), now);
    await journal.step('site_context', site ? 'Site context resolved.' : 'No mapping provider; screening without a pin.');
    const applied = screenProject(project, actor, now, site, { report: false });
    const started = ensureValueChecks(project, actor);
    await persistPaneWrite(req, project, started ? 'Checked the property and started its valuation DD.' : 'Checked the property for its valuation.');
    await journal.finish(`Verdict ${applied.snapshot.verdict}.`);
    // Whether the page should search the portals next: only when it can, and
    // not again within the week — every search is paid for.
    const comparableSearch = !unblockerConfigured() ? 'not_configured' : comparableSearchIsFresh(project) ? 'fresh' : 'due';
    res.status(201).json({ project, verdict: applied.snapshot.verdict, comparableSearch, ...(started ? { startedAssessmentId: started.id } : {}) });
  } catch (err) {
    await journal.fail(err instanceof Error ? err.message : String(err));
    throw err;
  }
});

/** Record the inputs a person accepted, and the valuation they give when asked to. Accepting is a lead's or signer's in Finance. */
projectsRouter.post('/:projectId/value/accept', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = valueOffersBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const actor = actorOf(req);
  let out: ReturnType<typeof acceptValueOffers>;
  try {
    out = acceptValueOffers(project, parsed.data.ids, actor, { mayDecide: decidesFor(req, project) });
  } catch (err) {
    fail(res, err);
    return;
  }
  const run = parsed.data.record && (out.applied.length > 0 || out.refused.length === 0) ? createValuationRun(project, actor) : undefined;
  const said = [
    out.applied.length ? `Recorded ${out.applied.length} value input${out.applied.length === 1 ? '' : 's'} from the file` : '',
    run ? 'recorded the valuation' : '',
  ].filter(Boolean);
  if (said.length) await persistPaneWrite(req, project, `${said.join(' and ')}.`, run ? { citedNodeIds: [run.id] } : undefined);
  res.json({ project, applied: out.applied.map((o) => o.id), refused: out.refused, ...(run ? { runId: run.id } : {}) });
});

/** Set offered inputs aside; they stay out until the file says something new. A lead's or signer's in Finance, as accepting them is. */
projectsRouter.post('/:projectId/value/set-aside', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = valueOffersBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  let n: number;
  try {
    n = setAsideValueOffers(project, parsed.data.ids, actorOf(req), { mayDecide: decidesFor(req, project) });
  } catch (err) {
    fail(res, err);
    return;
  }
  if (n) await persistPaneWrite(req, project, `Set aside ${n} offered value input${n === 1 ? '' : 's'}.`);
  res.json({ project, setAside: n });
});

projectsRouter.patch('/:projectId/valuation/:runId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = patchValuationBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const run = setValuationSignOff(project, req.params.runId, parsed.data.signOff, actorOf(req));
    await persistPaneWrite(req, project, `Updated valuation sign-off to ${parsed.data.signOff}.`);
    res.json(run);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.patch('/:projectId/valuation/:runId/valuer', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = setValuerBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const run = setValuationValuer(project, req.params.runId, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Recorded the valuer on this valuation.`, { citedNodeIds: [run.id] });
    res.json({ run, rule8: valuationRule8(run) });
  } catch (err) {
    fail(res, err);
  }
});

/** Which of the twelve Rule 8(3) items this run answers, computed fresh. */
projectsRouter.get('/:projectId/valuation/:runId/rule8', (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const run = project.valuationRuns.find((r) => r.id === req.params.runId);
  if (!run) {
    res.status(404).json({ error: 'Valuation run not found' });
    return;
  }
  res.json(valuationRule8(run));
});

projectsRouter.post('/:projectId/capabilities', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const runs = snapshotCapabilities(project, actorOf(req));
  await persistPaneWrite(req, project, 'Snapshot capabilities.');
  res.json(runs);
});

projectsRouter.post('/:projectId/ai/drafts', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = proposeDraftsBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const capability = agentCapability();
  const drafts = proposeAiDrafts(project, actorOf(req), 'rule');
  await persistPaneWrite(req, project, `Proposed ${drafts.length} AI draft(s).`);
  res.status(201).json({ drafts, agent: { available: capability.available, reason: capability.reason } });
});

projectsRouter.patch('/:projectId/ai/drafts/:draftId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = reviewDraftBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const draft = reviewAiDraft(project, req.params.draftId, parsed.data.status, parsed.data.reviewNote, actorOf(req));
    await persistPaneWrite(req, project, `Reviewed draft “${draft.title}” (${parsed.data.status}).`);
    res.json(draft);
  } catch (err) {
    fail(res, err);
  }
});

function beginNdjson(res: import('express').Response): {
  line: (payload: unknown) => void;
  clientGone: () => boolean;
} {
  res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('X-Accel-Buffering', 'no');
  let gone = false;
  res.on('close', () => {
    gone = true;
  });
  return {
    clientGone: () => gone,
    line: (payload: unknown) => {
      if (gone) return;
      res.write(`${JSON.stringify(payload)}\n`);
    },
  };
}

/** What a person is told of a message the chat's rules threw on. */
const TURN_FAILED = 'That message could not be carried out. Say it another way, or do it on the page.';

/**
 * A turn of the chat that threw, answered: the stream's own error line, and
 * the reply ends. Nothing more of the turn is done, so nothing of it is saved.
 * A throw left to escape an async handler ends the whole server, and with it
 * every other person's request.
 */
function turnFailed(res: Response, err: unknown): void {
  console.error('[chat] the rules threw on a message', err);
  if (res.writableEnded || res.destroyed) return;
  if (!res.headersSent) res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
  res.write(`${JSON.stringify({ type: 'error', error: TURN_FAILED })}\n`);
  res.end();
}

async function rememberProject(project: DdProject): Promise<void> {
  try {
    const facts = extractFactsFromProject(project, { now: new Date().toISOString() });
    if (facts.length) await memoryStore.assertMany(facts);
  } catch {
    /* memory must not block chat */
  }
}

async function persistPaneWrite(
  req: Request,
  project: DdProject,
  summary: string,
  extra?: { citedNodeIds?: string[]; citedEvidenceIds?: string[] },
): Promise<void> {
  const before = project.conversation.length;
  noteProjectEdit(project, summary, extra);
  // Every pane write leaves a turn in the thread. Naming its author here, in
  // the one place they are all written, is what lets a collaborator read back
  // their own work without reading the developer's.
  stampActor(project, before, actorOf(req));
  await rememberProject(project);
  await store.save();
}

/**
 * Say "you do not have access to that" rather than letting an empty register
 * read as a fact.
 *
 * Applied after the answer is composed, whichever path composed it, because
 * the failure it closes is not a leak — it is the opposite. A collaborator
 * asking what the site is worth, and being told there is no valuation on the
 * file when there is one, has been lied to by a system that thought it was
 * protecting something.
 */
function sayWhatIsMissing(seen: ProjectView, question: string, result: { assistantTurn: ProjectChatTurn }): void {
  const note = withheldAnswer(seen, question);
  if (!note) return;
  const text = result.assistantTurn.text.trim();
  result.assistantTurn.text = text ? `${note}\n\n${text}` : note;
}

/**
 * The replies the chat gives by rule that answer a question about the
 * record: a value read off the file, a record named and opened, where the
 * project stands, what comes next. Facts stand under these and no other. A
 * question asked back, a page opened, papers just filed, a draft made, a
 * portal named, a paper's own words, what memory says of itself: none is an
 * answer a fact of the record stands under.
 */
const ANSWERS_ABOUT_THE_RECORD = new Set(['answer_from_file', 'open_sitting', 'briefing', 'next_step', 'analyst_copilot']);

/** The replies that are about the project as a whole: where it stands, what comes next. */
const ABOUT_THE_WHOLE = new Set(['briefing', 'next_step', 'analyst_copilot']);

/**
 * Under an answer the chat gave by rule, where its facts stand.
 *
 * A rule answers from the record and says nothing of what waits: asked the
 * land area it gives the one on the project, and not the other one waiting
 * on a card. So the facts memory holds that the question is about are said
 * under the answer, by code, each with its tag: at most four, what waits
 * first, and nothing when memory holds nothing about the question. Done
 * here, once, where every such answer leaves, whichever rule gave it. Not
 * under a reply that carried out an instruction: that one says what was
 * done. Not under a greeting, a thank-you, or any reply that is not an
 * answer about the record: there is nothing there for a fact to bear on.
 * And not under a reply that says it is no answer to what was asked
 * (`unanswered`): where the file stands was not the question, so nothing the
 * question names is what the reply is about.
 */
async function sayWhereItStands(seen: ProjectView, ask: MemAsk, result: ProjectChatResult, unanswered?: string): Promise<void> {
  const names = (result.assistantTurn.toolCalls ?? []).map((call) => call.name);
  if (unanswered || !ask.question.trim() || saidInPassing(ask.question) || result.commands.length > 0 || !names.some((name) => ANSWERS_ABOUT_THE_RECORD.has(name))) return;
  const under = await memoryUnder(seen, ask, { whole: names.some((name) => ABOUT_THE_WHOLE.has(name)) }).catch(() => undefined);
  if (!under) return;
  const said = memSaidUnder(result.assistantTurn.text, under);
  result.assistantTurn.text = said.text;
  result.assistantTurn.restsOn = said.rests;
}

/**
 * Mark the turns this request wrote as belonging to one sitting.
 *
 * `applyProjectChat` returns the very objects it pushed onto the thread, so
 * stamping the result stamps what is stored. A client that does not send a
 * session id leaves them unstamped, and `chatSessions` groups those by the
 * silences between them instead — nothing breaks, the grouping is just
 * coarser.
 */
function stampSession(
  result: { userTurn: ProjectChatTurn; assistantTurn: ProjectChatTurn },
  sessionId?: string,
  also: { continues?: string; place?: ChatPlace } = {},
): void {
  for (const turn of [result.userTurn, result.assistantTurn]) {
    if (sessionId) turn.sessionId = sessionId;
    // A sitting carries on an earlier chat only as a sitting: with no id of its own there is nothing to join to it.
    if (sessionId && also.continues) turn.continues = also.continues;
    // Where the question was asked, kept with both halves of the exchange: the thread stays when the page changes.
    if (also.place) turn.place = also.place;
  }
}

/**
 * The sitting this person's turns are kept under.
 *
 * A sitting is one person's. Its id is minted by the page and sent with each
 * question, so an id that another person's turns already carry is not taken
 * as sent: this person's turns go under an id of their own, and nothing they
 * say is read into somebody else's chat. The same id comes back each time, so
 * their own turns still read as one sitting.
 */
function ownSitting(project: DdProject, sessionId: string | undefined, actor: string): string | undefined {
  if (!sessionId) return undefined;
  const taken = project.conversation.some((t) => t.sessionId === sessionId && t.actor !== undefined && t.actor !== actor);
  return taken ? `${sessionId}~${fingerprint(actor).slice(0, 8)}` : sessionId;
}

/**
 * The chat a page names by id, among the chats this person is in.
 *
 * The page names the chat on screen: their own sitting, or the earlier chat
 * it carries on (`liveChatId`), which may be a colleague's. That is the chat
 * when this person has said something in it, under its id or a sitting of
 * theirs within it. Otherwise the id is read as their own sitting
 * (`ownSitting`), so naming somebody else's chat finds none of it.
 */
function chatOnScreen(canvas: DdProject, project: DdProject, id: string, actor: string): string {
  const own = ownSitting(project, id, actor) ?? id;
  const chats = chatSessions(canvas.conversation);
  const theirs = (chatId: string) => chats.some((chat) => (chat.id === chatId || chat.turns.some((turn) => turn.sessionId === chatId)) && chat.turns.some((turn) => turn.actor === actor));
  if (own !== id && theirs(own)) return own;
  return theirs(id) ? id : own;
}

/**
 * The earlier chat a sitting carries on, when it is one this person can see.
 *
 * Asked of their own view of the thread, before this request adds to it. A
 * collaborator's view holds their own turns, so they cannot join a sitting to
 * the end of somebody else's chat by naming its id.
 */
function carriedChat(canvas: DdProject, id: string | undefined): string | undefined {
  return id && chatSessions(canvas.conversation).some((s) => s.id === id) ? id : undefined;
}

/** The place a multipart request sent, as the one field a form can carry it in. */
function placeFromForm(value: unknown): ChatPlace | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const parsed = chatPlaceSchema.safeParse(JSON.parse(value));
    return parsed.success ? chatPlaceFrom(parsed.data) : undefined;
  } catch {
    return undefined;
  }
}

function sittingFromBody(value: unknown): SittingRef | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const row = value as Record<string, unknown>;
  const sitting: SittingRef = {
    ddId: typeof row.ddId === 'string' ? row.ddId : undefined,
    scopeId: typeof row.scopeId === 'string' ? row.scopeId : undefined,
    checkId: typeof row.checkId === 'string' ? row.checkId : undefined,
  };
  if (!sitting.ddId && !sitting.scopeId && !sitting.checkId) return undefined;
  return sitting;
}

/**
 * The notes of a meeting kept on the file: its day, who was there, what was
 * proposed from the notes and where each of those stands, and the words
 * themselves, read back from where they are stored.
 */
projectsRouter.get('/:projectId/meetings/:meetingId/notes', async (req, res) => {
  const project = findProject(req.params.projectId);
  const meeting = project?.meetings?.find((held) => held.id === req.params.meetingId && !held.standing);
  if (!project || !meeting) {
    res.status(404).json({ error: 'Meeting not found' });
    return;
  }
  res.json({ meeting: meetingShown(project, meeting), text: (await meetingWords(project.id, meeting.file)) ?? '' });
});

/** A plan as the page draws it: its steps as they stand, whether its run was cut short, and what may be pressed. */
function planShown(run: PlanRun): { id: string; plan: PlanRun['plan']; cutShort: boolean; over: boolean; choices: ReturnType<typeof planChoices> } {
  const cutShort = planCutShort(run);
  // The mark of the go that is carrying it out is the runner's own, and is not sent to a page.
  const { runToken: _mark, ...plan } = run.plan;
  return { id: run.id, plan, cutShort, over: planOver(run), choices: planChoices(run.id, run.plan, cutShort) };
}

/** The plans on a project that are not over: shown, running or stopped. The newest first. */
projectsRouter.get('/:projectId/plans', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json({ plans: (await plansOf(project.id)).filter((run) => !planOver(run)).map(planShown) });
});

projectsRouter.get('/:projectId/plans/:planId', async (req, res) => {
  const project = findProject(req.params.projectId);
  const run = project ? await readPlan(project.id, req.params.planId) : undefined;
  if (!project || !run) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }
  res.json(planShown(run));
});

/**
 * Ask a running plan to stop. A route of its own, and not a message, because
 * the chat is busy with the very request that is running the plan. The run
 * reads this between steps and between the batches of a step, from whichever
 * instance it is on, and ends with what it did kept.
 */
projectsRouter.post('/:projectId/plans/:planId/stop', async (req, res) => {
  const project = findProject(req.params.projectId);
  const run = project ? await readPlan(project.id, req.params.planId) : undefined;
  if (!project || !run) {
    res.status(404).json({ error: 'Plan not found' });
    return;
  }
  // A run that is there hears it at its next look. One that has gone quiet is stopped where it stands, and ends if it is there after all (`stopPlan`).
  const next = run.plan.status === 'running' ? await stopPlan(project.id, run.id) : run;
  res.json(planShown(next ?? run));
});

/**
 * A turn of the chat that is about a plan: one shown, changed or cancelled;
 * one run, with each step said as it begins and the plan's last word at the
 * end; or one small step done at once.
 */
async function planTurn(
  req: Request,
  res: Response,
  project: DdProject,
  planned: PlanTurn,
  asked: { question: string; setting: PlanSetting; viewContext?: string; place?: ChatPlace; sessionId?: string; continues?: string },
): Promise<void> {
  refreshProjectDerived(project);
  const { line } = beginNdjson(res);
  const { setting } = asked;
  // A step of a plan that is running names the plan, so the page knows which one this request is carrying out.
  const step = (label: string, planId?: string): void =>
    line({ type: 'step', step: { id: randomUUID(), at: new Date().toISOString(), kind: 'tool_call', label, ...(planId ? { toolName: PLAN_STEP, detail: planId } : {}) } satisfies AgentStep });
  const say = (reply: Pick<PlanReply, 'text' | 'choices' | 'summary' | 'planId'>, tool: string, commands: string[] = []): ProjectChatResult => {
    const result = applyProjectChat(project, asked.question, { actor: setting.actor, mayDecide: setting.mayDecide, viewContext: asked.viewContext, place: asked.place, chat: setting.chat, reply: { text: reply.text, choices: reply.choices, tool, summary: reply.summary, commands } });
    if (reply.planId) result.assistantTurn.planId = reply.planId;
    stampSession(result, asked.sessionId, { continues: asked.continues, place: asked.place });
    return result;
  };
  const turnsBefore = project.conversation.length;
  const saved = async (): Promise<void> => {
    // The turns this request wrote are this person's.
    mergeConversation(project, project, setting.actor, turnsBefore);
    project.updatedAt = new Date().toISOString();
    await store.save();
  };

  if ('direct' in planned) {
    step(planned.direct.label);
    const before = project.conversation.length;
    const stood = recordBefore(project);
    let done: StepDone;
    try {
      done = await runPlanStep({ ...setting, step: planned.direct, mustEnd: async () => false, progress: async () => undefined, wrote: () => undefined });
    } catch (err) {
      done = { said: err instanceof Error ? err.message : 'That could not be done.', did: 0, complete: false };
    }
    // What the step itself left in the thread comes after the question it answers, and before what the chat says of it.
    const left = project.conversation.splice(before);
    // What the sentence asked for beside the step is said back, so nothing a person typed goes unanswered without a word.
    const beside = planned.unread?.length ? `\nNothing was done about: ${planned.unread.map((words) => `“${words}”`).join(', ')}.` : '';
    const result = say({ text: `${done.said}${beside}`, summary: planned.direct.label }, PLAN_STEP, done.did ? [planned.direct.label] : []);
    for (const turn of left) {
      if (!turn.sessionId && asked.sessionId) turn.sessionId = asked.sessionId;
      if (!turn.place && asked.place) turn.place = asked.place;
    }
    project.conversation.splice(project.conversation.length - 1, 0, ...left);
    // What the step changed is kept with the reply that says what it did.
    await keepTurnChanges(project, stood, result.assistantTurn);
    await saved();
    line({ type: 'result', ...result, project });
    res.end();
    return;
  }

  const result = say(planned.say, PLAN_SAID);
  await saved();
  if (!('run' in planned)) {
    line({ type: 'result', ...result, project });
    res.end();
    return;
  }
  const ended = await runPlan({ ...setting, planId: planned.run, token: planned.token, onStep: (label) => step(label, planned.run) });
  // The page is handed the plan's last word, and the project as the run left it.
  line({ type: 'result', ...result, ...(ended ? { assistantTurn: ended.closing, commands: [`Plan: ${planCountSaid(ended.run.plan)}`] } : {}), project });
  res.end();
}

/**
 * A turn of the chat that undoes a message: the one a pressed Undo names, or
 * for "undo" typed alone the last reply of this chat that changed something
 * and has not been undone. The undo is itself a message, in the chat the
 * person is in, and says what it put back.
 */
async function undoAsked(
  req: Request,
  res: Response,
  project: DdProject,
  asked: { question: string; turnId?: string; viewContext?: string; place?: ChatPlace; sessionId?: string; continues?: string; sessionStartedAt?: string },
): Promise<void> {
  refreshProjectDerived(project);
  const { line } = beginNdjson(res);
  const who = actorOf(req);
  const sessionId = ownSitting(project, asked.sessionId, who);
  const continues = carriedChat(project, asked.continues);
  const turnsBefore = project.conversation.length;
  // This chat's turns: this sitting and the chat it carries on, and this person's only. A caller that keeps no sittings means the whole of their thread.
  const mine = project.conversation.filter((turn) => (!turn.actor || turn.actor === who) && (!sessionId || turn.sessionId === sessionId || (continues !== undefined && turn.sessionId === continues)));
  const turnId = asked.turnId ?? lastUndoable(mine)?.id;
  const undone = turnId ? await undoTurn(project, turnId, who) : ({ done: false, text: 'Nothing this chat changed is there to undo.' } as const);
  const result = applyProjectChat(project, asked.question, {
    actor: who,
    mayDecide: decidesFor(req, project),
    viewContext: asked.viewContext,
    place: asked.place,
    chat: { sessionId, continues, startedAt: asked.sessionStartedAt, actor: who },
    // The reply says all of it in its own words: no line is drawn under it to say it again.
    reply: { text: undone.text, tool: UNDO_SAID, summary: '', commands: undone.done ? undone.commands : [] },
  });
  stampSession(result, sessionId, { continues, place: asked.place });
  mergeConversation(project, project, who, turnsBefore);
  // What stands as accepted may have changed: memory's own account of the project is made again.
  if (undone.done) await rememberProject(project);
  project.updatedAt = new Date().toISOString();
  await store.save();
  // Only once the record is saved without them: the files the message added that nothing points at any more.
  if (undone.done) await undone.afterSave();
  line({ type: 'result', ...result, project });
  res.end();
}

projectsRouter.post('/:projectId/chat', asChatMessage, async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = projectChatBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const question = parsed.data.question;
  const sitting = parsed.data.sitting;
  // Where the person is: the page and its stage, or the pane alone from a client that sends no more.
  const place = chatPlaceFrom(parsed.data.place, parsed.data.viewContext);
  /*
   * Undo. The Undo under a reply names the reply, and "undo" typed alone
   * means the last thing this chat changed. What that message changed is put
   * back where it still stands as the message left it, and the chat says
   * what went back and what did not, with why. For the firm's own people.
   */
  if (!sitting?.decision && (sitting?.undo || asksToUndo(question)) && viewFor(req, project).project === project) {
    try {
      await undoAsked(req, res, project, {
        question,
        turnId: sitting?.undo?.turnId,
        viewContext: parsed.data.viewContext,
        place,
        sessionId: parsed.data.sessionId,
        continues: parsed.data.continues,
        sessionStartedAt: parsed.data.sessionStartedAt,
      });
    } catch (err) {
      turnFailed(res, err);
    }
    return;
  }
  /*
   * Plans. A job over many records, or of more than one kind of step, is
   * shown as its steps before any of it starts. And a sentence, or a pressed
   * choice, may be about a plan already shown, running or stopped. For the
   * firm's own people, and never for a choice that accepts or sets aside.
   * Whatever it is, it is answered here and goes no further.
   */
  // Nor for the chat asking for what is missing: "stop" or "skip" there is about the question open, and no plan's.
  if (!sitting?.decision && !asksForMissing(viewFor(req, project).project, question, { sitting, place, chat: { sessionId: ownSitting(project, parsed.data.sessionId, actorOf(req)), continues: carriedChat(project, parsed.data.continues), actor: actorOf(req) } }) && viewFor(req, project).project === project) {
    const who = actorOf(req);
    const sessionId = ownSitting(project, parsed.data.sessionId, who);
    const setting: PlanSetting = { project, actor: who, mayDecide: decidesFor(req, project), tenantId: principalOf(req).tenantId, chat: { sessionId, continues: carriedChat(project, parsed.data.continues), startedAt: parsed.data.sessionStartedAt, actor: who }, place };
    const planned = await planTurnFor({ ...setting, question, pin: sitting?.plan, sessionId, turnPlace: place, modelAvailable: agentCapability().available });
    if (planned) {
      // A plan that runs goes on when the page is closed, as a drop of papers does.
      const work = planTurn(req, res, project, planned, { question, setting, viewContext: parsed.data.viewContext, place, sessionId, continues: setting.chat?.continues });
      finishAfterReply(work.catch(() => undefined));
      try {
        await work;
      } catch (err) {
        turnFailed(res, err);
      }
      return;
    }
  }
  /*
   * An answer to "a questionnaire, or a paper to file?" about a file dropped
   * earlier and not read: the file goes down the upload path from storage, as
   * what the person said it is.
   */
  const told = droppedAnswer(question);
  const held = told ? droppedUnread(viewFor(req, project).project).find((file) => file.fileName === told.fileName) : undefined;
  const heldBytes = held ? await storageAdapter.getDocument(project.id, held.storageKey) : null;
  if (told && held && heldBytes) {
    await ingestTurn(req, res, project, [{ originalname: held.fileName, mimetype: held.mimeType, size: held.sizeBytes || heldBytes.length, buffer: heldBytes, storageKey: held.storageKey }], {
      question,
      dropAs: new Map([[held.storageKey, told.as]]),
      viewContext: parsed.data.viewContext,
      place,
      sessionId: parsed.data.sessionId,
      continues: parsed.data.continues,
      sessionStartedAt: parsed.data.sessionStartedAt,
      ddId: sitting?.ddId,
      scopeId: sitting?.scopeId,
      checkId: sitting?.checkId,
    });
    return;
  }

  /*
   * "Read the filed documents": what is already on file goes back down the
   * upload path from storage, so a document filed before the reader existed
   * is read exactly as a new upload would be. Only what this person can see.
   */
  // Asked to read what is filed, with nothing left to read: said in one line by the chat, and not answered as talk.
  let nothingLeftToRead = false;
  if (READ_FILED_REQUEST.test(question)) {
    const again = asksAgain(question);
    // A paper a model was to read and has not is read again, where there is a model to read it.
    const withModel = agentCapability().available;
    const filed = await filedDocumentsToRead(viewFor(req, project).project, again, withModel);
    nothingLeftToRead = filed.length === 0;
    // Past this turn's ten: said at the end, so the next turn is asked for.
    const beyond = Math.max(0, rowsToRead(viewFor(req, project).project, again, withModel).length - filed.length);
    if (filed.length) {
      await ingestTurn(req, res, project, filed, {
        question,
        readBudgetMs: REREAD_BUDGET_MS,
        unreadBeyond: beyond,
        // Which of them go to the model with nothing read here first: never one that carries a reading. See `straightToModel`.
        modelOnly: straightToModel(project, again),
        viewContext: parsed.data.viewContext,
        place,
        sessionId: parsed.data.sessionId,
        continues: parsed.data.continues,
        sessionStartedAt: parsed.data.sessionStartedAt,
        ddId: sitting?.ddId,
        scopeId: sitting?.scopeId,
        checkId: sitting?.checkId,
      });
      return;
    }
  }
  refreshProjectDerived(project);
  const actor = actorOf(req);
  /*
   * Everything below reads `canvas`, never `project`.
   *
   * For staff the two are the same object. For a collaborator the canvas is
   * their projection, and that is the whole safety argument for the chat: a
   * model told to withhold the valuation mentions it, and nobody finds out
   * which conversation leaked. A model handed a file with no valuation on it
   * cannot cite one however it is prompted.
   *
   * `turnsBefore` is where the thread stood, so the turns this request writes
   * can be carried back and given an author at the end.
   */
  const seen = viewFor(req, project);
  const canvas = seen.project;
  const turnsBefore = project.conversation.length;
  const unseen = withheldBriefing(seen);
  const capability = agentCapability();
  const continues = carriedChat(canvas, parsed.data.continues);
  // Which chat this is and whose, as the page shows it: an instruction to accept answers the last reply of this one.
  const chat = { sessionId: ownSitting(project, parsed.data.sessionId, actor), continues, startedAt: parsed.data.sessionStartedAt, actor };
  /*
   * Notes of a meeting, for the firm's own people: pasted as the message, an
   * answer to the chat's own question about some words it holds, or a kept
   * meeting's notes asked to be read through. Told here from the words
   * alone; what it takes to read and keep them is done once the reply has
   * begun, so the person sees that it is under way.
   */
  const notes = canvas === project && !sitting?.decision ? meetingAsk(project, question) : undefined;
  // A message is short. Only the notes of a meeting may be longer, and those are kept as a file and not in the thread.
  if (question.length > CHAT_MESSAGE_AT_MOST && notes?.kind !== 'pasted') {
    res.status(400).json({ error: `A message can be ${CHAT_MESSAGE_AT_MOST.toLocaleString('en-IN')} characters. Longer text is taken only when it is the notes of a meeting.` });
    return;
  }
  // The held file is a document, a person says: it goes down the path every dropped document takes, read from where it is stored.
  if (notes?.kind === 'answer' && notes.said === 'paper' && notes.asked.came === 'dropped') {
    const held = await heldFile(project.id, notes.asked.file);
    if (held) {
      notes.asked.standing = 'paper';
      project.updatedAt = new Date().toISOString();
      await store.save();
      await ingestTurn(req, res, project, [held], {
        question,
        viewContext: parsed.data.viewContext,
        place,
        sessionId: parsed.data.sessionId,
        continues: parsed.data.continues,
        sessionStartedAt: parsed.data.sessionStartedAt,
        ddId: sitting?.ddId,
        scopeId: sitting?.scopeId,
        checkId: sitting?.checkId,
      });
      return;
    }
  }
  /*
   * Asked what looks wrong in the project's memory: the chat says it in one
   * line, from a reading of memory against the record, and no model words
   * it. For the firm's own people, who are the ones who read memory. The
   * store is given a few seconds, because the person asked for exactly this.
   */
  const memoryLint =
    !notes && seen.complete && memAsksForLint(question)
      ? await inTime(readLint(project).then(memLintLine), MEMORY_LINT_WAIT_MS).then((said) => said ?? 'The memory store did not answer in time, so nothing could be checked.')
      : undefined;
  /*
   * A question put to memory itself: what it holds about something, what was
   * agreed about it, what is still undecided, what changed. Answered by rule
   * from the facts, and looked for before every other rule, so that one
   * which reads a single value off the file does not answer in its place.
   */
  // Not one of the questions answered from the functions the screens read: "what changed in cost since last month" is the Cost Report's to answer, and memory's only where no such rule has it.
  // Nor is an answer to the chat's own question, or "ask me": the rules read those, and nothing else does.
  const askingNow = asksForMissing(canvas, question, { sitting, place, chat });
  const askedOfMemory = !notes && memoryLint === undefined && !sitting?.decision && !askingNow && !chatQuestionAsked(question) ? memAsksMemory(question) : undefined;
  const memorySaid = askedOfMemory ? await memoryAnswer(seen, askedOfMemory, { question, place, sitting }).catch(() => undefined) : undefined;
  const deterministic = Boolean(notes) || nothingLeftToRead || memoryLint !== undefined || memorySaid !== undefined || wantsDeterministicProjectChat(canvas, question, { sitting, place, chat });
  const stream = beginNdjson(res);
  const { line, clientGone } = stream;
  /*
   * What the thread keeps of the question, and what the chat's rules are
   * handed about a meeting's notes. Pasted notes are written to storage and
   * one line stands in the thread in their place: the paste itself is never
   * on the project's record.
   */
  let asked = question;
  let meeting: MeetingGiven | undefined;
  // The record as it stood, so that what this message changes can be listed under its reply and undone on its own.
  // Taken here for notes of a meeting, which are read and kept before the chat's rules run, and for everything else just before they do.
  let stood = notes && canvas === project ? recordBefore(project) : null;
  if (notes) {
    line({ type: 'step', step: { id: randomUUID(), at: new Date().toISOString(), kind: 'tool_call', label: notes.kind === 'answer' && notes.said !== 'notes' ? 'Letting the held words go' : 'Reading the notes of the meeting' } satisfies AgentStep });
    const turn = await meetingTurn(project, question, notes);
    asked = turn.question;
    meeting = turn.given;
  }

  /*
   * Why the question below went unanswered, when it did.
   *
   * Falling through to the standing briefing keeps chat working when the model
   * cannot be reached, and that is right. Doing it in silence is not: the
   * briefing renders in the same voice and the same place as an answer, so a
   * person who asked what a buyer would pay reads an unrelated open finding
   * and concludes the product ignored them. The run ledger already records the
   * failure; this is the half they can see.
   *
   * Only a question that WANTED the copilot can be unanswered — a command the
   * router handled itself was answered, by design.
   */
  let unanswered: string | undefined;
  if (!deterministic && !capability.available) {
    unanswered = unansweredReason(failureCause(capability.reason));
  }

  if (!deterministic && capability.available) {
    /*
     * The durable ledger. Everything below lives inside this one request:
     * if the function dies mid-run there is otherwise no record the run
     * happened. `beginRun` makes the running record durable before the first
     * model token; steps are chained onto `journalTail` because the agent's
     * onStep is synchronous, and the tail is awaited before the response
     * ends so no checkpoint is left unflushed behind a sent response.
     */
    const journal = await beginRun(project.id, 'chat_model', { question, actor });
    let journalTail: Promise<void> = Promise.resolve();
    try {
      let memoryText = '';
      try {
        const recall = await recallForProject(memoryStore, canvas, {
          now: new Date().toISOString(),
          tenants: memoryReadableBy(project.tenantId),
          caseTenant: memoryCaseTenant,
        });
        memoryText = renderMemoryForPrompt(recall);
      } catch {
        memoryText = '';
      }
      /*
       * What the project's memory holds near the question: the page, the
       * record the sitting is on, what the question names. Read from the
       * memory store with a short limit, and told from the record where the
       * store is silent or behind, so the reply never waits on it. Each line
       * is tagged by code, and the answer cites lines by their marks.
       */
      const remembered = await memoryContext(seen, { question, place, sitting }).catch(() => undefined);
      /*
       * The message, as its turn will be kept, told to the model's tools
       * before the turn is made: a value the person states is offered in
       * their own words, and everything offered is kept under the message.
       * What the tools write is compared with the record as it stood before,
       * so the message can be undone with its suggestions.
       */
      const askedSitting = ownSitting(project, parsed.data.sessionId, actor);
      const asked = { turnId: chatTurnId(), ...(askedSitting ? { sessionId: askedSitting } : {}) };
      if (canvas === project) stood ??= recordBefore(project);
      const agent = await runProjectChat({
        said: { tag: asked, by: actor, message: question, at: new Date().toISOString() },
        project: canvas,
        question,
        actor,
        viewContext: parsed.data.viewContext,
        place,
        history: canvas.conversation,
        outside: canvas !== project,
        memory: [unseen, memoryText, remembered ? memContextText(remembered) : ''].filter(Boolean).join('\n\n') || undefined,
        // The lines by their marks: an answer picks marks, and code prints the lines.
        remembered,
        sitting,
        graphRag: {
          kind: graphAdapter.kind,
          /*
           * The stored graph is written from the whole file. What comes back
           * is cut to what this caller can reach before a model is handed a
           * line of it, as `GET /graph/neighbourhood` cuts it: a walk from a
           * record a collaborator can see is exactly how a model would
           * otherwise be told of the ones they cannot.
           */
          neighbourhood: async (projectId, seedIds, hops) => {
            const stored = await graphAdapter.neighbourhood(projectId, seedIds, hops);
            return stored ? withinReach(req, project, stored) : stored;
          },
        },
        lookupShelf: async (query, extra) => {
          const { lookupShelf } = await import('../reference/shelf-cache');
          const found = await lookupShelf(query, extra);
          return found.text;
        },
        /*
         * Research, if this deployment allows it.
         *
         * `pullWebForProject` owns every gate — no endpoint, the search flag
         * unset, a route that hosts no server search, no credentials — and
         * refuses in four distinguishable ways. The copilot only asks; it does
         * not get to decide whether searching is permitted, and it cannot
         * reach the gated government portals, which are blocked by name.
         */
        searchWeb: (ask: string) => pullWebForProject(canvas, ask),
        onStep: (step: AgentStep) => {
          line({ type: 'step', step });
          journalTail = journalTail.then(() => journal.step(step.kind, step.label));
        },
      });
      if (clientGone()) {
        // The model finished but nobody is listening and nothing was applied.
        // That is a failed run on the ledger — the person who reopens this
        // project should see it happened and did not land, not silence.
        journalTail = journalTail.then(() => journal.fail('The connection dropped before the answer was applied.'));
        await journalTail;
        res.end();
        return;
      }
      if (agent.text && !agent.text.startsWith('The project copilot is unavailable') && !agent.text.startsWith('No model endpoint')) {
        /*
         * Ids out of the prose before anything else sees the answer.
         *
         * The prompt asks for titles rather than ids and a prompt is a
         * request, so answers arrive carrying forty-six characters of primary
         * key mid-sentence. Rewritten here rather than at render because the
         * transcript is stored, quoted and exported, and a fix applied at one
         * of those surfaces is a fix missing from the others.
         */
        agent.text = linkRecordIds(canvas, agent.text);
        const result = applyProjectAgentTurn(canvas, question, agent, asked, { outside: canvas !== project });
        sayWhatIsMissing(seen, question, result);
        /*
         * Tags last, on the words as they are kept. Each mark the answer
         * cited becomes the tag of the fact it names, printed here from that
         * fact, and everything the model wrote that reads as a tag is taken
         * out. The turn keeps the facts and the place of each tag, and a page
         * draws a tag only at those places, so nothing a model writes can
         * come out as one. Nothing changes the words after this.
         */
        const printed = memTagsPrinted(result.assistantTurn.text, remembered);
        result.assistantTurn.text = printed.text;
        if (printed.rests.length) result.assistantTurn.restsOn = printed.rests;
        // A question the turn held back is kept as words: no mark and no tag is left in it.
        if (result.assistantTurn.heldQuestions) result.assistantTurn.heldQuestions = result.assistantTurn.heldQuestions.map((held) => memTagsPrinted(held, undefined).text);
        stampSession(result, ownSitting(project, parsed.data.sessionId, actor), { continues, place });
        mergeConversation(project, canvas, actor, turnsBefore, grantedFieldReach(req, project));
        // What the model's tools suggested is kept with the reply: listed under it, and undone on its own, later.
        await keepTurnChanges(project, stood, result.assistantTurn);
        // Who asked and where is written after the turn was first saved: the record has to count as changed for that to reach storage.
        project.updatedAt = new Date().toISOString();
        await store.save();
        /*
         * What the assistant concluded, kept as a thought. The answer carried
         * the note as its own last line, so no model is asked again for it,
         * and it is kept once the reply is out, with nothing waiting on it.
         * Not for somebody working from a grant: what is concluded from a
         * part of the project is not written into the memory of the whole.
         */
        if (agent.note && seen.complete) {
          const tenantId = project.tenantId ?? soleFirm(store.data.tenants) ?? '';
          // What the answer had to do with: the records it cited by id, and those its memory lines are about. A note is filed under one of these, the sitting's check, or the project.
          const aboutOf = new Map((remembered?.lines ?? []).map((held) => [held.id, held.aboutId]));
          const cited = [...agent.citedEvidenceIds, ...agent.citedNodeIds, ...printed.rests.flatMap((rest) => aboutOf.get(rest.id) ?? [])];
          finishAfterReply(keepThought(project, tenantId, { ...agent.note, turnId: result.assistantTurn.id, at: result.assistantTurn.at, place, sitting, cited }));
        }
        journalTail = journalTail.then(() =>
          journal.finish(
            result.assistantTurn.unsupportedClaims?.length
              ? `Answered; ${result.assistantTurn.unsupportedClaims.length} unsupported figure(s) flagged.`
              : `Answered with ${agent.toolCalls.length} tool call(s).`,
          ),
        );
        await journalTail;
        line({ type: 'result', ...result, project: canvas });
        res.end();
        return;
      }
      unanswered = unansweredReason('malformed');
      journalTail = journalTail.then(() => journal.fail('The copilot returned nothing usable; the wizard answered instead.'));
      await journalTail;
    } catch (e) {
      const described = describeError(e);
      unanswered = unansweredReason(failureCause(described));
      // The raw description names the endpoint and can carry the upstream
      // body; it goes to the ledger, which is an admin surface. The person
      // gets what happened and what happens next.
      line({
        type: 'step',
        step: { id: randomUUID(), at: new Date().toISOString(), kind: 'error', label: 'The model could not answer — answering from the file instead' },
      });
      journalTail = journalTail.then(() => journal.fail(described));
      await journalTail;
      /* fall through to the wizard — a model failure must not block chat */
    }
  }

  let sides: Awaited<ReturnType<typeof gatherChatSides>>;
  try {
    // Notes of a meeting are not a question about a place or a portal: nothing is looked up for them.
    sides = notes ? undefined : await gatherChatSides(canvas, question);
  } catch {
    sides = undefined;
  }
  /*
   * The papers' own words. A question that asks outright what a paper says
   * about something no value on the file answers is put to the pages kept
   * beside each file. Any other question is the rules' first: they may ask
   * back which record was meant, or open one, and that is their answer.
   * Where no rule and no model answered, and the rules would say where the
   * file stands instead, the record is asked before any page: a kind of
   * value the question names in full ("what is the project type?") is said
   * from memory, with its tag. Only when memory holds none are the
   * question's own words looked for on the pages, and there they count
   * where one passage holds them all. What the rules would say is found out
   * by running the turn on a copy, which is thrown away. Where a page holds
   * what is asked for, the reply is the passage, said to be the paper's own
   * words, with a citation that opens the paper at the page. Where none
   * does, the chat's rules answer as they did. Only the papers on this
   * person's copy of the project are searched.
   */
  const ownTurn = !notes && !nothingLeftToRead && memoryLint === undefined && memorySaid === undefined && !sitting?.decision && !askingNow;
  let sought = ownTurn ? paperWordsAsked(question) : undefined;
  let named: MemSaid | undefined;
  if (ownTurn && !sought && !deterministic) {
    const held = memUnderAnswer(canvas, memoryFacts(canvas).held, { question: asked, place, sitting }, { named: true });
    const byItsWords = held ? undefined : paperWordsAsked(question, { unanswered: true });
    if (held || byItsWords) {
      try {
        const tried = applyProjectChat(structuredClone(canvas), asked, {
          actor,
          mayDecide: decidesFor(req, project),
          viewContext: parsed.data.viewContext,
          place,
          outside: canvas !== project,
          sides,
          sitting,
          chat,
          modelReader: capability.available,
        });
        const by = (tried.assistantTurn.toolCalls ?? []).map((call) => call.name);
        if (by.includes('next_step') || by.includes(CHAT_NOT_ANSWERED)) [named, sought] = [held, byItsWords];
        // What could be added, offered for a word of the question ("assessment", "report"), is no answer of the rules' own either: it carries the wizard's name, or none where every card it would raise is waiting already. The value the question names is said in its place, and no page is asked.
        else if (by.includes('wizard') || (!by.length && !tried.commands.length)) named = held;
      } catch {
        /* the rules answer for themselves below */
      }
    }
  }
  const found = sought ? await paperPassages(canvas, sought).catch(() => undefined) : undefined;
  const fromPaper = found ? paperWordsAnswer(found.passages, { notOpened: found.notOpened }) : null;
  // What memory or the papers answered was answered: it is not said to have gone unanswered.
  const fromMemory = memorySaid ?? named;
  if (fromPaper || named) unanswered = undefined;
  if (canvas === project) stood ??= recordBefore(project);
  let result: ReturnType<typeof applyProjectChat>;
  try {
    result = applyProjectChat(canvas, asked, {
      actor,
      mayDecide: decidesFor(req, project),
      viewContext: parsed.data.viewContext,
      place,
      outside: canvas !== project,
      sides,
      sitting,
      chat,
      nothingLeftToRead,
      memoryLint,
      memoryAnswer: fromMemory?.text,
      modelReader: capability.available,
      meeting,
      ...(fromPaper ? { reply: { text: fromPaper.text, tool: PAPER_WORDS, summary: fromPaper.summary } } : {}),
    });
  } catch (err) {
    // A rule that throws is one message failing. Left uncaught in this handler it took the whole server down with it.
    console.error('[chat] the rules threw on a message', err);
    line({ type: 'error', error: TURN_FAILED });
    res.end();
    return;
  }
  // The papers quoted are the ones the reply cites, and are lit where they are listed.
  if (fromPaper) {
    result.assistantTurn.citedEvidenceIds = fromPaper.citedEvidenceIds;
    result.highlightIds.push(...fromPaper.citedEvidenceIds);
  }

  // A letter, a reply, a request for information or minutes the rules just made: its body is written and the reply says how it stands. See `routes/outgoing.ts`.
  if (canvas === project) await outgoingAskedWritten(project, result, line);

  // An answer the rules gave stands as they gave it: no model puts it in other words. (A model once reworded the
  // briefing here, and what it wrote was stored as the turn. A turn kept from then reads as it was stored.)

  /*
   * The page may have gone by now, and the rules above have already changed
   * the record. So nothing below waits on anybody listening: the turn is
   * signed, what it changed is kept for undo, and the record is saved, as
   * for a reply that is heard. A line written to a page that has gone is
   * dropped where it is written.
   */
  sayWhatIsMissing(seen, question, result);
  // A reply that says in its own line that it cannot answer, with the nearest things to open, is not said a second time above itself.
  // Only where no model is set up: a model that failed is still said to have, since asking again may help.
  if (!capability.available && result.assistantTurn.toolCalls?.some((call) => call.name === CHAT_NOT_ANSWERED)) unanswered = undefined;
  if (fromMemory) {
    // The answer came from memory: the turn keeps the facts it lists, each with the place of its tag in the words as they now stand.
    const at = result.assistantTurn.text.lastIndexOf(fromMemory.text);
    if (at !== -1 && fromMemory.rests.length) result.assistantTurn.restsOn = fromMemory.rests.map((rest) => ({ ...rest, at: rest.at.map((place) => place + at) }));
  } else {
    await sayWhereItStands(seen, { question: asked, place, sitting }, result, unanswered);
  }
  stampSession(result, ownSitting(project, parsed.data.sessionId, actor), { continues, place });
  if (unanswered) {
    result.assistantTurn.unanswered = unanswered;
    const last = canvas.conversation[canvas.conversation.length - 1];
    if (last?.id === result.assistantTurn.id) last.unanswered = unanswered;
  }
  mergeConversation(project, canvas, actor, turnsBefore, grantedFieldReach(req, project));
  if (result.commands.some((c) => /approved|accepted/i.test(c))) await rememberProject(project);
  // What this message changed is kept with its reply: listed under it, and undone on its own, later.
  await keepTurnChanges(project, stood, result.assistantTurn);
  // Who asked and where is written after the turn was first saved, and what it changed after memory's own save:
  // the record has to count as changed for both to reach storage.
  project.updatedAt = new Date().toISOString();
  await store.save();
  line({ type: 'result', ...result, project: canvas });
  res.end();
});

const fingerprint = (text: string) => createHash('sha256').update(text).digest('hex');

/* ---------------------------------------------------------------------- */
/* Deciding on the canvas                                                  */
/* ---------------------------------------------------------------------- */

/** Accept, set aside, correct or reopen the values a document was read as stating. */
projectsRouter.post('/:projectId/evidence/:evidenceId/facts/review', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = factReviewBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const view = viewFor(req, project);
    const { changed } = reviewFacts(project, req.params.evidenceId, parsed.data.keys, parsed.data.decision, actorOf(req), parsed.data.edit, {
      checkWritable: view.complete ? undefined : (checkId) => view.writableCheckIds.has(checkId),
      mayDecide: decidesFor(req, project),
      ...(parsed.data.take ? { take: parsed.data.take } : {}),
    });
    refreshProjectDerived(project);
    await store.save();
    res.json({ project, changed: changed.length });
  } catch (err) {
    fail(res, err);
  }
});

/** A person confirms what a model took a paper for: it becomes the row's type, and the row answers what was waiting for that paper. */
projectsRouter.post('/:projectId/evidence/:evidenceId/document-type/confirm', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    assertMayWrite(req, project, [req.params.evidenceId]);
    if (!confirmProposedType(project, req.params.evidenceId, actorOf(req), { mayDecide: decidesFor(req, project) })) {
      res.status(409).json({ error: 'This document has no proposed type to confirm.' });
      return;
    }
    await persistPaneWrite(req, project, 'Confirmed what a document is.', { citedEvidenceIds: [req.params.evidenceId] });
    res.json({ project });
  } catch (err) {
    fail(res, err);
  }
});

/** A person refuses what a model took a paper for: the offer goes, and is not made again for this paper. */
projectsRouter.post('/:projectId/evidence/:evidenceId/document-type/set-aside', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    assertMayWrite(req, project, [req.params.evidenceId]);
    if (!setAsideProposedType(project, req.params.evidenceId, actorOf(req), { mayDecide: decidesFor(req, project) })) {
      res.status(409).json({ error: 'This document has no proposed type to set aside.' });
      return;
    }
    await persistPaneWrite(req, project, 'Set aside what a model took a document for.', { citedEvidenceIds: [req.params.evidenceId] });
    res.json({ project });
  } catch (err) {
    fail(res, err);
  }
});

/** A person says what a paper is, in place of what a model took it for. */
projectsRouter.post('/:projectId/evidence/:evidenceId/document-type/correct', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = correctDocumentTypeBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    assertMayWrite(req, project, [req.params.evidenceId]);
    if (!correctProposedType(project, req.params.evidenceId, parsed.data.documentType, actorOf(req), { mayDecide: decidesFor(req, project) })) {
      res.status(409).json({ error: 'This document has no proposed type to correct, or that is not a kind of document the register knows.' });
      return;
    }
    await persistPaneWrite(req, project, 'Said what a document is.', { citedEvidenceIds: [req.params.evidenceId] });
    res.json({ project });
  } catch (err) {
    fail(res, err);
  }
});

/** Accept or set aside a check's waiting values, a field at a time. */
projectsRouter.post('/:projectId/proposals/:proposalId/fields', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = fieldDecisionBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    decideCheckFields(project, req.params.proposalId, parsed.data.keys, parsed.data.decision, actorOf(req), parsed.data.values, { mayDecide: decidesFor(req, project) });
    refreshProjectDerived(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    fail(res, err);
  }
});

/** Settle a field the documents disagree on: carry one waiting value, or keep what the check holds. */
projectsRouter.post('/:projectId/checks/:checkId/fields/:key/pick', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = fieldPickBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    pickCheckValue(project, req.params.checkId, req.params.key, parsed.data.proposalId, actorOf(req), { mayDecide: decidesFor(req, project) });
    refreshProjectDerived(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    fail(res, err);
  }
});

/**
 * Accept something waiting on the canvas, by its id.
 *
 * Not through the chat: the chat's approve route re-reads the card's title as
 * a sentence, which finds the wrong card when one title begins another and
 * approves a whole batch when a title contains "all". The canvas names the
 * card it means.
 */
projectsRouter.post('/:projectId/proposals/:proposalId/accept', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = waitingAcceptBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const item = project.chatProposals.find((p) => p.id === req.params.proposalId);
  if (!item) {
    res.status(404).json({ error: 'Nothing waiting by that id' });
    return;
  }
  // The card with the person's corrections on it, for this commit alone: a commit that does not happen leaves the card as it was raised.
  let reviewed: ReturnType<typeof reviewCard> | undefined;
  try {
    const mayDecide = decidesFor(req, project);
    // Refused before the card takes a correction: a value somebody may not decide is not theirs to rewrite either.
    if (item.kind === 'record_check_fields') assertMayDecideCheck(project, String(item.payload.checkId), mayDecide);
    reviewed = reviewCard(item, parsed.data.payload);
    refreshProjectDerived(project);
    const now = new Date().toISOString();
    if (item.kind === 'run_screen') await ensureIdentitySiteContext(project, projectToIdentity(project), now);
    const placeBefore = projectSiteQuery(project);
    const accepted = acceptWaiting(project, item.id, actorOf(req), { mayDecide });
    reviewed.settle();
    await refreshSiteContextIfMoved(project, placeBefore, now);
    refreshProjectDerived(project);
    await rememberProject(project);
    await store.save();
    res.json({ project, recordId: accepted.recordId, offered: accepted.offered.length });
  } catch (err) {
    reviewed?.settle();
    fail(res, err);
  }
});

/** Set something waiting aside. It stays on record as decided. */
projectsRouter.post('/:projectId/proposals/:proposalId/set-aside', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    setAsideWaiting(project, req.params.proposalId, actorOf(req), { mayDecide: decidesFor(req, project) });
    refreshProjectDerived(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    fail(res, err);
  }
});

/**
 * Accept everything one chat suggested that still waits: the button at the
 * top of that chat.
 *
 * What it accepts is read here, afresh, from the chat's id: every value on a
 * sheet, every value for a check, every fact of the record and every row or
 * change to a row that carries one of the chat's messages and still waits
 * (`chatWaiting`), as this caller's copy of the project holds them. Nothing
 * the page sends says what to accept. Each is accepted the way accepting it
 * where it waits would: a value by a lead or signer of its function, a
 * check's values by a lead or signer of the check's department, a card by
 * the firm's own people. What is not this person's is left waiting, and the
 * line said back says how many and why. A value that waits beside a value the
 * field holds is a choice between the two, and is left for the field.
 */
projectsRouter.post('/:projectId/chat/sessions/:sessionId/accept', async (req, res) => {
  await store.syncProject(req.params.projectId, { force: true }).catch(() => undefined);
  const project = findProject(req.params.projectId);
  const access = project ? accessTo(req, project) : undefined;
  if (!project || !access?.ok) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const who = actorOf(req);
    // Read off this caller's copy: a collaborator's holds the sheets in their reach and none of the firm's cards.
    const seen = viewFor(req, project).project;
    const waiting = chatWaiting(seen, chatOnScreen(seen, project, req.params.sessionId, who));
    const me = principalOf(req);
    const person = { email: me.email, workspaceRole: me.role };
    const mayDecide = decidesFor(req, project);
    const options: FieldWriteOptions = { mayDecide, mayEdit: (department) => roleCanEdit(departmentRole(project, person, department)), roleIn: (department) => departmentRole(project, person, department) };
    const done: ChatAccepted = { accepted: {}, left: 0, why: [], beside: waiting.beside };
    const kindOf = new Map(waiting.suggestions.map((one) => [one.id, one]));
    const leave = (err: unknown): void => {
      done.left += 1;
      const why = err instanceof Error ? err.message : 'It could not be accepted.';
      if (!done.why.includes(why)) done.why.push(why);
    };
    for (const address of waiting.fields) {
      try {
        decideField(project, address, 'accept', who, {}, options);
        done.accepted.value = (done.accepted.value ?? 0) + 1;
      } catch (err) {
        if (!(err instanceof FieldRefused || err instanceof DecisionRefused)) throw err;
        leave(err);
      }
    }
    for (const id of waiting.cards) {
      const card = project.chatProposals.find((held) => held.id === id && held.status === 'proposed');
      const one = kindOf.get(id);
      if (!card || !one) continue;
      try {
        if (access.access.kind === 'granted') throw new WriteRefused('What the firm keeps on its registers and its record is for the firm’s own people to accept.', 403);
        if (card.kind === 'record_check_fields') assertMayDecideCheck(project, String(card.payload.checkId), mayDecide);
        acceptWaiting(project, card.id, who, { mayDecide });
        done.accepted[one.kind] = (done.accepted[one.kind] ?? 0) + one.count;
      } catch (err) {
        leave(err);
      }
    }
    const said = chatAcceptedSaid(done);
    if (Object.keys(done.accepted).length) {
      refreshProjectDerived(project);
      await persistPaneWrite(req, project, `${said.split('. ')[0]!.replace(/\.$/, '')} from a chat.`);
    }
    res.json({ project: projectFor(req, project), ...done, said });
  } catch (err) {
    fail(res, err);
  }
});

const chatUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: UPLOAD_LIMITS.maxFileBytes, files: 10 },
  fileFilter: withSentFileName,
});

/** One uploaded file, however it arrived — multipart, the bundled samples, or already filed. */
interface IngestUpload {
  originalname: string;
  mimetype: string;
  size: number;
  buffer: Buffer;
  /** Set for a file already in storage: it is read from there, not stored again. */
  storageKey?: string;
  /** What the page that sent the file knew of it: the day on it, a camera's date, how long a recording runs. */
  captured?: DropCaptured;
}

/**
 * How long a turn keeps starting model reads. The function may run 800 s; a
 * read of a long scan takes one to two minutes, and the turn still has to save.
 */
const MODEL_READ_BUDGET_MS = 480_000;
/**
 * When every model call of a turn has ended, whatever it was doing: a read
 * started at the last moment is cut here, and its paper is said to be unread
 * by a model, so the turn still saves inside the function's limit.
 */
const MODEL_READ_STOP_MS = MODEL_READ_BUDGET_MS + 150_000;

interface IngestFields {
  question?: string;
  /**
   * Stop starting new files after this long and say how many are left. For
   * filed documents read again, where scans can run to minutes; an upload
   * reads everything it was given.
   */
  readBudgetMs?: number;
  /**
   * Stored files this reader has already read, on their way to a model: the
   * local pass is skipped for them. Reading a seventy-page plan bundle's
   * drawings by OCR a second time found nothing the first time, and costs
   * the minutes the model needs.
   */
  modelOnly?: ReadonlySet<string>;
  /** Filed documents past this turn's share, still to be read after it. */
  unreadBeyond?: number;
  /**
   * What a person said a stored file is, by its storage key, where the chat
   * could not tell a questionnaire from a paper and asked.
   */
  dropAs?: ReadonlyMap<string, 'questionnaire' | 'paper' | 'photo'>;
  /** The same, said in words with the file as it is dropped: "File “x.pdf” as a paper" typed beside the file. */
  saidOf?: { fileName: string; as: 'questionnaire' | 'paper' | 'photo' };
  viewContext?: string;
  /** The page the documents were dropped on. */
  place?: ChatPlace;
  sessionId?: string;
  /** The earlier chat this sitting carries on. */
  continues?: string;
  /** When this sitting began, as the page sent it. */
  sessionStartedAt?: string;
  ddId?: unknown;
  scopeId?: unknown;
  checkId?: unknown;
}

/**
 * The chat's turn for a drop that held no paper: what was said, and a reply
 * to be written by what became of the files. Nothing else is asked of the
 * chat, so nothing else answers.
 */
function saidOfDrop(canvas: DdProject, actor: string, question: string): ProjectChatResult {
  const at = new Date().toISOString();
  const asked = droppedAnswer(question) ? question.trim() : question.trim() || DROPPED_WITHOUT_WORDS;
  const userTurn: ProjectChatTurn = { id: `cht_${randomUUID()}`, role: 'user', text: asked, at, actor, citedEvidenceIds: [] };
  const assistantTurn: ProjectChatTurn = { id: `cht_${randomUUID()}`, role: 'assistant', text: '', at, actor, citedEvidenceIds: [], toolCalls: [{ name: 'ingest', summary: 'Sorted what was dropped' }] };
  canvas.conversation.push(userTurn, assistantTurn);
  return { userTurn, assistantTurn, commands: [], navigations: [], proposals: [], highlightIds: [] };
}

/**
 * A paper saved the moment it is read where it was filed on the register: its
 * pages beside its file, and its row on the record. Papers filed together are
 * read a few at a time, and one that is read is on the file whatever becomes
 * of the rest and of the request.
 */
async function savedAsRead(project: DdProject, file: ChatIngestFile): Promise<void> {
  await keepPageTexts(project.id, [file]);
  project.updatedAt = new Date().toISOString();
  await store.save();
}

/**
 * The upload turn: store, read, understand, and answer with cards.
 *
 * Shared by the chat's file upload and by re-reading filed documents, so a
 * document goes down one path however it arrived.
 *
 * The papers are read a few at a time (`PAPERS_AT_ONCE`), each down its own
 * lane: stored, read here, read by a model where the router sends it, and put
 * on the project's file the moment it is read. The turn that reports the
 * whole drop comes last.
 *
 * Whoever dropped them need not stay. The work is this request's to finish
 * with nobody listening: a closed page stops the lines being sent and nothing
 * else, and where the platform would freeze a request whose reply has gone it
 * is told the work is still under way. What the platform does cut is what was
 * not yet read; each paper already read is on the file, saved.
 */
async function ingestTurn(req: Request, res: Response, project: DdProject, files: IngestUpload[], fields: IngestFields): Promise<void> {
  const work = readAndFile(req, res, project, files, fields);
  finishAfterReply(work.catch(() => undefined));
  try {
    await work;
  } catch (err) {
    // Whatever a drop meets before a file of it is read, its reply ends: one left open is a page that waits for ever.
    console.warn(`[reading] a drop could not be taken in: ${(err as Error).message}`);
    if (!res.writableEnded) {
      res.write(`${JSON.stringify({ type: 'error', error: 'These files could not be taken in just now. Drop them again.' })}\n`);
      res.end();
    }
  }
}

async function readAndFile(req: Request, res: Response, project: DdProject, files: IngestUpload[], fields: IngestFields): Promise<void> {
  refreshProjectDerived(project);
  const seen = viewFor(req, project);
  const canvas = seen.project;
  let turnsBefore = project.conversation.length;
  const stream = beginNdjson(res);
  const { line } = stream;
  const reading = (event: ReadingStreamEvent) => line(event);
  const actor = actorOf(req);
  const modelReader = agentCapability().available;
  const started = Date.now();
  const sitting = sittingFromBody({
    ddId: fields.ddId,
    scopeId: fields.scopeId,
    checkId: fields.checkId,
  });
  /*
   * What reading these documents cost, totalled across them.
   *
   * `exact` is false the moment any one read was unpriced, because a total
   * that mixes a known rate with an unknown one is a lower bound, and showing
   * it as exact would understate the turn by however much the unpriced call
   * came to. Accumulated as each file finishes, so a run that throws part-way
   * still reports what it spent before it did.
   */
  let readCostUsd = 0;
  let readCostExact = true;
  let readAnything = false;

  // Every paper is named at once, in the order dropped: the desk lists them that way however they finish.
  const dropped = files.map((file, index) => {
    const storageKey = file.storageKey ?? documentKey({ id: randomUUID(), fileName: file.originalname });
    const row: ChatIngestFile = {
      fileName: file.originalname,
      mimeType: file.mimetype || 'application/octet-stream',
      sizeBytes: file.size,
      storageKey,
      excerpt: extractReadableExcerpt(file.buffer, file.mimetype || '', file.originalname) || undefined,
    };
    // A filed document read again is on a row already; saying which lets the
    // reading be drawn over the file's own pages.
    const holder = canvas.evidence.find((e) => e.attachments.some((a) => a.storageKey === storageKey));
    const named = {
      key: storageKey,
      fileName: row.fileName,
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      index,
      total: files.length,
      ...(holder ? { evidenceId: holder.id, fileId: holder.attachments.find((a) => a.storageKey === storageKey)!.id } : {}),
    };
    return { file, index, storageKey, row, named };
  });
  if (dropped.length > 1) for (const { named } of dropped) reading({ type: 'reading', event: 'queued', ...named });

  /*
   * Stored, and noted on the record, before any is read.
   *
   * A paper being read is nowhere a person can see until it is read. Should
   * the request end first (the platform's limit, a restart), a paper that was
   * dropped and never read would be in storage and on no record. So each
   * waits on the record as a file to be filed, unread, from the start: it can
   * be filed as it is, and "Read the filed documents" reads it
   * (`filedDocumentsToRead`). The note goes as the paper lands.
   */
  const lost = new Set<string>();
  const fresh = dropped.filter(({ file }) => !file.storageKey);
  const kept = await together(fresh, PAPERS_AT_ONCE, ({ file, storageKey }) => storageAdapter.putDocument(project.id, storageKey, file.buffer, file.mimetype));
  fresh.forEach(({ storageKey }, n) => kept[n]!.status === 'rejected' && lost.add(storageKey));
  /** The baseline for the reply's receipt: the file as it stood before this drop put anything on it. */
  const asItStood = structuredClone(canvas);
  const notes = fresh.filter(({ storageKey }) => !lost.has(storageKey)).map(({ row }) => notReadYetCard(row, actor));
  /** Whether a file is on a row of the project itself. A row an outside collaborator's paper made is on their copy alone, and goes with the request. */
  const onTheRecord = (storageKey: string): boolean => project.evidence.some((e) => e.attachments.some((a) => a.storageKey === storageKey));
  /**
   * A file that has landed is no longer waiting to be filed, unread: its note
   * goes. Not from the project itself where an outside collaborator's paper
   * landed on a row of their copy alone. That paper would be on no row and
   * no card once the request ended, so its note stays where the firm sees it
   * and can file or read the paper.
   */
  const dropNotes = (storageKeys: readonly string[]): void => {
    for (const held of new Set([project, canvas])) {
      const gone = held === canvas ? storageKeys : storageKeys.filter(onTheRecord);
      held.chatProposals = (held.chatProposals ?? []).filter((card) => !(isNotReadYetCard(card) && gone.includes(String(card.payload.storageKey))));
    }
  };
  if (notes.length) {
    for (const held of new Set([project, canvas])) (held.chatProposals ??= []).push(...notes);
    project.updatedAt = new Date().toISOString();
    await store.save();
  }

  /** Each paper as it was read, by its place in the drop. Empty where the turn's time ran out before the paper was started. */
  const read: Array<ChatIngestFile | undefined> = new Array(files.length);
  /** The rows on the register before this drop, and the row each paper of it landed on. */
  const before = new Set(canvas.evidence.map((e) => e.id));
  const landedOn: Array<string | undefined> = new Array(files.length);
  /** One paper is put on the file at a time: each lands on the record as the one before it left it. */
  let landing: Promise<void> = Promise.resolve();
  /** The questionnaires this drop held, by their place in it; the files it could not tell; and what could not be taken in. */
  const taken: Array<{ index: number; id: string }> = [];
  const unsure: Array<{ index: number; fileName: string; between: 'questionnaire' | 'photo' }> = [];
  const refused: string[] = [];
  /** What became of each voice note and each photograph of the site, by its place in the drop, and the cards the notes raised. */
  const fromSite: Array<{ index: number; said: string }> = [];
  const siteCards: ChatProposal[] = [];
  let photosFiled = 0;

  /** One line on the stream and one on the desk for a file that is no paper: what became of it. */
  /**
   * One thing put on the file after the one before it. A link that fails is
   * that file's failure and nobody else's: it is said in the reply, and the
   * papers behind it still land. Before this one failed save left the chain
   * broken, so nothing after it landed and the reply never ended.
   */
  const link = (fileName: string, work: () => Promise<void>): Promise<void> => {
    const mine = landing.then(work).catch((err: unknown) => {
      console.warn(`[reading] ${fileName} could not be put on the file: ${(err as Error).message}`);
      refused.push(`${fileName}: something went wrong as it was put on the file. Check it is in the documents; if it is not, say “Read the filed documents”.`);
    });
    landing = mine;
    return mine;
  };
  /** The photographs of the site this drop filed, read once the reply has gone: what each shows arrives when it arrives. */
  const toRead: Array<{ fileName: string; on: EvidenceRecord; bytes: Buffer }> = [];

  const tookAs = (row: ChatIngestFile, as: 'voice' | 'photo', said: string): void => {
    reading({ type: 'reading', event: 'taken', key: row.storageKey, as, said: said.replace(/\.$/, '') });
    line({ type: 'step', step: { id: randomUUID(), at: new Date().toISOString(), kind: 'tool_result', label: `${row.fileName}: ${said.charAt(0).toLowerCase()}${said.slice(1).replace(/\.$/, '')}` } });
  };

  /**
   * A voice note: put into words by the transcriber, its words kept beside
   * it, and what it says proposed as a site entry on a card. A note that was
   * not put into words stays noted as a file not read, to be tried again.
   */
  const voice = async (index: number, row: ChatIngestFile, file: IngestUpload): Promise<'taken'> => {
    reading({ type: 'reading', event: 'start', key: row.storageKey, fileName: row.fileName, mimeType: row.mimeType, sizeBytes: row.sizeBytes, index, total: files.length });
    const heard = await takeVoiceNote({ project, file: row, bytes: file.buffer, actor, captured: file.captured });
    await link(row.fileName, async () => {
      await store.syncProject(project.id, { force: true });
      if (heard.card) {
        for (const held of new Set([project, canvas])) (held.chatProposals ??= []).push(heard.card);
        siteCards.push(heard.card);
      }
      if (heard.transcribed) {
        dropNotes([row.storageKey]);
        // A note that came in as a large file sits on a row: marked as read, so reading the filed documents does not take it again.
        const holder = canvas.evidence.find((e) => e.attachments.some((a) => a.storageKey === row.storageKey));
        if (holder) {
          holder.modelReadAt = new Date().toISOString();
          holder.modelReadVersion = MODEL_READER_VERSION;
        }
      }
      project.updatedAt = new Date().toISOString();
      await store.save();
      fromSite.push({ index, said: heard.said });
      tookAs(row, 'voice', heard.said);
    });
    return 'taken';
  };

  /**
   * A photograph of the site: on the register under Progress with its date,
   * saved, and then read by the photo reader, whose reading is kept as its
   * suggestion.
   */
  const photo = async (index: number, row: ChatIngestFile, file: IngestUpload): Promise<'taken'> => {
    let filed: EvidenceRecord | undefined;
    await link(row.fileName, async () => {
      await store.syncProject(project.id, { force: true });
      const { row: on, said } = fileSitePhoto({ project: canvas, file: row, bytes: file.buffer, actor, captured: file.captured });
      filed = on;
      landedOn[index] = on.id;
      photosFiled += 1;
      dropNotes([row.storageKey]);
      project.updatedAt = new Date().toISOString();
      await store.save();
      fromSite.push({ index, said: `${said}.` });
      reading({ type: 'reading', event: 'filed', key: row.storageKey, row: on });
      tookAs(row, 'photo', said);
    });
    // What it shows is read after the reply, never before it (the end of `readAndFile`).
    if (filed) toRead.push({ fileName: row.fileName, on: filed, bytes: file.buffer });
    return 'taken';
  };

  /**
   * A questionnaire taken in, saved: on the project as a questionnaire, and
   * no longer a file waiting to be filed. Its answers are suggested once
   * every paper of the drop is on the file.
   */
  const takeIn = async (index: number, row: ChatIngestFile, from: ReadQuestionnaire): Promise<void> => {
    try {
      await store.syncProject(project.id, { force: true });
      // Under the department of the page it was dropped on, where that page shows the Questions step. Any other page's is Engineering's, as a drop on Overview is.
      const on = fields.place?.department;
      const department = on && departmentDefinition(on)?.status === 'live' ? on : undefined;
      const record = addQuestionnaire(project, { title: row.fileName.replace(/\.[a-z0-9]+$/i, '').replace(/[_-]+/g, ' '), department, fileName: row.fileName, fileKey: row.storageKey, parsed: from.parsed, leftOut: from.leftOut }, actor);
      dropNotes([row.storageKey]);
      project.updatedAt = new Date().toISOString();
      await store.save();
      taken.push({ index, id: record.id });
      const said = `A questionnaire: ${plural(record.questions.length, 'question')}`;
      reading({ type: 'reading', event: 'taken', key: row.storageKey, as: 'questionnaire', said, questionnaireId: record.id, department: questionnaireDepartment(record) });
      line({ type: 'step', step: { id: randomUUID(), at: new Date().toISOString(), kind: 'tool_result', label: `${row.fileName}: ${said.charAt(0).toLowerCase()}${said.slice(1)}` } });
    } catch (err) {
      refused.push(`${row.fileName} was not taken in as a questionnaire: ${(err as Error).message}`);
    }
  };
  /** A file settled without being read as a paper: taken in as a questionnaire, or left for the person to say what it is. */
  const settle = async (index: number, row: ChatIngestFile, sorted: Extract<Dropped, { as: 'questionnaire' | 'unsure' }>): Promise<'taken' | 'asked'> => {
    if (sorted.as === 'unsure' || !sorted.read) {
      const between = sorted.as === 'unsure' ? sorted.between : 'questionnaire';
      unsure.push({ index, fileName: row.fileName, between });
      // Asked about, and so not being read: its note says so, and a page opened meanwhile does not say it is on its way.
      noteAsked(new Set([project, canvas]), row.storageKey, between);
      project.updatedAt = new Date().toISOString();
      await store.save();
      reading({ type: 'reading', event: 'read', key: row.storageKey, facts: [], failure: `Not read yet: ${between === 'photo' ? 'a photograph of the site' : 'a questionnaire'}, or a paper to file? Say which in the chat.` });
      return 'asked';
    }
    const from = sorted.read;
    await link(row.fileName, () => takeIn(index, row, from));
    return 'taken';
  };

  /**
   * A paper on the project's file the moment it is read, saved.
   *
   * Reading can take minutes, long enough for the file to move on another
   * instance, so the paper lands on the file as it stands now. A paper that
   * could not be put there is left for the turn to file with the rest.
   */
  const land = async (paper: ChatIngestFile, index: number, bytes?: Buffer): Promise<void> => {
    try {
      // Each page's text beside its file, so a later question can be answered from the whole paper.
      await keepPageTexts(project.id, [paper]);
      await store.syncProject(project.id, { force: true });
      const evidenceId = landIngestFile(canvas, paper, actor, sitting);
      // On its row now: no longer a file waiting to be filed, unread (`dropNotes` says where the note stays).
      dropNotes([paper.storageKey]);
      // How much of the file was read goes with the file, onto its row.
      keepReadings(canvas, [paper]);
      if (canvas !== project) keepReadings(project, [paper]);
      // A cost report's rows and a report's observations are offered as it lands: to the Cost Report, to Technical. Each waits for a person.
      let rows = offerRowsOfPaper(canvas, evidenceId, paper);
      project.updatedAt = new Date().toISOString();
      await store.save();
      // Tables that are pictures, where a model is set up: it is shown those pages once the paper is safely on the file.
      if (evidenceId && bytes && rows.askModel?.length) {
        const answered = await readCostPictures(paper, bytes, rows.askModel);
        if (answered) {
          await store.syncProject(project.id, { force: true });
          rows = offerModelRowsOfPaper(canvas, evidenceId, paper, answered);
          project.updatedAt = new Date().toISOString();
          await store.save();
        }
      }
      read[index] = { ...paper, landed: true };
      landedOn[index] = evidenceId;
      const row = evidenceId ? canvas.evidence.find((e) => e.id === evidenceId) : undefined;
      reading({ type: 'reading', event: 'filed', key: paper.storageKey, ...(row ? { row } : {}) });
      const waiting = row ? proposedFacts(row).length : 0;
      line({
        type: 'step',
        step: {
          id: randomUUID(),
          at: new Date().toISOString(),
          kind: 'tool_result',
          label: `${paper.fileName} is on the file${waiting ? `, ${plural(waiting, 'value')} waiting` : paper.readFailure ? ', unread' : ''}${rowsOfferedSaid(rows) ? `, ${rowsOfferedSaid(rows)}` : ''}`,
        },
      });
    } catch (err) {
      console.warn(`[reading] could not file ${paper.fileName} as it was read: ${(err as Error).message}`);
    }
  };

  const lanes = await together(dropped, PAPERS_AT_ONCE, async ({ file, index, storageKey, row, named }): Promise<'read' | 'left' | 'taken' | 'asked'> => {
    // A turn with a budget stops starting papers when it is spent, and says how many are left.
    if (fields.readBudgetMs && index > 0 && Date.now() - started > fields.readBudgetMs) return 'left';
    let paper: ChatIngestFile = { ...row };
    /** Whether the file is the notes of a meeting, or may be: such a file is the meeting rules' to keep, and is put on no row. */
    let notes: 'yes' | 'maybe' | 'no' = 'no';
    try {
      if (lost.has(storageKey)) throw new Error('it could not be stored');
      // Sound is not read as a page is. What it is, is still decided in the one place.
      if (isVoiceNote(row) && (await whatWasDropped({ project, paper: row, file, fresh: true, whole: canvas === project })).as === 'voice') return await voice(index, row, file);
      reading({ type: 'reading', event: 'start', ...named });
      // Read here first, with no model: text layer or OCR, then what the
      // document is and states. See `documents/intake`.
      // The file under way stops sending pages to OCR a minute past the budget,
      // so the turn ends inside the function's limit with what it has read.
      const deadline = fields.readBudgetMs ? started + fields.readBudgetMs + 60_000 : undefined;
      /** The file's text page by page, where this server read it. */
      let pageTexts: string[] | undefined;
      if (!(fields.modelOnly?.has(storageKey) && modelReader)) {
        paper = await readIngestLocally(row, file.buffer, (step) => line({ type: 'step', step }), {
          deadline,
          onPage: (page, of) => reading({ type: 'reading', event: 'page', key: storageKey, page, of }),
          onPages: (pages) => (pageTexts = pages),
        });
      }
      // The local reader takes no words from a Word file. Its own are enough to tell what it is, and for the meeting rules to read.
      if (!paper.excerpt && /\.docx$/i.test(row.fileName)) paper = { ...paper, excerpt: wordsOfDocx(file.buffer) };
      /*
       * What the file is: a paper, the notes of a meeting, or a questionnaire.
       * Decided once, in one place (`whatWasDropped`), from the file as it was
       * just read, and before a model is asked or anything is put on a row.
       */
      // What a person said the file is: pressed for a file held earlier, or typed with the file as it is dropped again.
      // A file the chat asked about once, read again with no answer given, is a paper: the question is not put twice.
      const said = fields.dropAs?.get(storageKey) ?? (fields.saidOf?.fileName === row.fileName ? fields.saidOf.as : undefined) ?? (file.storageKey && wasAsked(project, storageKey) ? 'paper' : undefined);
      const what = await whatWasDropped({
        project,
        paper,
        file,
        said,
        fresh: !file.storageKey || said === 'questionnaire',
        whole: canvas === project,
        pages: pageTexts,
        view: file.captured?.view,
      });
      if (what.as === 'questionnaire' || what.as === 'unsure') return await settle(index, row, what);
      if (what.as === 'photo') return await photo(index, row, file);
      if (what.as === 'notes') notes = what.sure ? 'yes' : 'maybe';
      // It might have been a questionnaire and could not be opened as one: said, since it is filed as a paper.
      if (what.as === 'paper' && what.why) refused.push(`${row.fileName}: ${what.why}`);
      reading({
        type: 'reading',
        event: 'read',
        key: storageKey,
        label: paper.read?.label,
        method: paper.read?.method,
        pages: paper.pages,
        facts: paper.read?.facts ?? [],
        summary: paper.read?.summary,
        failure: paper.readFailure,
      });
      /*
       * The model reads afterwards, and only where one is configured — asking
       * an unconfigured one just streams "Model request failed" under a
       * document that was already read. Its reading is laid over the local
       * one; its failure never replaces it. Only the documents this server's
       * reader did not understand: see `needsModelReading`.
       */
      if (modelReader && notes === 'no' && needsModelReading(paper)) {
        try {
          const [answer] = await enrichIngestWithDocumentIntelligence({
            project: canvas,
            files: [{ ...paper, read: undefined }],
            // The local reading is not handed over, so what it took the paper for is: the reader answers in that kind's keys.
            papers: [paper.read?.type],
            buffers: [file.buffer],
            // What this server already read, so a quote found in its page's own
            // words is placed there without another model call.
            pageTexts: [pageTexts],
            // Leave room inside the function's ceiling for the last read and the save.
            deadline: started + MODEL_READ_BUDGET_MS,
            stopAt: started + MODEL_READ_STOP_MS,
            // The local reading already announced each file. The model's own
            // "Reading …" would say it twice, and its failure is not news about a
            // document that was read — so only its progress passes through.
            onStep: (step) => {
              if (/^Reading /.test(step.label) || /fail|error|could not|unavailable/i.test(step.label) || step.kind === 'error') return;
              line({ type: 'step', step });
            },
            onSpend: (spend) => {
              readAnything = true;
              readCostUsd += spend.usd;
              readCostExact = readCostExact && spend.exact;
            },
            onFile: (_n, phase, answered) => {
              reading(
                phase === 'start' || !answered
                  ? { type: 'reading', event: 'model', key: storageKey, phase }
                  : {
                      type: 'reading',
                      event: 'model',
                      key: storageKey,
                      phase,
                      facts: answered.modelFacts,
                      notes: answered.extractionNotes,
                      kind: answered.kindHint,
                      failure: answered.readFailure,
                    },
              );
            },
          });
          paper = mergeModelReading(paper, answer);
          // What the two readings come to once laid together, so the desk shows what the cards will carry and not what stood before.
          if (paper.read) reading({ type: 'reading', event: 'merged', key: storageKey, facts: paper.read.facts });
        } catch {
          /* this server's reading stands */
        }
      }
    } catch (err) {
      // One paper failing is that paper's: it is filed unread, and the rest go on.
      console.warn(`[reading] ${row.fileName} could not be read: ${(err as Error).message}`);
      paper = { ...row, readFailure: 'The file could not be read.' };
      reading({ type: 'reading', event: 'read', key: storageKey, facts: [], failure: paper.readFailure });
    }
    read[index] = paper;
    // Notes of a meeting are no paper: the turn keeps them as a meeting, or asks. Their pages are still kept, with the turn.
    if (notes !== 'no') return 'read';
    await link(row.fileName, () => land(paper, index, file.buffer));
    return 'read';
  });
  await landing;

  /*
   * The reply. Whatever goes wrong in writing it, the stream ends and says
   * what became of each file: a reply left open is a page that waits for
   * ever, with papers on the file it never hears of.
   */
  try {

  const enriched = read.filter((paper): paper is ChatIngestFile => paper !== undefined);
  let unread = lanes.filter((lane) => lane.status === 'fulfilled' && lane.value === 'left').length;
  // A paper that could not be put on the file as it was read still has its pages kept, with the turn.
  await keepPageTexts(project.id, enriched.filter((paper) => !paper.landed));
  /*
   * Reading can take minutes, long enough for the file to move on another
   * instance: a card approved, a row filed. The result lands on the file as
   * it stands now, not as it stood when the reading began.
   */
  await store.syncProject(project.id, { force: true });
  turnsBefore = project.conversation.length;
  // Every paper read is filed by this turn or was filed as it landed: none is left waiting as a file unread. On the project
  // itself an outside collaborator's paper that made a row of its own is on none, and its note stays (`dropNotes`).
  dropNotes(enriched.map((paper) => paper.storageKey));
  const waitsForTheFirm = canvas === project ? [] : enriched.filter((paper) => !onTheRecord(paper.storageKey)).map((paper) => paper.fileName);
  // The rows this drop added sit on the register in the order dropped, whichever paper was read first.
  const added = [...new Set(landedOn.filter((id): id is string => id !== undefined && !before.has(id)))];
  const slots = canvas.evidence.flatMap((e, at) => (added.includes(e.id) ? [at] : []));
  const rowOf = new Map(canvas.evidence.map((e) => [e.id, e] as const));
  if (slots.length === added.length) added.forEach((id, n) => (canvas.evidence[slots[n]!] = rowOf.get(id)!));
  const question = fields.question ?? '';
  const viewContext = fields.viewContext;
  const continues = carriedChat(canvas, fields.continues);
  // Answers are suggested once every paper of the drop is on the file: what one of them states may answer a question.
  const questionnaires = taken
    .sort((a, b) => a.index - b.index)
    .map(({ id }) => {
      suggestFromFile(project, id, actor);
      return findQuestionnaire(project, id);
    });
  // Pictures made smaller before they were sent: said, since the smaller copy is the one that is kept.
  const smaller = dropped.flatMap(({ file }) => (file.captured?.shrunkTo ? [file.captured.shrunkTo] : []));
  const sorted = [
    ...questionnaires.map(takenInSaid),
    ...fromSite.sort((a, b) => a.index - b.index).map(({ said }) => said),
    ...(smaller.length
      ? [`${smaller.length === 1 ? 'One picture was' : `${smaller.length} pictures were`} made smaller before ${smaller.length === 1 ? 'it was' : 'they were'} sent, to ${Math.min(...smaller).toLocaleString('en-IN')} pixels on the long side. The smaller ${smaller.length === 1 ? 'copy is' : 'copies are'} what is kept here.`]
      : []),
    ...(waitsForTheFirm.length ? [`Kept for the firm to put on the register: ${waitsForTheFirm.join(', ')}.`] : []),
    ...refused,
    ...unsure.sort((a, b) => a.index - b.index).map(({ fileName, between }) => unsureSaid(fileName, between)),
  ];
  // The notes of a meeting among them are read by the meeting reader, for the turn that keeps them.
  const meetingReadings = canvas === project ? await readDroppedNotes(project, enriched) : undefined;
  for (const paper of enriched) {
    const notes = meetingReadings?.[paper.storageKey];
    if (paper.landed || (!notes && meetingNotesOf(project, paper) === 'no')) continue;
    // Not a paper, so it lands on no row: said in a line of its own, so nobody waits for it to.
    const said = notes ? `Notes of a meeting: ${plural(notes.items.length, 'item')} proposed` : 'These may be the notes of a meeting: the chat asks';
    reading({ type: 'reading', event: 'taken', key: paper.storageKey, as: 'notes', said });
    line({ type: 'step', step: { id: randomUUID(), at: new Date().toISOString(), kind: 'tool_result', label: `${paper.fileName}: ${said.charAt(0).toLowerCase()}${said.slice(1)}` } });
  }
  // A drop that held no paper, and no words, is answered by what became of it and nothing else.
  const result = enriched.length || !sorted.length || droppedAnswer(question) === null && question.trim()
    ? applyProjectChat(canvas, droppedAnswer(question) ? '' : question, {
        actor,
        mayDecide: decidesFor(req, project),
        viewContext,
        place: fields.place,
        outside: canvas !== project,
        ingest: enriched,
        meetingReadings,
        sitting,
        chat: { sessionId: ownSitting(project, fields.sessionId, actor), continues, startedAt: fields.sessionStartedAt, actor },
        spend: readAnything ? { usd: readCostUsd, exact: readCostExact } : undefined,
        modelReader,
      })
    : saidOfDrop(canvas, actor, question);
  /*
   * What the drop took in that is no paper read. The reply names each, so
   * that the chips under it are the ways to them (`turnChips`): a photograph
   * of the site is a paper this reply filed; a questionnaire, and a voice
   * note kept and not put into words, are named beside the records it cites,
   * the note by the card it waits on. Each is lit where it is opened.
   */
  const photographs = fromSite.flatMap(({ index }) => landedOn[index] ?? []);
  const unheard = fromSite.flatMap(({ index }) =>
    landedOn[index] ? [] : (canvas.chatProposals ?? []).filter((card) => isNotReadYetCard(card) && card.payload.storageKey === dropped[index]!.storageKey).map((card) => card.id),
  );
  const takenIn = [...taken.map(({ id }) => id), ...unheard];
  if (photographs.length || takenIn.length) {
    result.assistantTurn.citedEvidenceIds = [...new Set([...result.assistantTurn.citedEvidenceIds, ...photographs])];
    result.assistantTurn.citedNodeIds = [...new Set([...(result.assistantTurn.citedNodeIds ?? []), ...takenIn])];
    result.highlightIds = [...new Set([...result.highlightIds, ...photographs, ...takenIn])];
  }
  if (sorted.length) {
    result.assistantTurn.text = [result.assistantTurn.text, ...sorted].filter(Boolean).join('\n\n');
    const choices = unsure.flatMap(({ fileName, between }, n) => droppedChoices(fileName, n, between));
    if (choices.length) result.assistantTurn.choices = [...(result.assistantTurn.choices ?? []), ...choices];
    // The entries proposed from voice notes are this reply's cards: listed with it, so they are what "approve all" means.
    if (siteCards.length) {
      result.proposals = [...result.proposals, ...siteCards];
      result.assistantTurn.proposalIds = [...(result.assistantTurn.proposalIds ?? []), ...siteCards.map((card) => card.id)];
    }
    const last = canvas.conversation[canvas.conversation.length - 1];
    if (last?.id === result.assistantTurn.id && last !== result.assistantTurn) {
      last.text = result.assistantTurn.text;
      if (choices.length) last.choices = result.assistantTurn.choices;
      if (siteCards.length) last.proposalIds = result.assistantTurn.proposalIds;
    }
  }
  // How much of each file was read goes with the file: onto its row where it has one, else onto the card that will file it.
  keepReadings(canvas, enriched);
  // What this drop changed is kept with its reply, against the file as it stood before the drop: listed under it, and undone on its own.
  if (canvas === project) await keepTurnChanges(project, asItStood, result.assistantTurn);
  /*
   * The reply's receipt says how far the file moved, and the papers were put
   * on it as they were read, before this turn. So it is counted from the file
   * as it stood before the drop: the same turn, run on that copy, with every
   * paper filed by it. The copy is thrown away.
   */
  if (enriched.some((paper) => paper.landed)) {
    try {
      const receipt = applyProjectChat(asItStood, question, {
        actor,
        mayDecide: decidesFor(req, project),
        viewContext,
        place: fields.place,
        outside: canvas !== project,
        ingest: enriched.map(({ landed: _landed, ...paper }) => paper),
        meetingReadings,
        sitting,
        modelReader,
      }).assistantTurn.metrics;
      result.assistantTurn.metrics = receipt;
      const said = canvas.conversation[canvas.conversation.length - 1];
      if (said?.id === result.assistantTurn.id) said.metrics = receipt;
    } catch {
      /* the reply goes without its receipt */
    }
  }
  sayWhatIsMissing(seen, question, result);
  unread += fields.unreadBeyond ?? 0;
  if (unread) {
    const more = `${unread} more filed document${unread === 1 ? ' is' : 's are'} still to be read. Say "Read the filed documents" again to carry on.`;
    result.assistantTurn.text = `${result.assistantTurn.text}\n\n${more}`;
    const last = canvas.conversation[canvas.conversation.length - 1];
    if (last?.id === result.assistantTurn.id && last !== result.assistantTurn) last.text = result.assistantTurn.text;
  }
  stampSession(result, ownSitting(project, fields.sessionId, actor), { continues, place: fields.place });
  mergeConversation(project, canvas, actor, turnsBefore, grantedFieldReach(req, project));
  // Who asked and where is written after the turn was first saved: the record has to count as changed for that to reach storage.
  project.updatedAt = new Date().toISOString();
  if (canvas !== project) keepReadings(project, enriched);
  await store.save();
  line({ type: 'result', ...result, project: canvas });
  res.end();
  } catch (err) {
    console.warn(`[reading] the reply to a drop could not be written: ${(err as Error).message}`);
    const became = dropped.map(({ index, row }) => {
      const on = Boolean(read[index]?.landed || landedOn[index] || taken.some((t) => t.index === index) || fromSite.some((f) => f.index === index));
      return `${row.fileName}: ${on ? 'on the file' : 'kept, and not yet on the file'}`;
    });
    line({ type: 'error', error: `The reply could not be written. ${became.join('. ')}. Say “Read the filed documents” for anything not yet on the file.` });
    if (!res.writableEnded) res.end();
  }
  /*
   * What each photograph shows is read now, after the reply, three at a time
   * as papers are. A drop of photographs used to have no reply, and no cards,
   * for as long as a reader took to answer. The reader has a time limit of
   * its own (`PHOTO_READ_LIMIT_MS`), and what it says is kept on the
   * photograph as its suggestion when it comes. None is started once the
   * turn's time is spent: that photograph stays on the file, unread.
   */
  await together(toRead, PAPERS_AT_ONCE, async ({ fileName, on, bytes }) => {
    if (Date.now() > started + MODEL_READ_STOP_MS) return;
    try {
      const write = await readSitePhoto({ project: canvas, row: on, bytes, actor });
      if (!write) return;
      await link(fileName, async () => {
        await store.syncProject(project.id, { force: true });
        write();
        project.updatedAt = new Date().toISOString();
        await store.save();
      });
    } catch (err) {
      console.warn(`[reading] the photograph ${fileName} was filed and not read: ${(err as Error).message}`);
    }
  });
}

projectsRouter.post('/:projectId/chat/files', chatUpload.array('files', 10), asChatMessage, async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) {
    res.status(400).json({ error: 'No files uploaded' });
    return;
  }
  const body = (req.body ?? {}) as Record<string, unknown>;
  // What the page knew of each file and the bytes may not say: the day on it, a camera's date, how long a recording runs.
  const captured = capturedFrom(body.captured, files.length);
  await ingestTurn(req, res, project, files.map((file, i) => ({ originalname: file.originalname, mimetype: file.mimetype, size: file.size, buffer: file.buffer, captured: captured[i] })), {
    question: typeof body.question === 'string' ? body.question : '',
    saidOf: droppedAnswer(typeof body.question === 'string' ? body.question : '') ?? undefined,
    viewContext: typeof body.viewContext === 'string' ? body.viewContext : undefined,
    place: placeFromForm(body.place) ?? chatPlaceFrom(undefined, typeof body.viewContext === 'string' ? body.viewContext : undefined),
    sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
    continues: typeof body.continues === 'string' ? body.continues : undefined,
    sessionStartedAt: typeof body.sessionStartedAt === 'string' ? body.sessionStartedAt.slice(0, 40) : undefined,
    ddId: body.ddId,
    scopeId: body.scopeId,
    checkId: body.checkId,
  });
});

/**
 * Whether a voice note can be put into words here, and where its sound is
 * sent, for the chat to say before the first one goes.
 */
projectsRouter.get('/:projectId/chat/voice', (req, res) => {
  if (!findProject(req.params.projectId)) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const { available, model, host } = transcriptionCapability();
  // `reads`: whether a reading model is then given the note's words (`takeVoiceNote`), so the notice can say so and only then.
  res.json({ available, ...(available ? { model, host, reads: agentCapability().available } : {}), maxBytes: UPLOAD_LIMITS.maxFileBytes, maxRequestBytes: UPLOAD_LIMITS.maxRequestBytes });
});

/**
 * The file a document card would file, so its pages can be shown beside the
 * card before anybody approves it. Only a card this person can see, and only
 * the file that card names.
 */
projectsRouter.get('/:projectId/chat/proposals/:proposalId/file', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const card = (viewFor(req, project).project.chatProposals ?? []).find((p) => p.id === req.params.proposalId);
  const storageKey = typeof card?.payload.storageKey === 'string' ? card.payload.storageKey : '';
  const fileName = typeof card?.payload.fileName === 'string' ? card.payload.fileName : 'document';
  const bytes = storageKey ? await storageAdapter.getDocument(project.id, storageKey) : null;
  if (!bytes) {
    res.status(404).json({ error: 'File not found' });
    return;
  }
  // Typed by its bytes, never by what the card or the uploader claimed.
  const { contentType, inline } = resolveServedType(bytes, fileName, false);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', documentDisposition(inline, fileName));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', String(bytes.length));
  res.setHeader('Cache-Control', 'private, max-age=900, must-revalidate');
  res.end(bytes);
});

projectsRouter.post('/:projectId/chat/proposals/:proposalId/commit', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = projectChatProposalBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const item = project.chatProposals.find((p) => p.id === req.params.proposalId);
  if (!item) {
    res.status(404).json({ error: 'Proposal not found' });
    return;
  }
  const mayDecide = decidesFor(req, project);
  // A card of check values takes a correction only from somebody who may decide it. From anybody else nothing is written, and the reply says whose it is.
  // Whatever the card, the correction is this commit's alone: a commit that is refused, or leaves the card waiting, leaves it as it was raised.
  const reviewed = item.kind !== 'record_check_fields' || mayDecide(departmentOfCheck(project, String(item.payload.checkId))) ? reviewCard(item, parsed.data.payload) : undefined;
  refreshProjectDerived(project);
  if (ADMIN_ONLY_PROPOSALS.has(item.kind)) {
    // The card stands for an admin's control, so approving it is an admin's act.
    if (!can(principalOf(req).role, 'admin')) {
      reviewed?.settle();
      res.status(403).json({ error: `Your role (${principalOf(req).role}) cannot approve that. A workspace admin can.` });
      return;
    }
    try {
      commitChatProposal(project, item.id, actorOf(req), { admin: true, mayDecide });
    } catch (err) {
      reviewed?.settle();
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not apply that.' });
      return;
    }
  }
  if (item.kind === 'run_screen') {
    const now = new Date().toISOString();
    await ensureIdentitySiteContext(project, projectToIdentity(project), now);
  }
  const placeBefore = projectSiteQuery(project);
  // By its id, as a pressed choice names it. The words only say what was done, and are ones no reader takes for an instruction.
  let result: ReturnType<typeof applyProjectChat>;
  try {
    result = applyProjectChat(project, CHOICE_SENTENCE.one, { actor: actorOf(req), mayDecide, sitting: { decision: 'accept', proposalIds: [item.id] } });
  } catch (err) {
    // A card the rules cannot carry out is that card failing: said, as the page's own accept says it, and nothing is saved.
    console.error('[chat] the rules threw on a card', err);
    fail(res, err, 'That could not be accepted.');
    return;
  } finally {
    reviewed?.settle();
  }
  // Approving "record the address as ..." is the moment the property moves.
  await refreshSiteContextIfMoved(project, placeBefore, new Date().toISOString());
  await rememberProject(project);
  await store.save();
  res.json({ ...result, project });
});

projectsRouter.post('/:projectId/chat/proposals/:proposalId/reject', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = projectChatProposalBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const item = project.chatProposals.find((p) => p.id === req.params.proposalId);
  if (!item) {
    res.status(404).json({ error: 'Proposal not found' });
    return;
  }
  refreshProjectDerived(project);
  let result: ReturnType<typeof applyProjectChat>;
  try {
    result = applyProjectChat(project, CHOICE_SENTENCE.aside, { actor: actorOf(req), mayDecide: decidesFor(req, project), sitting: { decision: 'aside', proposalIds: [item.id] } });
  } catch (err) {
    console.error('[chat] the rules threw on a card', err);
    fail(res, err, 'That could not be set aside.');
    return;
  }
  await store.save();
  res.json({ ...result, project });
});

/*
 * A chat's name.
 *
 * It is kept on the chat's own first turn, and the chat is looked for in the
 * thread as this person sees it. A collaborator's thread is their own turns,
 * so a chat that is somebody else's is not found, and naming one writes
 * nowhere a reader of the project would find a name that is not theirs.
 */
projectsRouter.patch('/:projectId/chat/sessions/:sessionId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = renameChatBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const renamed = renameChatSession(viewFor(req, project).project.conversation, req.params.sessionId, parsed.data.name);
  if (!renamed) {
    res.status(404).json({ error: 'Chat not found' });
    return;
  }
  // The store writes a project only when this has moved, and a name is worth keeping.
  project.updatedAt = new Date().toISOString();
  await store.save();
  res.json({ project });
});

projectsRouter.delete('/:projectId/chat', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    // Their own view of the thread is filtered; the thread itself is not
    // theirs to empty.
    assertWorkspaceWork(req, project, 'The conversation on this project');
  } catch (err) {
    fail(res, err);
    return;
  }
  const gone = [...project.conversation];
  clearProjectConversation(project);
  await store.save();
  // Nothing is left to undo these from.
  await forgetTurnChanges(project.id, gone);
  res.status(204).end();
});

projectsRouter.post('/:projectId/orchestrate', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = projectOrchestrateBodySchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const actor = actorOf(req);

  /*
   * Background mode. The model pass is the slow half — a planner call with
   * tools — and it produces cards a person reviews later anyway, so there is
   * nothing to watch while it runs.
   */
  if (req.query.background === '1' || req.query.background === 'true') {
    const started = await startBackgroundRun(project.id, 'orchestrate', { actor }, async (journal) => {
      const bgRun = runProjectOrchestrator(project, actor);
      await journal.step('rule_pass', `Rule pass proposed ${bgRun.draftIds.length} draft(s).`);
      if (agentCapability().available) {
        try {
          const extra = await runProjectOrchestratorAgent(project, actor, bgRun);
          if (extra.usedModel) {
            bgRun.source = 'model';
            bgRun.summary = extra.summary;
            const open = new Set(project.chatProposals.filter((p) => p.status === 'proposed').map((p) => p.title));
            for (const card of extra.proposals) {
              if (open.has(card.title)) continue;
              project.chatProposals.push(card);
              open.add(card.title);
            }
            await journal.step('model_pass', `Model pass queued ${extra.proposals.length} card(s).`);
          }
        } catch (err) {
          await journal.step('model_pass_failed', err instanceof Error ? err.message : String(err));
        }
      }
      await persistPaneWrite(req, project, `Orchestrator pass proposed ${bgRun.draftIds.length} draft(s).`);
      return `${bgRun.source === 'model' ? 'Rule + model pass' : 'Rule pass'}; ${bgRun.draftIds.length} draft(s).`;
    });
    res.status(202).json({ ...started, pollUrl: `/api/projects/${project.id}/runs/${started.runId}` });
    return;
  }

  const journal = await beginRun(project.id, 'orchestrate', { actor: actorOf(req) });
  const run = runProjectOrchestrator(project, actorOf(req));
  await journal.step('rule_pass', `Rule pass proposed ${run.draftIds.length} draft(s).`);
  const capability = agentCapability();
  if (capability.available) {
    try {
      const extra = await runProjectOrchestratorAgent(project, actorOf(req), run);
      if (extra.usedModel) {
        run.source = 'model';
        run.summary = extra.summary;
        const openTitles = new Set(project.chatProposals.filter((p) => p.status === 'proposed').map((p) => p.title));
        for (const card of extra.proposals) {
          if (openTitles.has(card.title)) continue;
          project.chatProposals.push(card);
          openTitles.add(card.title);
        }
        await journal.step('model_pass', `Model pass queued ${extra.proposals.length} card(s).`);
      }
    } catch (err) {
      await journal.step('model_pass_failed', err instanceof Error ? err.message : String(err));
      /* rule run already recorded */
    }
  }
  await journal.finish(`${run.source === 'model' ? 'Rule + model pass' : 'Rule pass'}; ${run.draftIds.length} draft(s).`);
  const drafts = project.aiDrafts.filter((d) => run.draftIds.includes(d.id));
  await persistPaneWrite(req, project, 'Orchestrated the next DD plan.');
  res.status(201).json({ run, drafts, project });
});

projectsRouter.post('/:projectId/ai/drafts/:draftId/commit', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    const result = commitAiDraft(project, req.params.draftId, actorOf(req));
    await persistPaneWrite(req, project, `Committed draft “${result.draft.title}”.`);
    res.json(result);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.delete('/:projectId', needs('admin'), async (req, res) => {
  // "Deleted" has to mean deleted. The project's documents go first, and what is kept about it only once they have.
  const outcome = await removeProject(req.params.projectId);
  if (outcome === 'absent') {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  if (outcome === 'kept') {
    res.status(503).json({ error: PROJECT_KEPT });
    return;
  }
  res.status(204).end();
});

projectsRouter.post('/:projectId/assets', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = createAssetBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const asset = addAsset(project, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Added asset “${asset.name}”.`, { citedNodeIds: [asset.id] });
    res.status(201).json(asset);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.post('/:projectId/stage', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = changeStageBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = changeStage(project, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Changed stage to ${parsed.data.stage}.`);
    res.json(record);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.post('/:projectId/assessments', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = createAssessmentBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const assessment = createAssessment(project, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Started “${assessment.name}”.`, { citedNodeIds: [assessment.id] });
    fireAndForget('assessment_started', {
      tenantId: principalOf(req).tenantId,
      project,
      actor: actorOf(req),
      detail: { assessmentId: assessment.id, assessmentName: assessment.name },
    });
    res.status(201).json(assessment);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.patch('/:projectId/assessments/:ddId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = patchStatusBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const assessment = setAssessmentStatus(project, req.params.ddId, parsed.data.status as never, actorOf(req));
    await persistPaneWrite(req, project, `Updated “${assessment.name}” to ${parsed.data.status}.`, { citedNodeIds: [assessment.id] });
    res.json(assessment);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.get('/:projectId/assessments/:ddId/changes', (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json(changesSincePrevious(projectFor(req, project), req.params.ddId));
});

projectsRouter.post('/:projectId/checks/:checkId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = recordCheckBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const check = recordCheckResult(project, req.params.checkId, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Recorded “${check.title}” as ${CHECK_RESULT_LABEL[check.result]}.`, {
      citedNodeIds: [check.id],
    });
    res.json({ check, project });
  } catch (err) {
    fail(res, err);
  }
});

/** What this check records, what it holds, and what those numbers say. */
projectsRouter.get('/:projectId/checks/:checkId/fields', (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    // Read off the caller's copy: a check outside a grant is not found, and what its fields wait on is judged by what they are handed.
    const seen = projectFor(req, project);
    const { check } = findCheck(seen, req.params.checkId);
    res.json({ checkId: check.id, title: check.title, ...checkFieldReading(check), ...checkFieldsShown(seen, check) });
  } catch (err) {
    fail(res, err);
  }
});

/**
 * Write values onto a check.
 *
 * All or nothing: a rejected value takes the whole write with it, and the
 * reasons come back per field so the caller can fix them rather than guess.
 * Writing values never records a result — what the numbers mean is arithmetic,
 * whether the check passes is somebody's judgement.
 */
projectsRouter.put('/:projectId/checks/:checkId/fields', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = recordCheckFieldsBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const outcome = recordCheckFields(
      project,
      req.params.checkId,
      parsed.data.values,
      actorOf(req),
      parsed.data.sourceEvidenceId,
    );
    if (outcome.rejected.length) {
      res.status(400).json({ error: outcome.rejected.map((r) => r.error).join(' '), rejected: outcome.rejected });
      return;
    }
    const written = Object.keys(parsed.data.values).length;
    await persistPaneWrite(req, project, `Recorded ${written} value${written === 1 ? '' : 's'} on “${outcome.check.title}”.`, {
      citedNodeIds: [outcome.check.id],
    });
    res.json({ checkId: outcome.check.id, ...outcome.reading, project });
  } catch (err) {
    fail(res, err);
  }
});

/* ==================================================================== */
/* Field sets: a function's sheets                                       */
/* ==================================================================== */

/**
 * What every route below asks first: the project, whether this caller's
 * reach takes in the function, and what their role there lets them do.
 *
 * A collaborator reaches a function's sheets where their grant names one of
 * the scopes its checks sit in, the same test their copy of the project is
 * cut by; outside it the sheet is not there to be written to. Who may change
 * a value is the department role: a lead, contributor or signer edits, and
 * only a lead or signer makes a value count.
 *
 * Every one of these routes writes, and each saves the whole project. So the
 * project is read afresh from storage first, past the throttle a plain read
 * is allowed: two people deciding different fields within that window would
 * otherwise each save a copy that had not heard of the other's decision.
 * This narrows that window to the length of one request; it does not close it.
 */
async function fieldSeat(req: Request, res: Response, fn: string | undefined): Promise<{ project: DdProject; options: FieldWriteOptions } | undefined> {
  await store.syncProject(req.params.projectId!, { force: true }).catch(() => undefined);
  const project = findProject(req.params.projectId!);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return undefined;
  }
  const access = accessTo(req, project);
  const reached = access.ok && (access.access.kind === 'full' || (fn !== undefined && fn !== SHARED_FN && fieldFunctionsInReach(access.access.grant)(fn)));
  if (!reached) {
    res.status(404).json({ error: 'Not found' });
    return undefined;
  }
  const me = principalOf(req);
  const person = { email: me.email, workspaceRole: me.role };
  return { project, options: { mayDecide: decidesFor(req, project), mayEdit: (department) => roleCanEdit(departmentRole(project, person, department)), roleIn: (department) => departmentRole(project, person, department) } };
}

function failField(res: Response, err: unknown): void {
  if (err instanceof FieldRefused) res.status(400).json({ error: err.message });
  else fail(res, err);
}

/** What a person types into a sheet. All or nothing. */
projectsRouter.put('/:projectId/fields/values', async (req, res) => {
  const parsed = setFieldValuesBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const set = fieldSet(parsed.data.set);
  const seat = await fieldSeat(req, res, set?.fn);
  if (!seat || !set) return;
  try {
    const outcome = setFieldValues(seat.project, { set: set.id, record: parsed.data.record, ...(parsed.data.period ? { period: parsed.data.period } : {}) }, parsed.data.values, actorOf(req), seat.options);
    if (outcome.rejected.length) {
      res.status(400).json({ error: outcome.rejected.map((r) => r.error).join(' '), rejected: outcome.rejected });
      return;
    }
    await persistPaneWrite(req, seat.project, `Recorded ${outcome.written.length} value${outcome.written.length === 1 ? '' : 's'} on ${set.title}.`);
    res.json({ project: seat.project });
  } catch (err) {
    failField(res, err);
  }
});

/** A person's decision on one field: accept, keep, set aside, dispute, not applicable, reopen. */
projectsRouter.post('/:projectId/fields/decide', async (req, res) => {
  const parsed = decideFieldBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  // A mirror holds nothing of its own. A decision sent to one is a decision on the field it reads, and is made there:
  // in that field's function, by that function's lead or signer, within that function's reach.
  const named = fieldSet(parsed.data.address.set);
  const mirrored = named?.fields.find((field) => field.key === parsed.data.address.field)?.sameAs;
  const set = mirrored ? fieldSet(mirrored.set) : named;
  const seat = await fieldSeat(req, res, set?.fn);
  if (!seat || !set) return;
  try {
    const { decision, ...input } = parsed.data;
    const address = mirrored ? { set: mirrored.set, field: mirrored.field, ...(mirrored.record ? { record: mirrored.record } : {}) } : parsed.data.address;
    // A check's field is decided on its check. A collaborator whose grant leaves that check out does not decide it, whichever assessment holds it.
    if (fieldCatalogFor(seat.project).checks.has(set.id)) assertMayWrite(req, seat.project, [checkHolding(seat.project, set.id)?.id]);
    decideField(seat.project, { ...address, fn: set.fn }, decision, actorOf(req), { value: input.value, pick: input.pick, reason: input.reason, note: input.note }, seat.options);
    const label = fieldSet(set.id, fieldCatalogFor(seat.project))?.fields.find((field) => field.key === address.field)?.label ?? address.field;
    // A record taken or left as a paper offered it is said as what it is: "Accepted a new purchase on Land purchases."
    const said = address.field === RECORD_AS_OFFERED ? `${FIELD_DECISION_SAID[decision]} a new ${set.records?.of ?? 'record'} on ${set.title}, as its paper offered it.` : `${FIELD_DECISION_SAID[decision]} “${label}” on ${set.title}.`;
    await persistPaneWrite(req, seat.project, said);
    res.json({ project: seat.project });
  } catch (err) {
    failField(res, err);
  }
});

const FIELD_DECISION_SAID: Record<FieldValueDecision, string> = {
  accept: 'Accepted',
  keep: 'Kept',
  set_aside: 'Set aside',
  dispute: 'Disputed',
  not_applicable: 'Marked not applicable',
  reopen: 'Reopened',
};

/** Accept every value one paper offered to a function's sheets, but for the ones a person has to name. */
projectsRouter.post('/:projectId/fields/accept-paper', async (req, res) => {
  const parsed = acceptPaperFieldsBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const seat = await fieldSeat(req, res, parsed.data.fn);
  if (!seat) return;
  try {
    const out = acceptAllFromPaper(seat.project, parsed.data.fn, parsed.data.evidenceId, actorOf(req), seat.options);
    if (out.accepted.length) await persistPaneWrite(req, seat.project, `Accepted ${out.accepted.length} value${out.accepted.length === 1 ? '' : 's'} from one paper.`, { citedEvidenceIds: [parsed.data.evidenceId] });
    res.json({ project: seat.project, accepted: out.accepted.length, left: out.left.length });
  } catch (err) {
    failField(res, err);
  }
});

/** Add a record to a set that repeats, or with `remove` take one off its list. */
projectsRouter.post('/:projectId/fields/records', async (req, res) => {
  const parsed = fieldRecordBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const set = fieldSet(parsed.data.set);
  // A shared record is the project's own: staff add one from whichever function they are on.
  const seat = await fieldSeat(req, res, set?.fn);
  if (!seat || !set) return;
  try {
    if (parsed.data.remove) {
      removeFieldRecord(seat.project, set.id, parsed.data.remove, actorOf(req), seat.options);
      await persistPaneWrite(req, seat.project, `Took a record off ${set.title}.`);
      res.json({ project: seat.project });
      return;
    }
    const out = addFieldRecord(seat.project, set.id, parsed.data.values, actorOf(req), seat.options);
    if (out.rejected.length) {
      res.status(400).json({ error: out.rejected.map((r) => r.error).join(' '), rejected: out.rejected });
      return;
    }
    await persistPaneWrite(req, seat.project, `Added a record to ${set.title}.`);
    res.json({ project: seat.project, recordId: out.record?.id });
  } catch (err) {
    failField(res, err);
  }
});

/**
 * Correcting a party on the project's People page: its name put right
 * (`name`), merged into another that is the same party (`into`), or taken
 * off the list (`remove`), which is refused with what refers to it while
 * anything does. A rename is for whoever edits the project's people; a merge
 * and a removal take a record off, and are for a lead or signer.
 */
projectsRouter.post('/:projectId/parties/:partyId', async (req, res) => {
  const parsed = partyCorrectionBodySchema.safeParse(req.body ?? {});
  if (!parsed.success || [parsed.data.name, parsed.data.into, parsed.data.remove].filter((given) => given !== undefined).length !== 1) {
    res.status(400).json({ error: 'Send a new name, the party to merge it into, or that it is to be removed.' });
    return;
  }
  const seat = await fieldSeat(req, res, SHARED_FN);
  if (!seat) return;
  try {
    const partyId = req.params.partyId!;
    if (parsed.data.name !== undefined) {
      const out = renameParty(seat.project, partyId, parsed.data.name, actorOf(req), seat.options);
      await persistPaneWrite(req, seat.project, `Renamed a party to ${out.name}.`);
    } else if (parsed.data.into !== undefined) {
      const out = mergeParties(seat.project, parsed.data.into, partyId, actorOf(req), seat.options);
      await persistPaneWrite(req, seat.project, `Merged a duplicate party into ${out.name}.`);
    } else {
      removeParty(seat.project, partyId, actorOf(req), seat.options);
      await persistPaneWrite(req, seat.project, 'Took a party off the list.');
    }
    res.json({ project: seat.project });
  } catch (err) {
    failField(res, err);
  }
});

/** Put a situation in play or take it out. Taking it out deletes nothing. */
projectsRouter.put('/:projectId/fields/situation', async (req, res) => {
  const parsed = situationBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const seat = await fieldSeat(req, res, parsed.data.fn);
  if (!seat) return;
  try {
    setSituation(seat.project, parsed.data.fn, parsed.data.key, parsed.data.on, actorOf(req), seat.options);
    await persistPaneWrite(req, seat.project, parsed.data.on ? 'Put a situation in play.' : 'Took a situation out of play.');
    res.json({ project: seat.project });
  } catch (err) {
    failField(res, err);
  }
});

/** Mark a section of a sheet not applicable with one of the five reasons, or with `null` ask it again. */
projectsRouter.put('/:projectId/fields/section', async (req, res) => {
  const parsed = sectionNaBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const set = fieldSet(parsed.data.set);
  const seat = await fieldSeat(req, res, set?.fn);
  if (!seat || !set) return;
  try {
    setSectionNotApplicable(seat.project, set.id, parsed.data.section, parsed.data.reason as NaReason | null, actorOf(req), { ...seat.options, note: parsed.data.note });
    await persistPaneWrite(req, seat.project, parsed.data.reason === null ? `Reopened a section of ${set.title}.` : `Marked a section of ${set.title} not applicable.`);
    res.json({ project: seat.project });
  } catch (err) {
    failField(res, err);
  }
});

/** Put a line under Due soon off until a day a person names, or with `null` bring it back. A lead's or signer's. */
projectsRouter.put('/:projectId/fields/snooze', async (req, res) => {
  const parsed = snoozeNeedBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const seat = await fieldSeat(req, res, parsed.data.fn);
  if (!seat) return;
  try {
    snoozeNeed(seat.project, parsed.data.fn, parsed.data.key, parsed.data.until, actorOf(req), seat.options);
    await persistPaneWrite(req, seat.project, parsed.data.until ? `Put a line off until ${parsed.data.until}.` : 'Brought a line back.');
    res.json({ project: seat.project });
  } catch (err) {
    failField(res, err);
  }
});

/**
 * A set kept by period: open a period from the last (a sheet held once is started on its first), issue one under a
 * name, open a revision beside an issued one, or pick from the set's list why a figure's movement is not explained.
 * Who may do each is asked of the department role: whoever edits opens or starts a period and picks a reason; a lead
 * or signer issues and revises.
 */
projectsRouter.post('/:projectId/fields/period', async (req, res) => {
  const parsed = fieldPeriodBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const set = fieldSet(parsed.data.set);
  const seat = await fieldSeat(req, res, set?.fn);
  if (!seat || !set) return;
  try {
    const { act, record, period, name, field, reason } = parsed.data;
    let said: string;
    let recordId = record;
    if (!set.records) {
      // A sheet held once is its own open period: it is issued, a period it issued is revised, and a reason is picked on the sheet.
      if (act === 'issue') {
        const issued = issueSheetPeriod(seat.project, set.id, { actor: actorOf(req), ...(name?.trim() ? { name } : {}) }, seat.options, { ...(period ? { period } : {}) });
        said = `Issued ${periodOfKey(issued.key)?.label ?? issued.key} of ${set.title}.`;
      } else if (act === 'revise') {
        if (!period) {
          res.status(400).json({ error: 'Say which period.' });
          return;
        }
        reviseSheetPeriod(seat.project, set.id, period, actorOf(req), seat.options);
        said = `Opened a revision of an issued period of ${set.title}.`;
      } else if (act === 'reason') {
        if (!field) {
          res.status(400).json({ error: 'Say which figure.' });
          return;
        }
        setSheetPeriodReason(seat.project, set.id, field, reason ?? null, actorOf(req), seat.options);
        said = `Picked why a figure of ${set.title} moved.`;
      } else {
        // A sheet nobody has kept by period yet is started on its first: today's, or one named. From there it is due each period.
        const started = startSheetPeriod(seat.project, set.id, actorOf(req), seat.options, { ...(period ? { period } : {}) });
        said = `Started ${set.title} on ${started.label}.`;
      }
      await persistPaneWrite(req, seat.project, said);
      res.json({ project: seat.project });
      return;
    }
    if (act === 'open') {
      const opened = openPeriod(seat.project, set.id, actorOf(req), seat.options, { ...(period ? { period } : {}) });
      recordId = opened.records[0]?.id;
      said = opened.made ? `Opened ${opened.period.label} on ${set.title}.` : `${opened.period.label} is already open on ${set.title}.`;
    } else if (!record) {
      res.status(400).json({ error: 'Say which period.' });
      return;
    } else if (act === 'issue') {
      issuePeriod(seat.project, set.id, record, { actor: actorOf(req), ...(name?.trim() ? { name } : {}) }, seat.options);
      said = `Issued a period of ${set.title}.`;
    } else if (act === 'revise') {
      recordId = revisePeriod(seat.project, set.id, record, actorOf(req), seat.options).id;
      said = `Opened a revision of an issued period of ${set.title}.`;
    } else {
      if (!field) {
        res.status(400).json({ error: 'Say which figure.' });
        return;
      }
      setPeriodReason(seat.project, set.id, record, field, reason ?? null, actorOf(req), seat.options);
      said = `Picked why a figure of ${set.title} moved.`;
    }
    await persistPaneWrite(req, seat.project, said);
    res.json({ project: seat.project, ...(recordId ? { recordId } : {}) });
  } catch (err) {
    failField(res, err);
  }
});

projectsRouter.post('/:projectId/evidence', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = createEvidenceBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const record = addEvidence(project, parsed.data, actorOf(req));
  await persistPaneWrite(req, project, `Added evidence “${record.title}”.`, { citedEvidenceIds: [record.id] });
  res.status(201).json(record);
});

projectsRouter.patch('/:projectId/evidence/:evidenceId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = patchEvidenceBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = updateEvidenceStatus(
      project,
      req.params.evidenceId,
      parsed.data.status,
      {
        rejectionReason: parsed.data.rejectionReason,
        considered: parsed.data.considered,
        used: parsed.data.used,
      },
      actorOf(req),
    );
    await persistPaneWrite(req, project, `Updated evidence “${record.title}” to ${record.status}.`, {
      citedEvidenceIds: [record.id],
    });
    res.json(record);
  } catch (err) {
    fail(res, err);
  }
});

/**
 * The same status onto a set of rows.
 *
 * The single-row route writes a thread turn each time, which is right for one
 * row and wrong for twenty: marking a batch received used to leave twenty
 * near-identical lines in the conversation and bury whatever was said before
 * it. Every id is checked before anything is written, so a stale id in the
 * middle of a set cannot leave the first half applied.
 */
projectsRouter.post('/:projectId/evidence/status', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = bulkEvidenceStatusBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const ids = [...new Set(parsed.data.ids)];
  const unknown = ids.find((id) => !project.evidence.some((e) => e.id === id));
  if (unknown) {
    res.status(404).json({ error: `Evidence not found on this project: ${unknown}` });
    return;
  }
  try {
    const actor = actorOf(req);
    for (const id of ids) {
      updateEvidenceStatus(project, id, parsed.data.status, {}, actor);
    }
    await persistPaneWrite(
      req,
      project,
      `Set ${ids.length} evidence row(s) to ${parsed.data.status}.`,
      { citedEvidenceIds: ids },
    );
    res.json({ updated: ids.length, project });
  } catch (err) {
    fail(res, err);
  }
});

const evidenceUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: UPLOAD_LIMITS.maxFileBytes, files: 10 },
  fileFilter: withSentFileName,
});

projectsRouter.post('/:projectId/evidence/:evidenceId/files', evidenceUpload.array('files', 10), async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) {
    res.status(400).json({ error: 'No files uploaded' });
    return;
  }
  /*
   * Capture mapping, sent as plain multipart fields beside the files.
   *
   * Applied to IMAGES only. A deed dropped into the same batch does not
   * inherit "north boundary, valuation inspection" just because the uploader
   * was standing somewhere when they picked the files — a scanned conveyance
   * has no capture facts, and giving it some would turn the moment somebody
   * dragged a file into the browser into a statement about the property.
   *
   * An unknown purpose or a visit that is not on this file is a 400 rather
   * than a silent drop: the person typed a mapping, and losing it quietly is
   * how the mapping stops happening.
   */
  const body = (req.body ?? {}) as Record<string, unknown>;
  const rawPurpose = typeof body.purpose === 'string' ? body.purpose.trim() : '';
  if (rawPurpose && !(CAPTURE_PURPOSES as readonly string[]).includes(rawPurpose)) {
    res.status(400).json({ error: `Unknown capture purpose "${rawPurpose}"` });
    return;
  }
  const visitId = typeof body.visitId === 'string' && body.visitId.trim() ? body.visitId.trim() : undefined;
  if (visitId && !(project.siteVisits ?? []).some((v) => v.id === visitId)) {
    res.status(400).json({ error: 'Site visit not found on this project' });
    return;
  }
  const assetId = typeof body.assetId === 'string' && body.assetId.trim() ? body.assetId.trim() : undefined;
  if (assetId && !project.assets.some((a) => a.id === assetId)) {
    res.status(400).json({ error: 'Asset not found on this project' });
    return;
  }
  const zone = typeof body.zone === 'string' ? body.zone.trim().slice(0, 120) : '';

  try {
    const attached = [];
    const reads: RegisterUpload[] = [];
    for (const file of files) {
      const storageKey = documentKey({ id: randomUUID(), fileName: file.originalname });
      const isImage = file.mimetype.startsWith('image/');
      // The phone already stamped where and when the shot was taken. Asking
      // somebody to retype what the file carries is how it stops being
      // recorded at all — and the source is kept so a coordinate read off the
      // file never reads like one a person vouched for.
      const exif = isImage ? readExifCapture(file.buffer) : {};
      const capture: CaptureFacts = isImage
        ? {
            ...(rawPurpose ? { purpose: rawPurpose as CapturePurpose } : {}),
            ...(visitId ? { visitId } : {}),
            ...(assetId ? { assetId } : {}),
            ...(zone ? { zone } : {}),
            ...(exif.takenAt ? { takenAt: exif.takenAt, takenAtSource: 'exif' as const } : {}),
            ...(exif.lat !== undefined && exif.lng !== undefined
              ? { lat: exif.lat, lng: exif.lng, latLngSource: 'exif' as const }
              : {}),
          }
        : {};
      await storageAdapter.putDocument(project.id, storageKey, file.buffer, file.mimetype);
      attached.push(
        attachEvidenceFile(
          project,
          req.params.evidenceId,
          {
            fileName: file.originalname,
            mimeType: file.mimetype,
            sizeBytes: file.size,
            storageKey,
            capture,
          },
          actorOf(req),
        ),
      );
      reads.push({
        evidenceId: req.params.evidenceId,
        buffer: file.buffer,
        fileName: file.originalname,
        mimeType: file.mimetype,
        sizeBytes: file.size,
        storageKey,
        sitePhoto: isImage && Boolean(rawPurpose || visitId),
      });
    }
    // On the record before anything reads them: a reader that hangs must not leave a filed paper unfiled.
    await store.save();
    // Read what was filed: facts onto the row, anything it would change as cards in chat.
    await readOntoRegister(project, reads, actorOf(req), { landed: (file) => savedAsRead(project, file) }).catch(() => undefined);
    await persistPaneWrite(req, project, `Attached ${plural(attached.length, 'file')} to evidence.`, {
      citedEvidenceIds: [req.params.evidenceId],
    });
    fireAndForget('evidence_uploaded', {
      tenantId: principalOf(req).tenantId,
      project,
      actor: actorOf(req),
      detail: { evidenceIds: [req.params.evidenceId], fileCount: attached.length },
    });
    res.status(201).json(attached);
  } catch (err) {
    fail(res, err);
  }
});

/**
 * A whole pack in one request.
 *
 * The per-row endpoint above writes a thread turn each time it runs, which is
 * right for one document and wrong for thirty: filing a folder used to bury the
 * conversation under sixty near-identical lines. `targets` is a JSON array of
 * evidence ids, one per file in order, so the client sends the mapping it has
 * already shown the person rather than the server guessing it again.
 */
projectsRouter.post('/:projectId/evidence/files', evidenceUpload.array('files', 40), async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0) {
    res.status(400).json({ error: 'No files uploaded' });
    return;
  }

  const rawTargets = (req.body as { targets?: unknown } | undefined)?.targets;
  let targets: unknown;
  try {
    targets = typeof rawTargets === 'string' ? JSON.parse(rawTargets) : rawTargets;
  } catch {
    res.status(400).json({ error: 'targets is not valid JSON' });
    return;
  }
  if (!Array.isArray(targets) || targets.length !== files.length || targets.some((t) => typeof t !== 'string' || !t)) {
    res.status(400).json({ error: 'targets must be one evidence id per uploaded file' });
    return;
  }
  const ids = targets as string[];
  // Every target is checked before a single byte is stored, so a typo in the
  // last mapping cannot leave the first twenty documents half-filed.
  const unknown = ids.find((id) => !project.evidence.some((e) => e.id === id));
  if (unknown) {
    res.status(404).json({ error: `Evidence not found on this project: ${unknown}` });
    return;
  }
  try {
    // The targets arrive in a multipart body, parsed after the router gate
    // ran, so this route asks for itself.
    assertMayWrite(req, project, ids);
  } catch (err) {
    fail(res, err);
    return;
  }

  try {
    const attached = [];
    const reads: RegisterUpload[] = [];
    for (const [i, file] of files.entries()) {
      const storageKey = documentKey({ id: randomUUID(), fileName: file.originalname });
      const isImage = file.mimetype.startsWith('image/');
      const exif = isImage ? readExifCapture(file.buffer) : {};
      const capture: CaptureFacts = isImage
        ? {
            ...(exif.takenAt ? { takenAt: exif.takenAt, takenAtSource: 'exif' as const } : {}),
            ...(exif.lat !== undefined && exif.lng !== undefined
              ? { lat: exif.lat, lng: exif.lng, latLngSource: 'exif' as const }
              : {}),
          }
        : {};
      await storageAdapter.putDocument(project.id, storageKey, file.buffer, file.mimetype);
      attached.push(
        attachEvidenceFile(
          project,
          ids[i] as string,
          {
            fileName: file.originalname,
            mimeType: file.mimetype,
            sizeBytes: file.size,
            storageKey,
            capture,
          },
          actorOf(req),
        ),
      );
      reads.push({ evidenceId: ids[i] as string, buffer: file.buffer, fileName: file.originalname, mimeType: file.mimetype, sizeBytes: file.size, storageKey });
    }
    // On the record before anything reads them: a reader that hangs must not leave a filed paper unfiled.
    await store.save();
    await readOntoRegister(project, reads, actorOf(req), { landed: (file) => savedAsRead(project, file) }).catch(() => undefined);
    const rows = new Set(ids).size;
    await persistPaneWrite(
      req,
      project,
      `Filed ${attached.length} document(s) against ${rows} evidence row(s).`,
      { citedEvidenceIds: [...new Set(ids)] },
    );
    fireAndForget('evidence_uploaded', {
      tenantId: principalOf(req).tenantId,
      project,
      actor: actorOf(req),
      detail: { evidenceIds: [...new Set(ids)], fileCount: attached.length },
    });
    res.status(201).json(attached);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.get('/:projectId/evidence/:evidenceId/files/:fileId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const evidence = project.evidence.find((e) => e.id === req.params.evidenceId);
  const file = evidence?.attachments.find((a) => a.id === req.params.fileId);
  if (!evidence || !file) {
    res.status(404).json({ error: 'File not found' });
    return;
  }
  const bytes = await storageAdapter.getDocument(project.id, file.storageKey);
  if (!bytes) {
    res.status(404).json({ error: 'File bytes not found' });
    return;
  }
  /*
   * The type is decided by the BYTES, never by `file.mimeType`.
   *
   * That field is whatever the client announced at upload — multer copies the
   * part header verbatim — so it is attacker-controlled and independent of
   * what was actually stored. This route used to echo it back and serve the
   * result `inline`, which is stored XSS: upload HTML announced as text/html,
   * send someone the `?inline=1` link, and it executes on this origin with
   * access to every project the API will answer for. `nosniff` does not help
   * when the declared type IS text/html.
   *
   * `document-file.ts` has held the correct rule and the signature sniffer
   * since before this route existed; it was reachable only from the retired
   * case path, so the defence sat on dead code while the live path shipped
   * the bug. Now they share one implementation, and only a type this app can
   * actually render is ever inlined.
   */
  const wantsInline = req.query.inline === '1' || req.query.inline === 'true';
  const { contentType, inline } = resolveServedType(bytes, file.fileName, !wantsInline);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', documentDisposition(inline, file.fileName));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', String(bytes.length));
  res.setHeader('Cache-Control', 'private, max-age=900, must-revalidate');
  res.end(bytes);
});

/**
 * Hand one record to a person.
 *
 * One route across every register rather than an `owner` on each register's
 * own patch, because assignment is one act. Splitting it is how five of them
 * come to exist and two do not — which is what this found: the model has
 * carried an `owner` on a finding, a risk and an evidence row from the start
 * and the API could only ever write the one on an action.
 *
 * The target arrives in the body, so the mounted write gate already refuses a
 * record outside a collaborator's grant with no check written here.
 */
projectsRouter.put('/:projectId/assign', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = assignBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const assigned = assignOwner(project, parsed.data.targetId, parsed.data.owner, actorOf(req));
    await persistPaneWrite(
      req,
      project,
      assigned.owner
        ? `Assigned “${assigned.title}” to ${assigned.owner}.`
        : `Cleared the owner on “${assigned.title}”.`,
      { citedNodeIds: [assigned.id] },
    );
    res.json({ assigned, project });
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.post('/:projectId/findings', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = createFindingBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const record = addFinding(project, parsed.data, actorOf(req));
  if (parsed.data.linkAssessmentIds?.length) {
    linkFindingAcross(project, record.id, { assessmentIds: parsed.data.linkAssessmentIds }, actorOf(req));
  }
  await persistPaneWrite(req, project, `Logged finding “${record.title}”.`, { citedNodeIds: [record.id] });
  res.status(201).json(record);
});

projectsRouter.post('/:projectId/findings/:findingId/links', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = linkFindingBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = linkFindingAcross(project, req.params.findingId, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Linked finding “${record.title}” across DDs.`, { citedNodeIds: [record.id] });
    res.json(record);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.patch('/:projectId/findings/:findingId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = patchStatusBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = patchRecordStatus(project, project.findings, req.params.findingId, parsed.data.status as never, 'finding', actorOf(req));
    await persistPaneWrite(req, project, `Updated finding “${record.title}” to ${parsed.data.status}.`, { citedNodeIds: [record.id] });
    res.json(record);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.patch('/:projectId/findings/:findingId/classification', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = classifyFindingBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = classifyFinding(project, req.params.findingId, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Classified finding “${record.title}”.`, { citedNodeIds: [record.id] });
    res.json(record);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.post('/:projectId/risks', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = createRiskBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const record = addRisk(project, parsed.data, actorOf(req));
  await persistPaneWrite(req, project, `Logged risk “${record.title}”.`, { citedNodeIds: [record.id] });
  res.status(201).json(record);
});

projectsRouter.patch('/:projectId/risks/:riskId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = patchStatusBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = patchRecordStatus(project, project.risks, req.params.riskId, parsed.data.status as never, 'risk', actorOf(req));
    await persistPaneWrite(req, project, `Updated risk “${record.title}” to ${parsed.data.status}.`, { citedNodeIds: [record.id] });
    res.json(record);
  } catch (err) {
    fail(res, err);
  }
});

/*
 * Requests: what the file is waiting on, and from whom. Changed by the
 * workspace; a collaborator reads the ones addressed to them.
 */
projectsRouter.post('/:projectId/requests', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = createRequestBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = addRequest(project, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `${record.status === 'sent' ? 'Sent' : 'Drafted'} a request to ${record.recipient}: “${record.title}”.`, { citedNodeIds: [record.id] });
    res.status(201).json(record);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.patch('/:projectId/requests/:requestId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = patchRequestBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = patchRequest(project, req.params.requestId, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Request to ${record.recipient} is now ${record.status}: “${record.title}”.`, { citedNodeIds: [record.id] });
    res.json(record);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.post('/:projectId/actions', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = createActionBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const record = addAction(project, parsed.data, actorOf(req));
  await persistPaneWrite(req, project, `Logged action “${record.title}”.`, { citedNodeIds: [record.id] });
  res.status(201).json(record);
});

projectsRouter.patch('/:projectId/actions/:actionId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = patchStatusBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = patchRecordStatus(project, project.actions, req.params.actionId, parsed.data.status as never, 'action', actorOf(req));
    await persistPaneWrite(req, project, `Updated action “${record.title}” to ${parsed.data.status}.`, { citedNodeIds: [record.id] });
    res.json(record);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.patch('/:projectId/actions/:actionId/cost', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = setActionCostBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = setActionCost(project, req.params.actionId, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Priced action “${record.title}”.`, { citedNodeIds: [record.id] });
    res.json(record);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.post('/:projectId/decisions', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = createDecisionBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const record = addDecision(project, parsed.data, actorOf(req));
  await persistPaneWrite(req, project, `Logged decision “${record.title}”.`, { citedNodeIds: [record.id] });
  res.status(201).json(record);
});

projectsRouter.patch('/:projectId/decisions/:decisionId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = patchStatusBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = patchRecordStatus(project, project.decisions, req.params.decisionId, parsed.data.status as never, 'decision', actorOf(req));
    await persistPaneWrite(req, project, `Updated decision “${record.title}” to ${parsed.data.status}.`, { citedNodeIds: [record.id] });
    res.json(record);
  } catch (err) {
    fail(res, err);
  }
});

/* ==================================================================== */
/* Site visits, capture and sheets                                       */
/* ==================================================================== */

projectsRouter.post('/:projectId/visits', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = createSiteVisitBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = addSiteVisit(project, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Recorded site visit “${record.title}”.`, { citedNodeIds: [record.id] });
    res.status(201).json(record);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.patch('/:projectId/visits/:visitId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = patchSiteVisitBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = patchSiteVisit(project, req.params.visitId, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Updated site visit “${record.title}”.`, { citedNodeIds: [record.id] });
    res.json(record);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.get('/:projectId/visits', (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  res.json({ visits: project.siteVisits ?? [], coverage: visitCoverage(project), concerns: captureConcerns(project) });
});

projectsRouter.patch('/:projectId/evidence/:evidenceId/files/:fileId/capture', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = setCaptureBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const attachment = setAttachmentCapture(project, req.params.evidenceId, req.params.fileId, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Described capture of “${attachment.fileName}”.`, { citedEvidenceIds: [req.params.evidenceId] });
    res.json(attachment);
  } catch (err) {
    fail(res, err);
  }
});

/**
 * Read the photographs on this file.
 *
 * One at a time when a `fileId` is given, otherwise every image no model has
 * looked at yet. Bounded concurrency and a hard cap, because a site visit
 * produces forty photographs and an unbounded fan-out over forty vision calls
 * is a bill nobody agreed to.
 *
 * A photographed DOCUMENT is handed straight to the extraction path rather
 * than described: a khata extract shot on a phone is worth the survey number
 * on it, not a sentence about a printed page. The photo agent's contribution
 * on that branch is the routing decision, which is exactly what it is for.
 */
projectsRouter.post('/:projectId/photographs/read', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const body = (req.body ?? {}) as { fileId?: string; evidenceId?: string; limit?: number };
  const actor = actorOf(req);

  const targets = body.fileId && body.evidenceId
    ? project.evidence
        .filter((e) => e.id === body.evidenceId)
        .flatMap((e) => e.attachments.filter((a) => a.id === body.fileId).map((a) => ({ evidenceId: e.id, attachment: a })))
    : unreadPhotographs(project).slice(0, Math.max(1, Math.min(PHOTO_READ_CAP, body.limit ?? PHOTO_READ_CAP)));

  if (!targets.length) {
    res.json({ read: 0, drafts: 0, documents: 0, note: 'No unread photograph on this file.' });
    return;
  }

  const identity = projectToIdentity(project);
  let drafts = 0;
  let documents = 0;
  const results: Array<{ fileName: string; subject: string; notes: number; error?: string }> = [];

  for (const target of targets) {
    const bytes = await storageAdapter.getDocument(project.id, target.attachment.storageKey);
    const capture = target.attachment.capture;
    const outcome = await runPhotoIntelligence({
      projectId: project.id,
      evidenceId: target.evidenceId,
      attachmentId: target.attachment.id,
      fileName: target.attachment.fileName,
      mimeType: target.attachment.mimeType,
      fileBytes: bytes ? Buffer.from(bytes) : null,
      identity,
      purposeLabel: capture?.purpose ? CAPTURE_PURPOSE_LABEL[capture.purpose] : undefined,
      zone: capture?.zone,
      takenAt: capture?.takenAt,
    });

    // Filed whatever the outcome. An empty observation carrying "we could not
    // read this one, here is why" is a materially different thing on a
    // diligence file from a photograph nobody has looked at yet, and a batch
    // that silently left twenty blank would erase that difference.
    const { drafts: made } = recordPhotoObservation(project, target.evidenceId, target.attachment.id, outcome.observation, actor);
    drafts += made.length;

    if (outcome.isDocument && bytes) {
      documents += 1;
      // The same bytes, through the agent that reads documents properly. Its
      // notes land on the evidence row, where an extraction's output belongs.
      const enriched = await enrichIngestWithDocumentIntelligence({
        project,
        files: [
          {
            fileName: target.attachment.fileName,
            mimeType: target.attachment.mimeType,
            sizeBytes: target.attachment.sizeBytes,
            storageKey: target.attachment.storageKey,
          },
        ],
        buffers: [Buffer.from(bytes)],
        // A paper read again from its row is told as the kind the row is typed as.
        papers: [readDocumentTypes().find(({ label }) => label === project.evidence.find((e) => e.id === target.evidenceId)?.documentType)?.type],
      });
      const row = project.evidence.find((e) => e.id === target.evidenceId);
      if (row && enriched[0]?.extractionNotes) row.extractionNotes = enriched[0].extractionNotes;
      if (row && enriched[0]?.quotes?.length) row.quotes = enriched[0].quotes;
    }

    results.push({
      fileName: target.attachment.fileName,
      subject: outcome.observation.subject,
      notes: outcome.observation.notes.length,
      ...(outcome.run.error ? { error: outcome.run.error } : {}),
    });
  }

  await persistPaneWrite(req, project, `Read ${plural(targets.length, 'photograph')} — ${plural(drafts, 'proposed finding')}.`, {
    citedEvidenceIds: [...new Set(targets.map((t) => t.evidenceId))],
  });
  res.json({ read: targets.length, drafts, documents, results });
});

/**
 * A person's own note on a photograph: one line, capped, and the only free
 * words about it. What a model says of a photograph is picks off lists. An
 * empty note takes the note away.
 */
projectsRouter.put('/:projectId/photographs/note', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const sent = (req.body ?? {}) as { evidenceId?: unknown; fileId?: unknown; text?: unknown };
  const text = typeof sent.text === 'string' && sent.text.length <= PHOTO_NOTE_MOST * 2 ? sent.text : undefined;
  const attachment = project.evidence.find((e) => e.id === sent.evidenceId)?.attachments.find((a) => a.id === sent.fileId);
  if (text === undefined || !attachment?.observation) {
    res.status(400).json({ error: 'Name a photograph that has been read, and send the note.' });
    return;
  }
  try {
    setPhotoNote(attachment.observation, text, actorOf(req), new Date().toISOString());
  } catch (err) {
    res.status(400).json({ error: (err as Error).message });
    return;
  }
  project.updatedAt = new Date().toISOString();
  await store.save();
  res.json(project);
});

projectsRouter.get('/:projectId/sheets', (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  // The fit is worked out here rather than stored, so a sheet can never carry
  // a placement from control points that were since moved.
  res.json({ sheets: sheetPlacements(project) });
});

projectsRouter.post('/:projectId/sheets', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = createSheetBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const record = addSheet(project, parsed.data, actorOf(req));
    await persistPaneWrite(req, project, `Added sheet “${record.title}”.`, { citedEvidenceIds: [record.evidenceId] });
    res.status(201).json(record);
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.put('/:projectId/sheets/:sheetId/control-points', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = setControlPointsBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const sheet = setSheetControlPoints(project, req.params.sheetId, parsed.data.points, actorOf(req));
    const reading = readSheetFit(sheet.controlPoints);
    await persistPaneWrite(req, project, `Placed sheet “${sheet.title}” — ${reading.say}`, { citedNodeIds: [sheet.id] });
    res.json({ sheet, reading });
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.delete('/:projectId/sheets/:sheetId', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  try {
    removeSheet(project, req.params.sheetId, actorOf(req));
    await store.save();
    res.status(204).end();
  } catch (err) {
    fail(res, err);
  }
});

projectsRouter.post('/:projectId/reports', async (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const parsed = generateReportBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  // A function's report opens with a section for each field it names: for somebody working from a grant, every one has to be theirs to read.
  const reach = grantedReach(req, project);
  const template = parsed.data.kind === 'function' ? functionReportTemplate(parsed.data.template) : undefined;
  if (reach && template && !reportTemplateInReach(template, reach)) {
    res.status(404).json({ error: 'Not found on this project' });
    return;
  }
  let report: ReturnType<typeof generateReport>;
  try {
    report = generateReport(
      project,
      { kind: parsed.data.kind, assessmentIds: parsed.data.assessmentIds, generatedBy: parsed.data.generatedBy ?? actorOf(req), period: parsed.data.period, audience: parsed.data.audience, template: parsed.data.template },
      actorOf(req),
    );
  } catch (err) {
    // A function's report names its template; one that is not declared is said, not written as an empty paper.
    res.status(400).json({ error: err instanceof Error ? err.message : 'That report could not be written.' });
    return;
  }
  await persistPaneWrite(req, project, `Generated “${report.title}”.`, { citedNodeIds: [report.id] });
  res.status(201).json(reportSeen(req, project, report.id) ?? { id: report.id });
});

/* ==================================================================== */
/* Editing a report                                                      */
/* ==================================================================== */

/** The same test, field by field: what a collaborator's chat may write back onto the sheets from their copy. Nothing for the firm's own people, whose chat runs on the project itself. */
function grantedFieldReach(req: Request, project: DdProject): ((set: string, field: string) => boolean) | undefined {
  const access = accessTo(req, project);
  return access.ok && access.access.kind === 'granted' ? fieldsInReach(access.access.grant) : undefined;
}

/** The test a grant's copy of the sheets is cut by, for somebody working from one. Nothing for the firm's own people, who read every field. */
function grantedReach(req: Request, project: DdProject): ((fn: string) => boolean) | undefined {
  const access = accessTo(req, project);
  return access.ok && access.access.kind === 'granted' ? fieldFunctionsInReach(access.access.grant) : undefined;
}

/**
 * A report as this caller reads it once a write has landed.
 *
 * Every report route answers with this and never with the report on the real
 * project: a section that reads another department's fields, a frozen row
 * and a paper the timer prepared are cut on a copy, and a route that answered
 * with the stored report would hand them back. The copy is made afresh, since
 * the one made for the request was made before the write.
 */
function reportSeen(req: Request, project: DdProject, reportId: string): GeneratedReport | undefined {
  const access = accessTo(req, project);
  const seen = access.ok && access.access.kind === 'granted' ? projectView(project, access.access).project : project;
  return seen.reports.find((report) => report.id === reportId);
}

/** Refuses a section whose source reads fields out of a grant's reach, before anything is written. True when it refused. */
function sourceOutOfReach(req: Request, res: Response, source: ReportBoundSource | undefined): boolean {
  const project = findProject(req.params.projectId!);
  const reach = project ? grantedReach(req, project) : undefined;
  if (!reach || !source || fieldSourceInReach(source, reach)) return false;
  res.status(404).json({ error: 'Not found on this project' });
  return true;
}

/**
 * Freezing what a report reads is the firm's.
 *
 * A frozen section says what the registers and the fields said on a day, and
 * an issued report is signed. Both are read off the whole file, so somebody
 * working from a grant would be freezing, under the firm's name, what they
 * may not read. They write sections and edit them; the firm's own people
 * detach and issue. True when it refused.
 */
function freezeRefused(req: Request, res: Response): boolean {
  const project = findProject(req.params.projectId!);
  if (!project || !grantedReach(req, project)) return false;
  res.status(403).json({ error: 'Freezing what a report reads, and issuing it, are for the firm’s own people.' });
  return true;
}

/**
 * One handler for every block operation.
 *
 * The operations themselves refuse what must be refused — writing into a
 * bound block, editing an issued report — by throwing with the reason a
 * person needs to read. Catching here and returning that reason as a 400
 * keeps the rule in one place: the route never re-implements a judgement the
 * operating model has already made.
 */
async function reportEdit(
  req: Parameters<Parameters<typeof projectsRouter.post>[1]>[0],
  res: Parameters<Parameters<typeof projectsRouter.post>[1]>[1],
  work: (project: DdProject, actor: string) => { note: string; cited?: string[] },
): Promise<void> {
  const project = findProject(req.params.projectId as string);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  const actor = actorOf(req);
  let outcome: { note: string; cited?: string[] };
  try {
    outcome = work(project, actor);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'That change could not be made.' });
    return;
  }
  await persistPaneWrite(req, project, outcome.note, { citedNodeIds: outcome.cited });
  res.json(reportSeen(req, project, req.params.reportId as string) ?? { id: req.params.reportId });
}

projectsRouter.post('/:projectId/reports/:reportId/blocks', async (req, res) => {
  const parsed = insertReportBlockBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  if (sourceOutOfReach(req, res, parsed.data.source)) return;
  await reportEdit(req, res, (project, actor) => {
    const block = insertReportBlock(project, req.params.reportId, parsed.data, actor);
    return { note: parsed.data.source ? 'Added a live section to the report.' : 'Added a section to the report.', cited: [block.id] };
  });
});

projectsRouter.patch('/:projectId/reports/:reportId/blocks/:blockId', async (req, res) => {
  const parsed = editReportBlockBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  await reportEdit(req, res, (project, actor) => {
    editReportBlock(project, req.params.reportId, req.params.blockId, parsed.data, actor);
    return { note: 'Edited the report.', cited: [req.params.blockId] };
  });
});

projectsRouter.put('/:projectId/reports/:reportId/blocks/:blockId/source', async (req, res) => {
  const parsed = retuneReportBlockBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  if (sourceOutOfReach(req, res, parsed.data.source)) return;
  await reportEdit(req, res, (project, actor) => {
    retuneReportBlock(project, req.params.reportId, req.params.blockId, parsed.data.source, actor);
    return { note: 'Changed what that section reads.', cited: [req.params.blockId] };
  });
});

projectsRouter.post('/:projectId/reports/:reportId/blocks/:blockId/detach', async (req, res) => {
  if (freezeRefused(req, res)) return;
  await reportEdit(req, res, (project, actor) => {
    const block = detachReportBlock(project, req.params.reportId, req.params.blockId, actor);
    return { note: `“${block.heading ?? 'A section'}” is no longer reading the registers.`, cited: [block.id] };
  });
});

projectsRouter.post('/:projectId/reports/:reportId/blocks/:blockId/reattach', async (req, res) => {
  await reportEdit(req, res, (project, actor) => {
    reattachReportBlock(project, req.params.reportId, req.params.blockId, actor);
    return { note: 'That section reads the registers again.', cited: [req.params.blockId] };
  });
});

projectsRouter.post('/:projectId/reports/:reportId/blocks/:blockId/move', async (req, res) => {
  const parsed = moveReportBlockBodySchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  await reportEdit(req, res, (project, actor) => {
    moveReportBlock(project, req.params.reportId, req.params.blockId, parsed.data.toIndex, actor);
    return { note: 'Moved a section.', cited: [req.params.blockId] };
  });
});

projectsRouter.delete('/:projectId/reports/:reportId/blocks/:blockId', async (req, res) => {
  await reportEdit(req, res, (project, actor) => {
    removeReportBlock(project, req.params.reportId, req.params.blockId, actor);
    return { note: 'Removed a section from the report. Nothing in the registers changed.' };
  });
});

/**
 * Issue the report, which is the moment it stops moving.
 *
 * Irreversible on purpose: the alternative is an issued document that quietly
 * keeps updating after somebody has relied on it, and that failure is silent
 * where this one is merely inconvenient. A later version is a new report.
 */
projectsRouter.post('/:projectId/reports/:reportId/issue', async (req, res) => {
  const body = (req.body ?? {}) as { signerName?: unknown; signerRole?: unknown };
  const signOff = {
    name: typeof body.signerName === 'string' ? body.signerName.slice(0, 120) : undefined,
    role: typeof body.signerRole === 'string' ? body.signerRole.slice(0, 120) : undefined,
  };
  if (freezeRefused(req, res)) return;
  await reportEdit(req, res, (project, actor) => {
    const report = issueReport(project, req.params.reportId, actor, signOff);
    return { note: `Issued “${report.title}”, signed by ${report.signedBy}. It is frozen at what it said just now.`, cited: [report.id] };
  });
});

projectsRouter.post('/:projectId/reports/:reportId/blocks/:blockId/state', async (req, res) => {
  const state = (req.body as { state?: unknown } | undefined)?.state;
  if (state !== 'drafted' && state !== 'checked' && state !== 'approved') {
    res.status(400).json({ error: 'state must be drafted, checked or approved' });
    return;
  }
  await reportEdit(req, res, (project, actor) => {
    const block = setReportBlockState(project, req.params.reportId, req.params.blockId, state, actor);
    return { note: `Marked “${block.heading ?? 'a section'}” ${state}.`, cited: [block.id] };
  });
});

/** What the registers have done since this report was issued. */
projectsRouter.get('/:projectId/reports/:reportId/drift', (req, res) => {
  const project = findProject(req.params.projectId);
  if (!project) {
    res.status(404).json({ error: 'Project not found' });
    return;
  }
  refreshProjectDerived(project);
  // Both sides of the comparison are the caller's own: the report as their copy holds it, against the registers their copy holds.
  const seen = projectFor(req, project);
  const report = seen.reports.find((r) => r.id === req.params.reportId);
  if (!report) {
    res.status(404).json({ error: 'Report not found' });
    return;
  }
  res.json({ reportId: report.id, status: report.status, rows: reportDrift(seen, report.body.blocks) });
});
