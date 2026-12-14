/**
 * Requests that leave the firm, and what comes back.
 *
 * For the firm's own people (`/api/outside`, behind sign-in):
 *
 * GET    /status                                                    which channels this deployment has set up, and what is missing
 * POST   /projects/:projectId/requests/:requestId/send              send a request by email
 * POST   /projects/:projectId/requests/:requestId/replies/:replyId/confirm    a person confirms a reply answers the request
 * POST   /projects/:projectId/requests/:requestId/replies/:replyId/set-aside  a person says it does not
 * GET    /tray                                                      what waits to be sorted
 * GET    /tray/:itemId/papers/:attachmentId                        one of its papers, as a download
 * POST   /tray/:itemId/file                                         file it to a project, for a request where one is named
 * POST   /tray/:itemId/discard                                      discard it and its papers
 *
 * Somebody working from a grant is answered as if nothing were here.
 * Reading is any of the firm's people's. Sending, confirming, filing and
 * discarding are for those who may change a record, and a request raised
 * from a checklist takes somebody who may edit in that checklist's
 * department, as the checklist itself does.
 *
 * For the provider (`/api/outside/hooks`, ahead of sign-in, behind its own
 * signature):
 *
 * POST   /hooks/resend      Resend's `email.received`, signed as Svix signs
 *
 * This reads the body as bytes, since a signature is over what arrived and
 * not over what it parses to. When email is not set up it answers 503 and
 * does nothing. What a message becomes is `outside/inbound.ts`'s to say.
 *
 * Requests leave by email only. WhatsApp is Field Companion's: Realytica
 * sends nothing on it and takes nothing in from it. A request sent on
 * WhatsApp before that stays on its project as it was, sent by WhatsApp.
 */

import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import {
  OUTSIDE_LIMITS,
  actorOf,
  addressOf,
  confirmReply,
  departmentRole,
  dispatchByReference,
  nameOf,
  reachesEveryProject,
  recordDispatch,
  requestEmail,
  roleCanEdit,
  setAsideReply,
  type DdProject,
  type ProjectRequest,
} from '@realytica/shared';
import { accessTo } from '../auth/access';
import { needs, principalOf } from '../auth/middleware';
import { workspaceOnly } from '../auth/project-guard';
import { forgetReference, mintReference, outsideStatus, referencesIn, rememberReference, replyAddress } from '../outside/config';
import { discardTrayItem, fileTrayItem, readTray, takeIn, trayPaper, type InboundMessage, type InboundOutcome } from '../outside/inbound';
import { ProviderRefused, receivedAttachments, receivedEmail, resendWebhookHolds, sendRequestEmail } from '../outside/providers';
import { StoreConflict, store } from '../store';
import { documentDisposition, resolveServedType } from './document-file';

/* ==================================================================== */
/* The firm's own routes                                                 */
/* ==================================================================== */

type Params = { projectId?: string; requestId?: string; replyId?: string; itemId?: string; attachmentId?: string };

export const outsideRouter = Router();

/** The firm's own people only: who else the firm is writing to, and what strangers sent it, is not for somebody working from a grant. */
function firmOnly(req: Request, res: Response, next: NextFunction): void {
  if (!reachesEveryProject(principalOf(req).role)) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  next();
}

outsideRouter.use(firmOnly);
outsideRouter.use((req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') {
    next();
    return;
  }
  needs('write')(req, res, next);
});

// The project as storage has it now, then the same guard the project's other firm-only pages have.
outsideRouter.use('/projects/:projectId', (req, _res, next) => {
  void store.syncProject(req.params.projectId ?? '').then(() => next(), () => next());
});
outsideRouter.use('/projects/:projectId', workspaceOnly);

outsideRouter.get('/status', (_req, res) => {
  res.json(outsideStatus());
});

/** A project of the caller's own workspace, or a 404 answered. */
function ownProject(req: Request, res: Response, projectId: string): DdProject | undefined {
  const project = store.data.projects?.find((held) => held.id === projectId);
  if (!project || !accessTo(req, project).ok) {
    res.status(404).json({ error: 'Project not found' });
    return undefined;
  }
  return project;
}

