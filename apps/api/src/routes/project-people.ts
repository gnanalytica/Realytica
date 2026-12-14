import { Router } from 'express';
import { z } from 'zod';
import {
  GRANT_AREAS,
  PROJECT_ROLES,
  SCOPE_KEYS,
  can,
  createProjectGrant,
  grantHasExpired,
  patchProjectGrant,
  sameEmail,
  type GrantArea,
  type Membership,
  type ProjectRole,
  type ScopeKey,
} from '@realytica/shared';
import { randomUUID } from 'node:crypto';
import { store } from '../store';
import { membershipIdFor } from '../auth/membership-id';
import { needs, principalOf } from '../auth/middleware';
import { phoneFor, setPersonPhone } from './members';
import { notePhoneChange, type PhoneChange } from '../phone-change';

/**
 * Who is on this project, and how much of it they get.
 *
 * Staffing a site is the developer's job, so this is admin-only and mounted
 * under the project rather than beside the workspace member list: the question
 * "who is on the Whitefield file" is asked while looking at the Whitefield
 * file, not on a settings screen two clicks away.
 *
 * A grant is written against an address, exactly as an invite is, so a site
 * can be staffed before the contractor has ever signed in. Adding somebody who
 * is not yet in the workspace invites them as a collaborator in the same
 * motion — the alternative is two screens and a step everybody forgets, and a
 * collaborator with no grant can see nothing anyway.
 */

export const projectPeopleRouter = Router({ mergeParams: true });

const scopeSchema = z.enum(SCOPE_KEYS as [ScopeKey, ...ScopeKey[]]);
const areaSchema = z.enum(GRANT_AREAS as [GrantArea, ...GrantArea[]]);
const roleSchema = z.enum(PROJECT_ROLES as [ProjectRole, ...ProjectRole[]]);

const reachSchema = z.object({
  role: roleSchema.optional(),
  allAssessments: z.boolean().optional(),
  assessmentIds: z.array(z.string()).max(200).optional(),
  allScopes: z.boolean().optional(),
  scopeKeys: z.array(scopeSchema).max(64).optional(),
  areas: z.array(areaSchema).max(16).optional(),
  expiresAt: z.string().datetime().or(z.literal('')).optional(),
  note: z.string().max(500).optional(),
  professionalRole: z.string().trim().max(80).optional(),
  /** The person's phone, put on their membership and every grant they hold in the firm. Empty or null takes it off. */
  phone: z.string().trim().max(40).nullable().optional(),
});

const addSchema = reachSchema.extend({ email: z.string().trim().email() });

function projectIdOf(req: { params: Record<string, string | undefined> }): string {
  return req.params.projectId ?? '';
}

function grants() {
  if (!store.data.grants) store.data.grants = [];
  return store.data.grants;
}

function members(tenantId: string): Membership[] {
  return (store.data.memberships ?? []).filter((m) => m.tenantId === tenantId);
}

projectPeopleRouter.get('/', needs('read'), (req, res) => {
  const me = principalOf(req);
  const projectId = projectIdOf(req);
  const roster = members(me.tenantId);
  // A phone is who answers as that person on WhatsApp: an admin sees every one, everybody else only their own (as `/members`).
  const seesPhone = (email: string) => can(me.role, 'admin') || sameEmail(email, me.email);
  res.json({
    people: grants()
      .filter((g) => g.tenantId === me.tenantId && g.projectId === projectId)
      .map(({ phone, ...g }) => ({
        ...g,
        ...(phone && seesPhone(g.email) ? { phone } : {}),
        // Whether the address has ever been claimed, so a grant that is not
        // working reads as "not signed in" rather than as silence.
        name: roster.find((m) => sameEmail(m.email, g.email))?.name,
        signedIn: Boolean(roster.find((m) => sameEmail(m.email, g.email))?.subject),
      }))
      .sort((a, b) => a.email.localeCompare(b.email)),
    // The staff who reach this project without a grant, so the panel can say
    // so rather than reading as though nobody is on the file.
    staff: roster
      .filter((m) => m.role !== 'collaborator')
      .map((m) => ({ email: m.email, name: m.name, ...(m.phone && seesPhone(m.email) ? { phone: m.phone } : {}), role: m.role }))
      .sort((a, b) => a.email.localeCompare(b.email)),
  });
});

