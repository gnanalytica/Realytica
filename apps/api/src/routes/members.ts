import { Router } from 'express';
import { z } from 'zod';
import {
  WORKSPACE_ROLES,
  can,
  grantHasExpired,
  membershipsFor,
  normalisePhone,
  phoneHeldByOther,
  sameEmail,
  setPhoneOf,
  wouldOrphanWorkspace,
  type Membership,
  type WorkspaceRole,
} from '@realytica/shared';
import { StoreConflict, store } from '../store';
import { needs, principalOf } from '../auth/middleware';
import { isNamedOperator, isOperator } from '../auth/operator';
import { membershipIdFor } from '../auth/membership-id';
import { notePhoneChange, type PhoneChange } from '../phone-change';

/**
 * Who is in this workspace, and what they may do.
 *
 * Reading the list is any member's business — knowing who else is on a file
 * is part of working on it. Their phones are not: a phone is who answers as
 * that person on WhatsApp, so only an admin reads them, and everybody else
 * their own. Changing it is an admin's, with one rule the
 * server keeps for everybody: a workspace must always have an owner, because
 * there is no way back into one that does not.
 */

export const membersRouter = Router();

function rows(tenantId: string): Membership[] {
  return (store.data.memberships ?? []).filter((m) => m.tenantId === tenantId);
}

const roleSchema = z.enum(WORKSPACE_ROLES as [WorkspaceRole, ...WorkspaceRole[]]);

/** A phone as typed: read into one shape by `normalisePhone`, and empty to take it off. */
const phoneSchema = z.string().trim().max(40);

const inviteSchema = z.object({
  email: z.string().trim().email(),
  role: roleSchema.default('staff'),
  phone: phoneSchema.optional(),
});

const patchSchema = z
  .object({ role: roleSchema.optional(), phone: phoneSchema.nullable().optional() })
  .refine((body) => body.role !== undefined || body.phone !== undefined, { message: 'Say the role or the phone to change.' });

export const PHONE_UNREADABLE = 'That is not a phone number. Write it with its country code, or as a 10-digit Indian number.';
export const PHONE_TAKEN = 'That phone is already on somebody else in this workspace. One phone is one person.';

/**
 * A phone as written, read for one person in one firm: the phone, nothing
 * to take it off, or why it cannot be theirs. `undefined` written is
 * "leave it as it is", and the caller does not call this.
 */
export function phoneFor(
  tenantId: string,
  email: string,
  written: string | null,
): { ok: true; phone: string | undefined } | { ok: false; status: 400 | 409; error: string } {
  if (written === null || !written.trim()) return { ok: true, phone: undefined };
  const phone = normalisePhone(written);
  if (!phone) return { ok: false, status: 400, error: PHONE_UNREADABLE };
  if (phoneHeldByOther({ memberships: store.data.memberships ?? [], grants: store.data.grants ?? [] }, tenantId, phone, email)) {
    return { ok: false, status: 409, error: PHONE_TAKEN };
  }
  return { ok: true, phone };
}

/**
 * Put a phone on a person, on their membership and every grant they hold in
 * the firm. Answers what changed, for `notePhoneChange` once it is saved, or
 * nothing where the phone was already that.
 */
export function setPersonPhone(tenantId: string, email: string, phone: string | undefined): PhoneChange | undefined {
  store.data.memberships ??= [];
  store.data.grants ??= [];
  const held = [...store.data.memberships, ...store.data.grants].filter((row) => row.tenantId === tenantId && sameEmail(row.email, email));
  const before = held.find((row) => row.phone)?.phone;
  const changed = setPhoneOf({ memberships: store.data.memberships, grants: store.data.grants }, tenantId, email, phone);
  return changed && before !== phone ? { tenantId, email, ...(before ? { before } : {}), ...(phone ? { after: phone } : {}) } : undefined;
}