function requestOf(res: Response, project: DdProject, requestId: string | undefined): ProjectRequest | undefined {
  const request = (project.requests ?? []).find((held) => held.id === requestId);
  if (!request) res.status(404).json({ error: 'No request by that id.' });
  return request;
}

/** A request raised from a checklist is that checklist's department's: sending it out, or saying it is answered, takes somebody who may edit there. */
function mayActOn(req: Request, res: Response, project: DdProject, request: ProjectRequest): boolean {
  const me = principalOf(req);
  const departments = new Set((project.checklist ?? []).filter((item) => request.checklistItemIds?.includes(item.id)).map((item) => item.department));
  for (const department of departments) {
    if (roleCanEdit(departmentRole(project, { email: me.email, workspaceRole: me.role }, department))) continue;
    res.status(403).json({ error: `That needs a lead, contributor or signer in ${department}.` });
    return false;
  }
  return true;
}

const sendSchema = z.object({ channel: z.literal('email').default('email'), to: z.string().trim().email().max(254) });

outsideRouter.post('/projects/:projectId/requests/:requestId/send', async (req, res) => {
  const params = req.params as Params;
  const project = ownProject(req, res, params.projectId ?? '');
  if (!project) return;
  const request = requestOf(res, project, params.requestId);
  if (!request || !mayActOn(req, res, project, request)) return;
  const parsed = sendSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Give the email address to send it to. Requests go out by email; WhatsApp is Field Companion’s.' });
    return;
  }
  if (request.status === 'answered' || request.status === 'cancelled') {
    res.status(409).json({ error: 'This request is closed.' });
    return;
  }
  const { channel } = parsed.data;
  const status = outsideStatus().email;
  const reference = status.send ? mintReference() : undefined;
  const to = parsed.data.to.toLowerCase();
  if (!reference) {
    res.status(409).json({ error: `Email is not set up on this deployment. Missing: ${status.missing.join(', ')}.` });
    return;
  }
  const me = principalOf(req);
  const tenantId = project.tenantId ?? me.tenantId;
  let providerId: string | undefined;
  /** Handed to the email service, which may have sent it: from here only its refusal says it was not. */
  let handedOver = false;
  /** The email service did not say whether it sent it: no answer in time, the connection dropped, or an answer that could not be read. */
  let unsure = false;
  try {
    // Kept before anything is sent: a reply can come back before this request has finished.
    await rememberReference(reference, { tenantId, projectId: project.id, requestId: request.id });
    const firm = store.data.tenants?.find((held) => held.id === tenantId)?.name;
    const mail = { to, replyTo: replyAddress(reference)!, ...requestEmail(project, request, reference, firm) };
    handedOver = true;
    providerId = await sendRequestEmail(mail);
  } catch (err) {
    if (!handedOver || err instanceof ProviderRefused) {
      // Not sent: nothing can come back to the reference.
      await forgetReference(reference).catch(() => undefined);
      if (err instanceof ProviderRefused) {
        console.warn(`[outside] sending a request by email failed: ${(err as Error).message}`);
        res.status(502).json({ error: 'It was not sent: the email service did not take it. Nothing was recorded.' });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not send that request' });
      return;
    }
    // It may have gone. The reference is kept and the send recorded, so a reply to it is placed on the request.
    console.warn(`[outside] the email service did not say whether request ${request.id} was sent: ${(err as Error).message}`);
    unsure = true;
  }

  // Sent, or maybe sent. From here the reference is kept whatever happens, so the party's reply is placed; and the send
  // is recorded on the project as it stands now, tried again over somebody else's change at the same moment.
  const at = new Date();
  const dispatch = { channel, to, at: at.toISOString(), by: actorOf(me), reference, expiresAt: new Date(at.getTime() + OUTSIDE_LIMITS.referenceDays * 86_400_000).toISOString(), ...(providerId ? { providerId } : {}) };
  for (let attempt = 0; ; attempt += 1) {
    try {
      if (!dispatchByReference(project, reference)) recordDispatch(project, request.id, dispatch);
      await store.save();
      answerSent(res, project, unsure);
      return;
    } catch (err) {
      // Refused on another project or the workspace: this one was written.
      if (err instanceof StoreConflict && err.wrote(project.id)) {
        answerSent(res, project, unsure);
        return;
      }
      if (err instanceof StoreConflict && attempt < SEND_RECORD_ATTEMPTS - 1) {
        // The held copy is the stored one now; the dispatch is put on it again.
        await store.pullFresh(project.id).catch(() => undefined);
        continue;
      }
      console.warn(`[outside] request ${request.id} was sent by email and could not be recorded: ${(err as Error).message}`);
      res.status(409).json({
        error: unsure
          ? 'It may have been sent: the email service did not say. The project was being changed at the same moment, so the send is not recorded on it yet. Check with them before you send it again.'
          : 'It was sent, but the project was being changed at the same moment and the send is not recorded on it yet. Do not send it again: the reply will still be placed. Reload to see it.',
      });
      return;
    }
  }
});

