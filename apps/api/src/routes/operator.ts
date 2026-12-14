import { Router, type NextFunction, type Request, type Response } from 'express';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  WORKSPACE_ROLES,
  firmOf,
  reachesEveryProject,
  recordAuditEvent,
  sameEmail,
  soleFirm,
  wouldOrphanWorkspace,
  type Membership,
  type Tenant,
  type WorkspaceRole,
} from '@realytica/shared';
import { StoreConflict, store } from '../store';
import { principalOf } from '../auth/middleware';
import { isNamedOperator } from '../auth/operator';
import { membershipIdFor } from '../auth/membership-id';
import { changeFc } from '../fc/documents';
import { memoryStore } from '../memory';
import { phoneFor, setPersonPhone } from './members';
import { notePhoneChange } from '../phone-change';

/**
 * The firms on this deployment, for whoever runs it.
 *
 * GET  /firms                every firm, with its people and projects
 * POST /firms                add a firm and invite its first owner by email
 * POST /firms/:id/people     put a person in a firm with a role, by email
 * POST /projects/:id/move    move a project from its firm to another
 *
 * Only for an address named in `REALYTICA_OPERATORS`. A firm is otherwise
 * made only by the first sign-in on an empty deployment, so this is the one
 * way a second firm comes to exist. Its owner signs in with the invited
 * address and lands in the new firm, which starts empty: nothing of another
 * firm is listed, opened or counted for them. One address may be in several
 * firms, with a role in each; the web app's switcher says which one a
 * request acts in (`auth/middleware.ts`).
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
  const people = (store.data.memberships ?? []).filter((m) => m.tenantId === tenant.id);
  const projects = (store.data.projects ?? []).filter((p) => firmOf(p, store.data.tenants) === tenant.id);
  return {
    id: tenant.id,
    name: tenant.name,
    createdAt: tenant.createdAt,
    people: people.length,
    projects: projects.length,
    members: people
      .map((m) => ({ email: m.email, ...(m.name ? { name: m.name } : {}), role: m.role, signedIn: Boolean(m.subject) }))
      .sort((a, b) => a.email.localeCompare(b.email)),
    projectList: projects
      .map((p) => ({ id: p.id, name: p.name, reference: p.reference }))
      .sort((a, b) => a.reference.localeCompare(b.reference)),
  };
}

operatorRouter.get('/firms', async (_req, res) => {
  await store.syncIndex().catch(() => undefined);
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
  // project made on another instance a moment ago counts here too. Every one, or none: a project left unread here would
  // be left naming no firm, and with two firms it would be nobody's.
  await store.syncIndex({ force: true });
  try {
    await store.pullEvery();
  } catch (err) {
    console.warn(`[operator] a firm was not added: not every project could be read: ${(err as Error).message}`);
    res.status(503).json({ error: 'Not every project could be read just now, and each must be named with its firm before a second firm is added. Nothing was changed. Try again in a minute.' });
    return;
  }
  const tenants = store.data.tenants ?? (store.data.tenants = []);
  const memberships = store.data.memberships ?? (store.data.memberships = []);
  if (tenants.some((t) => t.name.trim().toLowerCase() === name.toLowerCase())) {
    res.status(409).json({ error: 'A firm by that name is already on this deployment.' });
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
  // Read again: the save above may have taken in what another instance wrote, as a new list.
  const current = store.data.memberships ?? [];
  // The owner may already be in another firm: they are the same person, in one more firm, and switch between them.
  // Not their phone: a phone in another firm may have been written there by somebody else, and here it would answer
  // on WhatsApp as this firm's owner. They put it on themselves in this firm.
  const known = current.find((m) => sameEmail(m.email, ownerEmail));
  const owner: Membership = {
    id: membershipIdFor(tenant.id, ownerEmail),
    tenantId: tenant.id,
    email: known?.email ?? ownerEmail,
    ...(known?.name ? { name: known.name } : {}),
    role: 'owner',
    invitedBy: me.email,
    createdAt: at,
  };
  (store.data.tenants ??= []).push(tenant);
  (store.data.memberships ??= []).push(owner);
  await store.save();
  res.status(201).json({ firm: firmRow(tenant), owner: { email: owner.email, role: owner.role, signedIn: false, inOtherFirms: Boolean(known) } });
});

const personSchema = z.object({
  email: z.string().trim().email().max(254),
  role: z.enum(WORKSPACE_ROLES as [WorkspaceRole, ...WorkspaceRole[]]).default('staff'),
  phone: z.string().trim().max(40).optional(),
});

/**
 * Put a person in a firm with a role: somebody already in another firm, or
 * somebody new. Already in this one, their role there is changed, as long as
 * the firm keeps an owner. Their phone, if one is given, is checked against
 * the firm's other people, written, and logged, and they are told by email.
 * A phone they carry in another firm is not brought here: it may have been
 * written there by somebody else.
 */
