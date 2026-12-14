/**
 * What Field Companion reads for a person: facts from the record, each with
 * where it is from, in the shapes the suite contract fixes (§4). Every one is
 * read off the person's own copy of the project (`projectView`), the copy the
 * web app hands them, so nothing is said here that the app would withhold.
 * No model runs; nothing here is written in a model's words.
 */

import {
  acrossProjects,
  chatQuestionRuled,
  compareCostReports,
  costReportPeriodOrder,
  costReportTotals,
  costReportsOf,
  departmentRole,
  deriveHealth,
  milestoneWatch,
  myWorkOn,
  openAlerts,
  owedPaperLines,
  owedPaperMatches,
  progressSummary,
  projectDepartments,
  scheduleWatch,
  toProjectSummary,
  type DdProject,
  type DepartmentKey,
  type DepartmentRole,
  type MayDecide,
  type MilestoneWatch,
  type PaperLine,
} from '@realytica/shared';
import { alertNamed, alertRecipients } from '../notify';
import { mayWriteOn, seatOf, type FcPerson } from './people';
import { FC_PROJECTS_MOST, capped, clip, projectUrl } from './shape';
import { suggestionsFor, waitingSuggestions } from './suggestions';

/** A person on one project, as every read is asked: the real record, their copy of it, and where they decide. */
export interface FcSeat {
  person: FcPerson;
  project: DdProject;
  view: DdProject;
  mayDecide: MayDecide;
}

/**
 * The departments a person has a role in on a project, by the team list or
 * their firm role, as they may act on them: somebody the write gate refuses
 * (a viewer of the firm, a read-only grant) is a viewer in each, whatever a
 * stale team list says, so Field Companion offers them nothing to file.
 */
export function departmentsOf(project: DdProject, person: FcPerson, now = new Date()): Array<{ department: DepartmentKey; role: DepartmentRole }> {
  const seat = seatOf(person, project, now);
  const writes = seat ? mayWriteOn(person, seat) : false;
  return projectDepartments(project).flatMap((department) => {
    const role = departmentRole(project, { email: person.email, workspaceRole: person.firmRole }, department);
    return role ? [{ department, role: writes ? role : ('viewer' as const) }] : [];
  });
}

export function personName(person: FcPerson): string {
  return person.name ?? person.email.split('@')[0]!;
}

/* ---- me ---- */

export function meAnswer(person: FcPerson, projects: Array<{ project: DdProject }>) {
  const shown = capped(projects, FC_PROJECTS_MOST);
  return {
    person: { ref: person.ref, name: personName(person), firmRole: person.firmRole, professionalRole: person.professionalRole },
    projects: shown.items.map(({ project }) => ({ id: project.id, name: clip(project.name), reference: project.reference, stage: project.currentStage, departments: departmentsOf(project, person) })),
    ...(shown.more ? { more: shown.more } : {}),
  };
}

/** One person `identify` names: their projects as `me` lists them, at most 200 and the rest counted. */
export function identifiedAnswer(person: FcPerson, projects: readonly DdProject[]) {
  const shown = capped(projects, FC_PROJECTS_MOST);
  return {
    ref: person.ref,
    name: personName(person),
    firmRole: person.firmRole,
    projects: shown.items.map((project) => ({ id: project.id, name: clip(project.name), departments: departmentsOf(project, person) })),
    ...(shown.more ? { more: shown.more } : {}),
  };
}

/* ---- work ---- */

type WorkKind = 'suggestion' | 'action' | 'paper_owed' | 'alert' | 'request';

export function workAnswer(seats: readonly FcSeat[], now: Date) {
  const items: Array<{ kind: WorkKind; projectId: string; title: string; due?: string; url: string }> = [];
  for (const seat of seats) {
    const { view, person } = seat;
    for (const item of suggestionsFor(view, seat.mayDecide)) {
      items.push({ kind: 'suggestion', projectId: view.id, title: clip(`${item.label}: ${item.value}`), url: projectUrl(view.id, 'overview') });
    }
    for (const work of myWorkOn(view, { email: person.email, name: person.name }, now.toISOString())) {
      items.push({ kind: work.kind === 'evidence' ? 'paper_owed' : 'action', projectId: view.id, title: clip(work.title), ...(work.dueDate ? { due: work.dueDate.slice(0, 10) } : {}), url: projectUrl(view.id, work.kind === 'evidence' ? 'evidence' : 'actions') });
    }
    const email = person.email.toLowerCase();
    for (const alert of openAlerts(view)) {
      const mine = alertRecipients(seat.project, alert.department).includes(email) || alertNamed(seat.project, alert).includes(email);
      if (mine) items.push({ kind: 'alert', projectId: view.id, title: clip(alert.title), ...(alert.dueOn ? { due: alert.dueOn.slice(0, 10) } : {}), url: projectUrl(view.id) });
    }
  }
  // What is due first, then what has no date.
  items.sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999'));
  return capped(items);
}