/** What a person is told when the email service did not say whether a request went: it is recorded as sent, in case it did. */
export const MAY_HAVE_BEEN_SENT = 'It may have been sent: the email service did not say. It is recorded as sent, so a reply is placed on the request. Check with them before you send it again.';

/** A send recorded: 201, or, where the email service did not say whether it went, 502 with the project and why. */
function answerSent(res: Response, project: DdProject, unsure: boolean): void {
  if (unsure) res.status(502).json({ error: MAY_HAVE_BEEN_SENT, maybeSent: true, project });
  else res.status(201).json({ project });
}

/** How many times a sent request is recorded on its project, over somebody else's change at the same moment. */
const SEND_RECORD_ATTEMPTS = 3;

function decideReply(decide: typeof confirmReply) {
  return async (req: Request, res: Response): Promise<void> => {
    const params = req.params as Params;
    const project = ownProject(req, res, params.projectId ?? '');
    if (!project) return;
    const request = requestOf(res, project, params.requestId);
    if (!request || !mayActOn(req, res, project, request)) return;
    try {
      decide(project, request.id, params.replyId ?? '', actorOf(principalOf(req)));
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not do that';
      res.status(/^No reply by that id/.test(message) ? 404 : 409).json({ error: message });
      return;
    }
    await store.save();
    res.json({ project });
  };
}

outsideRouter.post('/projects/:projectId/requests/:requestId/replies/:replyId/confirm', decideReply(confirmReply));
outsideRouter.post('/projects/:projectId/requests/:requestId/replies/:replyId/set-aside', decideReply(setAsideReply));

outsideRouter.get('/tray', async (req, res) => {
  res.json({ items: await readTray(principalOf(req).tenantId) });
});

outsideRouter.get('/tray/:itemId/papers/:attachmentId', async (req, res) => {
  const params = req.params as Params;
  const held = await trayPaper(principalOf(req).tenantId, params.itemId ?? '', params.attachmentId ?? '');
  if (!held) {
    res.status(404).json({ error: 'No paper by that id.' });
    return;
  }
  // A stranger sent this: it is handed over as a file to save, never shown in the page.
  const { contentType } = resolveServedType(held.bytes, held.attachment.fileName, true);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', documentDisposition(false, held.attachment.fileName));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Length', String(held.bytes.length));
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(held.bytes);
});

const fileSchema = z.object({ projectId: z.string().min(1).max(120), requestId: z.string().min(1).max(120).optional() });

outsideRouter.post('/tray/:itemId/file', async (req, res) => {
  const parsed = fileSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say which project to file it to.' });
    return;
  }
  await store.syncProject(parsed.data.projectId);
  const project = ownProject(req, res, parsed.data.projectId);
  if (!project) return;
  const request = parsed.data.requestId ? requestOf(res, project, parsed.data.requestId) : undefined;
  if (parsed.data.requestId && !request) return;
  if (request && !mayActOn(req, res, project, request)) return;
  if (request && request.status !== 'sent' && request.status !== 'draft') {
    res.status(409).json({ error: 'This request is closed.' });
    return;
  }
  try {
    await fileTrayItem(principalOf(req).tenantId, (req.params as Params).itemId ?? '', project, request?.id, actorOf(principalOf(req)));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Could not file that';
    res.status(/^No item by that id/.test(message) ? 404 : 400).json({ error: message });
    return;
  }
  res.json({ items: await readTray(principalOf(req).tenantId), project });
});

