/**
 * Law and policy watch, for a firm (`/api/law-watch`).
 *
 * GET    /                          the sources, the changes waiting and lately decided, and what this person may do
 * POST   /sources                   add a source
 * PUT    /sources/:sourceId         change one, or pause it
 * DELETE /sources/:sourceId         take one off the list
 * POST   /sources/:sourceId/look    look at one now
 * GET    /changes/:changeId/pages   the page as it read before the change and after
 * POST   /changes/:changeId/confirm confirm a change, with its fields and the actions as the person leaves them
 * POST   /changes/:changeId/dismiss dismiss it as not relevant
 * POST   /rule-rows/:offerId/verify  mark a rule row a confirmed change offered as verified, by name (a firm admin)
 * GET    /rule-rows                  every rule row the firm's projects read, by department, with its citation, what reads it and whether it is verified
 * POST   /rule-rows/check            mark one of them checked against its instrument: the clause and the day read, by name (a firm admin)
 *
 * For the firm's own people. Somebody working from a grant is refused every
 * route: the list is the firm's, and a change names projects they may not
 * be on. The list is changed, and a look asked for, by a firm admin.
 * A change is confirmed or dismissed by a firm admin or by one of the firm's
 * people who leads a department on a project, where they may change a record
 * at all. A lead decides only for the projects they lead: the change is then
 * decided for those and waits on for the rest, until their leads decide too or
 * a firm admin closes it.
 *
 * Confirming is the only thing here that writes to a project. Until then a
 * change, and whatever a model proposed for it, is on this page alone.
 */

import { randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  DEPARTMENT_KEYS,
  LAW_ACTIONS_A_PROJECT,
  LAW_AFFECTS_AT_MOST,
  LAW_CHANGE_TYPES,
  LAW_INSTRUMENTS,
  LAW_LOOK_DAYS,
  LAW_NEXT,
  LAW_REFERENCE,
  LAW_UNITS,
  STAGES,
  addLawSource,
  can,
  RULE_ROWS,
  confirmLawChange,
  firmRuleRows,
  dismissLawChange,
  editLawSource,
  lawBearsOn,
  lawChangesShown,
  lawDepartmentsOn,
  lawProjectsToDecide,
  mayApplyLaw,
  mayReviewLaw,
  reachesEveryProject,
  removeLawSource,
  verifyLawRuleRow,
  type DdProject,
  type LawReviewer,
  type LawWatchState,
  RULE_CLAUSE_MOST,
  checkRuleRow,
  ruleRowsListed,
  soleFirm,
} from '@realytica/shared';
import { lawWatchModelSetUp } from '@realytica/agents';
import { installLawRuleRows } from '../firm-fields';
import { needs, principalOf } from '../auth/middleware';
import { forgetLawSource, lawChangePages, loadLawWatch, lookAtLawSources, saveLawWatch } from '../law-watch';
import { store } from '../store';

export const lawWatchRouter = Router();

// The firm's own people only. A collaborator holds `read` at the workspace level, so the capability alone would let them in.
lawWatchRouter.use(needs('read'), (req, res, next) => {
  if (!reachesEveryProject(principalOf(req).role)) {
    res.status(403).json({ error: 'The law and policy watch is for the firm’s own people.' });
    return;
  }
  next();
});

const KINDS = ['residential', 'commercial', 'mixed_use', 'industrial', 'logistics', 'hospitality', 'healthcare', 'institutional', 'large_campus', 'specialized'] as const;
const STAGE_KEYS = STAGES.map((stage) => stage.key) as [string, ...string[]];
const department = z.enum(DEPARTMENT_KEYS as unknown as [string, ...string[]]);

const sourceBody = z.object({
  title: z.string().trim().min(1).max(160),
  url: z.string().trim().min(8).max(500),
  jurisdiction: z.string().trim().max(60).default(''),
  governs: z.string().trim().max(240).default(''),
  departments: z.array(department).min(1).max(DEPARTMENT_KEYS.length),
  projectKinds: z.array(z.enum(KINDS)).max(KINDS.length).default([]),
  stages: z.array(z.enum(STAGE_KEYS)).max(STAGE_KEYS.length).default([]),
  everyDays: z.number().int().min(LAW_LOOK_DAYS.least).max(LAW_LOOK_DAYS.most),
  paused: z.boolean().optional(),
});

