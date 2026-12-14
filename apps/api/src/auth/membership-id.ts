import { createHash } from 'node:crypto';
import type { Membership } from '@realytica/shared';

/**
 * A membership's id, worked out from the firm and the address the row was
 * written against.
 *
 * Worked out rather than drawn at random so that two instances that each
 * read a row without one give it the same id: another system names a person
 * by it (Field Companion's `m:<id>`), and a name that differed by instance
 * would name nobody. Once written on the row it is the row's, whatever
 * happens to the address later.
 */
export function membershipIdFor(tenantId: string, email: string): string {
  return `mem_${createHash('sha256').update(`${tenantId}\n${email.trim().toLowerCase()}`).digest('hex').slice(0, 20)}`;
}

/** The id a membership goes by: its own, or the one worked out for it. */
export function membershipIdOf(membership: Pick<Membership, 'id' | 'tenantId' | 'email'>): string {
  return membership.id ?? membershipIdFor(membership.tenantId, membership.email);
}
