/**
 * The departments: how a project is organised and the work inside it.
 *
 * Reads are mostly done in the browser — the stage timeline, the quick
 * assessments, the approvals register and progress are pure functions of the
 * project the web app already holds. These are the writes, the site app's
 * own read, and the questions only the graph can answer.
 *
 * PUT    /departments                     which departments this project uses
 * PUT    /team/:email                     a person's role in each department
 * DELETE /team/:email
 * POST   /workstreams/:key/checks         put a workstream's checks on the project record
 * POST   /checklist/import                load a list: pasted text, a CSV/TSV or an .xlsx. A tracked list updates its own
 *                                         lines; a tender form is read into Tender terms. `preview` says what it would do
 * POST   /checklist/assign                set several lines together: who owes them, the day, and how they stand
 * POST   /checklist/remove                take a whole load back, or a whole list off
 * GET    /tender-terms/:recordId/form     the tender form for one tender, filled from its sheet, as a workbook
 * POST   /tender-forms/:formId/offers/:offerId  take or set aside a row a client marked not applicable
 * POST   /checklist                       add one line
 * PATCH  /checklist/:itemId               rename, move, mark in hand, confirm or refuse a match
 * DELETE /checklist/:itemId
 * POST   /checklist/requests              ask each party for everything it still owes
 * POST   /engagements                     a piece of work a client commissioned
 * PATCH  /engagements/:engagementId
 * POST   /certified/read                  propose a certified report from a document in the vault
 * POST   /certified                       file it: the figure of record
 * POST   /certified/:reportId/acknowledge the signer has seen the revisit flag
 * POST   /milestones                      add milestones, or the usual set
 * PATCH  /milestones/:milestoneId
 * DELETE /milestones/:milestoneId
 * POST   /milestones/import               bring a schedule in: a pasted table, CSV or Excel
 * POST   /cost-reports                    start a monthly Cost Report
 * PATCH  /cost-reports/:reportId          note / issue / reopen
 * POST   /cost-reports/:reportId/packages add a package row
 * PATCH  /cost-reports/:reportId/packages/:rowId
 * DELETE /cost-reports/:reportId/packages/:rowId
 * PUT    /cost-reports/:reportId/change-reasons/:workPackageId  why a package moved since the last report
 * GET    /site                            the site app's view of the project
 * POST   /site-log                        a day's entry from site (idempotent on the phone's id)
 * POST   /site-log/photos                 photographs for an entry, before it is filed
 * GET    /site-log/:entryId/photos/:index
 * GET    /stations/:stationId/guide        a station's last shot before this period, to frame the next against
 * PUT    /photos/place                    a person says where a photograph was taken: a station, a place, or both
 * POST   /alerts/read
 * POST   /links                           a link a person draws between two records
 * DELETE /links/:linkId
 * GET    /graph/impact?node=              what a change to one record reaches
 * PUT    /evidence/:evidenceId/workstream which workstream owns a document
 * POST   /uploads                         a document too large for one request, in parts
 * PUT    /uploads/:uploadId/parts/:n
 * POST   /uploads/:uploadId/complete
 */

import { randomUUID } from 'node:crypto';
import path from 'node:path';
import express, { Router, type Request, type Response } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  acknowledgeRevisit,
  actorOf,
  alertsOfCopy,
  addEvidence,
  addLink,
  addMilestones,
  addBill,
  addContract,
  addCostReportBasicPrice,
  addCostReportPackage,
  addCostReportVariation,
  attachEvidenceFile,
  billPosition,
  certifyBill,
  certifyLine,
  costReportOf,
  costReportTotals,
  costSummary,
  importCostReportRows,
  acceptCostOffer,
  acceptCostOffersOnPage,
  costCheckSaid,
  previewCostReportImport,
  setAsideCostOffer,
  importSchedule,
  issueCostReport,
  parseScheduleTable,
  recordPayment,
  reopenCostReport,
  replanMilestone,
  removeBill,
  removeContract,
  removeCostReportBasicPrice,
  removeCostReportPackage,
  removeCostReportVariation,
  setBillLines,
  setCostReportChangeReason,
  setCostReportNote,
  setCostReportPhotos,
  startCostReport,
  updateCostReportBasicPrice,
  updateCostReportRow,
  updateCostReportVariation,
  updateContract,
  voidPayment,
  withdrawCertification,
  buildProjectGraph,
  can,
  certifiedReadout,
  constructionGate,
  createEngagement,
  ensureWorkstreamChecks,
  createProjectGrant,
  DecisionRefused,
  departmentReach,
  departmentRole,
  fileCertifiedReport,
  graphImpact,
  logSiteEntry,
  PHOTO_ELEMENTS,
  PLACE_FLOOR_MOST,
  placeEntryShots,
  setShotPlace,
  stationRound,
  stationsDue,
  markAlertsRead,
  MILESTONE_TEMPLATE,
  noteProjectEdit,
  openAlerts,
  patchProjectGrant,
  progressSummary,
  removeLink,
  removeTeamMember,
  roleCanDecide,
  roleCanEdit,
  sameEmail,
  setDocumentWorkstream,
  DEPARTMENTS,
  addObservation,
  departmentDisciplines,
  departmentsOfDiscipline,
  questionnaireDepartment,
  addQuestion,
  addQuestionnaire,
  fileSiteLogPhoto,
  setPhotoDescription,
  setPhotoInReport,
  patchObservation,
  SCOPE_KEYS,
  answerQuestion,
  confirmSuggestions,
  findQuestionnaire,
  parseQuestionnaire,
  parseQuestionnaireCsv,
  parseQuestionnaireText,
  removeQuestion,
  removeQuestionnaire,
  ANSWER_SOURCES,
  MILESTONE_PHOTO_WAIVERS,
  MilestonePhotosWanting,
  markMilestonePercent,
  setProjectDepartments,
  setTeamMember,
  stageTimeline,
  updateEngagement,
  workstreamDefinition,
  type DdProject,
  type DepartmentKey,
  type ScopeKey,
  type DepartmentRole,
} from '@realytica/shared';
import {
  addChecklistItem,
  addChecklistItems,
  assignChecklistItems,
  assumeChecklistItem,
  removeChecklistLoad,
  CHECKLIST_LIMITS,
  csvCells,
  decideTenderFormOffer,
  departmentOfFunction,
  dismissChecklistMatch,
  listLoadSaid,
  loadTenderForm,
  loadTrackedList,
  markChecklistPartial,
  packageDesks,
  parseChecklist,
  parseChecklistSheets,
  parseTenderFormSheets,
  parseTrackedSheets,
  patchChecklistItem,
  placeDrafts,
  tenderFormExport,
  tenderFormSaid,
  raiseChecklistRequests,
  receiveChecklistItem,
  removeChecklistItem,
  reopenChecklistItem,
} from '@realytica/shared';
import { decidesFor, viewFor } from '../auth/access';
import { needs, principalOf } from '../auth/middleware';
import { store } from '../store';
import { membershipIdFor } from '../auth/membership-id';
import { storageAdapter } from '../storage';
import { documentKey } from '../storage/types';
import { graphAdapter } from '../graph';
import { keepPageTexts } from '../documents/page-text';
import { readOntoRegister } from '../documents/register-read';
import { QUESTIONNAIRE_FILE_SAID, QuestionnaireTooLarge, WorkbookPartsTooLarge, questionnairePdf, questionnaireXlsx, readQuestionnaireFile, workbookMayBeOpened, workbookSheets } from '../documents/questionnaire-file';
import { departmentKeySchema, engagementPatchSchema, engagementSchema } from '../project-schemas';
import { withSentFileName } from '../uploads';
import { tableTextOf } from '../documents/table-file';
import { setDroppedAside } from '../documents/dropped';
import { tenderFormXlsx } from '../documents/tender-form-file';

type Params = { projectId: string };

export const projectWorkspaceRouter = Router({ mergeParams: true });

function findProject(id: string | undefined): DdProject | undefined {
  return id ? store.data.projects?.find((p) => p.id === id) : undefined;
}

function roleIn(req: Request, project: DdProject, department: DepartmentKey): DepartmentRole | undefined {
  const me = principalOf(req);
  return departmentRole(project, { email: me.email, workspaceRole: me.role }, department);
}

/**
 * The department gate. Edits need a lead, contributor or signer; deciding —
 * filing a certified report, removing a milestone — needs a lead or signer.
 * A refusal says which department, because "not allowed" alone sends people
 * hunting.
 */
function allowed(req: Request, res: Response, project: DdProject, department: DepartmentKey, need: 'edit' | 'decide'): boolean {
  const role = roleIn(req, project, department);
  const ok = need === 'edit' ? roleCanEdit(role) : roleCanDecide(role);
  if (!ok) res.status(403).json({ error: `That needs a ${need === 'edit' ? 'lead, contributor or signer' : 'lead or signer'} in ${department}.` });
  return ok;
}

function staffOnly(req: Request, res: Response): boolean {
  if (principalOf(req).role === 'collaborator') {
    res.status(403).json({ error: 'Only the firm’s own people can do that.' });
    return false;
  }
  return true;
}

function load(req: Request<Params>, res: Response): DdProject | undefined {
  const project = findProject(req.params.projectId);
  if (!project) res.status(404).json({ error: 'Project not found' });
  return project;
}

function touch(project: DdProject): void {
  project.updatedAt = new Date().toISOString();
}

/** A decision refused for want of the role is answered as a refusal, 403, with the department it names. Anything else is the request's own fault. */
function failed(res: Response, err: unknown, fallback: string): void {
  res.status(err instanceof DecisionRefused ? 403 : 400).json({ error: err instanceof Error ? err.message : fallback });
}

/* ==================================================================== */
/* Departments and the team                                              */
/* ==================================================================== */

const departmentsSchema = z.object({ departments: z.array(departmentKeySchema).min(1).max(6) });

projectWorkspaceRouter.put<Params>('/departments', needs('admin'), async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = departmentsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Choose at least one department.' });
    return;
  }
  try {
    const departments = setProjectDepartments(project, parsed.data.departments, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project, departments });
  } catch (err) {
    failed(res, err, 'Could not change the departments');
  }
});

const roleSchema = z.enum(['lead', 'contributor', 'signer', 'viewer']);
const teamSchema = z.object({
  name: z.string().trim().max(120).optional(),
  departments: z.record(departmentKeySchema, roleSchema),
  signer: z
    .object({ profession: z.string().trim().min(2).max(80), registration: z.string().trim().max(80).optional(), firm: z.string().trim().max(120).optional() })
    .optional(),
});

/**
 * Put a person on the project with a role in each department.
 *
 * Somebody outside the firm is invited as a collaborator in the same motion,
 * and their grant — what the redaction lets them see — is written from the
 * departments they were given, so the two can never disagree.
 */
projectWorkspaceRouter.put<Params & { email: string }>('/team/:email', needs('admin'), async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = teamSchema.safeParse(req.body);
  const email = decodeURIComponent(req.params.email).trim().toLowerCase();
  if (!parsed.success || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    res.status(400).json({ error: 'Give an email address and a role in at least one department.' });
    return;
  }
  const me = principalOf(req);
  try {
    const member = setTeamMember(project, { email, ...parsed.data }, actorOf(me));
    const memberships = (store.data.memberships ??= []);
    let membership = memberships.find((m) => m.tenantId === me.tenantId && sameEmail(m.email, email));
    if (!membership) {
      membership = { id: membershipIdFor(me.tenantId, email), tenantId: me.tenantId, email, role: 'collaborator', invitedBy: me.email, createdAt: new Date().toISOString(), ...(parsed.data.name ? { name: parsed.data.name } : {}) };
      memberships.push(membership);
    }
    if (membership.role === 'collaborator') {
      const reach = departmentReach(member.departments);
      const grants = (store.data.grants ??= []);
      const held = grants.find((g) => g.tenantId === me.tenantId && g.projectId === project.id && sameEmail(g.email, email));
      const professionalRole = parsed.data.signer?.profession;
      if (held) patchProjectGrant(held, { role: reach.role, allAssessments: true, allScopes: false, scopeKeys: reach.scopeKeys, areas: reach.areas, ...(professionalRole ? { professionalRole } : {}) });
      else {
        grants.push(
          createProjectGrant(
            { email, role: reach.role, allAssessments: true, allScopes: false, scopeKeys: reach.scopeKeys, areas: reach.areas, ...(professionalRole ? { professionalRole } : {}) },
            { id: `grn_${randomUUID()}`, tenantId: me.tenantId, projectId: project.id, createdBy: me.email },
          ),
        );
      }
    }
    touch(project);
    await store.save();
    res.json({ project, member });
  } catch (err) {
    failed(res, err, 'Could not put them on the project');
  }
});

