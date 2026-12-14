import express from 'express';
import path from 'node:path';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { ErrorRequestHandler, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import multer from 'multer';
import { ENGINE_VERSION } from '@realytica/shared';
import { StoreConflict, store, initStore } from './store';
import { initPrompts } from './prompts';
import { initTelemetry } from './telemetry';
import { UPLOAD_LIMITS } from './uploads';
import { referenceRouter } from './routes/reference';
import { librariesRouter, projectsRouter } from './routes/projects';
import { projectMemoryRouter } from './routes/project-memory';
import { reviewLibraryRouter, reviewTableRouter } from './routes/review-table';
import { reportDayRouter } from './routes/report-day';
import { outgoingRouter } from './routes/outgoing';
import { procurementRouter } from './routes/procurement';
import { templatesRouter } from './routes/templates';
import { agentsCapabilityRouter } from './routes/agents';
import { sourcesRouter } from './routes/knowledge';
import { telemetryRouter } from './routes/telemetry';
import { workRouter } from './routes/work';
import { tellRouter } from './routes/tell';
import { portfolioRouter } from './routes/portfolio';
import { analyticsRouter } from './routes/analytics';
import { flowsRouter } from './routes/flows';
import { promptsRouter } from './routes/prompts';
import { graphAdapter } from './graph';
import { graphAnsweredBy } from './graph/preview';
import { authenticate, authSettings, initAuth, needs } from './auth/middleware';
import { corsPolicy, rateLimits, securityHeaders } from './http/hardening';
import { routeAsyncErrors } from './http/async-errors';
import { reportOperators } from './auth/operator';
import { initCredentialSealing } from './flows/credentials';
import { automationsEnabled } from './flows/enabled';
import { membersRouter } from './routes/members';
import { operatorRouter } from './routes/operator';
import { deviceClaimRouter, devicesRouter } from './routes/devices';
import { cronRouter } from './routes/cron';
import { connectorRouter } from './routes/connector';
import { outsideHooksRouter, outsideRouter } from './routes/outside';
import { fcRouter } from './routes/fc';
import { fileSweepRouter } from './routes/file-sweep';
import { integrationsRouter } from './routes/integrations';
import { setupRouter } from './routes/setup';
import { firmFieldsRouter } from './routes/firm-fields';
import { withFirmFields } from './firm-fields';
import { reportSettingsRouter } from './routes/report-settings';

const here = path.dirname(fileURLToPath(import.meta.url));
import { readEnv } from '@realytica/agents';

/**
 * The Express app, fully configured but never listening.
 *
 * Split out of `index.ts` so the same app can be handed to Node's `http`
 * server for local dev (`index.ts`) and to a Vercel serverless function
 * (`/api/index.ts` at the repo root) without either entry point duplicating
 * route wiring. Nothing in this file may call `.listen()` — that stays the
 * job of whichever entry point imports `app` from here.
 */
export const app = express();
app.disable('x-powered-by');
/*
 * Trust the platform's proxy so `req.secure` and `req.ip` are the client's
 * facts rather than the load balancer's. Both the HSTS check and the rate
 * limiter's fallback key read them.
 */
app.set('trust proxy', 1);
app.use(securityHeaders());
routeAsyncErrors(app);
app.use(cors(corsPolicy()));
// What the email provider posts: ahead of the JSON reader, since it is checked by a signature over its bytes, and ahead of sign-in.
app.use('/api/outside/hooks', outsideHooksRouter);
// Field Companion asking for a person: signed over its bytes too, by the firm's link, and never signed in.
app.use('/api/fc', fcRouter);
app.use(express.json({ limit: '2mb' }));

/*
 * Throttles, built once at module load so their counters live as long as the
 * instance does. See `./http/hardening.ts` for what they can and cannot do —
 * in short, they stop one client hammering one instance, and a distributed
 * attacker is still the platform's problem.
 */
const limits = rateLimits();

// One line per request: method, path, status, duration.
app.use((req: Request, res: Response, next: NextFunction) => {
  const start = Date.now();
  res.on('finish', () => {
    const durationMs = Date.now() - start;
    console.log(`${req.method} ${req.originalUrl} ${res.statusCode} ${durationMs}ms`);
  });
  next();
});

/**
 * Health is the one route outside the gate.
 *
 * A load balancer has no token, and a client needs to know the upload limits
 * before it can sign in. It reports the auth mode so the web app knows which
 * provider to offer — and nothing else about the deployment.
 */
app.get('/api/health', (_req, res) => {
  // `upload` describes what this deployment can accept, which differs between
  // a server and a serverless platform with its own request-body cap. The
  // client reads it here so it can reject or split an upload before sending,
  // rather than finding out from a failed request.
  res.json({
    status: 'ok',
    version: ENGINE_VERSION,
    projects: store.data.projects?.length ?? 0,
    // A preview keeps no graph and reads the live registers instead.
    graph: graphAnsweredBy(graphAdapter),
    upload: UPLOAD_LIMITS,
    auth: { mode: authSettings().mode },
  });
});

/*
 * Serverless runs several instances, each holding the store it loaded at its
 * own boot. Before a request is served, take what the others have written
 * since: the workspace first — who belongs is what the gate below reads —
 * then the one project the request is about. See `store.syncIndex` and
 * `store.syncProject`. A failed sync serves what this instance holds.
 */
app.use('/api', (_req: Request, _res: Response, next: NextFunction) => {
  void store.syncIndex().then(() => next(), () => next());
});
app.use('/api/projects/:projectId', (req: Request, _res: Response, next: NextFunction) => {
  void store.syncProject(req.params.projectId ?? '').then(() => next(), () => next());
});

/*
 * Everything below is authenticated.
 *
 * Mounted once, above the routers, rather than per route: a route added later
 * inherits the gate instead of being born unguarded, which is exactly how an
 * endpoint ends up public by accident.
 */
app.use('/api/devices/claim', limits.pairing, deviceClaimRouter);
// The daily timer is the platform calling, not a person: it carries its own secret instead of a sign-in.
app.use('/api/cron', cronRouter);
// What an API key reads (`/api/v1`), a key refused everywhere else, and the firm's Integrations page behind its own sign-in check.
app.use('/api', integrationsRouter);
app.use('/api', authenticate);

/*
 * Then the throttle, below the gate rather than above it, so it counts a
 * person rather than an address — a NAT'd office would otherwise share one
 * budget and one runaway script would lock out the floor.
 */
app.use('/api', limits.api);
// The caller's firm's own fields are in force before anything reads a project's fields.
app.use('/api', withFirmFields);

/*
 * Reference data and the libraries are read-only and the same for everybody;
 * the project routes carry their own method gate. Telemetry is model spend and
 * prompts are what the agents are told to do — both are the workspace's
 * business rather than any member's, so both sit behind `admin`.
 */
app.use('/api/reference', needs('read'), referenceRouter);
// The workspace's saved asks and playbooks: its own people's, with their own guard.
app.use('/api/libraries/review', reviewLibraryRouter);
app.use('/api/libraries', needs('read'), librariesRouter);
/*
 * A model call and an upload cost orders of magnitude more than a register
 * read, so they carry their own tighter budget on top of the general one. The
 * paths are listed rather than the router being wrapped wholesale: reading a
 * project must not be rationed at the rate of running an agent over it.
 */
app.use('/api/projects/:projectId/chat', limits.expensive);
// Every portal search is about twenty paid requests to the scraping vendor.
app.use('/api/projects/:projectId/comparables/search', limits.expensive);
app.use('/api/projects/:projectId/screen', limits.expensive);
// Reading the revenue map fans out to ten government layers; budgeted like a
// model call. Only the read: the picker's level lists under the same path
// are a handful of cached reads and must not spend that budget.
app.use('/api/projects/:projectId/gis-overlay/revenue', (req, res, next) =>
  req.method === 'POST' ? limits.expensive(req, res, next) : next(),
);
app.use('/api/projects/:projectId/ai/drafts', limits.expensive);
app.use('/api/projects/:projectId/photographs/read', limits.expensive);
app.use('/api/projects/:projectId/evidence', limits.upload);
// What the project's memory has been told: one read, with its own guard.
app.use('/api/projects/:projectId/memory', projectMemoryRouter);
// The review table: a run asks a model once a paper, so it is budgeted as a model call is.
app.use('/api/projects/:projectId/review/runs', limits.expensive);
app.use('/api/projects/:projectId/review', reviewTableRouter);
// What goes out: making a draft or asking for its body asks a model once, so those two are budgeted as a model call is.
app.use('/api/projects/:projectId/outgoing', (req, res, next) => (req.method === 'POST' && (req.path === '/' || req.path.endsWith('/write')) ? limits.expensive(req, res, next) : next()));
app.use('/api/projects/:projectId/outgoing', outgoingRouter);
// The folder kept elsewhere that a project takes its files from: the firm's own people's, with its own guard.
app.use('/api/projects/:projectId/connector', connectorRouter);
app.use('/api/projects/:projectId/report-day', reportDayRouter);
// Procurement › Tenders: bidders and what they quoted, with its own guard for a grant that does not name Procurement.
app.use('/api/projects/:projectId/procurement', procurementRouter);
// What the daily review suggested, for a lead or signer to accept or dismiss. It asks no model: the review runs on the timer.
app.use('/api/projects/:projectId/daily-review', fileSweepRouter);
app.use('/api/projects/:projectId/templates', (req, res, next) => (req.method === 'POST' ? limits.upload(req, res, next) : next()), templatesRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/outside', outsideRouter);
app.use('/api/agents', needs('read'), agentsCapabilityRouter);
app.use('/api/sources', needs('read'), sourcesRouter);
app.use('/api/telemetry', needs('admin'), telemetryRouter);
app.use('/api/prompts', needs('admin'), promptsRouter);
app.use('/api/work', workRouter);
app.use('/api/tell', tellRouter);
app.use('/api/portfolio', portfolioRouter);
app.use('/api/analytics', analyticsRouter);
app.use('/api/setup', setupRouter);
app.use('/api/firm-fields', firmFieldsRouter);
app.use('/api/law-watch', (await import('./routes/law-watch')).lawWatchRouter);
// A flow decides what the agents do and what they cost, so reading one is any
// member's business and changing one is the workspace's — the router carries
// that split per route rather than being gated wholesale here.
if (automationsEnabled()) {
  app.use('/api/flows/:flowId/run', limits.expensive);
  app.use('/api/flows', flowsRouter);
}
app.use('/api/members', membersRouter);
// The firms on the deployment, for whoever runs it (`REALYTICA_OPERATORS`).
app.use('/api/operator', operatorRouter);
app.use('/api/report-settings', reportSettingsRouter);
app.use('/api/devices', devicesRouter);

// 404 for any unmatched /api/* route.
app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'Not found' });
});