operatorRouter.post('/firms/:id/people', async (req, res) => {
  const me = principalOf(req);
  const tenant = (store.data.tenants ?? []).find((t) => t.id === req.params.id);
  if (!tenant) {
    res.status(404).json({ error: 'No such firm on this deployment.' });
    return;
  }
  const parsed = personSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Give the email of the person and their role in the firm.' });
    return;
  }
  const { email, role } = parsed.data;
  const memberships = store.data.memberships ?? (store.data.memberships = []);
  const elsewhere = memberships.filter((m) => m.tenantId !== tenant.id && sameEmail(m.email, email));

  let phone: string | undefined;
  if (parsed.data.phone?.trim()) {
    const checked = phoneFor(tenant.id, email, parsed.data.phone);
    if (!checked.ok) {
      res.status(checked.status).json({ error: checked.error });
      return;
    }
    phone = checked.phone;
  }

  const held = memberships.find((m) => m.tenantId === tenant.id && sameEmail(m.email, email));
  if (held) {
    if (wouldOrphanWorkspace(memberships, tenant.id, held, role)) {
      res.status(409).json({ error: 'That is the firm\'s only owner. Make somebody else an owner first.' });
      return;
    }
    held.role = role;
    // A phone written here is theirs in this firm, on their membership and every grant they hold in it.
    const change = phone ? setPersonPhone(tenant.id, held.email, phone) : undefined;
    await store.save();
    if (change) notePhoneChange(change, me.email);
    res.json({ firm: tenant.id, email: held.email, role: held.role, ...(held.phone ? { phone: held.phone } : {}), signedIn: Boolean(held.subject), added: false });
    return;
  }
  const name = elsewhere.find((m) => m.name)?.name;
  const membership: Membership = {
    id: membershipIdFor(tenant.id, email),
    tenantId: tenant.id,
    email: elsewhere[0]?.email ?? email,
    ...(name ? { name } : {}),
    ...(phone ? { phone } : {}),
    role,
    invitedBy: me.email,
    createdAt: new Date().toISOString(),
  };
  memberships.push(membership);
  await store.save();
  if (phone) notePhoneChange({ tenantId: tenant.id, email: membership.email, after: phone }, me.email);
  res.status(201).json({ firm: tenant.id, email: membership.email, role, ...(phone ? { phone } : {}), signedIn: false, added: true, inOtherFirms: elsewhere.length > 0 });
});

const moveSchema = z.object({ toFirm: z.string().trim().min(1).max(80) });

/** Tell Field Companion's sync that a firm's snapshot is stale, whatever the hash says; it goes on the next run. */
async function syncDirty(tenantIds: string[]): Promise<void> {
  await changeFc('fc-links', (held) => {
    for (const link of held.links) if (tenantIds.includes(link.tenantId) && !link.endedAt) delete link.syncHash;
  });
}

/**
 * Write the people of a move that was not made back as they were. Judged by
 * the workspace document alone: a save refused on some other project still
 * wrote it.
 */