projectWorkspaceRouter.delete<Params & { email: string }>('/team/:email', needs('admin'), async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const me = principalOf(req);
  const email = decodeURIComponent(req.params.email).trim().toLowerCase();
  removeTeamMember(project, email, actorOf(me));
  // A collaborator's reach goes with them; their workspace membership stays,
  // because they may be on other projects.
  store.data.grants = (store.data.grants ?? []).filter((g) => !(g.tenantId === me.tenantId && g.projectId === project.id && sameEmail(g.email, email)));
  touch(project);
  await store.save();
  res.json({ project });
});

projectWorkspaceRouter.post<Params & { key: string }>('/workstreams/:key/checks', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const ws = workstreamDefinition(req.params.key);
  if (!ws) {
    res.status(404).json({ error: 'Unknown workstream.' });
    return;
  }
  if (!allowed(req, res, project, ws.department, 'edit')) return;
  const record = ensureWorkstreamChecks(project, [ws.key], actorOf(principalOf(req)));
  if (!record) {
    res.status(400).json({ error: `${ws.label} has no checks in the library yet.` });
    return;
  }
  noteProjectEdit(project, `Put the ${ws.label} checks on the project record.`, { actor: actorOf(principalOf(req)) });
  touch(project);
  await store.save();
  res.status(201).json({ project });
});

/* ==================================================================== */
/* Engagements                                                           */
/* ==================================================================== */

projectWorkspaceRouter.post<Params>('/engagements', async (req, res) => {
  const project = load(req, res);
  if (!project || !staffOnly(req, res)) return;
  const parsed = engagementSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say what kind of engagement it is.', details: parsed.error.flatten() });
    return;
  }
  try {
    const engagement = createEngagement(project, parsed.data, actorOf(principalOf(req)));
    noteProjectEdit(project, `Opened an engagement: ${engagement.title}${engagement.client ? ` for ${engagement.client}` : ''}.`, { actor: actorOf(principalOf(req)) });
    touch(project);
    await store.save();
    res.status(201).json({ project, engagement });
  } catch (err) {
    failed(res, err, 'Could not open the engagement');
  }
});

projectWorkspaceRouter.patch<Params & { engagementId: string }>('/engagements/:engagementId', async (req, res) => {
  const project = load(req, res);
  if (!project || !staffOnly(req, res)) return;
  const parsed = engagementPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  try {
    const engagement = updateEngagement(project, req.params.engagementId, parsed.data, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project, engagement });
  } catch (err) {
    failed(res, err, 'Could not change the engagement');
  }
});

/* ==================================================================== */
/* Certified reports                                                     */
/* ==================================================================== */

const readSchema = z.object({ evidenceId: z.string().min(1).max(80) });

projectWorkspaceRouter.post<Params>('/certified/read', (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = readSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say which document to read.' });
    return;
  }
  try {
    res.json({ readout: certifiedReadout(project, parsed.data.evidenceId) });
  } catch (err) {
    failed(res, err, 'Could not read the report');
  }
});

const certifiedSchema = z
  .object({
    workstream: z.string().regex(/^[a-z]+\.[a-z_]+$/),
    title: z.string().trim().min(2).max(200),
    evidenceId: z.string().min(1).max(80),
    signer: z.object({
      name: z.string().trim().min(2).max(120),
      profession: z.string().trim().min(2).max(80),
      registration: z.string().trim().max(80).optional(),
      firm: z.string().trim().max(120).optional(),
    }),
    issuedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    scope: z.string().trim().max(600).optional(),
    figure: z.object({ value: z.number().nonnegative(), unit: z.enum(['INR', '%']) }).optional(),
    verdict: z.enum(['clear', 'conditions', 'blockers']).optional(),
    conditions: z.array(z.string().trim().min(1).max(400)).max(20).optional(),
  })
  .refine((b) => b.figure || b.verdict, { message: 'A certified report states a figure or a conclusion.' });

projectWorkspaceRouter.post<Params>('/certified', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = certifiedSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const ws = workstreamDefinition(parsed.data.workstream);
  if (!ws) {
    res.status(400).json({ error: 'Unknown workstream.' });
    return;
  }
  if (!allowed(req, res, project, ws.department, 'decide')) return;
  try {
    // Filing a paper another function holds as this workstream's report moves it, and a move is the holding department's to make.
    const report = fileCertifiedReport(project, parsed.data, actorOf(principalOf(req)), { mayDecide: decidesFor(req, project) });
    noteProjectEdit(project, `Filed ${report.title} by ${report.signer.name} as the figure of record for ${ws.label}.`, { citedEvidenceIds: [report.evidenceId], actor: actorOf(principalOf(req)) });
    touch(project);
    await store.save();
    res.status(201).json({ project, report });
  } catch (err) {
    failed(res, err, 'Could not file the report');
  }
});

projectWorkspaceRouter.post<Params & { reportId: string }>('/certified/:reportId/acknowledge', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const report = (project.certifiedReports ?? []).find((r) => r.id === req.params.reportId);
  const ws = report ? workstreamDefinition(report.workstream) : undefined;
  if (!report || !ws) {
    res.status(404).json({ error: 'No such certified report.' });
    return;
  }
  if (!allowed(req, res, project, ws.department, 'decide')) return;
  try {
    acknowledgeRevisit(project, report.id, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    failed(res, err, 'Could not acknowledge it');
  }
});

/* ==================================================================== */
/* Milestones and the site log                                           */
/* ==================================================================== */

const milestoneRows = z.array(
  z.object({
    name: z.string().trim().min(1).max(120),
    weight: z.number().positive().max(1000),
    assetId: z.string().max(80).optional(),
    plannedFinish: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  }),
);
const milestonesSchema = z.object({ template: z.boolean().optional(), rows: milestoneRows.max(60).optional() });

projectWorkspaceRouter.post<Params>('/milestones', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'construction', 'edit')) return;
  const parsed = milestonesSchema.safeParse(req.body);
  if (!parsed.success || (!parsed.data.template && !parsed.data.rows?.length)) {
    res.status(400).json({ error: 'Give the milestones, or ask for the usual set.' });
    return;
  }
  const rows = parsed.data.template ? MILESTONE_TEMPLATE.map((m) => ({ ...m })) : parsed.data.rows!;
  const added = addMilestones(project, rows, actorOf(principalOf(req)));
  touch(project);
  await store.save();
  res.status(201).json({ project, milestones: added });
});

const milestonePatch = z.object({
  percent: z.number().min(0).max(100).optional(),
  /** The day the reading is of, where it is an earlier day than today: progress seen on site and typed afterwards. */
  on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  /** Why it is complete with a required photograph not taken: a pick from the list, by a lead or signer of Construction. */
  photoWaiver: z.enum(MILESTONE_PHOTO_WAIVERS).optional(),
  name: z.string().trim().min(1).max(120).optional(),
  weight: z.number().positive().max(1000).optional(),
  plannedFinish: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
});

projectWorkspaceRouter.patch<Params & { milestoneId: string }>('/milestones/:milestoneId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'construction', 'edit')) return;
  const parsed = milestonePatch.safeParse(req.body);
  const milestone = (project.milestones ?? []).find((m) => m.id === req.params.milestoneId);
  if (!parsed.success || !milestone) {
    res.status(milestone ? 400 : 404).json({ error: milestone ? 'Validation failed' : 'No such milestone.' });
    return;
  }
  try {
    const actor = actorOf(principalOf(req));
    // Marked complete with a required photograph not taken, it is refused with the stations named, unless a lead or signer picks why.
    if (parsed.data.percent !== undefined || parsed.data.photoWaiver) {
      markMilestonePercent(project, milestone.id, parsed.data.percent ?? milestone.percent, actor, {
        ...(parsed.data.photoWaiver ? { waiver: parsed.data.photoWaiver } : {}),
        ...(parsed.data.on ? { on: parsed.data.on } : {}),
        mayWaive: roleCanDecide(roleIn(req, project, 'construction')),
      });
    }
    if (parsed.data.name) milestone.name = parsed.data.name;
    if (parsed.data.weight) milestone.weight = parsed.data.weight;
    if (parsed.data.plannedFinish === null) delete milestone.plannedFinish;
    else if (parsed.data.plannedFinish) replanMilestone(milestone, { plannedFinish: parsed.data.plannedFinish });
    milestone.updatedAt = new Date().toISOString();
    milestone.updatedBy = actor;
    touch(project);
    await store.save();
    res.json({ project, milestone });
  } catch (err) {
    if (err instanceof MilestonePhotosWanting) {
      res.status(409).json({ error: err.message, photosWanting: err.stations });
      return;
    }
    failed(res, err, 'Could not change the milestone');
  }
});

projectWorkspaceRouter.delete<Params & { milestoneId: string }>('/milestones/:milestoneId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'construction', 'decide')) return;
  const before = (project.milestones ?? []).length;
  project.milestones = (project.milestones ?? []).filter((m) => m.id !== req.params.milestoneId);
  if (project.milestones.length === before) {
    res.status(404).json({ error: 'No such milestone.' });
    return;
  }
  touch(project);
  await store.save();
  res.json({ project });
});

const scheduleUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 1 } });

/**
 * Bring the project's schedule in from where it is kept. A milestone the
 * sheet names again has its dates moved and its recorded progress never
 * lowered; the rows that could not be read come back with the reason, and
 * what was assumed in reading the sheet comes back as notes.
 */
projectWorkspaceRouter.post<Params>('/milestones/import', scheduleUpload.single('file'), async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'construction', 'edit')) return;
  try {
    const text = req.file ? await tableTextOf(req.file) : typeof req.body?.text === 'string' ? req.body.text : '';
    if (!text.trim()) {
      res.status(400).json({ error: 'Upload a CSV or Excel file, or paste the schedule.' });
      return;
    }
    const { rows, skipped, notes } = parseScheduleTable(text);
    const result = importSchedule(project, rows, actorOf(principalOf(req)));
    if (result.added || result.updated) {
      touch(project);
      await store.save();
    }
    res.json({ project, ...result, skipped, notes });
  } catch (err) {
    failed(res, err, 'Could not import that schedule');
  }
});

/* ==================================================================== */
/* Finance › Budget: monthly Cost Reports                              */
/* ==================================================================== */

const moneyField = z.number().finite().nonnegative().max(1e13);
const costReportStart = z.object({
  month: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  label: z.string().trim().min(1).max(120).optional(),
  note: z.string().max(4000).optional(),
  seedPackages: z.boolean().optional(),
});

projectWorkspaceRouter.post<Params>('/cost-reports', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = costReportStart.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Give a month (YYYY-MM-DD), or from and to.' });
    return;
  }
  try {
    const report = startCostReport(project, parsed.data, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.status(201).json({ project, report, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not start the Cost Report');
  }
});

const costReportPatch = z.object({
  note: z.string().max(4000).nullable().optional(),
  photoEvidenceIds: z.array(z.string().min(1).max(80)).max(40).optional(),
  issue: z.boolean().optional(),
  reopen: z.boolean().optional(),
});

projectWorkspaceRouter.patch<Params & { reportId: string }>('/cost-reports/:reportId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = costReportPatch.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send a note, or ask to issue or reopen.' });
    return;
  }
  const { note, issue, reopen } = parsed.data;
  if (issue && reopen) {
    res.status(400).json({ error: 'Issue or reopen, not both.' });
    return;
  }
  if (issue || reopen) {
    if (!allowed(req, res, project, 'finance', 'decide')) return;
  } else if (!allowed(req, res, project, 'finance', 'edit')) return;
  try {
    const actor = actorOf(principalOf(req));
    if (issue) issueCostReport(project, req.params.reportId, actor);
    // Reopening opens a revision beside the issued report, which stays as it was sent: what follows is done to the revision.
    const reportId = reopen ? reopenCostReport(project, req.params.reportId, actor).id : req.params.reportId;
    const heldAfter = () => costReportOf(project, reportId);
    if (note !== undefined) {
      if (issue || reopen) {
        if (heldAfter().status === 'draft') setCostReportNote(project, reportId, note, actor);
      } else {
        setCostReportNote(project, reportId, note, actor);
      }
    }
    if (parsed.data.photoEvidenceIds !== undefined) {
      if (heldAfter().status === 'draft') setCostReportPhotos(project, reportId, parsed.data.photoEvidenceIds, actor);
    }
    const report = costReportOf(project, reportId);
    touch(project);
    await store.save();
    res.json({ project, report, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not update the Cost Report');
  }
});

