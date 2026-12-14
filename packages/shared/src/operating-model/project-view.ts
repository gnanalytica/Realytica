/**
 * The project as one reader may see it.
 *
 * Every reader in this codebase takes a whole `DdProject` — the chat, the
 * search index, the graph, the registers, the report builder. That is what
 * makes this approach possible and it is why it is the right one: rather than
 * teaching six surfaces to filter, hand all six a project that does not
 * contain what the reader may not see.
 *
 * It matters most for the chat. Giving a model the whole file and instructing
 * it to withhold the valuation is a technique that fails silently and
 * conversationally: a model told not to mention something mentions it, and
 * nobody finds out which conversation leaked. A model handed a project with no
 * `valuationRuns` on it cannot cite a valuation, because there is not one.
 *
 * Two things this deliberately does not do:
 *
 *  - It does not secure writing. The API mutates the real project, not this
 *    copy, so every write needs its own check that the target is inside the
 *    grant — `gateWrites` on the API side, subtracting `projectRecordIds` of
 *    this projection from the same on the real file. Treating a projection as
 *    a write gate is a false sense of security, and `writableCheckIds` below
 *    exists so a screen has the answer without recomputing it.
 *
 *  - It does not pretend the withheld parts are absent. `withheld` names what
 *    was taken out, so a direct question can be answered with "you do not have
 *    access to that" rather than an emptiness that reads as a fact.
 */

import { alertsOfCopy } from './alerts';
import { scopesOfWorkstreams, workstreamDefinition } from './departments';
import { historyOnCopy } from './field-history';
import { fieldCatalog, sharedSetsOf } from './field-registry';
import { CUSTOMER_SETS } from './field-sets/sales-marketing';
import { SHARED_FN, SHARED_RECORD_SETS } from './field-sets/shared-records';
import { stationPhotosOfCopy } from './photo-report';
import { STATIONS_SET } from './photo-stations';
import { grantAllows, grantCanWrite, type GrantArea, type ProjectGrant } from './project-access';
import { fieldReportsOfCopy } from './report-fields';
import { reportsOfCopy } from './status-report';
import type {
  CheckFieldValue,
  ActionRecord,
  DdAssessment,
  DdProject,
  DecisionRecord,
  EvidenceRecord,
  FindingRecord,
  FrozenField,
  RiskRecord,
  ScopeInstance,
} from './types';

/** Whether a grant names Procurement: it lists the scope of that name. The team list writes it for anybody given a role in the department. */
export function grantNamesProcurement(grant: Pick<ProjectGrant, 'scopeKeys'>): boolean {
  return grant.scopeKeys.includes('procurement');
}

/** What a reader is allowed, before any of it is applied. */
export type ProjectAccess =
  /** Staff and above: the file as it is. */
  | { kind: 'full' }
  /** A collaborator, holding exactly one grant on this project. */
  | { kind: 'granted'; grant: ProjectGrant; email: string };

export type WithheldPart =
  | 'assessments'
  | 'evidence'
  | 'findings'
  | 'risks'
  | 'actions'
  | 'decisions'
  | 'valuation'
  | 'reports'
  | 'commercials'
  | 'procurement'
  | 'site_record'
  | 'conversation';

export interface ProjectView {
  /** A real project, safe to hand to anything that reads one. */
  project: DdProject;
  /** True when nothing was removed. */
  complete: boolean;
  /** What was taken out, so a question about it gets an honest answer. */
  withheld: WithheldPart[];
  /** Checks this reader may record. Empty for a reviewer. */
  writableCheckIds: Set<string>;
}

function overlaps(a: readonly string[] | undefined, b: Set<string>): boolean {
  if (!a) return false;
  for (const id of a) if (b.has(id)) return true;
  return false;
}

/** The whole file, for anybody whose role reaches every project. */
export function fullView(project: DdProject): ProjectView {
  const writable = new Set<string>();
  for (const a of project.assessments) for (const s of a.scopes) for (const c of s.checks) writable.add(c.id);
  return { project, complete: true, withheld: [], writableCheckIds: writable };
}