async function putPeopleBack(reference: string, fromName: string): Promise<void> {
  try {
    await store.save();
  } catch (err) {
    if (err instanceof StoreConflict && err.unwritten?.workspace === false) return;
    console.error(`[operator] the move of ${reference} failed and its grants may not have been put back in ${fromName}: ${(err as Error).message}`);
  }
}

/**
 * Move a project to another firm.
 *
 * The project is the new firm's from the next request on: listed, opened and
 * counted there, and nowhere in the old one. What hangs on it goes with it.
 * Its collaborator grants are the project's, so they move, and each holder
 * is put in the new firm as a collaborator where they are not in it already,
 * or the grant would open nothing. A grant's phone is the person's phone in
 * the new firm where they have one there; one written only in the old firm is
 * taken off and named in the answer, for the new firm to set. The team list is
 * kept as it is; the people on it who are not in the new firm are named in
 * the answer and on the project's trail, for the new firm to invite or take
 * off. What the project taught memory is the new firm's to recall, and no
 * longer the old one's. Both firms' Field Companion snapshots are sent again.
 */
operatorRouter.post('/projects/:id/move', async (req, res) => {
  const me = principalOf(req);
  const parsed = moveSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Say which firm the project goes to.' });
    return;
  }
  await store.syncIndex().catch(() => undefined);
  await store.syncProject(req.params.id, { force: true }).catch(() => undefined);
  const tenants = store.data.tenants ?? [];
  const project = (store.data.projects ?? []).find((p) => p.id === req.params.id);
  if (!project) {
    res.status(404).json({ error: 'No such project on this deployment.' });
    return;
  }
  const to = tenants.find((t) => t.id === parsed.data.toFirm);
  if (!to) {
    res.status(404).json({ error: 'No such firm on this deployment.' });
    return;
  }
  const from = firmOf(project, tenants);
  if (from === to.id) {
    res.status(409).json({ error: `That project is already ${to.name}'s.` });
    return;
  }
  const fromName = tenants.find((t) => t.id === from)?.name ?? from ?? 'no firm';
  const memberships = store.data.memberships ?? (store.data.memberships = []);
  const grants = (store.data.grants ?? []).filter((g) => g.tenantId === from && g.projectId === project.id);
  const now = new Date().toISOString();

  // Only the rows the move touches, by id, as they were: a save replaces the rows it reads back, so they are found again by id.
  const grantsWere = grants.map((grant) => ({ id: grant.id, tenantId: grant.tenantId, phone: grant.phone }));
  const membersAdded: string[] = [];
  const undoPeople = (): void => {
    for (const was of grantsWere) {
      const grant = (store.data.grants ?? []).find((held) => held.id === was.id);
      if (!grant) continue;
      grant.tenantId = was.tenantId;
      if (was.phone) grant.phone = was.phone;
      else delete grant.phone;
    }
    if (membersAdded.length) store.data.memberships = (store.data.memberships ?? []).filter((m) => !(m.tenantId === to.id && m.id && membersAdded.includes(m.id)));
  };

  const addedAsCollaborators: string[] = [];
  const phonesTakenOff: string[] = [];
  for (const grant of grants) {
    grant.tenantId = to.id;
    let member = memberships.find((m) => m.tenantId === to.id && sameEmail(m.email, grant.email));
    if (!member) {
      member = { id: membershipIdFor(to.id, grant.email), tenantId: to.id, email: grant.email, role: 'collaborator', invitedBy: me.email, createdAt: now };
      memberships.push(member);
      membersAdded.push(member.id!);
      addedAsCollaborators.push(grant.email);
    }
    if (!grant.phone) continue;
    // The person's phone in the new firm is the one their grant carries there. A phone written in the old firm is not
    // brought: it may have been put there by somebody else, and in the new firm it would answer as this person.
    if (member.phone) grant.phone = member.phone;
    else {
      delete grant.phone;
      phonesTakenOff.push(grant.email);
    }
  }

  const inFirm = (email: string) =>
    memberships.some((m) => m.tenantId === to.id && sameEmail(m.email, email) && reachesEveryProject(m.role))
    || (store.data.grants ?? []).some((g) => g.tenantId === to.id && g.projectId === project.id && sameEmail(g.email, email));
  const teamNotInFirm = (project.team ?? []).map((t) => t.email).filter((email) => !inFirm(email));

  /*
   * The people first, then the project. Written the other way round, a
   * project stored under the new firm with its grants still the old firm's
   * (the workspace write failing after the project's) shut its collaborators
   * out. People written first and the project not, the people are put back.
   */
  if (grants.length) {
    try {
      await store.save();
    } catch (err) {
      undoPeople();
      // Refused on the workspace document itself: the people were not written, and putting them back here is enough.
      // Refused on anything else (another project, or storage failing on one), the workspace was written, people and
      // all, under the new firm while the project is still the old firm's: they are written back.
      const peopleWritten = !(err instanceof StoreConflict && err.unwritten?.workspace === true);
      if (peopleWritten) await putPeopleBack(project.reference, fromName);
      if (err instanceof StoreConflict) {
        res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
  }

  const tenantWas = project.tenantId;
  project.tenantId = to.id;
  recordAuditEvent(project, {
    actor: me.email,
    action: 'project_moved',
    entityType: 'project',
    entityId: project.id,
    oldValue: fromName,
    newValue: to.name,
    reason: teamNotInFirm.length
      ? `Moved by whoever runs the deployment. On the team but not in ${to.name}: ${teamNotInFirm.join(', ')}.`
      : 'Moved by whoever runs the deployment.',
    at: now,
  });
  const line = project.audit.at(-1)!.id;
  const movedAt = project.updatedAt;
  try {
    await store.save();
  } catch (err) {
    // Written all the same (refused on something else): storage holds the project under the new firm, with this move's line.
    const stored = await store.storedProject(project.id).catch(() => undefined);
    const landed = stored?.tenantId === to.id && stored.audit.some((held) => held.id === line);
    if (!landed) {
      // Not written: the held copy is put back to the stored one (every other line of its trail kept), and so are the
      // people. Where another request has changed the project since, the stored copy would drop that change: the move
      // alone is taken off it instead, its firm and its line, so no later save writes it under the new firm.
      const reverted = await store.revert(project.id, movedAt).catch(() => false);
      if (!reverted) {
        if (project.tenantId === to.id) {
          if (tenantWas === undefined) delete project.tenantId;
          else project.tenantId = tenantWas;
        }
        project.audit = project.audit.filter((held) => held.id !== line);
      }
      undoPeople();
      if (grants.length) await putPeopleBack(project.reference, fromName);
      if (err instanceof StoreConflict) {
        res.status(409).json({ error: err.message });
        return;
      }
      throw err;
    }
    console.warn(`[operator] ${project.reference} was moved; the save was refused elsewhere: ${(err as Error).message}`);
  }
  // What the project taught memory goes with it: recalled by the firm it is now in, and no longer by the one it left.
  await memoryStore.retag([project.id], to.id).catch((err: Error) => console.warn(`[operator] could not move what ${project.reference} taught memory to ${to.name}: ${err.message}`));
  await syncDirty([from, to.id].filter((id): id is string => Boolean(id))).catch((err: Error) => console.warn(`[operator] could not mark Field Companion sync stale: ${err.message}`));
  console.log(`[operator] ${me.email} moved ${project.reference} from ${fromName} to ${to.name}`);
  res.json({
    project: { id: project.id, name: project.name, reference: project.reference, firm: to.id },
    from: from ?? null,
    to: to.id,
    grantsMoved: grants.length,
    addedAsCollaborators,
    phonesTakenOff,
    teamNotInFirm,
  });
});