const costReportRow = z.object({
  workPackageId: z.string().min(1).max(80).optional(),
  code: z.string().trim().max(40).nullable().optional(),
  name: z.string().trim().min(1).max(200),
  budget: moneyField.optional(),
  poIssued: moneyField.optional(),
  amountPaid: moneyField.optional(),
  anticipatedCost: moneyField.optional(),
  note: z.string().max(2000).nullable().optional(),
});

/** What a consultant's report states of a package besides the four figures: its own optional members of a row. Null takes one off. */
const costReportRowMore = {
  certified: moneyField.nullable().optional(),
  awardedTo: z.string().trim().max(200).nullable().optional(),
  variations: z.number().finite().min(-1e13).max(1e13).nullable().optional(),
  kind: z.enum(['contingency', 'fee']).nullable().optional(),
};

projectWorkspaceRouter.post<Params & { reportId: string }>('/cost-reports/:reportId/packages', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = costReportRow.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Give the package a name and its figures.' });
    return;
  }
  try {
    const body = parsed.data;
    const row = addCostReportPackage(
      project,
      req.params.reportId,
      {
        name: body.name,
        ...(body.workPackageId ? { workPackageId: body.workPackageId } : {}),
        ...(body.code ? { code: body.code } : {}),
        ...(body.budget !== undefined ? { budget: body.budget } : {}),
        ...(body.poIssued !== undefined ? { poIssued: body.poIssued } : {}),
        ...(body.amountPaid !== undefined ? { amountPaid: body.amountPaid } : {}),
        ...(body.anticipatedCost !== undefined ? { anticipatedCost: body.anticipatedCost } : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
      },
      actorOf(principalOf(req)),
    );
    const report = costReportOf(project, req.params.reportId);
    touch(project);
    await store.save();
    res.status(201).json({ project, report, row, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not add that package');
  }
});

const costReportRowPatch = z.object({
  workPackageId: z.string().min(1).max(80).optional(),
  code: z.string().trim().max(40).nullable().optional(),
  name: z.string().trim().min(1).max(200).optional(),
  budget: moneyField.nullable().optional(),
  poIssued: moneyField.nullable().optional(),
  amountPaid: moneyField.nullable().optional(),
  anticipatedCost: moneyField.nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
  ...costReportRowMore,
});

projectWorkspaceRouter.patch<Params & { reportId: string; rowId: string }>('/cost-reports/:reportId/packages/:rowId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = costReportRowPatch.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send the fields to change.' });
    return;
  }
  try {
    const row = updateCostReportRow(project, req.params.reportId, req.params.rowId, parsed.data, actorOf(principalOf(req)));
    const report = costReportOf(project, req.params.reportId);
    touch(project);
    await store.save();
    res.json({ project, report, row, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not change that package');
  }
});

projectWorkspaceRouter.delete<Params & { reportId: string; rowId: string }>('/cost-reports/:reportId/packages/:rowId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  try {
    removeCostReportPackage(project, req.params.reportId, req.params.rowId, actorOf(principalOf(req)));
    const report = costReportOf(project, req.params.reportId);
    touch(project);
    await store.save();
    res.json({ project, report, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not remove that package');
  }
});

const costReportChangeReason = z.object({ reason: z.string().max(400).nullable() });

projectWorkspaceRouter.put<Params & { reportId: string; workPackageId: string }>('/cost-reports/:reportId/change-reasons/:workPackageId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = costReportChangeReason.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send the reason, or null to clear it.' });
    return;
  }
  try {
    setCostReportChangeReason(project, req.params.reportId, req.params.workPackageId, parsed.data.reason, actorOf(principalOf(req)));
    const report = costReportOf(project, req.params.reportId);
    touch(project);
    await store.save();
    res.json({ project, report, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not save that reason');
  }
});

const dayField = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const signedMoney = z.number().finite().max(1e13);

const variationBody = z.object({
  description: z.string().trim().min(1).max(500),
  amount: signedMoney,
  workPackageId: z.string().min(1).max(80).nullable().optional(),
  contingencyDrawn: z.boolean().optional(),
  dated: dayField.nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
});

projectWorkspaceRouter.post<Params & { reportId: string }>('/cost-reports/:reportId/variations', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = variationBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Give the variation a description and an amount.' });
    return;
  }
  try {
    const row = addCostReportVariation(project, req.params.reportId, parsed.data, actorOf(principalOf(req)));
    const report = costReportOf(project, req.params.reportId);
    touch(project);
    await store.save();
    res.status(201).json({ project, report, row, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not add that variation');
  }
});

projectWorkspaceRouter.patch<Params & { reportId: string; variationId: string }>('/cost-reports/:reportId/variations/:variationId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = variationBody.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send the fields to change.' });
    return;
  }
  try {
    const row = updateCostReportVariation(project, req.params.reportId, req.params.variationId, parsed.data, actorOf(principalOf(req)));
    const report = costReportOf(project, req.params.reportId);
    touch(project);
    await store.save();
    res.json({ project, report, row, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not change that variation');
  }
});

projectWorkspaceRouter.delete<Params & { reportId: string; variationId: string }>('/cost-reports/:reportId/variations/:variationId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  try {
    removeCostReportVariation(project, req.params.reportId, req.params.variationId, actorOf(principalOf(req)));
    const report = costReportOf(project, req.params.reportId);
    touch(project);
    await store.save();
    res.json({ project, report, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not remove that variation');
  }
});

const basicPriceBody = z.object({
  item: z.string().trim().min(1).max(300),
  unit: z.string().trim().max(40).nullable().optional(),
  tenderRate: moneyField,
  currentRate: moneyField,
  quantity: moneyField.nullable().optional(),
  note: z.string().max(2000).nullable().optional(),
});

projectWorkspaceRouter.post<Params & { reportId: string }>('/cost-reports/:reportId/basic-prices', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = basicPriceBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Give the item and its tender and current rates.' });
    return;
  }
  try {
    const row = addCostReportBasicPrice(project, req.params.reportId, parsed.data, actorOf(principalOf(req)));
    const report = costReportOf(project, req.params.reportId);
    touch(project);
    await store.save();
    res.status(201).json({ project, report, row, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not add that basic price line');
  }
});

projectWorkspaceRouter.patch<Params & { reportId: string; lineId: string }>('/cost-reports/:reportId/basic-prices/:lineId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = basicPriceBody.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send the fields to change.' });
    return;
  }
  try {
    const row = updateCostReportBasicPrice(project, req.params.reportId, req.params.lineId, parsed.data, actorOf(principalOf(req)));
    const report = costReportOf(project, req.params.reportId);
    touch(project);
    await store.save();
    res.json({ project, report, row, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not change that basic price line');
  }
});

projectWorkspaceRouter.delete<Params & { reportId: string; lineId: string }>('/cost-reports/:reportId/basic-prices/:lineId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  try {
    removeCostReportBasicPrice(project, req.params.reportId, req.params.lineId, actorOf(principalOf(req)));
    const report = costReportOf(project, req.params.reportId);
    touch(project);
    await store.save();
    res.json({ project, report, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not remove that basic price line');
  }
});

const costImportUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 1 } });

projectWorkspaceRouter.post<Params & { reportId: string }>('/cost-reports/:reportId/import', costImportUpload.single('file'), async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const file = req.file;
  const pasted = typeof req.body?.text === 'string' ? req.body.text : '';
  try {
    let text = pasted;
    if (file) {
      const name = (file.originalname || '').toLowerCase();
      if (name.endsWith('.xlsx')) {
        try {
          workbookMayBeOpened(file.buffer);
        } catch (err) {
          if (err instanceof QuestionnaireTooLarge && !(err instanceof WorkbookPartsTooLarge)) throw new Error('That workbook is too large to open: its sheets hold more than 4 MB.');
          throw err;
        }
        const ExcelJS = (await import('exceljs')).default;
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(file.buffer as unknown as Parameters<typeof workbook.xlsx.load>[0]);
        const sheet = workbook.worksheets[0];
        if (!sheet) throw new Error('That workbook has no sheet.');
        const lines: string[] = [];
        sheet.eachRow({ includeEmpty: false }, (row) => {
          const values = Array.isArray(row.values) ? (row.values as unknown[]).slice(1) : [];
          const cells = values.map((v) => {
            if (v == null) return '';
            if (typeof v === 'object' && v && 'result' in v) return String((v as { result: unknown }).result ?? '');
            if (typeof v === 'object' && v && 'text' in v) return String((v as { text: unknown }).text ?? '');
            return String(v);
          });
          lines.push(cells.map((c) => (c.includes(',') || c.includes('"') ? `"${c.replace(/"/g, '""')}"` : c)).join(','));
        });
        text = lines.join('\n');
      } else {
        text = file.buffer.toString('utf8');
      }
    }
    if (!text.trim()) {
      res.status(400).json({ error: 'Upload a CSV/Excel file or paste the ledger table.' });
      return;
    }
    // Read first, and shown: the rows it would take, the lines it read as headings and totals, and whether the rows add up to the
    // table's own total. Nothing is written until the person confirms what they were shown.
    const preview = previewCostReportImport(project, req.params.reportId, text);
    const check = costCheckSaid(preview.read, project.currency);
    const confirmed = req.body?.confirm === true || req.body?.confirm === 'true';
    if (!confirmed) {
      res.json({ preview, check });
      return;
    }
    if (!preview.rows.length) throw new Error('No package rows were found in that table.');
    const result = importCostReportRows(project, req.params.reportId, preview.rows.map(({ line: _line, quote: _quote, on: _on, unplaced: _unplaced, problems: _problems, ...row }) => row), actorOf(principalOf(req)), preview.read);
    const report = costReportOf(project, req.params.reportId);
    touch(project);
    await store.save();
    res.json({ project, report, totals: costReportTotals(report), ...result, check });
  } catch (err) {
    failed(res, err, 'Could not import that ledger');
  }
});

/*
 * Rows a cost report filed as a paper offers to the Cost Report. Accepting is
 * a decision, as accepting any offered value is: a lead or signer of Finance.
 * A row may be corrected as it is accepted; nothing offered is written before.
 */
const offeredCell = z.number().finite().min(-1e13).max(1e13);
const costOfferAccept = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  budget: moneyField.optional(),
  poIssued: moneyField.optional(),
  amountPaid: moneyField.optional(),
  anticipatedCost: moneyField.optional(),
  certified: moneyField.optional(),
  variations: offeredCell.optional(),
  awardedTo: z.string().trim().max(200).optional(),
  kind: z.enum(['contingency', 'fee']).nullable().optional(),
});

projectWorkspaceRouter.post<Params & { reportId: string; evidenceId: string; offerId: string }>('/cost-reports/:reportId/offers/:evidenceId/:offerId/accept', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'decide')) return;
  const parsed = costOfferAccept.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Send the cells to correct, each an amount or a name.' });
    return;
  }
  try {
    const row = acceptCostOffer(project, req.params.evidenceId, req.params.offerId, req.params.reportId, actorOf(principalOf(req)), parsed.data);
    const report = costReportOf(project, req.params.reportId);
    touch(project);
    await store.save();
    res.json({ project, report, row, totals: costReportTotals(report) });
  } catch (err) {
    failed(res, err, 'Could not accept that row');
  }
});

projectWorkspaceRouter.post<Params & { reportId: string; evidenceId: string }>('/cost-reports/:reportId/offers/:evidenceId/accept-page', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'decide')) return;
  const page = z.object({ page: z.number().int().min(1).max(5000) }).safeParse(req.body);
  if (!page.success) {
    res.status(400).json({ error: 'Say which page.' });
    return;
  }
  try {
    const result = acceptCostOffersOnPage(project, req.params.evidenceId, page.data.page, req.params.reportId, actorOf(principalOf(req)));
    const report = costReportOf(project, req.params.reportId);
    if (result.accepted) {
      touch(project);
      await store.save();
    }
    res.json({ project, report, totals: costReportTotals(report), ...result });
  } catch (err) {
    failed(res, err, 'Could not accept the rows of that page');
  }
});

