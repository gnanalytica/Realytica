/**
 * Somebody put in the firm from WhatsApp (`POST /api/fc/invite_member`): as
 * the person asking, with their own standing in the firm and the web's own
 * rules, and safe to send twice.
 *
 * Every person, address and phone is invented.
 */

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { createProject } from '@realytica/shared';
import { as, fc, settle, start, stop, tenantId } from './fc-batch2-harness';

const MONA_PHONE = '+919800000106';
let mona = { ref: '', phone: MONA_PHONE };

before(async () => {
  await start((lead) => createProject({ name: 'Tower I', type: 'residential', location: 'Ring Road', city: 'Kadamba', currentStage: 'construction' }, 'RYT-INV', lead));
  // A manager, with a phone, to ask as.
  const { store } = await import('../apps/api/src/store');
  const { membershipIdFor, membershipIdOf } = await import('../apps/api/src/auth/membership-id');
  const membership = { id: membershipIdFor(tenantId, 'mona@firm.example'), tenantId, email: 'mona@firm.example', name: 'Mona Shah', phone: MONA_PHONE, role: 'manager' as const, invitedBy: 'asha@firm.example', createdAt: new Date().toISOString() };
  store.data.memberships!.push(membership);
  await store.save();
  mona = { ref: `m:${membershipIdOf(membership)}`, phone: MONA_PHONE };
});

after(stop);

const invite = (caller: { ref: string; phone: string }, body: Record<string, unknown>) => fc('invite_member', { ...caller, requestId: `req-${Math.random().toString(36).slice(2)}`, ...body });

async function membershipOf(email: string) {
  const { store } = await import('../apps/api/src/store');
  return store.data.memberships!.find((m) => m.tenantId === tenantId && m.email.toLowerCase() === email.toLowerCase());
}

describe('invite_member', () => {
  it('an owner invites a manager with a phone and a name: 201, and the membership is there', async () => {
    const res = await invite(as('asha'), { email: 'nina@firm.example', role: 'manager', name: 'Nina Rao', inviteePhone: '+919800000201' });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body, { outcome: 'invited', email: 'nina@firm.example', role: 'manager', signedIn: false });
    const held = await membershipOf('nina@firm.example');
    assert.ok(held);
    assert.equal(held.role, 'manager');
    assert.equal(held.phone, '+919800000201');
    assert.equal(held.name, 'Nina Rao');
    assert.equal(held.invitedBy, 'asha@firm.example');
    assert.match(held.id ?? '', /^mem_/);
    await settle();
  });

  it('the same address and role again is already_in, 200, and nothing new is written', async () => {
    const before = (await import('../apps/api/src/store')).store.data.memberships!.length;
    const res = await invite(as('asha'), { email: 'NINA@firm.example', role: 'manager', inviteePhone: '+919800000201' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(res.body, { outcome: 'already_in', email: 'nina@firm.example', role: 'manager', signedIn: false });
    assert.equal((await import('../apps/api/src/store')).store.data.memberships!.length, before);
  });

  it('the same address with another role is already_member, 409, with the role they hold', async () => {
    const res = await invite(as('asha'), { email: 'nina@firm.example', role: 'staff' });
    assert.equal(res.status, 409);
    assert.deepEqual(res.body, { error: 'already_member', role: 'manager' });
    assert.equal((await membershipOf('nina@firm.example'))!.role, 'manager');
  });

  it('a manager invites staff, but not an owner', async () => {
    const staff = await invite(mona, { email: 'omar@firm.example', role: 'staff' });
    assert.equal(staff.status, 201, JSON.stringify(staff.body));
    assert.equal((await membershipOf('omar@firm.example'))!.invitedBy, 'mona@firm.example');
    const owner = await invite(mona, { email: 'pia@firm.example', role: 'owner' });
    assert.equal(owner.status, 403);
    assert.equal(owner.body.error, 'not_allowed');
    assert.equal(typeof owner.body.message, 'string');
    assert.equal(await membershipOf('pia@firm.example'), undefined);
  });

  it('staff, a viewer and a collaborator on a grant may not invite', async () => {
    for (const who of ['cora', 'vera', 'sam'] as const) {
      const res = await invite(as(who), { email: `from-${who}@firm.example`, role: 'viewer' });
      assert.equal(res.status, 403, `${who}: ${JSON.stringify(res.body)}`);
      assert.equal(res.body.error, 'not_allowed');
      assert.equal(await membershipOf(`from-${who}@firm.example`), undefined);
    }
  });

  it('a phone that cannot be read is bad_request, 400', async () => {
    const res = await invite(as('asha'), { email: 'quinn@firm.example', role: 'staff', inviteePhone: 'not a phone' });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'bad_request');
    assert.equal(typeof res.body.message, 'string');
    assert.equal(await membershipOf('quinn@firm.example'), undefined);
  });

  it('a phone somebody else holds is phone_taken, 409', async () => {
    const res = await invite(as('asha'), { email: 'quinn@firm.example', role: 'staff', inviteePhone: '+919800000101' });
    assert.equal(res.status, 409);
    assert.equal(res.body.error, 'phone_taken');
    assert.equal(typeof res.body.message, 'string');
    assert.equal(await membershipOf('quinn@firm.example'), undefined);
  });

  it('a body that is not an invite is bad_request, 400', async () => {
    for (const body of [{ email: 'not-an-address', role: 'staff' }, { email: 'rae@firm.example', role: 'boss' }, { email: 'rae@firm.example', role: 'staff', requestId: '' }, { email: 'rae@firm.example', role: 'staff', name: 'x'.repeat(121) }]) {
      const res = await invite(as('asha'), body);
      assert.equal(res.status, 400, JSON.stringify(body));
      assert.equal(res.body.error, 'bad_request');
      assert.equal(typeof res.body.message, 'string');
    }
    const noRequest = await fc('invite_member', { ...as('asha'), email: 'rae@firm.example', role: 'staff' });
    assert.equal(noRequest.status, 400);
    assert.equal(await membershipOf('rae@firm.example'), undefined);
  });

  it('a reference that names nobody is not_allowed', async () => {
    const res = await invite({ ref: as('asha').ref, phone: '+919800000999' }, { email: 'sid@firm.example', role: 'staff' });
    assert.equal(res.status, 403);
    assert.equal(res.body.error, 'not_allowed');
  });
});
