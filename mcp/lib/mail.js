// Outgoing e-mail (only for "Passwort vergessen"), sent through Resend's HTTP API. No dependency.
// Enabled only when RESEND_API_KEY and MAIL_FROM (e.g. "ISGY Intern Plus <konto@example.org>", a verified domain) are set.
export class MailError extends Error {}

const cfg = () => ({ key: process.env.RESEND_API_KEY, from: process.env.MAIL_FROM, url: process.env.MAIL_API_URL || 'https://api.resend.com/emails' });
export const mailEnabled = () => { const c = cfg(); return !!(c.key && c.from); };

export async function sendMail({ to, subject, text, html }) {
  const c = cfg();
  if (!mailEnabled()) throw new MailError('E-Mail-Versand ist auf diesem Server nicht eingerichtet.');
  let res;
  try {
    res = await fetch(c.url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${c.key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from: c.from, to: [to], subject, text, html }),
      signal: AbortSignal.timeout(10000),
    });
  } catch (e) {
    throw new MailError(`E-Mail-Dienst nicht erreichbar (${e.message}).`);
  }
  if (!res.ok) {
    console.error('[mail]', res.status, (await res.text()).slice(0, 300));
    throw new MailError('Die E-Mail konnte nicht verschickt werden. Bitte später noch einmal versuchen.');
  }
}