const key = z.string().min(1).max(160);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const figure = z.object({ n: z.number().finite().optional(), unit: z.enum(LAW_UNITS).optional(), date: day.optional() });
const about = z.union([
  z.object({ kind: z.literal('field'), address: z.object({ fn: key, set: key, field: key }) }),
  z.object({ kind: z.literal('approval'), approval: key }),
  z.object({ kind: z.literal('rule_row'), row: z.object({ key, jurisdiction: z.object({ state: key.optional(), city: key.optional(), authority: key.optional() }), when: z.record(z.string(), z.union([z.string().max(160), z.object({ min: z.number().optional(), max: z.number().optional() })])).optional(), from: day }) }),
]);

// Every member is a pick off a list, a day, a number or a reference a person copied. There is no summary to send.
const confirmBody = z.object({
  fields: z.object({
    instrument: z.enum(LAW_INSTRUMENTS).optional(),
    reference: z.string().trim().max(LAW_REFERENCE).optional(),
    dated: day.optional(),
    effectiveFrom: day.optional(),
    change: z.enum(LAW_CHANGE_TYPES),
    was: figure.optional(),
    now: figure.optional(),
    affects: z.array(about).max(LAW_AFFECTS_AT_MOST).default([]),
  }),
  projects: z
    .array(z.object({ projectId: z.string().min(1).max(120), actions: z.array(z.object({ department, next: z.enum(LAW_NEXT), about: about.optional() })).max(LAW_ACTIONS_A_PROJECT) }))
    .max(50)
    .default([]),
});

const id = z.string().min(1).max(80).regex(/^[a-zA-Z0-9_-]+$/);

function reviewer(req: Request): LawReviewer {
  const me = principalOf(req);
  return { email: me.email, role: me.role, ...(me.name ? { name: me.name } : {}) };
}

function firmProjects(tenantId: string): DdProject[] {
  const sole = soleFirm(store.data.tenants);
  return (store.data.projects ?? []).filter((project) => (project.tenantId ?? sole) === tenantId);
}

/** The watch as one person is shown it. */
function shown(req: Request, state: LawWatchState) {
  const me = reviewer(req);
  const projects = firmProjects(principalOf(req).tenantId);
  const changes = lawChangesShown(state);
  return {
    sources: state.sources,
    waiting: changes.waiting.map((change) => {
      const source = state.sources.find((held) => held.id === change.sourceId);
      // The projects the source bears on that nobody has decided it for, and for each the departments this person may put an action under.
      const decided = new Set((change.decidedFor ?? []).map((held) => held.projectId));
      const bearsOn = source
        ? projects
            .filter((project) => !decided.has(project.id) && lawBearsOn(source, project))
            .map((project) => ({ id: project.id, name: project.name, departments: lawDepartmentsOn(source, project).filter((key) => mayApplyLaw(me, project, key)) }))
            .filter((project) => project.departments.length)
        : [];
      // A firm admin closes it; a lead decides while a project they lead still waits.
      return { ...change, bearsOn, mayDecide: can(me.role, 'admin') || lawProjectsToDecide(me, change, source, projects).length > 0 };
    }),
    decided: changes.decided,
    // Rule rows confirmed changes offered: each unverified until a firm admin marks it verified by name.
    offeredRows: state.offeredRows ?? [],
    model: lawWatchModelSetUp(),
    mayManage: can(me.role, 'admin'),
    mayReview: mayReviewLaw(me, projects),
  };
}

function refuse(res: Response, err: unknown): void {
  const message = err instanceof Error ? err.message : 'Request failed';
  res.status(/^No (source|change|project|offered rule row|rule row) by that id/.test(message) ? 404 : /already\.$/.test(message) ? 409 : / needs a firm admin /.test(message) ? 403 : 400).json({ error: message });
}

lawWatchRouter.get('/', async (req, res) => {
  res.json(shown(req, await loadLawWatch(principalOf(req).tenantId)));
});

