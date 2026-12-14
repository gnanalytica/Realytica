/**
 * A person's phone, changed by somebody else.
 *
 * The phone is how Field Companion knows a person on WhatsApp: whoever holds
 * the number answers and decides as them. So a change to it is never quiet.
 * It is written in the log, with who made it, and the person it belongs to
 * is sent an email saying so, where mail is set up, so a number they do not
 * know is found out by them and not only by whoever put it there.
 *
 * Their own change, made by themselves, is logged and not mailed.
 */

import { readEnv } from '@realytica/agents';
import { finishAfterReply } from './runs/background';

export interface PhoneChange {
  tenantId: string;
  email: string;
  before?: string;
  after?: string;
}

const SEND_TIMEOUT_MS = 8_000;

/** The last four digits only: enough for the person to know the number, not enough to dial it from a log. */
export function maskPhone(phone: string | undefined): string {
  return phone ? `…${phone.slice(-4)}` : 'none';
}

/** The email a person is sent when somebody else changes their phone. */
export function phoneChangeMail(change: PhoneChange, by: string): { subject: string; text: string } {
  const now = change.after ? `It now ends in ${maskPhone(change.after)}.` : 'There is no phone on your name now.';
  return {
    subject: 'Your phone on Realytica was changed',
    text: [
      `${by} changed the phone on your name in Realytica. ${now}`,
      'Field Companion knows you on WhatsApp by this phone: whoever holds it can answer and decide as you.',
      'If you did not ask for this, tell your firm’s owner at once.',
    ].join('\n\n'),
  };
}

/** Log a change to a person's phone, and tell them by email when it was not theirs. Never throws; the mail goes past the reply. */
export function notePhoneChange(change: PhoneChange, by: string): void {
  if (change.before === change.after) return;
  console.log(`[audit] phone of ${change.email} in ${change.tenantId} changed by ${by}: ${maskPhone(change.before)} -> ${maskPhone(change.after)}`);
  if (by.trim().toLowerCase() === change.email.trim().toLowerCase()) return;
  const key = readEnv('RESEND_API_KEY');
  if (!key) return;
  const from = readEnv('ALERT_FROM') ?? 'Realytica <alerts@gnanalytica.com>';
  const mail = phoneChangeMail(change, by);
  finishAfterReply(
    fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ from, to: [change.email], subject: mail.subject, text: mail.text }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
      .then((res) => {
        if (!res.ok) console.warn(`[audit] the phone-change email to ${change.email} was refused: ${res.status}`);
      })
      .catch((err: Error) => console.warn(`[audit] could not send the phone-change email to ${change.email}: ${err.message}`)),
  );
}