projectWorkspaceRouter.post<Params & { evidenceId: string; offerId: string }>('/cost-papers/:evidenceId/offers/:offerId/set-aside', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'decide')) return;
  try {
    const offer = setAsideCostOffer(project, req.params.evidenceId, req.params.offerId, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project, offer });
  } catch (err) {
    failed(res, err, 'Could not set that row aside');
  }
});

/**
 * Set a dropped file aside: one the chat asked about and nobody answered, or
 * one a reading left behind. It is kept and held as a paper to file, is said
 * on no banner, and is still answerable from Documents.
 */
projectWorkspaceRouter.post<Params>('/dropped/set-aside', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!staffOnly(req, res)) return;
  const body = z.object({ storageKey: z.string().min(1).max(400) }).safeParse(req.body);
  if (!body.success) {
    res.status(400).json({ error: 'Say which file.' });
    return;
  }
  if (!setDroppedAside(project, body.data.storageKey)) {
    res.status(404).json({ error: 'No dropped file by that name is waiting.' });
    return;
  }
  touch(project);
  await store.save();
  res.json({ project });
});

/* ==================================================================== */
/* Finance › Budget: contracts, RA bills, certify, pay                   */
/* ==================================================================== */

const contractBody = z.object({
  contractor: z.string().trim().min(1).max(200),
  title: z.string().trim().min(1).max(300),
  reference: z.string().trim().max(80).optional(),
  workPackageIds: z.array(z.string().min(1).max(80)).max(40).optional(),
  value: moneyField.refine((n) => n > 0),
  retentionPercent: z.number().min(0).max(100).optional(),
});

projectWorkspaceRouter.post<Params>('/cost/contracts', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = contractBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Name the contractor, the work, and the contract value.' });
    return;
  }
  try {
    const contract = addContract(project, parsed.data, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.status(201).json({ project, contract, summary: costSummary(project) });
  } catch (err) {
    failed(res, err, 'Could not add that contract');
  }
});

projectWorkspaceRouter.patch<Params & { contractId: string }>('/cost/contracts/:contractId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = contractBody.partial().safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send the fields to change.' });
    return;
  }
  try {
    const contract = updateContract(project, req.params.contractId, parsed.data, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project, contract, summary: costSummary(project) });
  } catch (err) {
    failed(res, err, 'Could not change that contract');
  }
});

projectWorkspaceRouter.delete<Params & { contractId: string }>('/cost/contracts/:contractId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'decide')) return;
  try {
    removeContract(project, req.params.contractId, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project, summary: costSummary(project) });
  } catch (err) {
    failed(res, err, 'Could not remove that contract');
  }
});

const billLineBody = z.object({
  item: z.string().max(80).optional(),
  description: z.string().trim().min(1).max(500),
  workPackageId: z.string().min(1).max(80).optional(),
  unit: z.string().max(40).optional(),
  rate: moneyField.optional(),
  quantityToDate: z.number().finite().optional(),
  amountToDate: moneyField.optional(),
  previousAmount: moneyField.optional(),
  amount: signedMoney,
  variation: z.boolean().optional(),
  readBy: z.enum(['person', 'sheet', 'model']).default('person'),
});

const billBody = z.object({
  contractId: z.string().min(1).max(80),
  number: z.string().trim().min(1).max(40),
  date: dayField,
  periodFrom: dayField.optional(),
  periodTo: dayField.optional(),
  statedTotal: moneyField.optional(),
  evidenceId: z.string().min(1).max(80).optional(),
  lines: z.array(billLineBody).max(500).optional(),
});

projectWorkspaceRouter.post<Params>('/cost/bills', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = billBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Give the contract, bill number, date, and lines.' });
    return;
  }
  try {
    const { lines, ...rest } = parsed.data;
    const bill = addBill(
      project,
      {
        ...rest,
        lines: (lines ?? []).map((line) => ({
          item: line.item ?? '',
          description: line.description,
          amount: line.amount,
          readBy: line.readBy,
          ...(line.workPackageId ? { workPackageId: line.workPackageId } : {}),
          ...(line.unit ? { unit: line.unit } : {}),
          ...(line.rate !== undefined ? { rate: line.rate } : {}),
          ...(line.quantityToDate !== undefined ? { quantityToDate: line.quantityToDate } : {}),
          ...(line.amountToDate !== undefined ? { amountToDate: line.amountToDate } : {}),
          ...(line.previousAmount !== undefined ? { previousAmount: line.previousAmount } : {}),
          ...(line.variation ? { variation: true } : {}),
        })),
      },
      actorOf(principalOf(req)),
    );
    touch(project);
    await store.save();
    res.status(201).json({ project, bill, position: billPosition(bill), summary: costSummary(project) });
  } catch (err) {
    failed(res, err, 'Could not add that bill');
  }
});

projectWorkspaceRouter.put<Params & { billId: string }>('/cost/bills/:billId/lines', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = z.object({ lines: z.array(billLineBody).max(500) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send the bill lines.' });
    return;
  }
  try {
    const bill = setBillLines(
      project,
      req.params.billId,
      parsed.data.lines.map((line) => ({
        item: line.item ?? '',
        description: line.description,
        amount: line.amount,
        readBy: line.readBy,
        ...(line.workPackageId ? { workPackageId: line.workPackageId } : {}),
        ...(line.unit ? { unit: line.unit } : {}),
        ...(line.rate !== undefined ? { rate: line.rate } : {}),
        ...(line.quantityToDate !== undefined ? { quantityToDate: line.quantityToDate } : {}),
        ...(line.amountToDate !== undefined ? { amountToDate: line.amountToDate } : {}),
        ...(line.previousAmount !== undefined ? { previousAmount: line.previousAmount } : {}),
        ...(line.variation ? { variation: true } : {}),
      })),
      actorOf(principalOf(req)),
    );
    touch(project);
    await store.save();
    res.json({ project, bill, position: billPosition(bill), summary: costSummary(project) });
  } catch (err) {
    failed(res, err, 'Could not replace those lines');
  }
});

projectWorkspaceRouter.post<Params & { billId: string; lineId: string }>('/cost/bills/:billId/lines/:lineId/certify', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = z.object({ amount: signedMoney, quantity: z.number().finite().optional(), note: z.string().max(1000).optional() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say how much to pass on this line.' });
    return;
  }
  try {
    const line = certifyLine(project, req.params.billId, req.params.lineId, parsed.data, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project, line, summary: costSummary(project) });
  } catch (err) {
    failed(res, err, 'Could not certify that line');
  }
});

projectWorkspaceRouter.post<Params & { billId: string }>('/cost/bills/:billId/certify', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'decide')) return;
  const parsed = z
    .object({
      signer: z.object({
        email: z.string().email(),
        name: z.string().trim().max(120).optional(),
        profession: z.string().trim().min(1).max(120),
        registration: z.string().trim().max(80).optional(),
      }),
      certifiedOn: dayField,
      deductions: z
        .array(z.object({ kind: z.enum(['retention', 'advance_recovery', 'tax', 'penalty', 'other']), label: z.string().max(80).optional(), amount: moneyField }))
        .max(20)
        .optional(),
      note: z.string().max(2000).optional(),
      evidenceId: z.string().min(1).max(80).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Name the signer, their profession, and the day the certificate was issued.' });
    return;
  }
  try {
    const certificate = certifyBill(project, req.params.billId, parsed.data, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.status(201).json({ project, certificate, summary: costSummary(project) });
  } catch (err) {
    failed(res, err, 'Could not issue the certificate');
  }
});

projectWorkspaceRouter.post<Params & { billId: string }>('/cost/bills/:billId/withdraw', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'decide')) return;
  const parsed = z.object({ reason: z.string().trim().max(500).optional() }).safeParse(req.body ?? {});
  try {
    const certificate = withdrawCertification(project, req.params.billId, actorOf(principalOf(req)), parsed.success ? parsed.data.reason : undefined);
    touch(project);
    await store.save();
    res.json({ project, certificate, summary: costSummary(project) });
  } catch (err) {
    failed(res, err, 'Could not withdraw the certificate');
  }
});

projectWorkspaceRouter.post<Params & { billId: string }>('/cost/bills/:billId/payments', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'edit')) return;
  const parsed = z.object({ amount: moneyField.refine((n) => n > 0), paidOn: dayField, reference: z.string().trim().max(80).optional() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Give the amount and the day it was paid.' });
    return;
  }
  try {
    const payment = recordPayment(project, req.params.billId, parsed.data, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.status(201).json({ project, payment, summary: costSummary(project) });
  } catch (err) {
    failed(res, err, 'Could not record that payment');
  }
});

projectWorkspaceRouter.post<Params & { billId: string; paymentId: string }>('/cost/bills/:billId/payments/:paymentId/void', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'decide')) return;
  const parsed = z.object({ reason: z.string().trim().min(1).max(500) }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say why the payment is voided.' });
    return;
  }
  try {
    const payment = voidPayment(project, req.params.billId, req.params.paymentId, actorOf(principalOf(req)), parsed.data.reason);
    touch(project);
    await store.save();
    res.json({ project, payment, summary: costSummary(project) });
  } catch (err) {
    failed(res, err, 'Could not void that payment');
  }
});

projectWorkspaceRouter.delete<Params & { billId: string }>('/cost/bills/:billId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'finance', 'decide')) return;
  try {
    removeBill(project, req.params.billId, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project, summary: costSummary(project) });
  } catch (err) {
    failed(res, err, 'Could not remove that bill');
  }
});

/** The site app's whole view of a project, in one small answer. */
projectWorkspaceRouter.get<Params>('/site', (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const role = roleIn(req, project, 'construction');
  // Whether a write would actually go through: the department role, and the
  // workspace-wide write gate every project write passes first.
  const canLog = roleCanEdit(role) && can(principalOf(req).role, 'write');
  // The reader's own copy: the site's day-by-day entries and the photo stations are not handed to everybody who may open the project.
  const copy = viewFor(req, project).project;
  const log = [...(copy.siteLog ?? [])].sort((a, b) => b.date.localeCompare(a.date) || b.createdAt.localeCompare(a.createdAt));
  const timeline = stageTimeline(project);
  res.json({
    project: { id: project.id, name: project.name, reference: project.reference, location: project.location, city: project.city, stage: timeline.current, stageLabel: timeline.stages.find((s) => s.key === timeline.currentStage)?.label, siteCoordinate: project.siteCoordinate ?? null },
    role: role ?? null,
    canLog,
    milestones: project.milestones ?? [],
    progress: progressSummary(project),
    gate: constructionGate(project),
    log: log.slice(0, 30).map((e) => ({ ...e, photos: e.photos.map((p, i) => ({ index: i, fileName: p.fileName, caption: p.caption, takenAt: p.takenAt, point: p.point, stationId: p.stationId })) })),
    // The stations not photographed this period, each with the last shot to frame the next against. Read from the reader's own copy.
    stations: stationsDue(copy, new Date()),
    // The reader's own copy of the alerts: somebody working from a grant is not told of an action or a meeting withheld from them.
    alerts: openAlerts(copy).filter((a) => a.department === 'construction').slice(0, 20),
  });
});

const point = z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) });
const siteLogSchema = z.object({
  clientId: z.string().trim().min(6).max(80),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  weather: z.string().trim().max(80).optional(),
  manpower: z.array(z.object({ trade: z.string().trim().min(1).max(60), count: z.number().int().min(0).max(5000) })).max(40).optional(),
  workDone: z.string().trim().max(4000).optional(),
  milestoneUpdates: z.array(z.object({ milestoneId: z.string().max(80), percent: z.number().min(0).max(100) })).max(60).optional(),
  issues: z.array(z.object({ title: z.string().trim().min(1).max(200), severity: z.enum(['low', 'medium', 'high']).optional(), note: z.string().trim().max(1000).optional() })).max(40).optional(),
  photos: z
    .array(z.object({ storageKey: z.string().max(200), fileName: z.string().max(200), mimeType: z.string().max(80), takenAt: z.string().max(40).optional(), point: point.optional(), caption: z.string().max(400).optional(), stationId: z.string().max(80).optional() }))
    .max(40)
    .optional(),
  point: point.optional(),
});