lawWatchRouter.post('/sources', needs('admin'), async (req, res) => {
  const parsed = sourceBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'A source needs a title, an https address, at least one department, and how often to look.' });
    return;
  }
  const me = principalOf(req);
  const state = await loadLawWatch(me.tenantId);
  if (state.sources.length >= 60) {
    res.status(400).json({ error: 'The list holds 60 sources at most.' });
    return;
  }
  try {
    addLawSource(state, parsed.data as Parameters<typeof addLawSource>[1], randomUUID(), me.email, new Date().toISOString());
  } catch (err) {
    refuse(res, err);
    return;
  }
  await saveLawWatch(me.tenantId, state);
  res.status(201).json(shown(req, state));
});

lawWatchRouter.put('/sources/:sourceId', needs('admin'), async (req, res) => {
  const parsed = sourceBody.safeParse(req.body);
  const sourceId = id.safeParse(req.params.sourceId);
  if (!parsed.success || !sourceId.success) {
    res.status(400).json({ error: 'A source needs a title, an https address, at least one department, and how often to look.' });
    return;
  }
  const me = principalOf(req);
  const state = await loadLawWatch(me.tenantId);
  try {
    editLawSource(state, sourceId.data, parsed.data as Parameters<typeof editLawSource>[2]);
  } catch (err) {
    refuse(res, err);
    return;
  }
  await saveLawWatch(me.tenantId, state);
  res.json(shown(req, state));
});

lawWatchRouter.delete('/sources/:sourceId', needs('admin'), async (req, res) => {
  const sourceId = id.safeParse(req.params.sourceId);
  const me = principalOf(req);
  const state = await loadLawWatch(me.tenantId);
  try {
    removeLawSource(state, sourceId.success ? sourceId.data : '');
  } catch (err) {
    refuse(res, err);
    return;
  }
  await saveLawWatch(me.tenantId, state);
  if (sourceId.success) await forgetLawSource(me.tenantId, sourceId.data);
  res.json(shown(req, state));
});

lawWatchRouter.post('/sources/:sourceId/look', needs('admin'), async (req, res) => {
  const sourceId = id.safeParse(req.params.sourceId);
  const me = principalOf(req);
  const held = await loadLawWatch(me.tenantId);
  if (!sourceId.success || !held.sources.some((source) => source.id === sourceId.data)) {
    res.status(404).json({ error: 'No source by that id.' });
    return;
  }
  const readBefore = Boolean(held.sources.find((source) => source.id === sourceId.data)?.hash);
  const run = await lookAtLawSources(me.tenantId, new Date(), { only: sourceId.data });
  const source = run.state.sources.find((one) => one.id === sourceId.data);
  res.json({ ...shown(req, run.state), said: source?.lastError ?? (run.changed ? 'The page has changed. The change waits above.' : readBefore ? 'Read. Nothing has changed.' : 'Read. Watching starts from these words.') });
});

lawWatchRouter.get('/changes/:changeId/pages', async (req, res) => {
  const changeId = id.safeParse(req.params.changeId);
  const me = principalOf(req);
  const state = await loadLawWatch(me.tenantId);
  if (!changeId.success || !state.changes.some((change) => change.id === changeId.data)) {
    res.status(404).json({ error: 'No change by that id.' });
    return;
  }
  res.json(await lawChangePages(me.tenantId, changeId.data));
});

lawWatchRouter.post('/changes/:changeId/confirm', needs('write'), async (req, res) => {
  const parsed = confirmBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Send the kind of change and its fields, and for each project the actions that apply.' });
    return;
  }
  const me = principalOf(req);
  const projects = firmProjects(me.tenantId);
  if (!mayReviewLaw(reviewer(req), projects)) {
    res.status(403).json({ error: 'A firm admin or a department’s lead confirms a change.' });
    return;
  }
  // Each project named is read afresh first: another instance may have written it since this one last did.
  for (const row of parsed.data.projects) if (projects.some((project) => project.id === row.projectId)) await store.pullFresh(row.projectId).catch(() => undefined);
  const state = await loadLawWatch(me.tenantId);
  try {
    // A change may supersede a row the firm verified earlier: it is confirmed against the firm's table, not only the built-in one.
    confirmLawChange(state, req.params.changeId ?? '', parsed.data as Parameters<typeof confirmLawChange>[2], reviewer(req), firmProjects(me.tenantId), new Date().toISOString(), undefined, firmRuleRows(state.offeredRows) ?? RULE_ROWS);
  } catch (err) {
    refuse(res, err);
    return;
  }
  // The projects first: an action on a project with the change still shown as waiting can be seen and put right, the other way round cannot.
  await store.save();
  await saveLawWatch(me.tenantId, state);
  res.json(shown(req, state));
});

