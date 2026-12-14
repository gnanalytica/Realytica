import type { NextFunction, Request, Response } from 'express';
import { can, chooseMembership, membershipsFor, type Capability, type Membership, type Principal, type Tenant } from '@realytica/shared';
import { store } from '../store';
import { withPrincipal } from './current';
import { readAuthSettings, type AuthSettings } from './config';
import { membershipIdFor } from './membership-id';
import { NOT_YOUR_FIRM, resolvePrincipal } from './principal';
import { TokenRejected, verifyIdToken } from './verify';
import { DEVICE_TOKEN_PREFIX, deviceForToken, devicePrincipal, touchDevice, type DeviceRecord } from '../devices';

/**
 * The gate every API request goes through.
 *
 * Before this, `actorOf(req.body)` took the client's word for who was asking
 * and no route asked whether they were allowed to. Both halves are fixed here:
 * the actor comes from a verified token, and the token is resolved to a
 * membership in exactly one workspace.
 *
 * What a rejection says is deliberately thin. The log gets "expired" or
 * "issued for a different audience", because an operator needs to know which;
 * the client gets "Sign in again", because an attacker probing the difference
 * learns which of their guesses was closer.
 */

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      principal?: Principal;
      /** Set when the caller is a paired phone rather than a browser session. */
      device?: DeviceRecord;
    }
  }
}

let settings: AuthSettings | null = null;

/** Read once at boot so a misconfiguration is a startup failure, not a 500. */
export function initAuth(env: NodeJS.ProcessEnv = process.env): AuthSettings {
  settings = readAuthSettings(env);
  return settings;
}

export function authSettings(): AuthSettings {
  if (!settings) settings = readAuthSettings();
  return settings;
}

function workspace(): { tenants: Tenant[]; memberships: Membership[] } {
  if (!store.data.tenants) store.data.tenants = [];
  if (!store.data.memberships) store.data.memberships = [];
  return { tenants: store.data.tenants, memberships: store.data.memberships };
}

/**
 * The firm a browser asks to act in, for a person in more than one. The web
 * app sends the one chosen in its switcher; without it the person's first
 * firm is used. Read only for a signed-in person: a paired phone acts in the
 * firm it was paired in, and an API key in the firm that made it.
 */
export const FIRM_HEADER = 'x-realytica-firm';

function wantedFirm(req: Request): string | undefined {
  const raw = req.header(FIRM_HEADER)?.trim();
  return raw ? raw.slice(0, 80) : undefined;
}

/** A refusal of the firm asked for, marked so the web app knows to forget it and ask again without one. */
function refuseFirm(res: Response): void {
  res.setHeader('x-realytica-firm-refused', '1');
  res.status(403).json({ error: NOT_YOUR_FIRM });
}

function bearer(req: Request): string | undefined {
  const header = req.header('authorization') ?? req.header('Authorization');
  if (!header) return undefined;
  const [scheme, ...rest] = header.trim().split(/\s+/);
  if (!scheme || scheme.toLowerCase() !== 'bearer') return undefined;
  const token = rest.join('');
  return token || undefined;
}

/**
 * With auth off, every request is the same named local operator.
 *
 * A real membership is written for them so the rest of the system — tenant
 * scoping, roles, the members screen — runs down exactly the same path it will
 * in production. A dev-only bypass that skips tenancy is a dev-only bypass
 * that hides tenancy bugs until the day they matter.
 */
function localPrincipal(wanted: string | undefined): { principal: Principal; changed: boolean } | undefined {
  const ws = workspace();
  const local = authSettings().localPrincipal;
  const mine = membershipsFor(ws.memberships, { subject: local.subject, email: local.email });
  let membership = chooseMembership(mine, wanted);
  let changed = false;
  if (!membership && mine.length > 0) return undefined;
  for (const row of mine) {
    if (!row.subject) {
      row.subject = local.subject;
      changed = true;
    }
  }
  if (!membership) {
    let tenant = ws.tenants[0];
    if (!tenant) {
      tenant = { id: 'tnt_local', name: 'Local workspace', createdAt: new Date().toISOString() };
      ws.tenants.push(tenant);
    }
    membership = {
      id: membershipIdFor(tenant.id, local.email),
      tenantId: tenant.id,
      subject: local.subject,
      email: local.email,
      name: local.name,
      role: 'owner',
      createdAt: new Date().toISOString(),
    };
    ws.memberships.push(membership);
    changed = true;
  }
  return {
    changed,
    principal: {
      subject: local.subject,
      email: membership.email,
      name: membership.name,
      tenantId: membership.tenantId,
      role: membership.role,
    },
  };
}