projectWorkspaceRouter.post<Params>('/site-log', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'construction', 'edit')) return;
  const parsed = siteLogSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  // A photograph has to be one this project stored: the phone cannot name another file.
  const prefix = `site_${project.id}_`;
  if ((parsed.data.photos ?? []).some((p) => !p.storageKey.startsWith(prefix))) {
    res.status(400).json({ error: 'Upload the photographs first.' });
    return;
  }
  try {
    const me = principalOf(req);
    const { entry, duplicate } = logSiteEntry(project, parsed.data, me.name ? `${me.name} (${me.email})` : me.email);
    if (!duplicate) {
      // Each photograph is given its station by code: the one picked on the phone, else the one station its own position is within the set distance of.
      placeEntryShots(project, entry);
      noteProjectEdit(project, `Site log for ${entry.date}: ${entry.workDone.slice(0, 120) || 'entry filed'}${entry.issues.length ? ` · ${entry.issues.length} issue${entry.issues.length === 1 ? '' : 's'}` : ''}.`, { actor: actorOf(me) });
      touch(project);
      await store.save();
    }
    res.status(duplicate ? 200 : 201).json({ entry, duplicate, progress: progressSummary(project), gate: constructionGate(project) });
  } catch (err) {
    failed(res, err, 'Could not file the entry');
  }
});

/**
 * Each photograph's ceiling. On the hosted service a whole request carries
 * 4.5 MB at most, so the phone sends its photographs resized and in batches
 * that fit — six small ones, or one large one.
 */
const PHOTO_MAX_BYTES = 4 * 1024 * 1024;
const PHOTO_TYPES = /^image\/(jpeg|png|webp|heic|heif)$/;
const photoUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: PHOTO_MAX_BYTES, files: 6 },
  // Everything is taken in, so a refusal can name the file rather than drop it.
  fileFilter: withSentFileName,
});

projectWorkspaceRouter.post<Params>('/site-log/photos', photoUpload.array('photos', 6), async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'construction', 'edit')) return;
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (!files.length) {
    res.status(400).json({ error: 'Attach the photographs as JPEG, PNG or WebP, up to 4 MB each.' });
    return;
  }
  const refused = files.filter((f) => !PHOTO_TYPES.test(f.mimetype));
  if (refused.length) {
    res.status(400).json({ error: `Not a photograph this takes (JPEG, PNG, WebP or HEIC): ${refused.map((f) => f.originalname).join(', ')}.`, refused: refused.map((f) => f.originalname) });
    return;
  }
  const photos = [];
  for (const file of files) {
    const ext = path.extname(file.originalname).toLowerCase() || (file.mimetype === 'image/png' ? '.png' : '.jpg');
    const storageKey = `site_${project.id}_${randomUUID()}${ext}`;
    await storageAdapter.putDocument(project.id, storageKey, file.buffer, file.mimetype);
    photos.push({ storageKey, fileName: file.originalname, mimeType: file.mimetype });
  }
  res.status(201).json({ photos });
});

projectWorkspaceRouter.get<Params & { entryId: string; index: string }>('/site-log/:entryId/photos/:index', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  // Found on the reader's own copy: a site entry is not somebody's to open because they know its id.
  const entry = (viewFor(req, project).project.siteLog ?? []).find((e) => e.id === req.params.entryId);
  const photo = entry?.photos[Number(req.params.index)];
  if (!photo) {
    res.status(404).json({ error: 'No such photograph.' });
    return;
  }
  const bytes = await storageAdapter.getDocument(project.id, photo.storageKey);
  if (!bytes) {
    res.status(404).json({ error: 'The photograph is missing from storage.' });
    return;
  }
  res.setHeader('Content-Type', photo.mimeType);
  res.setHeader('Cache-Control', 'private, max-age=86400');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(bytes);
});

/**
 * The last shot of a station before this period, for the phone to frame the
 * next one against. Read from the reader's own copy, so a station or a file
 * they are not handed is not there to be asked for.
 */
projectWorkspaceRouter.get<Params & { stationId: string }>('/stations/:stationId/guide', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const copy = viewFor(req, project).project;
  const guide = stationRound(copy, new Date()).rows.find((row) => row.station.id === req.params.stationId)?.guide;
  const file = guide?.evidenceId
    ? copy.evidence.find((row) => row.id === guide.evidenceId)?.attachments.find((held) => held.id === guide.fileId)
    : guide?.siteLog
      ? (copy.siteLog ?? []).find((entry) => entry.id === guide.siteLog!.entryId)?.photos[guide.siteLog.index]
      : undefined;
  const bytes = file ? await storageAdapter.getDocument(project.id, file.storageKey) : null;
  if (!file || !bytes) {
    res.status(404).json({ error: 'No earlier photograph of that station.' });
    return;
  }
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader('Cache-Control', 'private, max-age=3600');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(bytes);
});

const placeSchema = z
  .object({
    building: z.string().max(80).optional(),
    floor: z.string().trim().min(1).max(PLACE_FLOOR_MOST).optional(),
    unit: z.string().max(80).optional(),
    milestone: z.string().max(80).optional(),
    element: z.enum(PHOTO_ELEMENTS).optional(),
  })
  .strict();
const shotPlaceSchema = z
  .object({
    evidenceId: z.string().max(80).optional(),
    entryId: z.string().max(80).optional(),
    index: z.number().int().min(0).max(39).optional(),
    stationId: z.string().max(80).nullable().optional(),
    place: placeSchema.nullable().optional(),
  })
  .strict()
  .refine((body) => Boolean(body.evidenceId) !== (body.entryId !== undefined && body.index !== undefined), 'Name one photograph: a filed one by its id, or a site entry and the photograph’s place in it.')
  .refine((body) => body.stationId !== undefined || body.place !== undefined, 'Say the station, the place, or both.');

/** A person says where a photograph was taken: a station, a place, or both. `null` takes one away. */
projectWorkspaceRouter.put<Params>('/photos/place', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = shotPlaceSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Validation failed' });
    return;
  }
  const { evidenceId, entryId, index, stationId, place } = parsed.data;
  if (!allowed(req, res, project, evidenceId ? evidenceDepartment(project, evidenceId) : 'construction', 'edit')) return;
  try {
    setShotPlace(project, evidenceId ? { evidenceId } : { entryId: entryId!, index: index! }, { ...(stationId !== undefined ? { stationId } : {}), ...(place !== undefined ? { place } : {}) }, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    failed(res, err, 'Could not set that place');
  }
});

/* ==================================================================== */
/* Alerts, links, ownership, impact                                      */
/* ==================================================================== */

const readAlertsSchema = z.object({ ids: z.union([z.literal('all'), z.array(z.string().max(80)).max(500)]) });

projectWorkspaceRouter.post<Params>('/alerts/read', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = readAlertsSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say which alerts.' });
    return;
  }
  const reader = principalOf(req).email.toLowerCase();
  // Somebody working from a grant marks, and is answered with, the alerts their own copy of the project holds and no others.
  const view = viewFor(req, project);
  const mine = view.complete ? undefined : new Set((view.project.alerts ?? []).map((alert) => alert.id));
  const ids = !mine ? parsed.data.ids : parsed.data.ids === 'all' ? [...mine] : parsed.data.ids.filter((id) => mine.has(id));
  const n = markAlertsRead(project, ids, reader);
  if (n) {
    touch(project);
    await store.save();
  }
  res.json({ read: n, alerts: openAlerts(mine ? { ...view.project, alerts: alertsOfCopy(project.alerts, view.project, reader) } : project) });
});

const linkEnd = z.object({
  kind: z.enum(['workstream', 'check', 'document', 'certified', 'milestone', 'approval', 'engagement', 'finding', 'site_entry']),
  id: z.string().min(1).max(120),
});
const linkSchema = z.object({ from: linkEnd, to: linkEnd, type: z.enum(['gates', 'feeds', 'cites', 'certifies', 'draws_on', 'relates']), note: z.string().trim().max(400).optional() });

projectWorkspaceRouter.post<Params>('/links', async (req, res) => {
  const project = load(req, res);
  if (!project || !staffOnly(req, res)) return;
  const parsed = linkSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'A link joins two records with a kind of link.' });
    return;
  }
  try {
    const link = addLink(project, parsed.data, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.status(201).json({ project, link });
  } catch (err) {
    failed(res, err, 'Could not draw the link');
  }
});

projectWorkspaceRouter.delete<Params & { linkId: string }>('/links/:linkId', async (req, res) => {
  const project = load(req, res);
  if (!project || !staffOnly(req, res)) return;
  removeLink(project, req.params.linkId, actorOf(principalOf(req)));
  touch(project);
  await store.save();
  res.json({ project });
});

const ownerSchema = z.object({ workstream: z.string().regex(/^[a-z]+\.[a-z_]+$/).nullable() });

/**
 * Give a document to a workstream, or with `null` hand it back to what it
 * is. Which function holds a paper says whose its values are to decide, so
 * moving one a function already holds takes a lead or signer of the
 * department that holds it now, and anybody else is answered 403. A paper no
 * function holds yet is given its first home by any of the firm's people. The
 * move is written on the trail by the shared function.
 */
projectWorkspaceRouter.put<Params & { evidenceId: string }>('/evidence/:evidenceId/workstream', async (req, res) => {
  const project = load(req, res);
  if (!project || !staffOnly(req, res)) return;
  const parsed = ownerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Name the workstream, or null to read it from the document.' });
    return;
  }
  try {
    setDocumentWorkstream(project, req.params.evidenceId, parsed.data.workstream, actorOf(principalOf(req)), { mayDecide: decidesFor(req, project) });
    touch(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    failed(res, err, 'Could not move the document');
  }
});

/**
 * What a change reaches. Neo4j walks it when it is the store; if that fails
 * the same walk runs over the projection, so the answer never depends on the
 * graph store being up.
 *
 * Somebody working from a grant is never answered by the store. Its graph is
 * the whole file's, and what a record reaches is exactly the checks, findings
 * and costs beside it that they were not given. They are answered by the same
 * walk over their own copy of the project, and a record that is not on it is
 * not found.
 */
projectWorkspaceRouter.get<Params>('/graph/impact', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const node = typeof req.query.node === 'string' ? req.query.node.slice(0, 200) : '';
  if (!node) {
    res.status(400).json({ error: 'Name the record: ?node=' });
    return;
  }
  const view = viewFor(req, project);
  if (!view.complete) {
    const reached = graphImpact(buildProjectGraph(view.project), node);
    if (!reached) {
      res.status(404).json({ error: 'That record is not in the graph.' });
      return;
    }
    res.json({ impact: reached, source: 'projection' });
    return;
  }
  let impact = null;
  let source: 'neo4j' | 'journal' | 'projection' = graphAdapter.kind;
  try {
    impact = await graphAdapter.impact(project.id, node);
  } catch (err) {
    console.warn(`[graph] impact fell back to the projection: ${(err as Error).message}`);
  }
  if (!impact) {
    impact = graphImpact(buildProjectGraph(project), node);
    source = 'projection';
  }
  if (!impact) {
    res.status(404).json({ error: 'That record is not in the graph.' });
    return;
  }
  res.json({ impact, source });
});

/* ==================================================================== */
/* Large documents, in parts                                             */
/* ==================================================================== */

/** Under the 4.5 MB a serverless request may carry, with room for headers. */
export const UPLOAD_PART_BYTES = 4 * 1024 * 1024;
/** How long finishing an upload spends reading it before answering. */
const READ_BUDGET_MS = 90_000;

/** The largest single document the vault takes. A merged title bundle runs to 70 MB. */
export const UPLOAD_MAX_BYTES = 300 * 1024 * 1024;

const uploadSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  contentType: z.string().trim().min(3).max(120),
  size: z.number().int().positive().max(UPLOAD_MAX_BYTES),
});

interface PendingUpload {
  id: string;
  projectId: string;
  fileName: string;
  contentType: string;
  size: number;
  parts: number;
  by: string;
  startedAt: string;
}

const partKey = (uploadId: string, n: number) => `part_${uploadId}_${String(n).padStart(4, '0')}`;
const manifestKey = (uploadId: string) => `part_${uploadId}_manifest.json`;

