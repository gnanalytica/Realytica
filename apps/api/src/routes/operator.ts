import { Router, type NextFunction, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { sameEmail, soleFirm, type Membership, type Tenant } from '@realytica/shared';
import { store } from '../store';
import { principalOf } from '../auth/middleware';
import { isNamedOperator } from '../auth/operator';
import { membershipIdFor } from '../auth/membership-id';

/**
 * The firms on this deployment, for whoever runs it.
 *
 * GET  /firms    every firm, with how many people and projects it has
 * POST /firms    add a firm and invite its first owner by email
 *
 * Only for an address named in `REALYTICA_OPERATORS`. A firm is otherwise
 * made only by the first sign-in on an empty deployment, so this is the one
 * way a second firm comes to exist. Its owner signs in with the invited
 * address and lands in the new firm, which starts empty: nothing of another
 * firm is listed, opened or counted for them.
 *
 * Before the second firm is added, every project that names no firm is
 * given the one firm there is. Until then such a project is that firm's by
 * position (`soleFirm`), and with two firms there is no position to go by.
 */

export const operatorRouter = Router();

function namedOperator(req: Request, res: Response, next: NextFunction): void {
  if (isNamedOperator(principalOf(req))) {
    next();
    return;
  }
  // Answered as if nothing were here: whether the deployment has firms other than yours is not yours to learn.
  res.status(404).json({ error: 'Not found' });
}

operatorRouter.use(namedOperator);

function firmRow(tenant: Tenant) {
  return {
    id: tenant.id,
    name: tenant.name,
    createdAt: tenant.createdAt,
    people: (store.data.memberships ?? []).filter((m) => m.tenantId === tenant.id).length,
    projects: (store.data.projects ?? []).filter((p) => p.tenantId === tenant.id).length,
  };
}

operatorRouter.get('/firms', (_req, res) => {
  res.json({ firms: (store.data.tenants ?? []).map(firmRow) });
});

const createSchema = z.object({
  name: z.string().trim().min(2).max(80),
  ownerEmail: z.string().trim().email().max(254),
});

operatorRouter.post('/firms', async (req, res) => {
  const me = principalOf(req);
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Give the firm a name and the email of its first owner.' });
    return;
  }
  const { name, ownerEmail } = parsed.data;
  // The workspace and every project as storage holds them now, read before anything below is: a firm, a member or a
  // project made on another instance a moment ago counts here too.
  await store.syncIndex({ force: true });
  await Promise.all((store.data.projects ?? []).map((project) => store.syncProject(project.id, { force: true })));
  const tenants = store.data.tenants ?? (store.data.tenants = []);
  const memberships = store.data.memberships ?? (store.data.memberships = []);
  if (tenants.some((t) => t.name.trim().toLowerCase() === name.toLowerCase())) {
    res.status(409).json({ error: 'A firm by that name is already on this deployment.' });
    return;
  }
  // One address, one firm: sign-in finds a person's membership by address across every firm, so a second would never be reached.
  if (memberships.some((m) => sameEmail(m.email, ownerEmail))) {
    res.status(409).json({ error: 'That address is already in a firm on this deployment. Invite a different address.' });
    return;
  }

  // Every project that names no firm is the one firm's, written down before a second firm makes that ambiguous.
  const first = soleFirm(tenants);
  if (first) {
    const now = new Date().toISOString();
    for (const project of store.data.projects ?? []) {
      if (project.tenantId) continue;
      project.tenantId = first;
      project.migrations = [...new Set([...(project.migrations ?? []), 'firm-named'])];
      project.updatedAt = now;
    }
    await store.save();
  }

  const at = new Date().toISOString();
  const tenant: Tenant = { id: `tnt_${randomUUID().replace(/-/g, '').slice(0, 20)}`, name, createdAt: at };
  const owner: Membership = { id: membershipIdFor(tenant.id, ownerEmail), tenantId: tenant.id, email: ownerEmail, role: 'owner', invitedBy: me.email, createdAt: at };
  // Read again: the save above may have taken in what another instance wrote, as a new list.
  (store.data.tenants ??= []).push(tenant);
  (store.data.memberships ??= []).push(owner);
  await store.save();
  res.status(201).json({ firm: firmRow(tenant), owner: { email: owner.email, role: owner.role, signedIn: false } });
});