/** The functions whose sheets hold what an area of the grant hands over: the budget's figures, the valuation's, and the site record's photo stations. A scope alone does not open them. */
const FUNCTION_AREA: Readonly<Record<string, GrantArea>> = {
  'finance.budget': 'commercials',
  'finance.valuation': 'valuation',
  'construction.site': 'site_record',
};

/**
 * Whether a grant reaches a function's sheets: it names one of the scopes the
 * function's checks sit in, and passes the gate the rest of the copy is cut
 * by. A function with no checks is reached by no grant.
 *
 * Procurement's sheets hold the bids, the earnest money, the orders and the
 * vendors: they go only to a grant that names Procurement, as the tenders do.
 * Budget's and Valuation's sheets go only with the area that hands over the
 * cost register and the valuation runs. This one test cuts the sheets, the
 * records, a department's additions to a shared record, a report's field
 * sections, the graph's field nodes and the write routes, so none of them
 * opens what another keeps shut.
 */
export function fieldFunctionsInReach(grant: Pick<ProjectGrant, 'allScopes' | 'scopeKeys' | 'areas'>): (fn: string) => boolean {
  return (fn) => {
    const scopes = scopesOfWorkstreams([fn]);
    if (!scopes.length || !(grant.allScopes || scopes.some((scope) => (grant.scopeKeys as string[]).includes(scope)))) return false;
    if (workstreamDefinition(fn)?.department === 'procurement') return grantNamesProcurement(grant);
    const area = FUNCTION_AREA[fn];
    return !area || grant.areas.includes(area);
  };
}

/**
 * Whether a field of a set is in a grant's reach: the set goes with the
 * copy a grant is handed (`projectView`), and the field is not one that a
 * department out of reach added to it. A buyer's sets are in nobody's reach.
 * One test for the copy and for what a collaborator's chat writes back from
 * it (`chatValuesCarried`), so nothing they reach on their copy lands where
 * the copy would not have shown it.
 */
export function fieldsInReach(grant: Pick<ProjectGrant, 'allScopes' | 'scopeKeys' | 'areas'>): (setId: string, field?: string) => boolean {
  const inReach = fieldFunctionsInReach(grant);
  const catalog = fieldCatalog();
  const sharedInReach = new Set([...catalog.sheets.keys()].filter(inReach).flatMap((fn) => sharedSetsOf(fn, catalog).map((set) => set.id)));
  return (setId, field) => {
    const set = catalog.sets.get(setId);
    if (!set || CUSTOMER_SETS.includes(setId) || !(set.fn === SHARED_FN ? sharedInReach.has(setId) : inReach(set.fn))) return false;
    const def = field === undefined ? undefined : set.fields.find((held) => held.key === field);
    return !def?.addedBy || inReach(def.addedBy);
  };
}

/**
 * The links that name a buyer from outside the buyers' own sets: the buyer a
 * tax deduction is for and the buyer a ledger is kept on. A party one of them
 * names is a buyer, whether or not anybody marked the record a customer.
 */
const BUYER_LINKS: ReadonlyArray<{ set: string; field: string }> = [
  { set: 'finance.tax.buyer_tds', field: 'buyer' },
  { set: 'finance.ledgers.customer_ledgers', field: 'buyer' },
];