outsideRouter.post('/tray/:itemId/discard', async (req, res) => {
  const tenantId = principalOf(req).tenantId;
  if (!(await discardTrayItem(tenantId, (req.params as Params).itemId ?? ''))) {
    res.status(404).json({ error: 'No item by that id.' });
    return;
  }
  res.json({ items: await readTray(tenantId) });
});

/* ==================================================================== */
/* The providers' webhooks                                               */
/* ==================================================================== */

export const outsideHooksRouter = Router();

/** A webhook's body, in bytes. A megabyte is a hundred times what either provider posts for one message. */
outsideHooksRouter.use(express.raw({ type: () => true, limit: '1mb' }));

const rawOf = (req: Request): Buffer => (Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0));
const header = (req: Request, name: string): string | undefined => {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
};

function parsed(raw: Buffer): unknown {
  try {
    return JSON.parse(raw.toString('utf-8'));
  } catch {
    return undefined;
  }
}

const receivedSchema = z.object({
  type: z.string(),
  data: z
    .object({
      email_id: z.string().regex(/^[0-9a-zA-Z_-]{1,80}$/),
      from: z.string().max(400),
      to: z.array(z.string().max(400)).max(50).optional(),
      cc: z.array(z.string().max(400)).max(50).optional(),
      received_for: z.array(z.string().max(400)).max(50).optional(),
      subject: z.string().max(2000).optional().nullable(),
    })
    .passthrough(),
});

/** The answer to Resend, apart from the wire. */
export async function resendHook(headers: { id?: string; timestamp?: string; signature?: string }, raw: Buffer): Promise<{ status: number; body: InboundOutcome | { outcome: 'ignored' } | { error: string } }> {
  if (!outsideStatus().email.receive) return { status: 503, body: { error: 'Inbound email is not set up.' } };
  if (!resendWebhookHolds(headers, raw)) return { status: 401, body: { error: 'Unauthorized' } };
  const event = receivedSchema.safeParse(parsed(raw));
  if (!event.success) return { status: 200, body: { outcome: 'ignored' } };
  if (event.data.type !== 'email.received') return { status: 200, body: { outcome: 'ignored' } };
  const { data } = event.data;
  const from = addressOf(data.from);
  if (!from) return { status: 200, body: { outcome: 'ignored' } };
  const mail = await receivedEmail(data.email_id);
  const addressed = [...(data.to ?? []), ...(data.cc ?? []), ...(data.received_for ?? [])];
  const message: InboundMessage = {
    channel: 'email',
    deliveryId: `resend:${data.email_id}`,
    from,
    ...(nameOf(data.from) ? { fromName: nameOf(data.from) } : {}),
    receivedAt: new Date().toISOString(),
    ...(data.subject ? { subject: data.subject } : {}),
    ...(mail.text ? { text: mail.text } : {}),
    // The address it was sent to first, then its subject, then its words, where a quoted request carries one.
    references: [...addressed.flatMap(referencesIn), ...referencesIn(data.subject ?? ''), ...referencesIn(mail.text)],
    verified: mail.verified,
    files: await receivedAttachments(data.email_id),
  };
  return { status: 200, body: await takeIn(message) };
}

outsideHooksRouter.post('/resend', async (req, res) => {
  try {
    const { status, body } = await resendHook({ id: header(req, 'svix-id'), timestamp: header(req, 'svix-timestamp'), signature: header(req, 'svix-signature') }, rawOf(req));
    if (status === 200) console.log(`[outside] email ${JSON.stringify(body)}`);
    res.status(status).json(body);
  } catch (err) {
    // Not kept: answered as a failure, so Resend sends it again.
    console.warn(`[outside] an inbound email could not be taken in: ${(err as Error).message}`);
    res.status(500).json({ error: 'Could not take that in.' });
  }
});