projectWorkspaceRouter.post<Params>('/uploads', async (req, res) => {
  const project = load(req, res);
  if (!project || !staffOnly(req, res)) return;
  const parsed = uploadSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: `Give the file's name, type and size; up to ${Math.round(UPLOAD_MAX_BYTES / 1048576)} MB.` });
    return;
  }
  const upload: PendingUpload = {
    id: randomUUID(),
    projectId: project.id,
    ...parsed.data,
    parts: Math.ceil(parsed.data.size / UPLOAD_PART_BYTES),
    by: actorOf(principalOf(req)),
    startedAt: new Date().toISOString(),
  };
  // The manifest rides in storage, not memory: each part may land on a different instance.
  await storageAdapter.putDocument(project.id, manifestKey(upload.id), Buffer.from(JSON.stringify(upload)), 'application/json');
  res.status(201).json({ uploadId: upload.id, partBytes: UPLOAD_PART_BYTES, parts: upload.parts });
});

projectWorkspaceRouter.put<Params & { uploadId: string; n: string }>(
  '/uploads/:uploadId/parts/:n',
  express.raw({ type: () => true, limit: UPLOAD_PART_BYTES + 1024 }),
  async (req, res) => {
    const project = load(req, res);
    if (!project || !staffOnly(req, res)) return;
    const n = Number(req.params.n);
    const uploadId = req.params.uploadId;
    if (!/^[0-9a-f-]{36}$/.test(uploadId) || !Number.isInteger(n) || n < 0 || n > 10_000 || !Buffer.isBuffer(req.body) || !req.body.length) {
      res.status(400).json({ error: 'Send the part’s bytes as the request body.' });
      return;
    }
    const manifest = await storageAdapter.getDocument(project.id, manifestKey(uploadId));
    if (!manifest) {
      res.status(404).json({ error: 'No such upload. Start it again.' });
      return;
    }
    await storageAdapter.putDocument(project.id, partKey(uploadId, n), req.body, 'application/octet-stream');
    res.json({ received: n, bytes: req.body.length });
  },
);

const completeSchema = z.object({ evidenceId: z.string().max(80).optional(), title: z.string().trim().max(200).optional() });

projectWorkspaceRouter.post<Params & { uploadId: string }>('/uploads/:uploadId/complete', async (req, res) => {
  const project = load(req, res);
  if (!project || !staffOnly(req, res)) return;
  const parsed = completeSchema.safeParse(req.body ?? {});
  const uploadId = req.params.uploadId;
  const raw = /^[0-9a-f-]{36}$/.test(uploadId) ? await storageAdapter.getDocument(project.id, manifestKey(uploadId)) : null;
  if (!parsed.success || !raw) {
    res.status(404).json({ error: 'No such upload. Start it again.' });
    return;
  }
  const upload = JSON.parse(raw.toString('utf8')) as PendingUpload;
  const chunks: Buffer[] = [];
  for (let n = 0; n < upload.parts; n += 1) {
    const part = await storageAdapter.getDocument(project.id, partKey(uploadId, n));
    if (!part) {
      res.status(409).json({ error: `Part ${n + 1} of ${upload.parts} has not arrived. Send it, then finish again.` });
      return;
    }
    chunks.push(part);
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.length !== upload.size) {
    res.status(409).json({ error: `Received ${bytes.length} bytes of ${upload.size}. Send the missing parts again.` });
    return;
  }
  const actor = actorOf(principalOf(req));
  let evidenceId = parsed.data.evidenceId;
  if (evidenceId && !project.evidence.some((e) => e.id === evidenceId)) {
    res.status(404).json({ error: 'No such document row.' });
    return;
  }
  if (!evidenceId) {
    const title = parsed.data.title || upload.fileName.replace(/\.[a-z0-9]{2,5}$/i, '');
    evidenceId = addEvidence(project, { title, kind: upload.contentType.startsWith('image/') ? 'photograph' : 'document', fileName: upload.fileName, status: 'received' }, actor).id;
  }
  const storageKey = documentKey({ id: randomUUID(), fileName: upload.fileName });
  await storageAdapter.putDocument(project.id, storageKey, bytes, upload.contentType);
  attachEvidenceFile(project, evidenceId, { fileName: upload.fileName, mimeType: upload.contentType, sizeBytes: bytes.length, storageKey, capture: {} }, actor);
  // On the record before anything reads it: a reader that hangs must not leave a filed paper unfiled.
  touch(project);
  await store.save();
  // A large scan is read for as long as a request can wait; asking the chat to
  // read the filed documents carries on from there, with a model if one is set.
  const reading = await readOntoRegister(project, [{ evidenceId, buffer: bytes, fileName: upload.fileName, mimeType: upload.contentType, sizeBytes: bytes.length, storageKey }], actor, { deadline: Date.now() + READ_BUDGET_MS }).catch(() => ({ read: 0, files: [] }));
  // Each page's text beside the file, so a later question can be answered from it.
  await keepPageTexts(project.id, reading.files);
  noteProjectEdit(project, `Filed ${upload.fileName} (${(bytes.length / 1048576).toFixed(1)} MB) in the vault.`, { citedEvidenceIds: [evidenceId], actor });
  touch(project);
  await store.save();
  // The parts and the manifest have done their job.
  await Promise.all([...Array.from({ length: upload.parts }, (_, n) => storageAdapter.deleteDocument(project.id, partKey(uploadId, n))), storageAdapter.deleteDocument(project.id, manifestKey(uploadId))].map((p) => Promise.resolve(p).catch(() => undefined)));
  res.status(201).json({ project, evidenceId });
});

/* ==================================================================== */
/* Questionnaires                                                        */
/* ==================================================================== */

/**
 * A questionnaire belongs to one department, and that department's roles
 * govern it: a contributor imports and answers, as they would file a
 * document or record a check. One with no department is Engineering's.
 */
const departmentSchema = z.enum(DEPARTMENTS.map((d) => d.key) as [DepartmentKey, ...DepartmentKey[]]);

function sheetDepartment(project: DdProject, questionnaireId: string): DepartmentKey {
  const sheet = (project.questionnaires ?? []).find((q) => q.id === questionnaireId);
  return sheet ? questionnaireDepartment(sheet) : 'construction';
}
const QUESTIONNAIRE_MAX_BYTES = 4 * 1024 * 1024;
const questionnaireUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: QUESTIONNAIRE_MAX_BYTES, files: 1 }, fileFilter: withSentFileName });

const questionnaireTextSchema = z.object({ title: z.string().trim().min(1).max(160), text: z.string().min(1).max(400_000) });

async function parseQuestionnaireFile(file: Express.Multer.File) {
  const read = await readQuestionnaireFile(file);
  if (!read) throw new Error(QUESTIONNAIRE_FILE_SAID);
  return read;
}

projectWorkspaceRouter.post<Params>('/questionnaires', questionnaireUpload.single('file'), async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const asked = departmentSchema.safeParse(req.body?.department ?? 'construction');
  if (!asked.success) {
    res.status(400).json({ error: 'No such department.' });
    return;
  }
  const department = asked.data;
  if (!allowed(req, res, project, department, 'edit')) return;
  try {
    const file = req.file as Express.Multer.File | undefined;
    let record;
    if (file) {
      const title = typeof req.body?.title === 'string' && req.body.title.trim() ? String(req.body.title).trim().slice(0, 160) : file.originalname.replace(/\.[a-z0-9]+$/i, '');
      const read = await parseQuestionnaireFile(file);
      record = addQuestionnaire(project, { title, department, fileName: file.originalname, parsed: read.parsed, leftOut: read.leftOut }, actorOf(principalOf(req)));
    } else {
      const parsed = questionnaireTextSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'Attach a file, or send a title and the questions as text.' });
        return;
      }
      const looksCsv = /^[^\n]*\b(question|query)\b[^\n]*[,\t]/i.test(parsed.data.text);
      record = addQuestionnaire(project, { title: parsed.data.title, department, parsed: looksCsv ? parseQuestionnaireCsv(parsed.data.text) : parseQuestionnaireText(parsed.data.text) }, actorOf(principalOf(req)));
    }
    // What was left out of it is said with it, here and on the questionnaire itself.
    noteProjectEdit(project, `Imported the questionnaire “${record.title}”: ${record.questions.length} question(s).${record.leftOut ? ` ${record.leftOut}` : ''}`, { actor: actorOf(principalOf(req)) });
    touch(project);
    await store.save();
    res.status(201).json({ project, questionnaireId: record.id, ...(record.leftOut ? { leftOut: record.leftOut } : {}) });
  } catch (err) {
    failed(res, err, 'Could not read that questionnaire');
  }
});

const proofSchema = z.object({ evidenceId: z.string().min(1), page: z.number().int().min(1).max(100_000).optional(), quote: z.string().max(400).optional() });
const answerSchema = z.object({
  answer: z.string().max(4000).nullable().optional(),
  source: z.enum(ANSWER_SOURCES as unknown as [string, ...string[]]).nullable().optional(),
  proof: z.array(proofSchema).max(12).optional(),
  note: z.string().max(1000).nullable().optional(),
  text: z.string().trim().min(1).max(600).optional(),
  section: z.string().max(120).nullable().optional(),
  omitFromReport: z.boolean().optional(),
});

type QParams = Params & { questionnaireId: string };

projectWorkspaceRouter.patch<QParams & { questionId: string }>('/questionnaires/:questionnaireId/questions/:questionId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, sheetDepartment(project, req.params.questionnaireId), 'edit')) return;
  const parsed = answerSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send the answer, where it came from, and what stands behind it.' });
    return;
  }
  try {
    answerQuestion(project, req.params.questionnaireId, req.params.questionId, parsed.data as Parameters<typeof answerQuestion>[3], actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    failed(res, err, 'Could not save the answer');
  }
});

projectWorkspaceRouter.post<QParams>('/questionnaires/:questionnaireId/questions', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, sheetDepartment(project, req.params.questionnaireId), 'edit')) return;
  const parsed = z.object({ text: z.string().trim().min(1).max(600), section: z.string().max(120).optional() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send the question’s wording.' });
    return;
  }
  try {
    addQuestion(project, req.params.questionnaireId, parsed.data, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.status(201).json({ project });
  } catch (err) {
    failed(res, err, 'Could not add the question');
  }
});

projectWorkspaceRouter.delete<QParams & { questionId: string }>('/questionnaires/:questionnaireId/questions/:questionId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, sheetDepartment(project, req.params.questionnaireId), 'decide')) return;
  try {
    removeQuestion(project, req.params.questionnaireId, req.params.questionId, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    failed(res, err, 'Could not remove the question');
  }
});

/** Confirm a model's suggested answers: some, or all of them. */
projectWorkspaceRouter.post<QParams>('/questionnaires/:questionnaireId/confirm', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, sheetDepartment(project, req.params.questionnaireId), 'edit')) return;
  const parsed = z.object({ questionIds: z.array(z.string()).max(500).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Send the ids of the answers to confirm, or none to confirm all.' });
    return;
  }
  try {
    const confirmed = confirmSuggestions(project, req.params.questionnaireId, parsed.data.questionIds ?? 'all', actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project, confirmed });
  } catch (err) {
    failed(res, err, 'Could not confirm those answers');
  }
});

/**
 * The file a questionnaire was taken in from, where it was kept: the one
 * dropped in the chat. So that what was sent can be read beside what was
 * made of it.
 */
projectWorkspaceRouter.get<QParams>('/questionnaires/:questionnaireId/file', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!roleIn(req, project, sheetDepartment(project, req.params.questionnaireId))) {
    res.status(403).json({ error: 'That needs a place in the department the questionnaire belongs to.' });
    return;
  }
  try {
    const questionnaire = findQuestionnaire(project, req.params.questionnaireId);
    const bytes = questionnaire.fileKey ? await storageAdapter.getDocument(project.id, questionnaire.fileKey) : null;
    if (!bytes) {
      res.status(404).json({ error: 'The file this questionnaire came from was not kept.' });
      return;
    }
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${(questionnaire.fileName ?? 'questionnaire').replace(/[^A-Za-z0-9._ -]+/g, ' ').trim() || 'questionnaire'}"`);
    res.send(Buffer.from(bytes));
  } catch (err) {
    failed(res, err, 'Could not open that file');
  }
});

/**
 * The answered questionnaire as a file to send back: Excel or PDF, each
 * answer with where it came from and the paper and page behind it. Anybody
 * who can open the project can take it out; nothing is changed by it.
 */