export function projectView(project: DdProject, access: ProjectAccess): ProjectView {
  if (access.kind === 'full') return fullView(project);
  const { grant } = access;
  const withheld: WithheldPart[] = [];

  /* ---- what of the assessment tree survives ---------------------------- */

  const assessments: DdAssessment[] = [];
  const scopeIds = new Set<string>();
  const checkIds = new Set<string>();
  const assessmentIds = new Set<string>();

  for (const assessment of project.assessments) {
    if (!grant.allAssessments && !grant.assessmentIds.includes(assessment.id)) continue;
    const scopes: ScopeInstance[] = assessment.scopes.filter(
      (s) => grant.allScopes || grant.scopeKeys.includes(s.scopeKey),
    );
    if (scopes.length === 0) continue;
    assessmentIds.add(assessment.id);
    for (const s of scopes) {
      scopeIds.add(s.id);
      for (const c of s.checks) checkIds.add(c.id);
    }
    assessments.push({ ...assessment, scopes });
  }
  if (assessments.length < project.assessments.length) withheld.push('assessments');

  /* ---- and what hangs off it ------------------------------------------- */

  // Evidence reaches a scope, a check, or — when it is filed at the assessment
  // level with no narrower link — an assessment. Evidence linked to nothing at
  // all stays inside: an unlinked row is as likely to be the term sheet as the
  // soil report, and guessing wrong on that is the expensive direction.
  const evidence: EvidenceRecord[] = project.evidence.filter((e) => {
    if (overlaps(e.scopeInstanceIds, scopeIds)) return true;
    if (overlaps(e.checkIds, checkIds)) return true;
    const narrower = (e.scopeInstanceIds?.length ?? 0) > 0 || (e.checkIds?.length ?? 0) > 0;
    return !narrower && overlaps(e.assessmentIds, assessmentIds);
  })
    // Where in the firm's folder a file came from is the firm's, as the folder is: the paper passes, its path and link there do not.
    .map((e) => (e.attachments.some((file) => file.origin) ? { ...e, attachments: e.attachments.map(({ origin: _origin, ...file }) => file) } : e));
  const evidenceIds = new Set(evidence.map((e) => e.id));
  if (evidence.length < project.evidence.length) withheld.push('evidence');

  const findings: FindingRecord[] = project.findings.filter((f) => {
    if (f.sourceScopeId && scopeIds.has(f.sourceScopeId)) return true;
    if (f.sourceCheckId && checkIds.has(f.sourceCheckId)) return true;
    if (f.sourceAssessmentId && assessmentIds.has(f.sourceAssessmentId)) return true;
    if (overlaps(f.assessmentIds, assessmentIds)) return true;
    return overlaps(f.evidenceIds, evidenceIds);
  });
  const findingIds = new Set(findings.map((f) => f.id));
  if (findings.length < project.findings.length) withheld.push('findings');

  const risks: RiskRecord[] = project.risks.filter(
    (r) =>
      overlaps(r.scopeInstanceIds, scopeIds) ||
      overlaps(r.assessmentIds, assessmentIds) ||
      overlaps(r.findingIds, findingIds),
  );
  const riskIds = new Set(risks.map((r) => r.id));
  if (risks.length < project.risks.length) withheld.push('risks');

  // Work assigned to you is yours to see even when its finding is not: being
  // asked to do something you cannot read is worse than a small disclosure.
  const actions: ActionRecord[] = project.actions.filter(
    (a) =>
      overlaps(a.findingIds, findingIds) ||
      overlaps(a.riskIds, riskIds) ||
      overlaps(a.checkIds, checkIds) ||
      (a.owner ? a.owner.trim().toLowerCase() === access.email.trim().toLowerCase() : false),
  );
  if (actions.length < project.actions.length) withheld.push('actions');

  /* ---- the areas, each off unless ticked -------------------------------- */

  const area = (key: GrantArea): boolean => grantAllows(grant, key);

  const decisions: DecisionRecord[] = area('decisions') ? project.decisions : [];
  if (project.decisions.length > 0 && !area('decisions')) withheld.push('decisions');

  const valuationRuns = area('valuation') ? project.valuationRuns : [];
  if (!area('valuation')) withheld.push('valuation');

  // What a report's sections say of fields is cut further down, once it is known which party records this copy is not handed.
  const reports = area('reports') ? reportsOfCopy(project.reports) : [];
  if (project.reports.length > 0 && !area('reports')) withheld.push('reports');

  const siteVisits = area('site_record') ? project.siteVisits : [];
  const sheets = area('site_record') ? project.sheets : [];
  if (!area('site_record') && ((project.siteVisits?.length ?? 0) > 0 || (project.sheets?.length ?? 0) > 0)) {
    withheld.push('site_record');
  }

  /*
   * The thread is one conversation for the whole project, so a collaborator
   * reading it would read the developer's. Turns carry an actor from the day
   * this landed; a turn written before that has none and stays inside, because
   * an unattributed turn cannot be shown to be theirs.
   */
  const conversation = project.conversation.filter((t) => t.actor && t.actor === access.email);
  if (conversation.length < project.conversation.length) withheld.push('conversation');

  // The cost register is the budget split into packages, and every figure claimed, certified and paid against it.
  const commercial = area('commercials');
  const cost = project.cost;
  const costKept = Boolean(cost && (cost.workPackages.length || cost.contracts.length || cost.bills.length || cost.extraColumns?.length || cost.forecast));
  const reportsKept = Boolean(project.costReports?.length);
  if (!commercial && (project.budget !== undefined || costKept || reportsKept)) withheld.push('commercials');

  /*
   * The tenders name every bidder and what each quoted. They are handed to a
   * grant that names Procurement, by the scope of that name, and to no other:
   * `allScopes` alone does not name it, since a grant written for every scope
   * of a due diligence was not written to open the bids.
   */
  const tenders = grantNamesProcurement(grant);
  if (!tenders && project.procurement?.tenders.length) withheld.push('procurement');

  const view: DdProject = {
    ...project,
    assessments,
    evidence,
    findings,
    risks,
    actions,
    decisions,
    valuationRuns,
    reports,
    siteVisits,
    sheets,
    conversation,
    ...(commercial ? {} : { budget: undefined, cost: undefined, costReports: undefined, costPapers: undefined }),
    ...(tenders ? {} : { procurement: undefined }),
    // The fee is a commercial term between the firm and its client.
    ...(commercial ? {} : { engagements: (project.engagements ?? []).map(({ fee: _fee, ...e }) => e) }),
    // Requests name who else the firm is chasing. A collaborator sees the ones
    // addressed to them and nothing else.
    requests: (project.requests ?? []).filter(
      (r) => r.recipient.trim().toLowerCase() === access.email.trim().toLowerCase(),
    ),
    // A checklist names every party the firm is chasing, and for what.
    checklist: [],
    // A tender form names the client and what it was asked: the firm's own, as the list it feeds is.
    tenderForms: [],
    // An owner pack is cost, meetings and the checklist on one paper, and the report day names who in the firm is told.
    ownerPacks: [],
    reportDay: undefined,
    // A screen result carries an indicative value, so it travels with the
    // valuation rather than with the site.
    ...(area('valuation') ? {} : { lastScreen: undefined, lastScreenResult: undefined }),
    // Proposals, drafts and orchestrator runs are the workspace thinking aloud
    // about the whole file. None of it is a collaborator's.
    chatProposals: [],
    // What Field Companion did here by request is the firm's record of its own calls.
    fcActs: undefined,
    // Who met and what was said at the firm's own meetings is the same.
    meetings: [],
    // A questionnaire's answers are drawn from every paper on the file, each with the paper, the page and its words:
    // none of it is shown to somebody who may not see those papers.
    questionnaires: [],
    aiDrafts: [],
    orchestratorRuns: [],
    capabilityRuns: [],
    // The review table is the firm's own reading across every paper on the file, a model's answers among it.
    reviewTable: undefined,
    // What the firm is drafting to send is its own until it sends it.
    outgoing: [],
    // Who was told of what names every paper filed and every person told. A reader's own notices are read off the whole file, cut to this copy (`tell.ts`).
    tell: undefined,
    // The site's own day-by-day entries, and the words of a voice note among them, are the firm's.
    siteLog: [],
    // Which folder of the firm's the project reads, and what it left out of it, is the firm's.
    connector: undefined,
    // The trail names everybody's actions across the whole project.
    audit: [],
    // So does the last instruction somebody gave the chat, and only staff can take it back.
    lastUndo: undefined,
  };

  /*
   * A function's sheets go with the scopes the grant names: the sheets of a
   * function are handed over where one of the scopes its checks sit in is.
   * A shared record goes only where a function in reach links to it. A value
   * keeps its citation only where the paper it cites is on this copy.
   */
  const inReach = fieldFunctionsInReach(grant);
  const catalog = fieldCatalog();
  const uncited = (value: CheckFieldValue): CheckFieldValue => {
    const cited = value.origin?.kind === 'paper' ? value.origin.evidenceId : value.sourceEvidenceId;
    const other = value.other?.filter((o) => o.origin.kind !== 'paper' || evidenceIds.has(o.origin.evidenceId));
    // What the field held before goes with it, each entry cut as the value is: its citation only where its paper is here.
    const history = historyOnCopy(value.history, (id) => evidenceIds.has(id));
    const kept = other || history ? { ...value, ...(other ? { other } : {}), ...(history ? { history } : {}) } : value;
    if (!cited || evidenceIds.has(cited)) return kept;
    const { origin: _origin, sourceEvidenceId: _source, page: _page, quote: _quote, ...rest } = kept;
    return rest;
  };
  const copied = (values: Record<string, CheckFieldValue>) => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, uncited(value)]));
  const buyerNames: string[] = [];
  // What a function out of reach added to a record, by the record's set: its own fields and those of its depth sheets, which are kept on the same record.
  const added = new Map<string, Set<string>>();
  for (const [id, set] of catalog.sets) {
    for (const def of set.fields) {
      if (!def.addedBy || inReach(def.addedBy)) continue;
      added.set(id, (added.get(id) ?? new Set<string>()).add(def.key));
    }
  }
  if (project.fieldSheets) {
    /*
     * A buyer is never an outside collaborator's to see. The sets that hold
     * buyers are kept back whatever the grant names, and so is every party
     * record one of them links to, or that is marked a customer.
     *
     * What a department adds to a shared record goes only where that
     * department's function is in reach: a unit's sale is Sales' own,
     * whoever else may see the unit.
     */
    const buyers = new Set<string>();
    for (const id of CUSTOMER_SETS) {
      const defs = catalog.sets.get(id)?.fields ?? [];
      for (const record of project.fieldSheets[id]?.records ?? []) {
        for (const def of defs) {
          const held = record.values[def.key]?.value;
          if (def.kind === 'ref' && def.target === 'party' && typeof held === 'string') buyers.add(held);
          for (const column of def.columns ?? []) {
            if (column.kind !== 'ref' || column.target !== 'party' || !Array.isArray(held)) continue;
            for (const row of held) if (typeof row === 'object' && row !== null && typeof row[column.key] === 'string') buyers.add(row[column.key] as string);
          }
        }
      }
    }
    for (const link of BUYER_LINKS) {
      for (const record of project.fieldSheets[link.set]?.records ?? []) {
        const held = record.values[link.field]?.value;
        if (typeof held === 'string') buyers.add(held);
      }
    }
    const isBuyer = (record:{ id: string; values: Record<string, CheckFieldValue> }): boolean => {
      const roles = record.values.roles?.value;
      return buyers.has(record.id) || (Array.isArray(roles) && (roles as unknown[]).includes('customer'));
    };
    for (const record of project.fieldSheets[SHARED_RECORD_SETS.party]?.records ?? []) {
      const name = record.values.name?.value;
      if (isBuyer(record) && typeof name === 'string') buyerNames.push(name);
    }
    const without = (id: string,values: Record<string, CheckFieldValue>) => Object.fromEntries(Object.entries(values).filter(([key]) => !added.get(id)?.has(key)));

    const setInReach = fieldsInReach(grant);
    const kept = Object.entries(project.fieldSheets).filter(([id]) => setInReach(id));
    // What an issued period froze goes as its fields go: none of a field another department added out of reach, and no footnote that cites a paper not on this copy.
    const frozenOnCopy = (id: string, frozen: Record<string, FrozenField>): Record<string, FrozenField> =>
      Object.fromEntries(
        Object.entries(frozen)
          // Nor a field that printed a buyer's name through a link: the name was written down at issue, and the buyer is nobody's outside the firm.
          .filter(([key, field]) => !added.get(id)?.has(key) && !buyerNames.some((name) => name && field.said.includes(name)))
          .map(([key, field]) => {
            if (!field.evidenceId || evidenceIds.has(field.evidenceId)) return [key, field];
            const { footnote: _footnote, evidenceId: _paper, ...rest } = field;
            return [key, rest];
          }),
      );
    view.fieldSheets = Object.fromEntries(
      kept.map(([id, sheet]) => [
        id,
        {
          ...sheet,
          values: copied(without(id, sheet.values)),
          ...(sheet.records
            ? {
                records: sheet.records
                  .filter((record) => id !== SHARED_RECORD_SETS.party || !isBuyer(record))
                  .map((record) => ({ ...record, values: copied(without(id, record.values)), ...(record.frozen ? { frozen: frozenOnCopy(id, record.frozen) } : {}) })),
              }
            : {}),
          ...(sheet.periods ? { periods: sheet.periods.map((period) => ({ ...period, values: copied(without(id, period.values)), ...(period.frozen ? { frozen: frozenOnCopy(id, period.frozen) } : {}) })) } : {}),
        },
      ]),
    );
    if (kept.length < Object.keys(project.fieldSheets).length) withheld.push('assessments');
    // Sheets kept back by a gate are named as what the gate keeps back, so a question about the bids or the budget is told they are withheld, never that there are none.
    const holds = (test: (fn: string) => boolean): boolean => Object.keys(project.fieldSheets!).some((id) => test(catalog.sets.get(id)?.fn ?? ''));
    if (!commercial && holds((fn) => FUNCTION_AREA[fn] === 'commercials')) withheld.push('commercials');
    if (!tenders && holds((fn) => workstreamDefinition(fn)?.department === 'procurement')) withheld.push('procurement');
    if (!area('site_record') && holds((fn) => FUNCTION_AREA[fn] === 'site_record')) withheld.push('site_record');
  }
  view.reports = fieldReportsOfCopy(reports, inReach, buyerNames);
  cutPhotoPlaces(view);
  if (project.situations) {
    // A situation is said only where a function in reach answers to it, and never with the paper that suggested it where that paper is not here.
    const told = new Set<string>();
    for (const fn of catalog.sheets.keys()) if (inReach(fn)) for (const set of catalog.sheets.get(fn) ?? []) for (const situation of set.situations ?? []) told.add(situation.scope === 'function' ? `${fn}:${situation.key}` : situation.key);
    view.situations = Object.fromEntries(
      Object.entries(project.situations)
        .filter(([key]) => told.has(key))
        .map(([key, state]) => [key, state.suggestedBy && !evidenceIds.has(state.suggestedBy.evidenceId) ? { state: state.state, by: state.by, at: state.at } : state]),
    );
  }
  if (project.fieldSnoozes) {
    // A line put off is kept under its line's key, which opens with the set it is on, the record and the field.
    // It goes only where that line can be drawn from this copy: a key alone says a withheld record is there and has a day coming.
    const onCopy = new Set(assessments.flatMap((assessment) => assessment.scopes.flatMap((scope) => scope.checks.map((check) => check.definitionId))));
    view.fieldSnoozes = Object.fromEntries(
      Object.entries(project.fieldSnoozes).filter(([key]) => {
        const [setId = '', recordId = '', field = ''] = key.split('::');
        if (catalog.checks.has(setId)) return onCopy.has(setId);
        const sheet = view.fieldSheets?.[setId];
        if (!sheet || added.get(setId)?.has(field)) return false;
        return !recordId || (sheet.records ?? []).some((record) => record.id === recordId);
      }),
    );
  }

  // An alert is written from the whole file: an overdue action's says what the action is and the meeting it came from.
  // This copy keeps the alerts its own records raise, in its own words (`alertsOfCopy`), so none tells of what was taken out above.
  // Where they cannot be worked out, the copy holds none: an alert left as the whole file wrote it is the leak.
  try {
    view.alerts = alertsOfCopy(project.alerts, view, access.email);
  } catch {
    view.alerts = [];
  }

  const writableCheckIds = grantCanWrite(grant) ? checkIds : new Set<string>();

  return { project: view, complete: false, withheld: [...new Set(withheld)], writableCheckIds };
}

