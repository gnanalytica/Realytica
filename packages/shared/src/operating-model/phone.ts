/**
 * A person's phone, in one shape.
 *
 * People are found by phone when they write from WhatsApp through Field
 * Companion, so a phone is kept as E.164: a `+`, the country code and the
 * number, digits only. What a person types is read into that shape here and
 * nowhere else: spaces, dashes, dots and brackets go; a ten-digit Indian
 * number, with or without its leading 0 or its 91, gains +91; `00` before a
 * country code is the same as `+`.
 *
 * One phone names at most one person in a firm. A person is an address: the
 * same person can hold a membership and a grant on each of several projects,
 * and all of them carry the same phone.
 */

import type { Membership } from './tenancy';
import type { ProjectGrant } from './project-access';

/** The phone in E.164 (`+` and 8 to 15 digits), or nothing when what was written is not a phone. */
export function normalisePhone(written: string | null | undefined): string | undefined {
  const text = (written ?? '').trim();
  if (!text) return undefined;
  // Only digits, a leading plus, and the separators people type between groups.
  if (!/^\+?[0-9][0-9 ().\-/]*$/.test(text)) return undefined;
  const plus = text.startsWith('+');
  let digits = text.replace(/\D+/g, '');
  if (!plus && digits.startsWith('00')) return international(digits.slice(2));
  if (plus) return international(digits);
  // Written without a country code: read as Indian.
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 10 && !digits.startsWith('0')) return `+91${digits}`;
  return undefined;
}

function international(digits: string): string | undefined {
  if (digits.length < 8 || digits.length > 15 || digits.startsWith('0')) return undefined;
  // India's numbers are ten digits after the 91.
  if (digits.startsWith('91') && digits.length !== 12) return undefined;
  return `+${digits}`;
}

/** Whether a stored value is already a phone in the one shape. */
export function isE164(phone: unknown): phone is string {
  return typeof phone === 'string' && /^\+[1-9][0-9]{7,14}$/.test(phone);
}

const fold = (email: string): string => email.trim().toLowerCase();

/** The address of the person in this firm who holds this phone, other than `email`, or nothing. */
export function phoneHeldByOther(
  people: { memberships: readonly Membership[]; grants: readonly ProjectGrant[] },
  tenantId: string,
  phone: string,
  email: string,
): string | undefined {
  const me = fold(email);
  for (const row of [...people.memberships, ...people.grants]) {
    if (row.tenantId === tenantId && row.phone === phone && fold(row.email) !== me) return row.email;
  }
  return undefined;
}

/**
 * Put a phone on a person in a firm: on their membership and on every grant
 * they hold there, so each record says the same. `undefined` takes it off.
 * Answers how many records changed.
 */
export function setPhoneOf(
  people: { memberships: Membership[]; grants: ProjectGrant[] },
  tenantId: string,
  email: string,
  phone: string | undefined,
): number {
  const me = fold(email);
  let changed = 0;
  for (const row of [...people.memberships, ...people.grants]) {
    if (row.tenantId !== tenantId || fold(row.email) !== me || row.phone === phone) continue;
    if (phone) row.phone = phone;
    else delete row.phone;
    changed += 1;
  }
  return changed;
}