/*
 * Serve the built web app from this same process, when it exists.
 *
 * In development Vite serves the UI on its own port and proxies /api here. For
 * a deployment that split means two services to host and a CORS story to get
 * right; serving the build from here makes Realytica a single process on a
 * single port, which is the difference between a one-click deploy and an
 * afternoon of wiring.
 *
 * Mounted after the /api routes and their 404 so it can never shadow the API,
 * and skipped entirely when there is no build — a dev process keeps behaving
 * exactly as before.
 *
 * On Vercel the static build is served directly from the edge (see the repo
 * root `vercel.json`), so this branch never runs there — `apps/web/dist`
 * never ships inside the serverless function bundle. It stays here purely so
 * `pnpm build && pnpm start` continues to serve one process on one port.
 */
const webDistOverride = readEnv('WEB_DIST');
const WEB_DIST = webDistOverride ? path.resolve(webDistOverride) : path.resolve(here, '../../web/dist');

if (existsSync(path.join(WEB_DIST, 'index.html'))) {
  app.use(express.static(WEB_DIST, { index: false, maxAge: '1h' }));
  // SPA fallback: client-side routes like /cases/:id/valuation are not files,
  // so anything that is not an API call and not a real asset gets index.html.
  app.get('*', (_req, res) => {
    res.sendFile(path.join(WEB_DIST, 'index.html'));
  });
  console.log(`[boot] serving web build from ${WEB_DIST}`);
} else {
  console.log('[boot] no web build found — API only (run `pnpm build` to serve the UI from this process)');
}

