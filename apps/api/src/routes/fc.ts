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

import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { decidesIn, type Principal } from '@realytica/shared';
import { withPrincipal } from '../auth/current';
import { ensureFirmFields } from '../firm-fields';
import { CredentialKeyMissing, CredentialUnreadable, open } from '../flows/secret-box';
import { rateLimit } from '../http/hardening';
import { ActRefused, actDecide, actPhoto, actRegister, actSay, actSiteLog, type ActSeat, type FcPhoto } from '../fc/act';
import { FcStoreUnreadable, changeFc, readFc, type FcAct, type FcLink } from '../fc/documents';
import { fcPrincipal, firmProjects, freshFirm, peopleByPhone, personByRef, projectIdsOf, seatOf, type FcPerson } from '../fc/people';
import { askAnswer, costAnswer, departmentsOf, meAnswer, milestonesAnswer, papersOwedAnswer, personName, registersAnswer, statusAnswer, suggestionsAnswer, workAnswer, type FcSeat } from '../fc/reads';
import { FC_HEADER, verifyFc } from '../fc/sign';
import { endLink, pushSync } from '../fc/sync';
import { queueFiledWaiting } from '../fc/waiting';
import { finishAfterReply } from '../runs/background';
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

/** The person on one project: the real record, read afresh, and their own copy of it. Undefined (and 404 sent) where they may not open it. */
async function seatOn(res: Response, called: Called, projectId: string, fresh = false): Promise<(FcSeat & { complete: boolean; grant?: ActSeat['grant'] }) | undefined> {
  await store.syncProject(projectId, fresh ? { force: true } : {}).catch(() => undefined);
  const project = (store.data.projects ?? []).find((held) => held.id === projectId);
  const seat = project ? seatOf(called.person, project, called.now) : undefined;
  if (!project || !seat) {
    notFound(res);
    return undefined;
  }
  return { person: called.person, project, view: seat.view, complete: seat.complete, ...(seat.grant ? { grant: seat.grant } : {}), mayDecide: decidesIn(project, { email: called.person.email, workspaceRole: called.person.firmRole }) };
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
    return {
      ref: person.ref,
      name: personName(person),
      firmRole: person.firmRole,
      projects: firmProjects(link.tenantId)
        .filter((project) => ids.has(project.id))
        .map((project) => ({ id: project.id, name: project.name, departments: departmentsOf(project, person) })),
    };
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
      if (project && seat) seats.push({ person: called.person, project, view: seat.view, mayDecide: decidesIn(project, { email: called.person.email, workspaceRole: called.person.firmRole }) });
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
fcRouter.post('/cost', read(onProject, (seat) => costAnswer(seat.view)));
fcRouter.post('/papers_owed', read(onProject, (seat, _body, now) => papersOwedAnswer(seat.view, now)));
fcRouter.post(
  '/registers',
  read(onProject.extend({ kind: z.enum(['findings', 'risks', 'actions', 'decisions']), state: z.enum(['open', 'all']).default('open') }), (seat, body) => registersAnswer(seat.view, body.kind, body.state)),
);
fcRouter.post('/suggestions', read(onProject, (seat) => suggestionsAnswer(seat)));
fcRouter.post('/ask', read(onProject.extend({ question: z.string().trim().min(1).max(1000) }), (seat, body, now) => askAnswer(seat, body.question, now)));

/* ==================================================================== */
/* act                                                                   */
/* ==================================================================== */

const ACT_KEPT_MS = 7 * 86_400_000;
const DAY = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const SEVERITY = z.enum(['low', 'medium', 'high', 'critical']);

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
    manpower: z.union([z.number().int().min(0).max(5000), z.array(z.object({ trade: z.string().trim().min(1).max(60), count: z.number().int().min(0).max(5000) })).max(40)]).optional(),
    weather: z.string().trim().max(80).optional(),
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
]);

/** A request being worked on this instance: a second with the same id waits for the first's answer. */
const working = new Map<string, Promise<void>>();

fcRouter.post(
  '/act',
  asPerson(actSchema, async (_req, res, called, body) => {
    const key = `${called.person.tenantId}/${called.person.ref}/${body.requestId}`;
    await working.get(key);
    let done!: () => void;
    working.set(key, new Promise<void>((resolve) => (done = resolve)));
    try {
      const acts = (await readFc('fc-acts')).acts;
      const held = acts.find((act) => act.key === key && called.now.getTime() - Date.parse(act.at) < ACT_KEPT_MS);
      if (held) {
        res.status(held.status).json(held.answer);
        return;
      }
      const photos = acts.filter((act) => act.photo && act.key.startsWith(`${called.person.tenantId}/${called.person.ref}/`)).map((act) => act.photo!) as FcPhoto[];
      const seat = await seatOn(res, called, body.projectId, true);
      if (!seat) return;
      const actSeat: ActSeat = { ...seat, requestId: body.requestId, now: called.now };
      let status = 200;
      let answer: unknown;
      let photo: FcPhoto | undefined;
      let filed: ReturnType<typeof actSay>['suggested'] = [];
      try {
        if (body.op === 'photo') {
          const made = await actPhoto(actSeat, body);
          answer = made.answer;
          photo = made.photo;
          status = 201;
        } else {
          if (body.op === 'site_log') ({ answer, suggested: filed } = actSiteLog(actSeat, body, photos));
          else if (body.op === 'say') ({ answer, suggested: filed } = actSay(actSeat, body.text));
          else if (body.op === 'decide') answer = actDecide(actSeat, body.decisions);
          else ({ answer, suggested: filed } = actRegister(actSeat, body, photos));
          seat.project.updatedAt = new Date().toISOString();
          await store.save();
          if (body.op !== 'decide') status = 201;
        }
      } catch (err) {
        if (err instanceof StoreConflict) {
          // Somebody changed the project at the same moment: nothing is kept, and the same request may be sent again.
          await store.pullFresh(body.projectId).catch(() => undefined);
          res.status(409).json({ error: 'conflict', detail: err.message });
          return;
        }
        if (!(err instanceof ActRefused)) throw err;
        status = err.status;
        answer = { error: err.code, detail: err.message };
      }
      await changeFc('fc-acts', (doc) => {
        doc.acts = doc.acts.filter((act) => called.now.getTime() - Date.parse(act.at) < ACT_KEPT_MS && act.key !== key);
        doc.acts.push({ key, at: called.now.toISOString(), status, answer, ...(photo ? { photo } : {}) } satisfies FcAct);
      });
      res.status(status).json(answer);
      if (filed.length) finishAfterReply(queueFiledWaiting(seat.project, called.person.tenantId, filed, called.person.email, body.requestId, called.now));
    } catch (err) {
      if (err instanceof FcStoreUnreadable) {
        unavailable(res);
        return;
      }
      throw err;
    } finally {
      working.delete(key);
      done();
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
  endLink(link.tenantId, 'field-companion').then(() => res.json({}), next);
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
