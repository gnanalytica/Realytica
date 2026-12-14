/**
 * `suggestions_waiting`: a lead or signer told on WhatsApp what waits for
 * them. Once a day for each project where something does, and right after
 * Field Companion files suggestions for somebody else to accept.
 */

import type { DdProject } from '@realytica/shared';
import { liveLinks } from './documents';
import { queueNotices, type FcNotice } from './outbox';
import { decidesOn, firmPeople, firmProjects, freshFirm, seatOf, type FcPerson } from './people';
import { clip, projectUrl } from './shape';
import { suggestionsFor, type FcSuggestion } from './suggestions';

function noticeOf(project: DdProject, waiting: readonly FcSuggestion[]): FcNotice {
  const n = waiting.length;
  return {
    kind: 'suggestions_waiting',
    title: `${n} suggestion${n === 1 ? ' waits' : 's wait'} for you on ${project.name}`,
    detail: clip(waiting.slice(0, 3).map((item) => `${item.label}: ${item.value}`).join('; ') + (n > 3 ? `; and ${n - 3} more` : '')),
    action: n === 1 ? 'Accept it or set it aside.' : 'Accept them or set them aside.',
    url: projectUrl(project.id, 'overview'),
  };
}

/** What each person with a phone may accept on a project, by their own copy of it. Nothing for somebody who may write nothing there: a viewer, or a read-only grant. */
function waitingFor(person: FcPerson, project: DdProject, now: Date): FcSuggestion[] {
  const seat = seatOf(person, project, now);
  if (!seat) return [];
  return suggestionsFor(seat.view, decidesOn(person, project, seat));
}

/** The daily notice, for every linked firm. One a day for each person and project: the day is in its id. */
export async function queueDailyWaiting(now = new Date()): Promise<number> {
  const day = now.toISOString().slice(0, 10);
  let queued = 0;
  for (const link of await liveLinks()) {
    await freshFirm(link.tenantId);
    const people = firmPeople(link.tenantId, now);
    const notices = firmProjects(link.tenantId).flatMap((project) =>
      people.flatMap((person) => {
        const waiting = waitingFor(person, project, now);
        return waiting.length ? [{ key: `waiting/${project.id}/${day}`, projectId: project.id, email: person.email, notice: noticeOf(project, waiting) }] : [];
      }),
    );
    queued += await queueNotices(link.tenantId, notices, now);
  }
  return queued;
}

/**
 * Right after Field Companion filed suggestions for a person: the others who
 * may accept them are told, each of what waits for them among these.
 */
export async function queueFiledWaiting(project: DdProject, tenantId: string, filed: readonly FcSuggestion[], by: string, key: string, now = new Date()): Promise<number> {
  if (!filed.length) return 0;
  const ids = new Set(filed.map((item) => item.id));
  const notices = firmPeople(tenantId, now).flatMap((person) => {
    if (person.email.toLowerCase() === by.toLowerCase()) return [];
    const mine = waitingFor(person, project, now).filter((item) => ids.has(item.id));
    return mine.length ? [{ key: `filed/${project.id}/${key}`, projectId: project.id, email: person.email, notice: noticeOf(project, mine) }] : [];
  });
  return queueNotices(tenantId, notices, now);
}