/**
 * A photograph's place on a copy made for a grant.
 *
 * A station, a shot and a place are handed over only where the copy holds
 * the building, the unit and the milestone they name. A station that names
 * one the copy does not hold is left off the list; a photograph keeps the
 * parts of its place the copy holds, and its station only where the station
 * is on the list; and a report's photograph section kept as it was issued
 * keeps only the rows of stations and files on the copy. The copy is given
 * new objects: nothing on the project itself is changed.
 */
function cutPhotoPlaces(view: DdProject): void {
  const ids = (setId: string) => new Set((view.fieldSheets?.[setId]?.records ?? []).filter((record) => !record.removed).map((record) => record.id));
  const [buildings, units] = [ids(SHARED_RECORD_SETS.building), ids(SHARED_RECORD_SETS.unit)];
  const milestones = new Set((view.milestones ?? []).map((milestone) => milestone.id));
  const held = (named: unknown, among: ReadonlySet<string>): boolean => typeof named !== 'string' || !named || among.has(named);
  const sheet = view.fieldSheets?.[STATIONS_SET];
  if (sheet?.records) {
    const records = sheet.records.filter((record) => held(record.values.building?.value, buildings) && held(record.values.milestone?.value, milestones));
    if (records.length < sheet.records.length) view.fieldSheets = { ...view.fieldSheets, [STATIONS_SET]: { ...sheet, records } };
  }
  const stations = ids(STATIONS_SET);
  view.evidence = view.evidence.map((row) => {
    if (!row.attachments.some((file) => file.capture?.place || file.capture?.stationId)) return row;
    return {
      ...row,
      attachments: row.attachments.map((file) => {
        const capture = file.capture;
        if (!capture?.place && !capture?.stationId) return file;
        const { place, stationId, placed, ...rest } = capture;
        const kept = {
          ...(place?.building && buildings.has(place.building) ? { building: place.building } : {}),
          ...(place?.floor && (!place.building || buildings.has(place.building)) ? { floor: place.floor } : {}),
          ...(place?.unit && units.has(place.unit) ? { unit: place.unit } : {}),
          ...(place?.milestone && milestones.has(place.milestone) ? { milestone: place.milestone } : {}),
          ...(place?.element ? { element: place.element } : {}),
        };
        const station = stationId && stations.has(stationId) ? stationId : undefined;
        const whole = Object.keys(kept).length === Object.keys(place ?? {}).length && station === stationId;
        return { ...file, capture: { ...rest, ...(Object.keys(kept).length ? { place: kept } : {}), ...(station ? { stationId: station } : {}), ...(placed && whole ? { placed } : {}) } };
      }),
    };
  });
  view.reports = stationPhotosOfCopy(view.reports, stations, new Set(view.evidence.map((row) => row.id)));
}