projectPeopleRouter.post('/', needs('admin'), async (req, res) => {
  const me = principalOf(req);
  const projectId = projectIdOf(req);
  const parsed = addSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const { email, phone: written, ...reach } = parsed.data;
  const onProject = grants().find((g) => g.tenantId === me.tenantId && g.projectId === projectId && sameEmail(g.email, email));
  if (onProject && !grantHasExpired(onProject)) {
    res.status(409).json({ error: 'That address is already on this project.' });
    return;
  }
  const phone = written === undefined ? undefined : phoneFor(me.tenantId, email, written);
  if (phone && !phone.ok) {
    res.status(phone.status).json({ error: phone.error });
    return;
  }

  const existing = members(me.tenantId).find((m) => sameEmail(m.email, email));
  if (existing && existing.role !== 'collaborator') {
    // Staff already reach every project. Writing a grant for them would look
    // like it narrowed their access, and it would not.
    res.status(409).json({ error: `${existing.email} is workspace staff and already reaches every project.` });
    return;
  }
  if (!existing) {
    store.data.memberships ??= [];
    store.data.memberships.push({
      id: membershipIdFor(me.tenantId, email),
      tenantId: me.tenantId,
      email: email.trim(),
      role: 'collaborator',
      invitedBy: me.email,
      createdAt: new Date().toISOString(),
    });
  }

  // An ended grant (its holder taken out of the firm, say) is opened again in its place, under the same record, with
  // only what this request gives: nothing of the reach it had before comes back with it.
  const grant = createProjectGrant(
    { email, ...reach, expiresAt: reach.expiresAt || undefined },
    { id: onProject?.id ?? `grn_${randomUUID()}`, tenantId: me.tenantId, projectId, createdBy: me.email },
  );
  if (onProject) grants().splice(grants().indexOf(onProject), 1, grant);
  else grants().push(grant);
  // The phone is the person's, not this grant's: what was written goes on every record of theirs in the firm, and a
  // grant added without one carries the one they already have.
  const held = members(me.tenantId).find((m) => sameEmail(m.email, email))?.phone;
  const phoneChange = setPersonPhone(me.tenantId, email, phone ? phone.phone : held);
  await store.save();
  // The phone is who answers as this person on WhatsApp: a change to it is logged, and they are told.
  if (phoneChange) notePhoneChange(phoneChange, me.email);
  res.status(201).json(grant);
});

projectPeopleRouter.patch('/:grantId', needs('admin'), async (req, res) => {
  const me = principalOf(req);
  const parsed = reachSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const grant = grants().find(
    (g) => g.id === req.params.grantId && g.tenantId === me.tenantId && g.projectId === projectIdOf(req),
  );
  if (!grant) {
    res.status(404).json({ error: 'Nobody by that record is on this project.' });
    return;
  }
  const { phone: written, ...reach } = parsed.data;
  let phoneChange: PhoneChange | undefined;
  if (written !== undefined) {
    const phone = phoneFor(me.tenantId, grant.email, written);
    if (!phone.ok) {
      res.status(phone.status).json({ error: phone.error });
      return;
    }
    phoneChange = setPersonPhone(me.tenantId, grant.email, phone.phone);
  }
  patchProjectGrant(grant, { ...reach, expiresAt: reach.expiresAt });
  await store.save();
  if (phoneChange) notePhoneChange(phoneChange, me.email);
  res.json(grant);
});

projectPeopleRouter.delete('/:grantId', needs('admin'), async (req, res) => {
  const me = principalOf(req);
  const before = grants().length;
  store.data.grants = grants().filter(
    (g) => !(g.id === req.params.grantId && g.tenantId === me.tenantId && g.projectId === projectIdOf(req)),
  );
  if (store.data.grants.length === before) {
    res.status(404).json({ error: 'Nobody by that record is on this project.' });
    return;
  }
  // The membership stays. Taking somebody off one site is not throwing them
  // out of the workspace, and doing both from one button is how you lose the
  // contractor who is on three other files.
  await store.save();
  res.status(204).end();
});