membersRouter.get('/', needs('read'), (req, res) => {
  const me = principalOf(req);
  const seesPhones = can(me.role, 'admin');
  const tenant = (store.data.tenants ?? []).find((t) => t.id === me.tenantId);
  res.json({
    tenant: tenant ? { id: tenant.id, name: tenant.name, autoJoinDomain: tenant.autoJoinDomain } : null,
    // Whether this person runs the deployment, as opposed to a workspace in
    // it. Carried here because it is what every screen already asks for when
    // it asks who is signed in, and because the prompts page needs it to stop
    // offering an edit the server will refuse.
    // `runsDeployment` is narrower: named in REALYTICA_OPERATORS, the only
    // standing that may add a firm or move a project between firms.
    me: { ...me, operator: isOperator(me), runsDeployment: isNamedOperator(me) },
    // Every firm this person is in, for the switcher; the one acting is `tenant`.
    firms: membershipsFor(store.data.memberships ?? [], { subject: me.subject, email: me.email }).map((m) => ({
      id: m.tenantId,
      name: (store.data.tenants ?? []).find((t) => t.id === m.tenantId)?.name ?? m.tenantId,
      role: m.role,
    })),
    // A phone is who answers as that person on WhatsApp: an admin sees every one, everybody else only their own.
    members: rows(me.tenantId)
      .map((m) => ({
        email: m.email,
        name: m.name,
        ...(m.phone && (seesPhones || sameEmail(m.email, me.email)) ? { phone: m.phone } : {}),
        role: m.role,
        // Whether the invite has been taken up, without leaking the subject
        // itself — it is the identity provider's key, not ours to publish.
        signedIn: Boolean(m.subject),
        invitedBy: m.invitedBy,
        createdAt: m.createdAt,
        lastSeenAt: m.lastSeenAt,
      }))
      .sort((a, b) => a.email.localeCompare(b.email)),
  });
});

/** Who invites: their address, written as `invitedBy`, and their role in the firm. */
export interface Inviter {
  email: string;
  role: WorkspaceRole;
}

export interface InviteInput {
  email: string;
  role: WorkspaceRole;
  /** As typed; read by `phoneFor`. Empty or absent is no phone. */
  phone?: string;
  name?: string;
}

export type InviteResult =
  | { ok: true; membership: Membership }
  | { ok: false; reason: 'not_admin' | 'owner_only'; status: 403; error: string }
  | { ok: false; reason: 'already_in'; status: 409; error: string; existing: Membership }
  | { ok: false; reason: 'phone_unreadable'; status: 400; error: string }
  | { ok: false; reason: 'phone_taken'; status: 409; error: string };

export const NOT_ADMIN = 'Only an owner or a manager can invite somebody to this workspace.';
export const OWNER_ONLY = 'Only an owner can invite another owner.';
export const ALREADY_IN = 'That address is already in this workspace.';

/**
 * Put somebody in a workspace, as the inviter: the web's invite and Field
 * Companion's alike, so the two can never keep different rules. Saved, and a
 * phone written on them told, before it answers.
 */
export async function inviteMember(tenantId: string, inviter: Inviter, input: InviteInput): Promise<InviteResult> {
  if (!can(inviter.role, 'admin')) return { ok: false, reason: 'not_admin', status: 403, error: NOT_ADMIN };
  // Only an owner may mint another owner. An admin promoting somebody past
  // themselves is a privilege escalation with extra steps.
  if (input.role === 'owner' && inviter.role !== 'owner') return { ok: false, reason: 'owner_only', status: 403, error: OWNER_ONLY };
  const email = input.email.trim();
  const existing = rows(tenantId).find((m) => sameEmail(m.email, email));
  if (existing) return { ok: false, reason: 'already_in', status: 409, error: ALREADY_IN, existing };
  const phone = phoneFor(tenantId, email, input.phone ?? null);
  if (!phone.ok) {
    return phone.status === 400 ? { ok: false, reason: 'phone_unreadable', status: 400, error: phone.error } : { ok: false, reason: 'phone_taken', status: 409, error: phone.error };
  }
  const name = input.name?.trim();

  const membership: Membership = {
    id: membershipIdFor(tenantId, email),
    tenantId,
    email,
    ...(name ? { name } : {}),
    ...(phone.phone ? { phone: phone.phone } : {}),
    role: input.role,
    invitedBy: inviter.email,
    createdAt: new Date().toISOString(),
  };
  if (!store.data.memberships) store.data.memberships = [];
  store.data.memberships.push(membership);
  try {
    await store.save();
  } catch (err) {
    // Refused on the workspace document: the row was not written, and is not left here for a retry to find as done.
    if (err instanceof StoreConflict && err.unwritten?.workspace === true) store.data.memberships = (store.data.memberships ?? []).filter((m) => m !== membership);
    throw err;
  }
  // No invite is mailed: the invite is a row that the address can claim on its
  // next sign-in. Telling somebody they can sign in is a thing this product
  // does not need to own. A phone written on them is told, as any change to it is.
  if (membership.phone) notePhoneChange({ tenantId, email: membership.email, after: membership.phone }, inviter.email);
  return { ok: true, membership };
}

membersRouter.post('/', needs('admin'), async (req, res) => {
  const me = principalOf(req);
  const parsed = inviteSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const invited = await inviteMember(me.tenantId, { email: me.email, role: me.role }, parsed.data);
  if (!invited.ok) {
    res.status(invited.status).json({ error: invited.error });
    return;
  }
  const { membership } = invited;
  res.status(201).json({ email: membership.email, ...(membership.phone ? { phone: membership.phone } : {}), role: membership.role, signedIn: false });
});