/* ---- milestones ---- */

const STANDING: Record<string, string> = { late: 'late', behind: 'behind', slipping: 'slipping' };

function milestoneRow(watch: MilestoneWatch) {
  return {
    id: watch.id,
    name: clip(watch.name),
    planned: watch.plannedFinish ?? null,
    projected: watch.projectedFinish ?? null,
    percent: watch.percent,
    standing: watch.percent >= 100 ? 'done' : watch.level ? STANDING[watch.level]! : 'on_track',
  };
}

function dueIn30(watch: MilestoneWatch): boolean {
  return watch.percent < 100 && watch.daysToFinish !== undefined && watch.daysToFinish >= 0 && watch.daysToFinish <= 30;
}

export function milestonesAnswer(view: DdProject, filter: 'late' | 'due' | 'all', now: Date) {
  const watched = scheduleWatch(view, now).milestones;
  const kept = filter === 'late' ? watched.filter((m) => m.level === 'late') : filter === 'due' ? watched.filter(dueIn30) : watched;
  const { items, more } = capped(kept.map(milestoneRow));
  return { milestones: items, ...(more ? { more } : {}) };
}

/* ---- cost ---- */

function issuedReports(view: DdProject) {
  return costReportsOf(view)
    .filter((report) => report.status === 'issued')
    .sort(costReportPeriodOrder);
}

/** The last issued Cost Report's figures. Null where none was issued: a draft's figures are nobody's yet. */
export function costAnswer(view: DdProject) {
  const issued = issuedReports(view);
  const report = issued.at(-1);
  if (!report) return null;
  const before = issued.at(-2);
  const totals = costReportTotals(report);
  const moved = before ? new Map(compareCostReports(before, report).packages.map((pack) => [pack.workPackageId, pack])) : undefined;
  const packages = report.rows.map((row) => {
    const change = moved?.get(row.workPackageId);
    const reason = report.changeReasons?.[row.workPackageId];
    return {
      name: clip([row.code, row.name].filter(Boolean).join(' ')),
      budget: row.budget,
      forecast: row.anticipatedCost,
      movement: change ? change.figures.anticipatedCost.change : null,
      reason: reason ? clip(reason) : null,
    };
  });
  // The packages that moved most come first: they are what a cost question is about.
  packages.sort((a, b) => Math.abs(b.movement ?? 0) - Math.abs(a.movement ?? 0));
  const shown = capped(packages);
  return {
    asAt: report.to,
    currency: view.currency,
    budget: totals.budget,
    forecast: totals.anticipatedCost,
    variance: totals.anticipatedVariance,
    report: clip(`Cost Report ${report.label}`),
    packages: shown.items,
    ...(shown.more ? { more: shown.more } : {}),
  };
}

/** The `cost` route's answer where no Cost Report was issued: the same shape, every figure null, so it reads as "none issued", not as no answer. */
export function noCostReport(view: DdProject) {
  return { asAt: null, currency: view.currency ?? null, budget: null, forecast: null, variance: null, report: null, packages: [] };
}

/* ---- papers owed ---- */

/** The standings Field Companion reads on a paper still owed (suite contract §9.5). */
const OWED_STANDING = new Set(['not_asked', 'asked', 'answered', 'partial']);

type OwedRow = { title: string; source: string; pane: string; extra?: { item?: string; evidenceId?: string } };

/**
 * The line of the list a row of `papers_owed` is, for its key: a line of a
 * list by the key its row opens, a document the checks expect by its row,
 * else by its title where only one line of that kind has it. Undefined where
 * none does, and the row is answered as before, with no key.
 */
