/**
 * People as Field Companion knows them: by phone, and by a reference.
 *
 * A person is an address in a firm (`phone.ts`): the same person may hold a
 * membership and grants on several projects, all carrying one phone. Field
 * Companion names each person by one reference:
 *
 * - `m:<membershipId>` for a member of the firm (owner, manager, staff or
 *   viewer), and for a collaborator who holds no grant with a phone;
 * - `g:<grantId>` for a collaborator, by the earliest grant of theirs that
 *   carries the phone, live or ended: a grant that ends is kept on record, so
 *   the reference stays the same while their other grants come and go.
 *
 * A `g:` reference is the person's, not the grant's: what they reach is every
 * project their live grants open, the same as when they sign in. A reference
 * is accepted only while the record it names is in the linked firm and still
 * carries the phone the call says, and while the person is a member of the
 * firm: somebody taken out of it is turned away here as on the web, whatever
 * grants they still hold. A grant of theirs that has ended still names them,
 * as it did before it ended.
 */

import {
  decidesIn,
  grantHasExpired,
  projectView,
  reachesEveryProject,
  sameEmail,
  soleFirm,
  type DdProject,
  type MayDecide,
  type Membership,
  type Principal,
  type ProjectGrant,
  type WorkspaceRole,
} from '@realytica/shared';
import { membershipIdOf } from '../auth/membership-id';
import { store } from '../store';

export interface FcPerson {
  ref: string;
  tenantId: string;
  email: string;
  name?: string;
  phone: string;
  firmRole: WorkspaceRole;
  professionalRole: string | null;
  membership?: Membership;
  /** Their live grants in the firm, earliest first. */
  grants: ProjectGrant[];
}

const fold = (email: string): string => email.trim().toLowerCase();