projectWorkspaceRouter.get<QParams>('/questionnaires/:questionnaireId/export', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!roleIn(req, project, sheetDepartment(project, req.params.questionnaireId))) {
    res.status(403).json({ error: 'That needs a place in the department the questionnaire belongs to.' });
    return;
  }
  try {
    const questionnaire = findQuestionnaire(project, req.params.questionnaireId);
    const pdf = req.query.format === 'pdf';
    if (!pdf && req.query.format !== 'xlsx') {
      res.status(400).json({ error: 'Say which: format=xlsx or format=pdf.' });
      return;
    }
    const bytes = pdf ? await questionnairePdf(project, questionnaire) : await questionnaireXlsx(project, questionnaire);
    const name = `${project.reference}-${questionnaire.title}`.replace(/[^A-Za-z0-9._ -]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    res.setHeader('Content-Type', pdf ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${name}.${pdf ? 'pdf' : 'xlsx'}"`);
    res.send(bytes);
  } catch (err) {
    failed(res, err, 'Could not take that questionnaire out');
  }
});

projectWorkspaceRouter.delete<QParams>('/questionnaires/:questionnaireId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, sheetDepartment(project, req.params.questionnaireId), 'decide')) return;
  try {
    const title = findQuestionnaire(project, req.params.questionnaireId).title;
    removeQuestionnaire(project, req.params.questionnaireId, actorOf(principalOf(req)));
    noteProjectEdit(project, `Removed the questionnaire “${title}”.`, { actor: actorOf(principalOf(req)) });
    touch(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    failed(res, err, 'Could not remove the questionnaire');
  }
});

/* ==================================================================== */
/* Observations and mitigations                                          */
/* ==================================================================== */

const severitySchema = z.enum(['low', 'medium', 'high', 'critical']);
const disciplineSchema = z.enum(SCOPE_KEYS as unknown as [string, ...string[]]);
const observationSchema = z.object({
  area: z.string().max(120).optional(),
  description: z.string().trim().min(1).max(4000),
  severity: severitySchema,
  mitigation: z.string().max(4000).optional(),
  standardRef: z.string().max(240).optional(),
  discipline: disciplineSchema.optional(),
  department: departmentSchema.optional(),
  title: z.string().max(200).optional(),
  evidenceIds: z.array(z.string()).max(40).optional(),
  cost: z.number().min(0).max(1e13).nullable().optional(),
  costBand: z.enum(['immediate', 'year_1', 'years_1_5', 'years_5_10']).nullable().optional(),
});
const observationPatchSchema = z.object({
  area: z.string().max(120).nullable().optional(),
  description: z.string().trim().min(1).max(4000).optional(),
  title: z.string().max(200).optional(),
  severity: severitySchema.optional(),
  mitigation: z.string().max(4000).nullable().optional(),
  standardRef: z.string().max(240).nullable().optional(),
  discipline: disciplineSchema.optional(),
  evidenceIds: z.array(z.string()).max(40).optional(),
  includeInReport: z.boolean().optional(),
  cost: z.number().min(0).max(1e13).nullable().optional(),
  costBand: z.enum(['immediate', 'year_1', 'years_1_5', 'years_5_10']).nullable().optional(),
});

projectWorkspaceRouter.post<Params>('/observations', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = observationSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say what was observed and how much it matters.' });
    return;
  }
  // The department is the one the discipline is worked in, not one the caller names.
  const { department = 'construction', ...input } = parsed.data;
  const disciplines = departmentDisciplines(project, department);
  const discipline = (input.discipline as ScopeKey | undefined) ?? disciplines[0];
  if (!discipline || !disciplines.includes(discipline)) {
    res.status(400).json({ error: 'That discipline is not part of this department.' });
    return;
  }
  if (!allowed(req, res, project, department, 'edit')) return;
  try {
    const record = addObservation(project, { ...input, discipline } as Parameters<typeof addObservation>[1], actorOf(principalOf(req)));
    noteProjectEdit(project, `Recorded an observation: ${record.title}`, { actor: actorOf(principalOf(req)) });
    touch(project);
    await store.save();
    res.status(201).json({ project, findingId: record.id });
  } catch (err) {
    failed(res, err, 'Could not record the observation');
  }
});

projectWorkspaceRouter.patch<Params & { findingId: string }>('/observations/:findingId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = observationPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'That change to the observation is not one this takes.' });
    return;
  }
  // Whoever may edit in a department the finding is worked in may change it, and may only move it to a discipline they also hold.
  const held = project.findings.find((f) => f.id === req.params.findingId);
  const mayEditIn = (discipline: ScopeKey) => departmentsOfDiscipline(project, discipline).some((d) => roleCanEdit(roleIn(req, project, d)));
  if (held && !(mayEditIn(held.discipline) && (!parsed.data.discipline || mayEditIn(parsed.data.discipline as ScopeKey)))) {
    res.status(403).json({ error: 'That needs a lead, contributor or signer in the department this finding belongs to.' });
    return;
  }
  try {
    patchObservation(project, req.params.findingId, parsed.data as Parameters<typeof patchObservation>[2], actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    failed(res, err, 'Could not change the observation');
  }
});

/** Put a site-log photograph on the document register, so an observation or an answer can cite it. */
projectWorkspaceRouter.post<Params & { entryId: string; index: string }>('/site-log/:entryId/photos/:index/file', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, 'construction', 'edit')) return;
  try {
    const row = fileSiteLogPhoto(project, req.params.entryId, Number(req.params.index), actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.status(201).json({ project, evidenceId: row.id });
  } catch (err) {
    failed(res, err, 'Could not file that photograph');
  }
});

/** The department a filed document or photograph sits in; one filed nowhere is Engineering's, as site photographs are. */
function evidenceDepartment(project: DdProject, evidenceId: string): DepartmentKey {
  const key = project.evidence.find((e) => e.id === evidenceId)?.workstream?.split('.')[0];
  return DEPARTMENTS.some((d) => d.key === key) ? (key as DepartmentKey) : 'construction';
}

/** Choose whether a filed photograph prints in the report on its own. */
projectWorkspaceRouter.put<Params & { evidenceId: string }>('/evidence/:evidenceId/in-report', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, evidenceDepartment(project, req.params.evidenceId), 'edit')) return;
  const parsed = z.object({ inReport: z.boolean() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say whether the photograph is in the report.' });
    return;
  }
  try {
    setPhotoInReport(project, req.params.evidenceId, parsed.data.inReport, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    failed(res, err, 'Could not change that photograph');
  }
});

/** Accept, correct or write what a photograph shows; `null` clears it. */
projectWorkspaceRouter.put<Params & { evidenceId: string }>('/evidence/:evidenceId/description', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!allowed(req, res, project, evidenceDepartment(project, req.params.evidenceId), 'edit')) return;
  const parsed = z.object({ text: z.string().max(1200).nullable() }).safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send what the photograph shows, or null to clear it.' });
    return;
  }
  try {
    setPhotoDescription(project, req.params.evidenceId, parsed.data.text, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    failed(res, err, 'Could not save that description');
  }
});

/* ==================================================================== */
/* The checklist                                                         */
/* ==================================================================== */

/**
 * A checklist belongs to the department whose desk it was loaded on. It is
 * the firm's own list of who owes what, so it is changed by the firm's
 * people who may edit in that department, as the requests it raises are.
 */
function mayChangeChecklist(req: Request, res: Response, project: DdProject, department: DepartmentKey): boolean {
  return staffOnly(req, res) && allowed(req, res, project, department, 'edit');
}

function checklistDepartment(project: DdProject, itemId: string): DepartmentKey {
  return (project.checklist ?? []).find((i) => i.id === itemId)?.department ?? 'construction';
}

const checklistUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 4 * 1024 * 1024, files: 1 }, fileFilter: withSentFileName });

const checklistLabel = z.string().trim().max(CHECKLIST_LIMITS.label);
const checklistLineSchema = z.object({
  department: departmentSchema,
  title: z.string().trim().min(1).max(CHECKLIST_LIMITS.title),
  stage: checklistLabel.optional(),
  package: checklistLabel.optional(),
  owedBy: checklistLabel.optional(),
  note: z.string().trim().max(CHECKLIST_LIMITS.note).optional(),
});

/** A list as it was sent: a workbook's sheets, or the rows of a CSV or TSV file or of a paste, with the text they came from. */
interface ListSent {
  /** The file's own name, as a value read from it cites it. */
  file: string;
  name: string;
  sheets: Array<{ name: string; rows: string[][] }>;
  text?: string;
  csv?: boolean;
}

/** Text as rows of cells: tabs where there are any, as a paste from a spreadsheet has, else commas. */
function textRows(text: string): string[][] {
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  const tabbed = lines.some((line) => line.includes('\t'));
  return lines.map((line) => (tabbed ? line.split('\t') : csvCells(line)));
}

async function listSent(file: Express.Multer.File | undefined, pasted: string): Promise<ListSent> {
  if (!file) return { file: 'Pasted list', name: 'Pasted list', sheets: [{ name: 'Pasted list', rows: textRows(pasted) }], text: pasted };
  const name = (file.originalname || '').toLowerCase();
  const said = (file.originalname || 'List').replace(/\.[a-z0-9]{1,5}$/i, '');
  if (name.endsWith('.xlsx')) {
    try {
      return { file: file.originalname || said, name: said, sheets: await workbookSheets(file.buffer, { keepEmpty: true }) };
    } catch (err) {
      if (err instanceof WorkbookPartsTooLarge) throw new Error(err.message);
      if (err instanceof QuestionnaireTooLarge) throw new Error('That workbook is too large to open: its sheets hold more than 4 MB.');
      throw err;
    }
  }
  if (!/\.(?:csv|tsv|txt|md)$/.test(name)) throw new Error('A list is read from an .xlsx, .csv, .tsv or .txt file, or from pasted text.');
  const text = file.buffer.toString('utf8');
  return { file: file.originalname || said, name: said, sheets: [{ name: said, rows: textRows(text) }], text, csv: name.endsWith('.csv') };
}

/** The functions a firm names for a list's packages as it loads it: a package's name to a function's key. */
function desksGiven(sent: unknown): Record<string, string> {
  let given: unknown = sent;
  if (typeof sent === 'string' && sent.trim()) {
    try {
      given = JSON.parse(sent);
    } catch {
      throw new Error('Send the packages and their functions as JSON.');
    }
  }
  if (!given || typeof given !== 'object' || Array.isArray(given)) return {};
  const out: Record<string, string> = {};
  for (const [pack, fn] of Object.entries(given as Record<string, unknown>).slice(0, 40)) {
    if (typeof fn !== 'string' || !fn) continue;
    if (!workstreamDefinition(fn)) throw new Error(`"${fn.slice(0, 60)}" is not a function.`);
    out[pack.slice(0, CHECKLIST_LIMITS.label)] = fn;
  }
  return out;
}