/**
 * What to say when somebody asks about something they cannot see.
 *
 * A register that omits a row is a list; a conversation that omits an answer
 * is a claim. "There is no valuation on this file" and "you do not have access
 * to the valuation" are different sentences and only one of them is true.
 */
export const WITHHELD_LABEL: Record<WithheldPart, string> = {
  assessments: 'some assessments on this project',
  evidence: 'some documents on this project',
  findings: 'some findings on this project',
  risks: 'some risks on this project',
  actions: 'some actions on this project',
  decisions: 'the decisions on this project',
  valuation: 'the valuation on this project',
  reports: 'the reports on this project',
  commercials: 'the budget, contracts, bills and payments on this project',
  procurement: 'the tenders, bidders and bids on this project',
  site_record: 'the site visits and sheets on this project',
  conversation: 'other people’s conversations on this project',
};

/**
 * Every record id anywhere on a project.
 *
 * Deliberately a walk rather than a list of the collections that exist today.
 * The write gate subtracts this set on the projection from this set on the
 * real file to learn which ids are out of somebody's reach, and a hand-written
 * list would go stale the first time a collection is added — silently, and in
 * the direction that lets a write through.
 */
export function projectRecordIds(project: DdProject): Set<string> {
  const found = new Set<string>();
  const walk = (value: unknown, depth: number): void => {
    if (depth > 12 || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) {
      for (const item of value) walk(item, depth + 1);
      return;
    }
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'id' && typeof child === 'string') found.add(child);
      else walk(child, depth + 1);
    }
  };
  walk(project, 0);
  return found;
}

