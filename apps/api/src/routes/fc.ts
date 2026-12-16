/**
 * Field Companion asking for a person: `POST /api/fc/*`, signed (suite
 * contract §1, §4).
 *
 * Mounted ahead of the JSON reader, because the signature is over the bytes
 * as sent, and ahead of sign-in, because nobody signs in here: the firm's
 * link does, and then the call names a person by the reference Field
 * Companion holds for them (`fc/people.ts`) and their phone. Who that is, and
 * what they may see and do, is worked out again on every call, the same way
 * the web app works it out for them signed in: their own copy of the project
 * (`projectView`), their department roles, their grant.
 *
 * Every failure to show the link is the same `401 {"error":"unauthorized"}`:
 * no such link, an ended one, a time too far off, a bad signature. Where the
 * links cannot be read at all, `503`. A person the reference does not name
 * now is `403 {"error":"not_allowed"}`; a project not theirs to open is
 * `404 {"error":"not_found"}`.
 */

import { randomUUID } from 'node:crypto';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { DEPARTMENT_KEYS, WORKSPACE_ROLES, type Principal, type WorkspaceRole } from '@realytica/shared';
import { withPrincipal } from '../auth/current';
import { ensureFirmFields } from '../firm-fields';
import { CredentialKeyMissing, CredentialUnreadable, open } from '../flows/secret-box';
import { rateLimit } from '../http/hardening';
import { ActRefused, FC_DOCUMENT_MOST, actAssign, actDecide, actDocument, actPhoto, actRegister, actSay, actSiteLog, editsIn, lineDepartment, planDocument, type ActSeat, type FcPhoto } from '../fc/act';
import { FcStoreUnreadable, changeFc, readFc, type FcAct, type FcLink } from '../fc/documents';
import { DOCX, FC_FILE_STATUS, JPEG, PDF, PNG, fetchFcFile, mediaOrigins, shownFileName } from '../fc/files';
import { decidesOn, fcPrincipal, firmPeople, firmProjects, freshFirm, peopleByPhone, personByRef, projectIdsOf, seatOf, type FcPerson } from '../fc/people';
import { ownerPeople, queueAnswer } from '../fc/queue';
import { askAnswer, costAnswer, identifiedAnswer, meAnswer, noCostReport, milestonesAnswer, paperMatchAnswer, papersOwedAnswer, registersAnswer, statusAnswer, suggestionsAnswer, workAnswer, type FcSeat } from '../fc/reads';
import { FC_HEADER, verifyFc } from '../fc/sign';
import { endLink, pushSync } from '../fc/sync';
import { queueFiledWaiting } from '../fc/waiting';
import { finishAfterReply } from '../runs/background';
import { inviteMember } from './members';
import { storageAdapter } from '../storage';
import { StoreConflict, store } from '../store';

export const fcRouter = Router();

type FcRequest = Request & { fcLink?: FcLink; fcRaw?: Buffer; fcBody?: unknown };

const unauthorized = (res: Response) => res.status(401).json({ error: 'unauthorized' });
const notAllowed = (res: Response) => res.status(403).json({ error: 'not_allowed' });
const notFound = (res: Response) => res.status(404).json({ error: 'not_found' });
const unavailable = (res: Response) => res.status(503).json({ error: 'unavailable' });
const badRequest = (res: Response, detail?: string) => res.status(400).json({ error: 'bad_request', ...(detail ? { detail } : {}) });

