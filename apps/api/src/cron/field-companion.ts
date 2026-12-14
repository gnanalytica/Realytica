/**
 * The timer's part in the Field Companion link (`fc/`).
 *
 * Every ten minutes and on the daily run: each linked firm whose projects or
 * people changed is sent its snapshot again (`syncChanged`), and the notices
 * waiting in the outbox are tried (`deliverOutbox`). On the daily run only,
 * each lead or signer with suggestions they may accept is told so, once a
 * day (`queueDailyWaiting`). Never throws: a store that cannot be read is
 * answered for, and the next run tries again.
 */

import { FcStoreUnreadable } from '../fc/documents';
import { deliverOutbox } from '../fc/outbox';
import { syncChanged } from '../fc/sync';
import { queueDailyWaiting } from '../fc/waiting';

export async function fieldCompanionCron(now: Date, opts: { daily?: boolean } = {}): Promise<Record<string, number>> {
  const counts: Record<string, number> = { synced: 0, syncFailed: 0, waiting: 0, sent: 0, failed: 0, gaveUp: 0, unreadable: 0 };
  try {
    for (const outcome of Object.values(await syncChanged(now))) {
      if (outcome === 'sent') counts.synced! += 1;
      else if (outcome === 'failed') counts.syncFailed! += 1;
    }
    if (opts.daily) counts.waiting = await queueDailyWaiting(now);
    Object.assign(counts, await deliverOutbox({ now }));
  } catch (err) {
    if (!(err instanceof FcStoreUnreadable)) console.warn(`[fc] the timed run failed: ${(err as Error).message}`);
    counts.unreadable = 1;
  }
  return counts;
}