lawWatchRouter.post('/changes/:changeId/dismiss', needs('write'), async (req, res) => {
  const parsed = z.object({ why: z.string().trim().max(240).optional() }).safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: 'Say why in a line, or send nothing.' });
    return;
  }
  const me = principalOf(req);
  if (!mayReviewLaw(reviewer(req), firmProjects(me.tenantId))) {
    res.status(403).json({ error: 'A firm admin or a department’s lead dismisses a change.' });
    return;
  }
  const state = await loadLawWatch(me.tenantId);
  try {
    dismissLawChange(state, req.params.changeId ?? '', reviewer(req), parsed.data.why, new Date().toISOString(), firmProjects(me.tenantId));
  } catch (err) {
    refuse(res, err);
    return;
  }
  await saveLawWatch(me.tenantId, state);
  res.json(shown(req, state));
});

lawWatchRouter.post('/rule-rows/:offerId/verify', needs('admin'), async (req, res) => {
  const offerId = id.safeParse(req.params.offerId);
  if (!offerId.success) {
    res.status(404).json({ error: 'No offered rule row by that id.' });
    return;
  }
  const me = principalOf(req);
  const state = await loadLawWatch(me.tenantId);
  try {
    // Verified by name: the person has checked the row against the instrument.
    verifyLawRuleRow(state.offeredRows ?? [], offerId.data, me.name?.trim() ? `${me.name.trim()} (${me.email})` : me.email, new Date().toISOString());
  } catch (err) {
    refuse(res, err);
    return;
  }
  await saveLawWatch(me.tenantId, state);
  // Verified, it is the firm's row from now: every formula on its projects reads it.
  installLawRuleRows(me.tenantId, state.offeredRows);
  res.json(shown(req, state));
});

/* The rule table as a list to check. A built-in row is never marked verified: a row a firm admin has read in its instrument becomes that firm's own. */

function ruleRowsShown(req: Request, state: LawWatchState) {
  const groups = ruleRowsListed(firmRuleRows(state.offeredRows) ?? RULE_ROWS);
  const rows = new Set(groups.flatMap((group) => group.rows));
  return { groups, total: rows.size, verified: [...rows].filter((row) => row.verified).length, mayCheck: can(reviewer(req).role, 'admin') };
}

lawWatchRouter.get('/rule-rows', async (req, res) => {
  res.json(ruleRowsShown(req, await loadLawWatch(principalOf(req).tenantId)));
});

const band = z.union([z.string().max(160), z.object({ min: z.number().finite().optional(), max: z.number().finite().optional() })]);
const ruleRowCheck = z.object({
  row: z.object({ key, jurisdiction: z.object({ state: key.optional(), city: key.optional(), authority: key.optional() }), when: z.record(z.string(), band).optional(), from: day }),
  clause: z.string().trim().min(1).max(RULE_CLAUSE_MOST),
  readOn: day,
  page: z.number().int().min(1).max(100_000).optional(),
  url: z.string().trim().url().max(500).optional(),
});

lawWatchRouter.post('/rule-rows/check', needs('admin'), async (req, res) => {
  const parsed = ruleRowCheck.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Name the row, the clause the figure was read in, and the day it was read.' });
    return;
  }
  const me = principalOf(req);
  const state = await loadLawWatch(me.tenantId);
  state.offeredRows ??= [];
  try {
    const { row, clause, readOn, page, url } = parsed.data;
    // Checked by name, against the firm's table as it stands: a row the firm verified already is not checked twice.
    checkRuleRow(state.offeredRows, row as Parameters<typeof checkRuleRow>[1], { clause, readOn, ...(page !== undefined ? { page } : {}), ...(url ? { url } : {}) }, me.name?.trim() ? `${me.name.trim()} (${me.email})` : me.email, new Date().toISOString(), firmRuleRows(state.offeredRows) ?? RULE_ROWS);
  } catch (err) {
    refuse(res, err);
    return;
  }
  await saveLawWatch(me.tenantId, state);
  installLawRuleRows(me.tenantId, state.offeredRows);
  res.json(ruleRowsShown(req, state));
});