/** One line per call, as every other request gets: method, path, status, duration. */
fcRouter.use((req, res, next) => {
  const start = Date.now();
  res.on('finish', () => console.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${Date.now() - start}ms`));
  next();
});

/** Counted by address, ahead of the signature: a caller with no link pays for the link store read too. */
fcRouter.use(rateLimit({ name: 'fc', limit: 600, windowMs: 60_000 }));

/** A photograph is at most 3 MB, so its base64 about 4 MB. */
fcRouter.use(express.raw({ type: () => true, limit: '5mb' }));

const header = (req: Request, name: string): string | undefined => {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

/** The link the call is signed by, checked over the bytes as sent, before anything is read of them. */
fcRouter.use((req: FcRequest, res: Response, next: NextFunction) => {
  const linkId = header(req, FC_HEADER.link);
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  if (!linkId) {
    unauthorized(res);
    return;
  }
  void (async () => {
    let links: FcLink[];
    try {
      links = (await readFc('fc-links')).links;
    } catch (err) {
      if (err instanceof FcStoreUnreadable) return unavailable(res);
      throw err;
    }
    const link = links.find((held) => held.linkId === linkId && !held.endedAt);
    if (!link) return unauthorized(res);
    let secret: string;
    try {
      secret = open(link.secret);
    } catch (err) {
      if (err instanceof CredentialKeyMissing || err instanceof CredentialUnreadable) return unavailable(res);
      throw err;
    }
    if (!verifyFc(secret, header(req, FC_HEADER.timestamp), header(req, FC_HEADER.signature), raw).ok) return unauthorized(res);
    await store.syncIndex().catch(() => undefined);
    if (!(store.data.tenants ?? []).some((tenant) => tenant.id === link.tenantId)) return unauthorized(res);
    // Only now, so that a call not shown to be the link's learns nothing, not even which routes there are.
    if (req.method !== 'POST') return notFound(res);
    req.fcLink = link;
    req.fcRaw = raw;
    try {
      req.fcBody = raw.length ? JSON.parse(raw.toString('utf-8')) : {};
    } catch {
      return badRequest(res, 'The body is not JSON.');
    }
    next();
  })().catch(next);
});

const linkOf = (req: Request): FcLink => (req as FcRequest).fcLink!;
const bodyOf = (req: Request): unknown => (req as FcRequest).fcBody;

/* ==================================================================== */
/* The person, every call                                                */
/* ==================================================================== */

const PHONE = z.string().regex(/^\+[1-9]\d{6,14}$/);
const REF = z.string().regex(/^[mg]:[A-Za-z0-9_-]{1,80}$/);
const PROJECT_ID = z.string().min(1).max(120);
const asked = z.object({ ref: REF, phone: PHONE });

interface Called {
  person: FcPerson;
  principal: Principal;
  now: Date;
}

/**
 * Run a handler as the person the call names, within their firm's fields.
 * The person is worked out from the store as it is now: a ref whose record
 * no longer carries the phone, or has left the firm, names nobody.
 */
function asPerson<S extends z.ZodTypeAny>(schema: S, handler: (req: Request, res: Response, called: Called, body: z.infer<S>) => Promise<void> | void) {
  return (req: Request, res: Response, next: NextFunction) => {
    const parsed = schema.safeParse(bodyOf(req));
    if (!parsed.success) {
      badRequest(res, parsed.error.issues[0]?.message);
      return;
    }
    const link = linkOf(req);
    const now = new Date();
    const person = personByRef(link.tenantId, parsed.data.ref, parsed.data.phone, now);
    if (!person) {
      notAllowed(res);
      return;
    }
    const principal = fcPrincipal(person);
    req.principal = principal;
    void withPrincipal(principal, async () => {
      await ensureFirmFields(link.tenantId).catch(() => undefined);
      await handler(req, res, { person, principal, now }, parsed.data);
    }).catch(next);
  };
}

/** The person on one project: the real record, read afresh, and their own copy of it. Undefined (and 404 sent, where a reply is given) where they may not open it. */
async function seatOn(res: Response | null, called: Called, projectId: string, fresh = false): Promise<(FcSeat & { complete: boolean; grant?: ActSeat['grant'] }) | undefined> {
  await store.syncProject(projectId, fresh ? { force: true } : {}).catch(() => undefined);
  const project = (store.data.projects ?? []).find((held) => held.id === projectId);
  const seat = project ? seatOf(called.person, project, called.now) : undefined;
  if (!project || !seat) {
    if (res) notFound(res);
    return undefined;
  }
  return { person: called.person, project, view: seat.view, complete: seat.complete, ...(seat.grant ? { grant: seat.grant } : {}), mayDecide: decidesOn(called.person, project, seat) };
}

/* ==================================================================== */
/* Who, and what is theirs                                               */
/* ==================================================================== */

fcRouter.post('/identify', async (req, res) => {
  const parsed = z.object({ phone: PHONE }).safeParse(bodyOf(req));
  if (!parsed.success) {
    badRequest(res, 'Send the phone as +<country><number>.');
    return;
  }
  const link = linkOf(req);
  await freshFirm(link.tenantId);
  const people = peopleByPhone(link.tenantId, parsed.data.phone).map((person) => {
    const ids = new Set(projectIdsOf(person));
    return identifiedAnswer(person, firmProjects(link.tenantId).filter((project) => ids.has(project.id)));
  });
  res.json({ people });
});

fcRouter.post(
  '/me',
  asPerson(asked, async (_req, res, called) => {
    await freshFirm(called.person.tenantId);
    const ids = new Set(projectIdsOf(called.person));
    const projects = firmProjects(called.person.tenantId).filter((project) => ids.has(project.id));
    res.json(meAnswer(called.person, projects.map((project) => ({ project }))));
  }),
);

fcRouter.post(
  '/work',
  asPerson(asked.extend({ projectId: PROJECT_ID.optional() }), async (_req, res, called, body) => {
    if (!body.projectId) await freshFirm(called.person.tenantId);
    const ids = body.projectId ? [body.projectId] : projectIdsOf(called.person);
    const seats: FcSeat[] = [];
    for (const id of ids) {
      if (body.projectId) {
        const seat = await seatOn(res, called, id);
        if (!seat) return;
        seats.push(seat);
        continue;
      }
      const project = (store.data.projects ?? []).find((held) => held.id === id);
      const seat = project ? seatOf(called.person, project, called.now) : undefined;
      if (project && seat) seats.push({ person: called.person, project, view: seat.view, mayDecide: decidesOn(called.person, project, seat) });
    }
    res.json(workAnswer(seats, called.now));
  }),
);

/* ==================================================================== */
/* One project's reads                                                   */
/* ==================================================================== */

const onProject = asked.extend({ projectId: PROJECT_ID });

function read<S extends z.ZodTypeAny>(schema: S, answer: (seat: FcSeat, body: z.infer<S>, now: Date) => unknown) {
  return asPerson(schema, async (_req, res, called, body) => {
    const seat = await seatOn(res, called, body.projectId);
    if (!seat) return;
    res.json(answer(seat, body, called.now));
  });
}

fcRouter.post('/status', read(onProject, (seat, _body, now) => statusAnswer(seat, now)));
fcRouter.post('/milestones', read(onProject.extend({ filter: z.enum(['late', 'due', 'all']).default('all') }), (seat, body, now) => milestonesAnswer(seat.view, body.filter, now)));
fcRouter.post('/cost', read(onProject, (seat) => costAnswer(seat.view) ?? noCostReport(seat.view)));
fcRouter.post('/papers_owed', read(onProject, (seat, _body, now) => papersOwedAnswer(seat.view, now, seat.person.firmRole === 'collaborator')));
fcRouter.post(
  '/registers',
  read(onProject.extend({ kind: z.enum(['findings', 'risks', 'actions', 'decisions']), state: z.enum(['open', 'all']).default('open') }), (seat, body) => registersAnswer(seat.view, body.kind, body.state)),
);
fcRouter.post('/suggestions', read(onProject, (seat) => suggestionsAnswer(seat)));
fcRouter.post('/ask', read(onProject.extend({ question: z.string().trim().min(1).max(1000) }), (seat, body, now) => askAnswer(seat, body.question, now)));

const DEPARTMENT = z.enum(DEPARTMENT_KEYS as unknown as [string, ...string[]]).transform((value) => value as (typeof DEPARTMENT_KEYS)[number]);

/** The lines owed a paper may be for, by its names (§9.5). Rules only, no model. */
fcRouter.post(
  '/paper_match',
  asPerson(
    onProject.extend({ fileName: z.string().trim().min(1).max(180), title: z.string().trim().max(200).optional(), department: DEPARTMENT.optional() }).strict(),
    async (_req, res, called, body) => {
      const seat = await seatOn(res, called, body.projectId);
      if (!seat) return;
      // A collaborator sends papers in reply to a request, never by `document`: they are offered no line to send one for.
      if (!seat.complete) {
        res.status(403).json({ error: 'not_allowed', detail: 'A collaborator sends papers in reply to a request.' });
        return;
      }
      res.json(paperMatchAnswer(seat, body, called.now, (department) => editsIn(seat, department), lineDepartment));
    },
  ),
);

/**
 * The dispatch board's list (§10 R1): one project's open findings, actions,
 * risks and papers owed, or those of every project the person may open.
 * `after` is taken and not used: the answer is one page, `more` counts the
 * rest.
 */
fcRouter.post(
  '/queue',
  asPerson(asked.extend({ projectId: PROJECT_ID.optional(), after: z.string().max(200).optional() }).strict(), async (_req, res, called, body) => {
    const seats: Array<FcSeat & { complete: boolean }> = [];
    if (body.projectId) {
      const seat = await seatOn(res, called, body.projectId);
      if (!seat) return;
      seats.push(seat);
    } else {
      await freshFirm(called.person.tenantId);
      for (const id of projectIdsOf(called.person)) {
        const project = (store.data.projects ?? []).find((held) => held.id === id);
        const seat = project ? seatOf(called.person, project, called.now) : undefined;
        if (project && seat) seats.push({ person: called.person, project, view: seat.view, complete: seat.complete, mayDecide: decidesOn(called.person, project, seat) });
      }
    }
    res.json(queueAnswer(seats, ownerPeople(firmPeople(called.person.tenantId, called.now)), called.now));
  }),
);

/* ==================================================================== */
/* act                                                                   */
/* ==================================================================== */

const ACT_KEPT_MS = 7 * 86_400_000;

/**
 * The site log's limits as Field Companion's own checks have them, so what it
 * lets a person say is never refused here, every retry alike: weather up to
 * 100 characters, and up to 100,000 people. Written in the contract.
 */
const SITE_LOG_WEATHER_MOST = 100;
const SITE_LOG_MANPOWER_MOST = 100_000;
const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const SEVERITY = z.enum(['low', 'medium', 'high', 'critical']);

/** A file named by a signed address in Field Companion's storage (§9.1). Its size is checked against the op's limit when it is fetched. */
const FILE_REF = z
  .object({
    fcMediaId: z.string().min(1).max(100),
    url: z.string().min(1).max(2000),
    expiresAt: z.string().min(1).max(40),
    contentType: z.string().min(1).max(120),
    sizeBytes: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    fileName: z.string().min(1).max(180),
  })
  .strict();
const ROW_ID = z.string().min(1).max(120);

const actSchema = z.discriminatedUnion('op', [
  asked.extend({
    requestId: z.string().min(1).max(100),
    op: z.literal('photo'),
    projectId: PROJECT_ID,
    contentType: z.enum(['image/jpeg', 'image/png']),
    base64: z.string().min(1).max(4_400_000),
    takenAt: z.string().max(40),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
    stationId: z.string().max(80).optional(),
    caption: z.string().max(400).optional(),
  }),
  asked.extend({
    requestId: z.string().min(1).max(100),
    op: z.literal('site_log'),
    projectId: PROJECT_ID,
    date: DAY,
    text: z.string().trim().min(1).max(4000),
    manpower: z.union([z.number().int().min(0).max(SITE_LOG_MANPOWER_MOST), z.array(z.object({ trade: z.string().trim().min(1).max(60), count: z.number().int().min(0).max(SITE_LOG_MANPOWER_MOST) })).max(40)]).optional(),
    weather: z.string().trim().max(SITE_LOG_WEATHER_MOST).optional(),
    readings: z.array(z.object({ milestoneId: z.string().max(80), percent: z.number().min(0).max(100) })).max(60).optional(),
    photoRefs: z.array(z.string().max(80)).max(20).optional(),
  }),
  asked.extend({ requestId: z.string().min(1).max(100), op: z.literal('say'), projectId: PROJECT_ID, text: z.string().trim().min(1).max(2000) }),
  asked.extend({
    requestId: z.string().min(1).max(100),
    op: z.literal('decide'),
    projectId: PROJECT_ID,
    decisions: z
      .array(z.union([z.object({ suggestionId: z.string().max(120), accept: z.literal(true) }), z.object({ suggestionId: z.string().max(120), accept: z.literal(false), reason: z.string().trim().min(1).max(500) })]))
      .min(1)
      .max(50),
  }),
  asked.extend({
    requestId: z.string().min(1).max(100),
    op: z.literal('register'),
    projectId: PROJECT_ID,
    kind: z.enum(['finding', 'risk', 'action']),
    title: z.string().trim().min(1).max(200),
    detail: z.string().trim().max(2000).optional(),
    severity: SEVERITY.optional(),
    owner: z.string().trim().max(200).optional(),
    due: DAY.optional(),
    photoRefs: z.array(z.string().max(80)).max(20).optional(),
  }),
  asked
    .extend({
      requestId: z.string().min(1).max(100),
      op: z.literal('document'),
      projectId: PROJECT_ID,
      file: FILE_REF,
      title: z.string().trim().max(200).optional(),
      department: DEPARTMENT.optional(),
      owedKey: z.string().min(3).max(400).optional(),
      documentType: z.string().max(80).optional(),
      caption: z.string().max(400).optional(),
    })
    .strict(),
  asked
    .extend({
      requestId: z.string().min(1).max(100),
      op: z.literal('assign'),
      projectId: PROJECT_ID,
      kind: z.enum(['action', 'finding', 'risk']),
      rowId: ROW_ID,
      ownerRef: REF,
      expectOwnerRef: REF.nullable(),
    })
    .strict(),
]);

/** What a paper sent from Field Companion may be (§9.2). */
const DOCUMENT_TYPES_TAKEN = [PDF, JPEG, PNG, DOCX];

/** A request being worked on this instance: a second with the same id waits for the first's answer. */
const working = new Map<string, Promise<void>>();

/**
 * How long a request is held as being worked on, in storage, before another
 * instance may take it over: well past Field Companion's 20 s for an act and
 * the platform's limit on a call, so a held one is only ever a call that died.
 */
const ACT_CLAIM_MS = 5 * 60_000;

type Claimed = { held: FcAct } | { busy: true } | { claim: string; photos: FcPhoto[] };

/**
 * Take the request in storage before anything is written, so the same
 * request sent again to another instance while this one works is answered
 * "still working" and does nothing. A request answered before is its answer.
 */
async function claimAct(key: string, owner: string, now: Date): Promise<Claimed> {
  const claim = randomUUID();
  return changeFc('fc-acts', (doc): Claimed => {
    doc.acts = doc.acts.filter((act) => now.getTime() - Date.parse(act.at) < (act.pending ? ACT_CLAIM_MS : ACT_KEPT_MS));
    const held = doc.acts.find((act) => act.key === key);
    if (held && !held.pending) return { held };
    if (held) return { busy: true };
    doc.acts.push({ key, at: now.toISOString(), status: 202, answer: { status: 'working' }, pending: true, claim });
    return { claim, photos: doc.acts.filter((act) => act.photo && act.key.startsWith(owner)).map((act) => act.photo!) };
  });
}

/** Give the request back, where it ends with nothing kept: the same request may be sent again and done then. */
async function releaseAct(key: string, claim: string): Promise<void> {
  await changeFc('fc-acts', (doc) => {
    doc.acts = doc.acts.filter((act) => !(act.key === key && act.pending && act.claim === claim));
  }).catch((err: Error) => console.warn(`[fc] could not give back request ${key}: ${err.message}`));
}

/**
 * Save an act's project. A conflict on another project, or on the workspace
 * document, is not this act's: its own project was written, and it stands.
 */
async function saveOwn(projectId: string): Promise<void> {
  try {
    await store.save();
  } catch (err) {
    if (err instanceof StoreConflict && err.wrote(projectId)) {
      console.warn(`[fc] an act on ${projectId} was written; the save was refused elsewhere: ${err.message}`);
      return;
    }
    throw err;
  }
}

/** How many times the answer to a request is tried to be kept, and the wait before each: the act behind it is already written. */
const KEEP_ATTEMPTS = 5;

async function keepAnswer(key: string, act: FcAct): Promise<boolean> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await changeFc('fc-acts', (doc) => {
        doc.acts = doc.acts.filter((held) => held.key !== key);
        doc.acts.push(act);
      });
      return true;
    } catch (err) {
      if (!(err instanceof FcStoreUnreadable) || attempt + 1 >= KEEP_ATTEMPTS) {
        console.warn(`[fc] could not keep the answer to ${key}: ${(err as Error).message}`);
        return false;
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt));
    }
  }
}

fcRouter.post(
  '/act',
  asPerson(actSchema, async (_req, res, called, body) => {
    const owner = `${called.person.tenantId}/${called.person.ref}/`;
    const key = `${owner}${body.requestId}`;
    await working.get(key);
    let done!: () => void;
    working.set(key, new Promise<void>((resolve) => (done = resolve)));
    let claim: string | undefined;
    try {
      const claimed = await claimAct(key, owner, called.now);
      if ('held' in claimed) {
        res.status(claimed.held.status).json(claimed.held.answer);
        return;
      }
      // Being done on another instance now: Field Companion offers the person the same request again, and it is answered then.
      if ('busy' in claimed) {
        res.status(202).json({ status: 'working' });
        return;
      }
      claim = claimed.claim;
      /** An answer kept nowhere: the request is given back first, so the same request sent again at once is done then. */
      const unkept = async (status: number, answer: unknown): Promise<void> => {
        if (claim) await releaseAct(key, claim);
        claim = undefined;
        res.status(status).json(answer);
      };
      const seat = await seatOn(null, called, body.projectId, true);
      if (!seat) return unkept(404, { error: 'not_found' });
      const actSeat: ActSeat = { ...seat, requestId: body.requestId, now: called.now };
      let status = 200;
      let answer: unknown;
      let photo: FcPhoto | undefined;
      let filed: ReturnType<typeof actSay>['suggested'] = [];
      /** The `updatedAt` this act put on the project: what a failed write puts back, only while it is still this act's. */
      let actAt: string | undefined;
      /** A paper this act stored: taken out again where its card was not written. */
      let storedPaper: string | undefined;
      const dropPaper = async (): Promise<void> => {
        if (storedPaper) await storageAdapter.deleteDocument(body.projectId, storedPaper).catch(() => undefined);
      };
      try {
        if (body.op === 'photo') {
          const made = await actPhoto(actSeat, body);
          answer = made.answer;
          photo = made.photo;
        } else if (body.op === 'document') {
          const plan = planDocument(actSeat, body);
          if ('held' in plan) answer = plan.held;
          else {
            // Fetched after every check and before anything is written. A file not had is never the kept answer: the claim is given
            // back, so Field Companion signs a fresh address and sends the same request again.
            const fetched = await fetchFcFile(body.file, { allowedOrigins: mediaOrigins(process.env.FIELD_COMPANION_MEDIA_ORIGINS), maxBytes: FC_DOCUMENT_MOST, types: DOCUMENT_TYPES_TAKEN, now: called.now });
            if (!fetched.ok) return unkept(FC_FILE_STATUS[fetched.failure], { error: fetched.failure });
            const made = await actDocument(actSeat, body, plan, { ...fetched, fileName: shownFileName(body.file.fileName) });
            storedPaper = made.storageKey;
            ({ answer, suggested: filed } = made);
            actAt = seat.project.updatedAt = new Date().toISOString();
            await saveOwn(body.projectId);
            claim = undefined;
          }
        } else {
          if (body.op === 'site_log') ({ answer, suggested: filed } = actSiteLog(actSeat, body, claimed.photos));
          else if (body.op === 'say') ({ answer, suggested: filed } = actSay(actSeat, body.text));
          else if (body.op === 'decide') answer = actDecide(actSeat, body.decisions);
          else if (body.op === 'assign') ({ answer, suggested: filed } = actAssign(actSeat, body, ownerPeople(firmPeople(called.person.tenantId, called.now))));
          else ({ answer, suggested: filed } = actRegister(actSeat, body, claimed.photos));
          actAt = seat.project.updatedAt = new Date().toISOString();
          await saveOwn(body.projectId);
          // Written: from here the request is not given back, so a retry while its answer is not kept does not do it twice.
          claim = undefined;
        }
      } catch (err) {
        if (err instanceof StoreConflict) {
          // Somebody changed the project at the same moment: nothing is kept, and the same request may be sent again.
          await store.pullFresh(body.projectId).catch(() => undefined);
          await dropPaper();
          // On `assign` a 409 says the row is held by somebody the board did not show, which is final. A store conflict
          // there is answered 503, which Field Companion sends again as it is, so the two are never read as each other.
          if (body.op === 'assign') return unkept(503, { error: 'unavailable', detail: err.message });
          return unkept(409, { error: 'conflict', detail: err.message });
        }
        if (!(err instanceof ActRefused)) {
          // Not written, for another reason: the change is dropped here too, so no later save writes it behind a 500.
          // Whatever of it did land carries the request's mark, and the same request finds it. Once another request
          // has changed the project too, it is left, rather than drop that change: a later save may write this act
          // then, with its mark, and the same request sent again finds it done.
          if (body.op !== 'photo' && actAt) {
            const reverted = await store.revert(body.projectId, actAt).catch(() => false);
            if (reverted) await dropPaper();
          }
          throw err;
        }
        status = err.status;
        answer = { error: err.code, detail: err.message };
      }
      // Tried until it is kept: a request whose answer is not kept is held "working" for minutes, then done again.
      const kept = await keepAnswer(key, { key, at: called.now.toISOString(), status, answer, ...(photo ? { photo } : {}) });
      // A photograph is found by a later entry only through its kept answer: not kept, it is given back and sent again.
      if (!kept && photo) {
        unavailable(res);
        return;
      }
      // Anything else is answered all the same: what was done is written, and its mark on the project answers the same request again.
      claim = undefined;
      res.status(status).json(answer);
      if (filed.length) finishAfterReply(queueFiledWaiting(seat.project, called.person.tenantId, filed, called.person.email, body.requestId, called.now));
    } catch (err) {
      if (err instanceof FcStoreUnreadable) {
        unavailable(res);
        return;
      }
      throw err;
    } finally {
      if (claim) await releaseAct(key, claim);
      working.delete(key);
      done();
    }
  }),
);

/* ==================================================================== */
/* invite_member                                                         */
/* ==================================================================== */

const inviteBody = z
  .object({
    requestId: z.string().min(1).max(120),
    email: z.string().trim().email('Send the address as name@domain.'),
    role: z.enum(WORKSPACE_ROLES as [WorkspaceRole, ...WorkspaceRole[]]),
    name: z.string().trim().max(120).optional(),
    inviteePhone: z.string().trim().max(40).optional(),
  })
  .passthrough();

/**
 * Put somebody in the firm from WhatsApp, as the person asking: with their
 * own standing in it, by the web's own rules (`inviteMember`), so nothing may
 * be done here that the same person could not do signed in. A grant's person
 * is never a member's admin. The same address with the same role again is
 * answered as done, so Field Companion may send a Confirm twice.
 */
fcRouter.post(
  '/invite_member',
  asPerson(asked.passthrough(), async (req, res, called) => {
    const parsed = inviteBody.safeParse(bodyOf(req));
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      res.status(400).json({ error: 'bad_request', message: issue ? `${issue.path.join('.') || 'body'}: ${issue.message}` : 'The body is not an invite.' });
      return;
    }
    const body = parsed.data;
    const { person } = called;
    if (person.ref.startsWith('g:')) {
      res.status(403).json({ error: 'not_allowed', message: 'Only an owner or a manager of the firm can invite somebody to it.' });
      return;
    }
    const invited = await inviteMember(
      person.tenantId,
      { email: person.email, role: person.firmRole },
      { email: body.email, role: body.role, ...(body.inviteePhone ? { phone: body.inviteePhone } : {}), ...(body.name ? { name: body.name } : {}) },
    );
    if (invited.ok) {
      const { membership } = invited;
      console.log(`[audit] ${membership.email} invited to ${person.tenantId} as ${membership.role} by ${person.email} from Field Companion (request ${body.requestId})`);
      res.status(201).json({ outcome: 'invited', email: membership.email, role: membership.role, signedIn: false });
      return;
    }
    switch (invited.reason) {
      case 'already_in': {
        const { existing } = invited;
        if (existing.role === body.role) res.json({ outcome: 'already_in', email: existing.email, role: existing.role, signedIn: Boolean(existing.subject) });
        else res.status(409).json({ error: 'already_member', role: existing.role });
        return;
      }
      case 'not_admin':
      case 'owner_only':
        res.status(403).json({ error: 'not_allowed', message: invited.error });
        return;
      case 'phone_unreadable':
        res.status(400).json({ error: 'bad_request', message: invited.error });
        return;
      case 'phone_taken':
        res.status(409).json({ error: 'phone_taken', message: invited.error });
        return;
    }
  }),
);

/* ==================================================================== */
/* The link                                                              */
/* ==================================================================== */

fcRouter.post('/resync', (req, res) => {
  const link = linkOf(req);
  finishAfterReply(pushSync(link.tenantId, { force: true }).catch((err: Error) => console.warn(`[fc] resync for ${link.tenantId} failed: ${err.message}`)));
  res.status(202).json({});
});

fcRouter.post('/unlink', (req, res, next) => {
  const raw = (req as FcRequest).fcRaw ?? Buffer.alloc(0);
  if (raw.toString('utf-8').trim() !== '{}') {
    badRequest(res, 'Unlink is sent with the body {} and nothing else.');
    return;
  }
  const link = linkOf(req);
  endLink(link.tenantId, link.linkId, 'field-companion').then(() => res.json({}), next);
});

fcRouter.use((_req, res) => notFound(res));

/** What a handler throws past its own refusals is a failure of this side, said without its insides. */
fcRouter.use((err: Error & { type?: string }, _req: Request, res: Response, _next: NextFunction) => {
  if (res.headersSent) return;
  // Larger than any call may be: refused before the signature could be checked, as no call of the link's ever is.
  if (err.type === 'entity.too.large') {
    res.status(413).json({ error: 'too_large' });
    return;
  }
  console.error(`[fc] a call failed: ${err.message}`);
  if (err instanceof FcStoreUnreadable) {
    unavailable(res);
    return;
  }
  res.status(500).json({ error: 'failed' });
});