membersRouter.patch('/:email', needs('admin'), async (req, res) => {
  const me = principalOf(req);
  const parsed = patchSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const all = store.data.memberships ?? [];
  const target = all.find((m) => m.tenantId === me.tenantId && sameEmail(m.email, req.params.email));
  if (!target) {
    res.status(404).json({ error: 'Nobody by that address is in this workspace.' });
    return;
  }
  const { role } = parsed.data;
  if (role === 'owner' && me.role !== 'owner') {
    res.status(403).json({ error: 'Only an owner can make somebody else an owner.' });
    return;
  }
  if (target.role === 'owner' && me.role !== 'owner') {
    res.status(403).json({ error: 'Only an owner can change an owner.' });
    return;
  }
  if (role && wouldOrphanWorkspace(all, me.tenantId, target, role)) {
    res.status(409).json({ error: 'This is the only owner. Make somebody else an owner first.' });
    return;
  }
  let phoneChange: PhoneChange | undefined;
  if (parsed.data.phone !== undefined) {
    const phone = phoneFor(me.tenantId, target.email, parsed.data.phone);
    if (!phone.ok) {
      res.status(phone.status).json({ error: phone.error });
      return;
    }
    phoneChange = setPersonPhone(me.tenantId, target.email, phone.phone);
  }
  if (role) target.role = role;
  await store.save();
  // The phone is who answers as this person on WhatsApp: a change to it is logged, and they are told.
  if (phoneChange) notePhoneChange(phoneChange, me.email);
  res.json({ email: target.email, ...(target.phone ? { phone: target.phone } : {}), role: target.role, signedIn: Boolean(target.subject) });
});

membersRouter.delete('/:email', needs('admin'), async (req, res) => {
  const me = principalOf(req);
  const all = store.data.memberships ?? [];
  const target = all.find((m) => m.tenantId === me.tenantId && sameEmail(m.email, req.params.email));
  if (!target) {
    res.status(404).json({ error: 'Nobody by that address is in this workspace.' });
    return;
  }
  if (target.role === 'owner' && me.role !== 'owner') {
    res.status(403).json({ error: 'Only an owner can remove an owner.' });
    return;
  }
  if (wouldOrphanWorkspace(all, me.tenantId, target, 'removed')) {
    res.status(409).json({ error: 'This is the only owner. Make somebody else an owner first.' });
    return;
  }
  store.data.memberships = all.filter((m) => m !== target);
  // Out of the firm is off its projects too. Each grant is ended, not deleted: it stays on record, as an ended grant does.
  const now = new Date();
  for (const grant of store.data.grants ?? []) {
    if (grant.tenantId === me.tenantId && sameEmail(grant.email, target.email) && !grantHasExpired(grant, now)) grant.expiresAt = now.toISOString();
  }
  await store.save();
  res.status(204).end();
});

/**
 * Open the workspace to a domain, or close it again.
 *
 * Owner-only, and never for a public mailbox provider: "anyone with a gmail
 * address may join" is not a workspace, it is a door left open.
 */
const PUBLIC_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'yahoo.com',
  'yahoo.co.in',
  'icloud.com',
  'proton.me',
  'protonmail.com',
  'rediffmail.com',
]);

const domainSchema = z.object({ autoJoinDomain: z.string().trim().toLowerCase().nullable() });

membersRouter.patch('/', needs('owner'), async (req, res) => {
  const me = principalOf(req);
  const parsed = domainSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Validation failed', details: parsed.error.flatten() });
    return;
  }
  const tenant = (store.data.tenants ?? []).find((t) => t.id === me.tenantId);
  if (!tenant) {
    res.status(404).json({ error: 'Workspace not found' });
    return;
  }
  const domain = parsed.data.autoJoinDomain;
  if (domain && PUBLIC_DOMAINS.has(domain)) {
    res.status(400).json({ error: `${domain} is a public mailbox provider. Invite people individually instead.` });
    return;
  }
  if (domain && !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain)) {
    res.status(400).json({ error: 'That is not a domain.' });
    return;
  }
  // One firm per domain: sign-in takes a stranger into the first firm that opened it, and the second would wait for nobody.
  if (domain && (store.data.tenants ?? []).some((other) => other.id !== tenant.id && (other.autoJoinDomain ?? '').toLowerCase() === domain)) {
    res.status(409).json({ error: 'Another firm on this deployment already takes people from that domain.' });
    return;
  }
  if (domain) tenant.autoJoinDomain = domain;
  else delete tenant.autoJoinDomain;
  await store.save();
  res.json({ id: tenant.id, name: tenant.name, autoJoinDomain: tenant.autoJoinDomain });
});