/**
 * The words that mean somebody is asking about a part they cannot see.
 *
 * Only for the parts a question can name outright. "Is there a valuation on
 * this?" is unmistakable; "what is the status" could be about anything, so the
 * collections are left to the briefing the model is given — which contains
 * only what this reader may see, and is told to say so rather than to answer
 * from an emptiness.
 *
 * The commercials answer to the cost register's own phrases: a running bill,
 * bills raised, a payment certificate, retention held, a work package, a
 * contract's value, the cost to complete. "Which bills has the contractor
 * raised?" asked by somebody who may not see them is answered that they are
 * withheld, never that there are none.
 *
 * The bare words are left out on purpose. "Bill", "payment" and "retention"
 * are an electricity bill filed as address proof, a property tax payment and
 * a retention of title clause as often as they are the register's, and
 * "certificate" and "certified" are an occupancy certificate and a certified
 * report. A question that uses one of those about the register and none of
 * its phrases is not refused here. It is covered by the briefing, which names
 * the contracts, bills and payments as withheld (`WITHHELD_LABEL`).
 */
const ASKED_ABOUT: Partial<Record<WithheldPart, RegExp>> = {
  valuation: /\b(valuation|valued?|value|worth|appraisal|price per|psf|dcf|indicative)\b/i,
  reports: /\b(report|deliverable|dossier|issued? (the )?report)\b/i,
  decisions: /\b(decision|decisions|sign[- ]?off|signoff|go\/no[- ]?go|approval to proceed)\b/i,
  commercials:
    /\b(budget|cost of the deal|commercials?|spend|consideration|purchase price|running bills?|ra[- ]bills?|contractor[’']?s[’']? bills?|bills? (?:\w+ ){0,3}rais(?:ed?|es|ing)|rais(?:ed?|es|ing) (?:\w+ ){0,3}bills?|payment certificates?|retention (?:held|money)|work packages?|contract values?|cost to complete)\b/i,
  procurement: /\b(tenders?|bidders?|bids?|quotes?|quoted|letter of acceptance|comparative statement|awarded?)\b/i,
  site_record: /\b(site visit|inspection|site record|master ?plan|sheet|survey)\b/i,
};