export async function authenticate(req: Request, res: Response, next: NextFunction): Promise<void> {
  const config = authSettings();

  // A paired phone. Its token is its own, and reaches only the site routes —
  // with sign-in off too, so the site app is developed against the same rules
  // it runs under.
  const presented = bearer(req);
  if (presented?.startsWith(DEVICE_TOKEN_PREFIX)) {
    const device = deviceForToken(presented);
    const principal = device ? devicePrincipal(device) : undefined;
    if (!device || !principal) {
      res.status(401).json({ error: 'This phone is no longer paired. Pair it again from the web app.' });
      return;
    }
    if (!deviceMayReach(req)) {
      res.status(403).json({ error: 'The site app cannot do that. Use the web app.' });
      return;
    }
    req.principal = principal;
    req.device = device;
    if (touchDevice(device)) await store.save();
    withPrincipal(principal, next);
    return;
  }

  if (config.mode === 'off') {
    const local = localPrincipal(wantedFirm(req));
    if (!local) {
      refuseFirm(res);
      return;
    }
    const { principal, changed } = local;
    req.principal = principal;
    if (changed) await store.save();
    withPrincipal(principal, next);
    return;
  }

  const token = bearer(req);
  if (!token) {
    res.status(401).json({ error: 'Sign in to continue.' });
    return;
  }

  try {
    const verified = await verifyIdToken(token, config.verifier!);
    const resolved = resolvePrincipal(workspace(), verified, config, wantedFirm(req));
    if (!resolved.ok && resolved.firmRefused) {
      refuseFirm(res);
      return;
    }
    if (!resolved.ok) {
      // A 403 is about standing rather than identity, so its reason is safe to
      // return: it tells a real person what to do next and tells an attacker
      // only that their real account is not a member here.
      res.status(resolved.status).json({ error: resolved.reason });
      return;
    }
    req.principal = resolved.principal;
    if (resolved.changed) await store.save();
    // Everything downstream — including a model call six frames inside an
    // agent — runs with this principal in scope, so telemetry can be
    // attributed without every call site knowing a workspace exists.
    withPrincipal(resolved.principal, next);
  } catch (err) {
    if (err instanceof TokenRejected) {
      console.warn(`auth: rejected a token — ${err.message}`);
      res.status(401).json({ error: 'Sign in again.' });
      return;
    }
    next(err);
  }
}

/**
 * What a paired phone may reach: its own pairing, the projects list, and a
 * project's site record — milestones, the site log and its photographs. Paths
 * are matched under `/api`, as Express sees them after the mount.
 */
const DEVICE_ROUTES: ReadonlyArray<[string, RegExp]> = [
  ['GET', /^\/devices\/me$/],
  ['DELETE', /^\/devices\/me$/],
  ['POST', /^\/devices\/push-token$/],
  ['GET', /^\/projects$/],
  ['GET', /^\/projects\/[\w-]+\/site$/],
  ['POST', /^\/projects\/[\w-]+\/site-log$/],
  ['POST', /^\/projects\/[\w-]+\/site-log\/photos$/],
  ['GET', /^\/projects\/[\w-]+\/site-log\/[\w-]+\/photos\/\d+$/],
  ['GET', /^\/projects\/[\w-]+\/stations\/[\w-]+\/guide$/],
  ['PATCH', /^\/projects\/[\w-]+\/milestones\/[\w-]+$/],
  ['POST', /^\/projects\/[\w-]+\/alerts\/read$/],
];

function deviceMayReach(req: Request): boolean {
  const path = req.path.replace(/\/+$/, '');
  return DEVICE_ROUTES.some(([method, re]) => method === req.method && re.test(path));
}

/** The principal, or a throw. Routes past `authenticate` always have one. */
export function principalOf(req: Request): Principal {
  const principal = req.principal;
  if (!principal) throw new Error('Route reached without authentication');
  return principal;
}

/**
 * Gate a route on a capability.
 *
 * Mounted per router rather than per handler wherever a whole router shares a
 * level, so a route added later inherits the gate instead of being born
 * unguarded — which is the failure mode of per-handler checks.
 */
export function needs(capability: Capability) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const principal = req.principal;
    if (!principal) {
      res.status(401).json({ error: 'Sign in to continue.' });
      return;
    }
    if (!can(principal.role, capability)) {
      res.status(403).json({ error: `Your role (${principal.role}) cannot do that.` });
      return;
    }
    next();
  };
}