/** What a person is told when their own project was written and a change elsewhere, made at the same moment, was not. */
export const SAVED_ELSEWHERE_REFUSED = 'Your change was saved. Something else changed at the same moment could not be. Reload to see where things stand; do not make yours again.';

/**
 * What a person is told when their own project was written and the workspace document was not: the project's part of
 * their change stands, and a part outside it (people, say) may not. Neither "saved" nor "make it again" would be true.
 */
export const SAVED_PROJECT_ONLY = 'Your change to this project was saved. Something outside the project, changed at the same moment, may not have been. Reload to see where things stand before you make any of it again.';

// Global error handler — must be declared with 4 params for Express to treat
// it as error-handling middleware.
const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof multer.MulterError) {
    res.status(400).json({ error: err.message });
    return;
  }
  console.error(err);
  // Already answered, or answering: nothing more can be said on this response.
  if (res.headersSent) {
    if (!res.writableEnded) res.end();
    return;
  }
  const status =
    typeof err === 'object' && err !== null && 'status' in err && typeof (err as { status: unknown }).status === 'number'
      ? (err as { status: number }).status
      : 500;
  // A save refused on another project or on the workspace, while this request's own project was written: the person's
  // change stands, and they are told so, not to make it again.
  const own = /^\/api\/projects\/([^/?]+)/.exec(req.originalUrl)?.[1];
  if (err instanceof StoreConflict && own && err.unwritten && !err.unwritten.workspace && err.wrote(decodeURIComponent(own))) {
    res.status(409).json({ error: SAVED_ELSEWHERE_REFUSED, saved: true });
    return;
  }
  // The workspace document refused while this request's own project was written by the same save: the person is not
  // told to make it again blind, which could make the project's part twice.
  if (err instanceof StoreConflict && own && err.unwritten?.workspace && err.written?.includes(decodeURIComponent(own))) {
    res.status(409).json({ error: SAVED_PROJECT_ONLY, projectSaved: true });
    return;
  }
  const message = err instanceof Error ? err.message : 'Internal server error';
  res.status(status).json({ error: message });
};
app.use(errorHandler);

