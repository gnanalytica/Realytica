import { readPref, writePref } from './prefs';

/**
 * The firm this browser acts in, for a person in more than one.
 *
 * Sent with every request (`x-realytica-firm`, in `api.ts`); the server takes
 * it only from the person's own firms and refuses any other, and without it
 * uses their first firm. Kept in the browser so a reload stays in the firm
 * chosen. Cleared on sign-out, and when the server refuses it, so the next
 * person on this browser, or a person taken out of that firm, starts in
 * their own first firm.
 */

const KEY = 'firm';
export const FIRM_HEADER = 'x-realytica-firm';
export const FIRM_REFUSED_HEADER = 'x-realytica-firm-refused';

export function activeFirm(): string | undefined {
  return readPref(KEY) || undefined;
}

export function forgetFirm(): void {
  writePref(KEY, '');
}

/** Act in another firm: everything on screen is the old firm's, so the app starts again from the portfolio. */
export function switchFirm(id: string): void {
  writePref(KEY, id);
  (globalThis as { location?: { assign(url: string): void } }).location?.assign('/portfolio');
}