/**
 * What to say when the question lands on something withheld.
 *
 * The distinction this exists for: a chat that answers "there is no valuation
 * on this file" when there is one has not protected anything, it has lied. An
 * empty register is a list; an empty answer is a claim.
 */
export function withheldAnswer(view: ProjectView, question: string): string | undefined {
  if (view.complete) return undefined;
  const hit = view.withheld.filter((part) => ASKED_ABOUT[part]?.test(question));
  if (hit.length === 0) return undefined;
  const names = hit.map((part) => WITHHELD_LABEL[part]);
  const list = names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`;
  return `You do not have access to ${list}. Ask whoever put you on this project if you need it.`;
}

/**
 * The line that goes to the model, so it does not answer from an emptiness.
 *
 * Instruction is a weak guarantee and this does not rely on it — the model is
 * handed a project that does not contain the withheld parts, so it cannot cite
 * them however it is prompted. This only stops the *other* failure: reporting
 * what was removed as if it were absent.
 */
export function withheldBriefing(view: ProjectView): string | undefined {
  if (view.complete || view.withheld.length === 0) return undefined;
  const names = view.withheld.map((part) => WITHHELD_LABEL[part]);
  return (
    `This person is a collaborator on part of this project. They have not been given: ${names.join('; ')}. ` +
    'Those are not on the briefing you were given. If they ask about one, say plainly that they do not have ' +
    'access to it — never that it does not exist, and never that there is none on the file.'
  );
}