/**
 * Async setup that must finish before `app` serves its first request:
 * loading the store via its `StorageAdapter` (filesystem locally, Vercel
 * Blob in a deployment with a Blob store attached — see `./storage/index.ts`),
 * and the prompt registry. Nothing is seeded: the sample engagements load
 * only when an admin asks for them.
 *
 * `index.ts` awaits this before calling `app.listen`; the Vercel function
 * entry (`/api/index.ts` at the repo root) awaits it once per cold start,
 * caching the promise so a burst of concurrent requests doesn't re-run it.
 */
export async function initApp(): Promise<void> {
  /*
   * First, before anything is loaded or served.
   *
   * A misconfiguration has to be a startup failure. The alternative — coming
   * up and deciding per request — is a deployment that boots green and serves
   * every project to anybody who finds the URL, which is precisely what this
   * codebase did until today.
   */
  const auth = initAuth();
  console.log(
    auth.mode === 'off'
      ? '[auth] OFF — every request is the local operator. Never run this on a shared URL.'
      : `[auth] ${auth.mode}: tokens must be issued for ${auth.verifier?.audience} by ${auth.verifier?.issuers.join(' or ')}`,
  );

  await initStore();
  // Before the first request, on a server and on a cold serverless invocation
  // alike: until this runs the agent layer resolves every prompt to its
  // built-in, so an operator's edit would be silently ignored rather than
  // reported as unavailable.
  await initPrompts();
  // Must run before the first model call, or that call goes unrecorded.
  initTelemetry();
  // After the store, before the first flow run: what is on disk gets sealed,
  // and a deployment holding plaintext with no key is told so.
  if (automationsEnabled()) await initCredentialSealing();
  reportOperators(store.data.tenants?.length ?? 0);
  void import('./reference/shelf-cache')
    .then(({ ingestOpenReferences }) => ingestOpenReferences())
    .then((r) => console.log(`[shelf] open PDFs ingested=${r.fetched} skipped=${r.skipped} failed=${r.failed}`))
    .catch((err) => console.warn(`[shelf] ingest skipped: ${(err as Error).message}`));
  void import('./gis/civic-cache')
    .then(({ ingestCivicLayers }) => ingestCivicLayers())
    .then((r) => console.log(`[gis] civic layers lakes=${r.lakes} wards=${r.wards} withdrawnSheets=${r.sheets}${r.errors.length ? ` errors=${r.errors.join('; ')}` : ''}`))
    .catch((err) => console.warn(`[gis] civic ingest skipped: ${(err as Error).message}`));
}