function lineFinder(view: DdProject, now: Date, outside: boolean): (row: OwedRow) => PaperLine | undefined {
  // Read as a grant holder is shown the list: that a reply waits is the firm's own, so their standing never says it.
  // Only the lines a paper can be sent for, by the rule `document` reads a key by (`openOwedLine`): never a field, never a
  // document the checks expect with no row to fill, never a key longer than Field Companion keeps.
  const lines: PaperLine[] = owedPaperLines(view, { now: now.toISOString(), ...(outside ? { outside: true } : {}) }).filter((line) => line.open);
  const byKey = new Map(lines.map((line) => [line.key, line] as const));
  const byEvidence = new Map<string, PaperLine>();
  for (const line of lines) if (line.from === 'checks' && line.requirement?.evidenceId && !byEvidence.has(line.requirement.evidenceId)) byEvidence.set(line.requirement.evidenceId, line);
  const fold = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
  return (row) => {
    if (row.extra?.item?.startsWith('l:')) return byKey.get(row.extra.item);
    if (row.pane === 'evidence' && row.extra?.evidenceId) return byEvidence.get(row.extra.evidenceId);
    const from = row.pane === 'evidence' ? 'checks' : 'list';
    const named = lines.filter((line) => line.from === from && fold(line.title) === fold(row.title));
    // A document two checks expect is one row under each: the same paper, so the first stands for it.
    const rows = new Set(named.map((line) => (line.from === 'checks' ? (line.requirement?.evidenceId ?? line.key) : line.key)));
    return rows.size === 1 ? named[0] : undefined;
  };
}

export function papersOwedAnswer(view: DdProject, now: Date, outside = false) {
  const papers = acrossProjects([view], now).papers;
  const lineOf = lineFinder(view, now, outside);
  const parties = capped(
    papers.parties.map((party) => {
      const rows = capped(
        party.papers.rows.map((row) => {
          const line = lineOf(row as OwedRow);
          return {
            title: clip(row.title),
            ...(row.when ? { due: row.when.slice(0, 10) } : {}),
            ...(line ? { key: line.key, ...(line.department ? { department: line.department } : {}), ...(OWED_STANDING.has(line.standing) ? { standing: line.standing } : {}) } : {}),
          };
        }),
      );
      const left = party.papers.count - rows.items.length;
      return { party: clip(party.party ?? 'Nobody named'), papers: rows.items, ...(left > 0 ? { more: left } : {}) };
    }),
  );
  return { total: papers.owed, parties: parties.items, ...(parties.more ? { more: parties.more } : {}) };
}

/* ---- paper_match ---- */

/**
 * The lines still owed that a paper may be for, by its names alone: the
 * file's and what the person called it. Read off the person's own copy, and
 * only lines in a department where they may send a paper (§9.5). A request
 * made by hand has no department of its own: it is offered, and sent, in
 * the one the person named, else Construction.
 */
export function paperMatchAnswer(
  seat: FcSeat & { complete: boolean },
  input: { fileName: string; title?: string; department?: DepartmentKey },
  now: Date,
  editsIn: (department: DepartmentKey) => boolean,
  lineDepartment: (own: DepartmentKey | undefined, asked: DepartmentKey | undefined) => DepartmentKey,
) {
  const names = [input.fileName, ...(input.title ? [input.title] : [])];
  const { candidates, more } = owedPaperMatches(seat.view, names, {
    now: now.toISOString(),
    ...(seat.complete ? {} : { outside: true }),
    ...(input.department ? { department: input.department } : {}),
    mayEdit: (department) => editsIn(lineDepartment(department, input.department)),
  });
  return {
    candidates: candidates.map((candidate) => ({
      key: candidate.key,
      title: clip(candidate.title),
      ...(candidate.party ? { party: clip(candidate.party) } : {}),
      department: lineDepartment(candidate.department, input.department),
      standing: candidate.standing,
      ...(candidate.due ? { due: candidate.due } : {}),
      sure: candidate.sure,
    })),
    more,
  };
}

/* ---- registers ---- */

const CLOSED_FINDING = new Set(['closed', 'rejected', 'duplicate', 'superseded']);
const OPEN_DECISION = new Set(['proposed', 'pending', 'deferred']);