projectWorkspaceRouter.post<Params>('/checklist/import', checklistUpload.single('file'), async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const asked = departmentSchema.safeParse(req.body?.department ?? 'construction');
  if (!asked.success) {
    res.status(400).json({ error: 'No such department.' });
    return;
  }
  if (!mayChangeChecklist(req, res, project, asked.data)) return;
  const preview = req.body?.preview === true || req.body?.preview === '1' || req.body?.preview === 'true';
  const actor = actorOf(principalOf(req));
  // One load is one step: every line it adds carries its id, so the whole of it can be taken back.
  const loadId = `load_${randomUUID().slice(0, 12)}`;
  try {
    const sent = await listSent(req.file as Express.Multer.File | undefined, typeof req.body?.text === 'string' ? req.body.text.slice(0, 400_000) : '');
    // A form of answers: read into the Tender terms sheet, each answer offered for a person to accept.
    const form = parseTenderFormSheets(sent.sheets);
    if (form) {
      if (asked.data !== 'procurement' && !mayChangeChecklist(req, res, project, 'procurement')) return;
      const report = loadTenderForm(project, form, { file: sent.file, record: typeof req.body?.record === 'string' ? req.body.record : undefined, actor, dryRun: preview, load: loadId });
      const said = tenderFormSaid(report);
      if (preview) {
        res.json({ kind: 'tender_form', report, said });
        return;
      }
      noteProjectEdit(project, `Loaded the tender form ${sent.name}: ${said}.`, { actor });
      touch(project);
      await store.save();
      res.status(201).json({ project, kind: 'tender_form', added: report.owed.added.length, skipped: 0, report, said, file: sent.file, ...(report.owed.added.length ? { load: loadId } : {}) });
      return;
    }
    // A tracked list: its lines go to the desks their packages belong to, and a later copy updates them.
    const tracked = parseTrackedSheets(sent.sheets);
    if (tracked) {
      // A list stays on the desk it is loaded on: a package goes to another function only where whoever loads it says so.
      const desks = packageDesks(tracked.packages, desksGiven(req.body?.desks)).map((desk) => ({ ...desk, lines: tracked.drafts.filter((draft) => (draft.package ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim() === desk.package.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()).length }));
      const placed = placeDrafts(tracked.drafts, desks);
      for (const department of new Set(placed.map((draft) => draft.department ?? asked.data))) {
        if (department !== asked.data && !mayChangeChecklist(req, res, project, department)) return;
      }
      const report = loadTrackedList(project, asked.data, placed, actor, { dryRun: preview, load: loadId });
      const said = listLoadSaid(report);
      // What the sheet held against what was made of it, so a count that does not add up is seen.
      const counted = { rows: tracked.rows, lines: tracked.drafts.length, sections: tracked.sections, skipped: tracked.skipped };
      if (preview) {
        res.json({ kind: 'tracked', list: tracked.list, lines: tracked.drafts.length, desks, report, said, counted });
        return;
      }
      touch(project);
      await store.save();
      res.status(201).json({ project, kind: 'tracked', added: report.added.length, skipped: report.unchanged, desks, report, said, counted, file: sent.file, ...(report.added.length ? { load: loadId } : {}) });
      return;
    }
    const drafts = sent.text !== undefined ? parseChecklist(sent.text, { csv: sent.csv }) : parseChecklistSheets(sent.sheets);
    if (preview) {
      res.json({ kind: 'plain', lines: drafts.length });
      return;
    }
    if (!drafts.length) {
      res.status(400).json({ error: 'No lines were found. Attach a file, or paste the list one paper to a line.' });
      return;
    }
    const { added, skipped, skippedTitles } = addChecklistItems(project, asked.data, drafts, actor, { load: loadId });
    touch(project);
    await store.save();
    res.status(201).json({ project, kind: 'plain', added: added.length, skipped, counted: { rows: drafts.length, lines: added.length, sections: 0, skipped: skippedTitles.map((text) => ({ row: 0, text, reason: 'already on the list' })) }, file: sent.file, ...(added.length ? { load: loadId } : {}) });
  } catch (err) {
    // A fault in reading a file is said in a sentence. An error's own text is a programmer's, and is never shown.
    if (err instanceof TypeError || err instanceof RangeError || err instanceof ReferenceError || err instanceof SyntaxError) {
      console.error('[checklist/import]', err);
      res.status(400).json({ error: 'That file could not be read as a list. Send it as an .xlsx, a .csv or pasted rows; if it is one of those, its layout is one this does not read yet.' });
      return;
    }
    failed(res, err, 'Could not read that list');
  }
});

projectWorkspaceRouter.post<Params>('/checklist', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = checklistLineSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Name the paper, and the department whose list it is on.' });
    return;
  }
  const { department, ...draft } = parsed.data;
  if (!mayChangeChecklist(req, res, project, department)) return;
  try {
    const item = addChecklistItem(project, department, draft, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.status(201).json({ project, itemId: item.id });
  } catch (err) {
    failed(res, err, 'Could not add that line');
  }
});

const checklistPatchSchema = z.object({
  title: z.string().trim().min(1).max(CHECKLIST_LIMITS.title).optional(),
  stage: checklistLabel.nullable().optional(),
  package: checklistLabel.nullable().optional(),
  owedBy: checklistLabel.nullable().optional(),
  note: z.string().trim().max(CHECKLIST_LIMITS.note).nullable().optional(),
  /** The day it is wanted by, the round it was asked in, and a few words on what came back. */
  targetDate: z.string().trim().max(24).nullable().optional(),
  round: checklistLabel.nullable().optional(),
  remark: z.string().trim().max(CHECKLIST_LIMITS.remark).nullable().optional(),
  /** Partly in hand, with what is still wanted; `false` takes it back. */
  partial: z.union([z.literal(false), z.object({ wanted: z.string().trim().max(CHECKLIST_LIMITS.remark).nullable().optional() })]).optional(),
  /** It will not come: who assumes, and the fields it stands in for with the value each is assumed at. `false` takes it back. */
  assumed: z
    .union([
      z.literal(false),
      z.object({
        assumer: checklistLabel.min(1),
        fields: z
          .array(z.object({ address: z.object({ fn: z.string().max(80), set: z.string().max(120), field: z.string().max(80), record: z.string().max(80).optional() }), value: z.union([z.string().max(200), z.number(), z.boolean()]) }))
          .max(CHECKLIST_LIMITS.assumedFields)
          .optional(),
      }),
    ])
    .optional(),
  /** In hand by a person's word, with the document where one is named; `false` takes it back. */
  received: z.boolean().optional(),
  evidenceId: z.string().min(1).max(80).optional(),
  /** A document that is not this paper. */
  dismiss: z.string().min(1).max(80).optional(),
});

projectWorkspaceRouter.patch<Params & { itemId: string }>('/checklist/:itemId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!mayChangeChecklist(req, res, project, checklistDepartment(project, req.params.itemId))) return;
  const parsed = checklistPatchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send what changes on the line.' });
    return;
  }
  const { received, evidenceId, dismiss, partial, assumed, ...patch } = parsed.data;
  const actor = actorOf(principalOf(req));
  // A value assumed for a field stands in that field's function: whoever sets it has to be able to type there too.
  for (const field of assumed ? (assumed.fields ?? []) : []) {
    const department = departmentOfFunction(field.address.fn);
    if (!department) {
      res.status(400).json({ error: 'That is not a field of a sheet.' });
      return;
    }
    if (!allowed(req, res, project, department, 'edit')) return;
  }
  try {
    if (Object.keys(patch).length) patchChecklistItem(project, req.params.itemId, patch, actor);
    if (partial !== undefined) markChecklistPartial(project, req.params.itemId, partial === false ? null : partial, actor);
    if (assumed !== undefined) assumeChecklistItem(project, req.params.itemId, assumed === false ? null : assumed, actor);
    if (dismiss) dismissChecklistMatch(project, req.params.itemId, dismiss, actor);
    if (received === false) reopenChecklistItem(project, req.params.itemId, actor);
    else if (received || evidenceId) receiveChecklistItem(project, req.params.itemId, { evidenceId }, actor);
    touch(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    failed(res, err, 'Could not change that line');
  }
});

projectWorkspaceRouter.delete<Params & { itemId: string }>('/checklist/:itemId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!mayChangeChecklist(req, res, project, checklistDepartment(project, req.params.itemId))) return;
  try {
    removeChecklistItem(project, req.params.itemId, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    failed(res, err, 'Could not remove that line');
  }
});

const checklistAssignSchema = z.object({
  itemIds: z.array(z.string().min(1).max(80)).min(1).max(CHECKLIST_LIMITS.items),
  owedBy: checklistLabel.nullable().optional(),
  targetDate: z.string().trim().max(24).nullable().optional(),
  /** How every line picked is made to stand. */
  standing: z.enum(['in_hand', 'partial', 'assumed', 'asked']).optional(),
  wanted: z.string().trim().max(CHECKLIST_LIMITS.remark).nullable().optional(),
  assumer: checklistLabel.optional(),
  askedOn: z.string().trim().max(24).nullable().optional(),
});

const checklistRemoveSchema = z.object({ load: z.string().min(1).max(80).optional(), list: checklistLabel.optional() }).refine((sent) => Boolean(sent.load) !== Boolean(sent.list));

/** A whole load taken back, or a whole list taken off, by somebody who may edit on every desk its lines are on. */
projectWorkspaceRouter.post<Params>('/checklist/remove', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = checklistRemoveSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say which load, or which list.' });
    return;
  }
  const mine = (project.checklist ?? []).filter((item) => (parsed.data.load ? item.load === parsed.data.load : (item.list ?? '').toLowerCase() === parsed.data.list!.toLowerCase()));
  if (!mine.length) {
    res.status(404).json({ error: 'No line of that is on the list.' });
    return;
  }
  for (const department of new Set(mine.map((item) => item.department))) if (!mayChangeChecklist(req, res, project, department)) return;
  try {
    const gone = removeChecklistLoad(project, parsed.data, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project, removed: gone.length });
  } catch (err) {
    failed(res, err, 'Could not take that off');
  }
});

/** Who owes several lines, and the day they are wanted by, set in one act. */
projectWorkspaceRouter.post<Params>('/checklist/assign', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = checklistAssignSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send the lines, and who owes them, the day they are wanted by or how they stand.' });
    return;
  }
  const departments = new Set((project.checklist ?? []).filter((item) => parsed.data.itemIds.includes(item.id)).map((item) => item.department));
  if (!departments.size) {
    res.status(404).json({ error: 'Those lines are not on the list.' });
    return;
  }
  for (const department of departments) if (!mayChangeChecklist(req, res, project, department)) return;
  try {
    const { itemIds, ...set } = parsed.data;
    const items = assignChecklistItems(project, itemIds, set, actorOf(principalOf(req)));
    touch(project);
    await store.save();
    res.json({ project, changed: items.length });
  } catch (err) {
    failed(res, err, 'Could not set that on those lines');
  }
});

/** The tender form for one tender, filled from what stands on its sheet: a workbook to send to the client. */
projectWorkspaceRouter.get<Params & { recordId: string }>('/tender-terms/:recordId/form', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!staffOnly(req, res)) return;
  if (!roleIn(req, project, 'procurement')) {
    res.status(403).json({ error: 'That needs a place in Procurement.' });
    return;
  }
  try {
    const bytes = await tenderFormXlsx(tenderFormExport(project, req.params.recordId));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${`${project.reference}-tender-form`.replace(/[^A-Za-z0-9._ -]+/g, ' ').trim()}.xlsx"`);
    res.send(bytes);
  } catch (err) {
    failed(res, err, 'Could not write that form');
  }
});

/** A row a client marked not applicable: taken, which marks its fields not applicable, or set aside. A lead or signer of Procurement decides. */
projectWorkspaceRouter.post<Params & { formId: string; offerId: string }>('/tender-forms/:formId/offers/:offerId', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  if (!staffOnly(req, res) || !allowed(req, res, project, 'procurement', 'decide')) return;
  const decision = req.body?.decision;
  if (decision !== 'take' && decision !== 'set_aside') {
    res.status(400).json({ error: 'Say which: take it, or set it aside.' });
    return;
  }
  try {
    decideTenderFormOffer(project, req.params.formId, req.params.offerId, decision, actorOf(principalOf(req)), { mayDecide: decidesFor(req, project) });
    touch(project);
    await store.save();
    res.json({ project });
  } catch (err) {
    failed(res, err, 'Could not decide that');
  }
});

const checklistAskSchema = z.object({
  department: departmentSchema,
  itemIds: z.array(z.string().min(1)).max(CHECKLIST_LIMITS.items).optional(),
  /** Who is asked for the lines that name no party. */
  recipient: z.string().trim().max(CHECKLIST_LIMITS.label).optional(),
  dueAt: z.string().regex(/^\d{4}-\d{2}-\d{2}/).optional(),
});

/** One tracked request to each party, for everything it owes that is missing and not yet asked for. */
projectWorkspaceRouter.post<Params>('/checklist/requests', async (req, res) => {
  const project = load(req, res);
  if (!project) return;
  const parsed = checklistAskSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say which department’s list, and a date as YYYY-MM-DD where one is given.' });
    return;
  }
  if (!mayChangeChecklist(req, res, project, parsed.data.department)) return;
  try {
    const { requests, unassigned } = raiseChecklistRequests(project, parsed.data, actorOf(principalOf(req)));
    if (requests.length) {
      const papers = requests.reduce((n, r) => n + (r.checklistItemIds?.length ?? 0), 0);
      noteProjectEdit(project, `Asked ${requests.length === 1 ? requests[0]!.recipient : `${requests.length} parties`} for ${papers} paper${papers === 1 ? '' : 's'} owed.`, { actor: actorOf(principalOf(req)), citedNodeIds: requests.map((r) => r.id) });
    }
    touch(project);
    await store.save();
    res.status(201).json({ project, requests: requests.map((r) => r.id), unassigned });
  } catch (err) {
    failed(res, err, 'Could not send those requests');
  }
});