/** Every grant in the firm, live or ended, earliest first. */
function grantsOf(tenantId: string): ProjectGrant[] {
  return (store.data.grants ?? []).filter((grant) => grant.tenantId === tenantId).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

/** Every person in the firm who carries a phone, each once, with their reference. */
export function firmPeople(tenantId: string, now = new Date()): FcPerson[] {
  const members = (store.data.memberships ?? []).filter((member) => member.tenantId === tenantId);
  const every = grantsOf(tenantId);
  const grants = every.filter((grant) => !grantHasExpired(grant, now));
  const emails = new Set([...members, ...grants].map((row) => fold(row.email)));
  const out: FcPerson[] = [];
  for (const key of emails) {
    const membership = members.find((member) => fold(member.email) === key);
    // Out of the firm is out of Field Companion too: the web turns away anybody with no membership, whatever grants they still hold.
    if (!membership) continue;
    const held = grants.filter((grant) => fold(grant.email) === key);
    const firmRole: WorkspaceRole = membership.role;
    // Named by the earliest grant with a phone, ended ones included, so the reference outlives that grant. The phone itself is read off a live one.
    const live = held.find((grant) => grant.phone);
    const withPhone = live ? every.find((grant) => fold(grant.email) === key && grant.phone === live.phone) : undefined;
    const memberRef = membership.phone && (firmRole !== 'collaborator' || !withPhone);
    const phone = memberRef ? membership.phone : live?.phone;
    if (!phone) continue;
    out.push({
      ref: memberRef ? `m:${membershipIdOf(membership)}` : `g:${withPhone!.id}`,
      tenantId,
      email: membership.email,
      ...(membership.name ? { name: membership.name } : {}),
      phone,
      firmRole,
      professionalRole: held.find((grant) => grant.professionalRole)?.professionalRole ?? null,
      membership,
      grants: held,
    });
  }
  return out;
}

/** The people in the firm who carry this phone: none, one, or (a firm that let two share it) several. */
export function peopleByPhone(tenantId: string, phone: string, now = new Date()): FcPerson[] {
  return firmPeople(tenantId, now).filter((person) => person.phone === phone || person.membership?.phone === phone || person.grants.some((grant) => grant.phone === phone));
}

/**
 * The person a reference names, while it names one: in this firm, live, and
 * carrying this phone on the record it names. Anything else is nobody.
 */
export function personByRef(tenantId: string, ref: string, phone: string, now = new Date()): FcPerson | undefined {
  const [kind, id] = [ref.slice(0, 2), ref.slice(2)];
  if (!id || (kind !== 'm:' && kind !== 'g:')) return undefined;
  const people = firmPeople(tenantId, now);
  if (kind === 'm:') {
    const membership = (store.data.memberships ?? []).find((member) => member.tenantId === tenantId && membershipIdOf(member) === id);
    if (!membership || membership.phone !== phone) return undefined;
    return people.find((person) => sameEmail(person.email, membership.email));
  }
  // A grant of theirs that has ended still names them: what they reach is worked out from their live grants all the same.
  const grant = grantsOf(tenantId).find((held) => held.id === id);
  if (!grant || grant.phone !== phone) return undefined;
  return people.find((person) => sameEmail(person.email, grant.email) && person.phone === phone);
}

/** The principal a person acts as on a call from Field Companion. */
export function fcPrincipal(person: FcPerson): Principal {
  return {
    subject: person.membership?.subject ?? `fc:${person.ref}`,
    email: person.email,
    ...(person.name ? { name: person.name } : {}),
    tenantId: person.tenantId,
    role: person.firmRole,
    via: 'fc',
    ref: person.ref,
  };
}

/** The firm's projects, every one: a project that names no firm is the only firm's. */
export function firmProjects(tenantId: string): DdProject[] {
  const sole = soleFirm(store.data.tenants);
  return (store.data.projects ?? []).filter((project) => (project.tenantId ?? sole) === tenantId);
}

/** The ids of the projects this person may open: every one of the firm's for its own people, else those their live grants name. */
export function projectIdsOf(person: FcPerson): string[] {
  const all = firmProjects(person.tenantId);
  if (reachesEveryProject(person.firmRole)) return all.map((project) => project.id);
  const granted = new Set(person.grants.map((grant) => grant.projectId));
  return all.filter((project) => granted.has(project.id)).map((project) => project.id);
}

/**
 * A person's own copy of a project, as the web app cuts it for them
 * (`projectView`): whole for the firm's own people, cut to the grant for
 * somebody working from one. Undefined where they may not open it.
 */
export function seatOf(person: FcPerson, project: DdProject, now = new Date()): { view: DdProject; complete: boolean; grant?: ProjectGrant } | undefined {
  const sole = soleFirm(store.data.tenants);
  if ((project.tenantId ?? sole) !== person.tenantId) return undefined;
  if (reachesEveryProject(person.firmRole)) {
    const view = projectView(project, { kind: 'full' });
    return { view: view.project, complete: view.complete };
  }
  const grant = (store.data.grants ?? []).find((held) => held.tenantId === person.tenantId && held.projectId === project.id && sameEmail(held.email, person.email) && !grantHasExpired(held, now));
  if (!grant) return undefined;
  const view = projectView(project, { kind: 'granted', grant, email: person.email });
  return { view: view.project, complete: view.complete, grant };
}

/**
 * The firm's projects as storage has them now, for a read across them: the
 * index for who is in the firm, and each project's own document, throttled
 * as the web's reads are. Never throws; what cannot be read is read as held.
 */
export async function freshFirm(tenantId: string): Promise<void> {
  await store.syncIndex().catch(() => undefined);
  await Promise.all(firmProjects(tenantId).map((project) => store.syncProject(project.id).catch(() => undefined)));
}

/**
 * Whether a person may change anything on a project, as the web's write
 * gate has it (`assertMayWrite`, `needs('write')`): not a viewer of the firm,
 * and for somebody working from a grant, a contributor's grant. A stale team
 * list that still names them a lead does not make them one.
 */
export function mayWriteOn(person: FcPerson, seat: { complete: boolean; grant?: ProjectGrant }): boolean {
  if (seat.complete) return person.firmRole !== 'viewer';
  return seat.grant?.role === 'contributor';
}

const DECIDES_NOTHING: MayDecide = Object.assign(() => false, {});

/** Where on a project a person may accept a suggestion: nowhere for somebody who may write nothing there. */
export function decidesOn(person: FcPerson, project: DdProject, seat: { complete: boolean; grant?: ProjectGrant }): MayDecide {
  return mayWriteOn(person, seat) ? decidesIn(project, { email: person.email, workspaceRole: person.firmRole }) : DECIDES_NOTHING;
}