export function registersAnswer(view: DdProject, kind: 'findings' | 'risks' | 'actions' | 'decisions', state: 'open' | 'all') {
  const all = state === 'all';
  const rows: Array<{ id: string; title: string; owner?: string; due?: string; severity?: string; status: string }> =
    kind === 'findings'
      ? view.findings.filter((row) => all || !CLOSED_FINDING.has(row.status)).map((row) => ({ id: row.id, title: clip(row.title), ...(row.owner ? { owner: clip(row.owner, 120) } : {}), severity: row.severity, status: row.status }))
      : kind === 'risks'
        ? view.risks.filter((row) => all || row.status !== 'closed').map((row) => ({ id: row.id, title: clip(row.title), ...(row.owner ? { owner: clip(row.owner, 120) } : {}), severity: row.materiality, status: row.status }))
        : kind === 'actions'
          ? view.actions.filter((row) => all || row.status !== 'closed').map((row) => ({ id: row.id, title: clip(row.title), ...(row.owner ? { owner: clip(row.owner, 120) } : {}), ...(row.dueDate ? { due: row.dueDate.slice(0, 10) } : {}), severity: row.priority, status: row.status }))
          : view.decisions.filter((row) => all || OPEN_DECISION.has(row.status)).map((row) => ({ id: row.id, title: clip(row.title), ...(row.decisionMaker ? { owner: clip(row.decisionMaker, 120) } : {}), status: row.status }));
  return capped(rows);
}

/* ---- suggestions ---- */

export function suggestionsAnswer(seat: FcSeat) {
  return capped(suggestionsFor(seat.view, seat.mayDecide).map(({ id, place, label, value, source, by, at }) => ({ id, place, label, value, source, by, at })));
}

/* ---- status ---- */

export function statusAnswer(seat: FcSeat, now: Date) {
  const { view } = seat;
  const across = acrossProjects([view], now);
  const schedule = scheduleWatch(view, now);
  const progress = progressSummary(view, now);
  const summary = toProjectSummary(view);
  const names = (rows: MilestoneWatch[]) => capped(rows.map(milestoneRow)).items;
  const late = schedule.milestones.filter((m) => m.level === 'late');
  const slipping = schedule.milestones.filter((m) => m.level === 'behind' || m.level === 'slipping');
  const due = schedule.milestones.filter(dueIn30);
  const cost = costAnswer(view);
  return {
    project: {
      name: view.name,
      reference: view.reference,
      stage: view.currentStage,
      health: deriveHealth(view),
      percentComplete: progress.percent,
      plannedCompletion: schedule.plannedCompletion ?? null,
      projectedCompletion: schedule.projectedCompletion ?? null,
      extensionLikely: schedule.extensionLikely,
    },
    // Each list is cut at twenty; how many there are in all is counted, for a tile that says "35 late", not "20".
    milestones: {
      late: names(late),
      slipping: names(slipping),
      dueIn30: names(due),
      counts: { late: late.length, slipping: slipping.length, dueIn30: due.length },
    },
    cost: cost ? { asAt: cost.asAt, currency: cost.currency, budget: cost.budget, forecast: cost.forecast, variance: cost.variance, lastIssuedReport: cost.report } : null,
    papersOwed: { total: across.papers.owed, byParty: capped(across.papers.parties.map((party) => ({ party: clip(party.party ?? 'Nobody named'), count: party.papers.count }))).items },
    alerts: { open: across.alerts.open, byKind: across.alerts.kinds.map((kind) => ({ kind: kind.kind, label: kind.label, count: kind.alerts.count, critical: kind.critical })) },
    decisionsWaiting: summary.pendingDecisions,
    suggestionsWaiting: suggestionsFor(view, seat.mayDecide).length,
  };
}

/** Every suggestion waiting on a project, whoever may decide it: for the daily count. */
export function suggestionsWaitingOn(view: DdProject): number {
  return waitingSuggestions(view).length;
}

/* ---- ask ---- */

/** A question the rules answer from the record, or `ruled: false` where none does. */
export function askAnswer(seat: FcSeat, question: string, now: Date) {
  const ruled = chatQuestionRuled(seat.view, question, { now, outside: seat.person.firmRole === 'collaborator' });
  if (!ruled) return { ruled: false as const };
  const { card } = ruled;
  const lines = [card.said?.lead, ...card.rows.map((row) => `${row.label}: ${row.value}`)].filter((line): line is string => Boolean(line)).map((line) => clip(line));
  const sources = card.rows.flatMap((row) => {
    const source = row.source;
    if (!source && !row.open) return [];
    return [{ title: clip(source?.label ?? row.open!.label), ...(source?.page ? { page: source.page } : {}), ...(source?.quote ? { quote: clip(source.quote) } : {}), ...(row.open ? { url: `${projectUrl(seat.view.id).replace(/\/projects\/.*$/, '')}${row.open.path}` } : {}) }];
  });
  return { ruled: true as const, answer: { lines: capped(lines).items, sources: capped(sources).items } };
}
