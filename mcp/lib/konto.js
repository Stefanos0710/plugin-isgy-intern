// Account pages (/konto…) and the extension API (/api/ext/…).
import { register, login, accountFor, loadAccount, forget, credOf, saveCred, webToken, webPayload, extToken, extPayload, AccountError, WEB_DAYS,
  changePassword, resetTokenFor, checkResetToken, resetPassword, RESET_MINUTES } from './accounts.js';
import { mailEnabled, sendMail, MailError } from './mail.js';
import { SITE } from './site.js';
import { seal, unseal } from './crypto.js';
import { db, DbError, dbEnabled } from './db.js';
import { credentialsFromForm, sessionCred, loginErrorText } from './oauth.js';
import { Portal, AuthError, PortalError } from './portal.js';
import { accountAuthPage, accountPage, errorPage, forgotPage, resetPage } from './pages.js';

const html = (status, body, extra = {}) => ({ status, html: body, ...extra });
const json = (status, body) => ({ status, json: body });
const redirect = (location, extra = {}) => ({ status: 303, location, ...extra });

const cookie = (origin, value, maxAge) => `isgy_s=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${origin.startsWith('https:') ? '; Secure' : ''}`;
const signIn = (origin, acc) => cookie(origin, webToken(acc), WEB_DAYS * 86400);
const signOut = (origin) => cookie(origin, '', 0);
// Only same-site paths that belong to the login flows may be used as "next".
const safeNext = (n) => (/^\/(authorize|schluessel)(\?|$)/.test(String(n || '')) ? String(n) : '');

const known = (e) => e instanceof AccountError || e instanceof MailError || e instanceof DbError || e instanceof AuthError || e instanceof PortalError;
const logUnknown = (where, e) => { if (!known(e)) console.error(`[${where}]`, e); };

async function me(cookieHeader) {
  try { return await accountFor(webPayload(cookieHeader)); } catch { return null; }
}

async function dashboard(origin, acc, extra = {}) {
  let notes = [];
  try { notes = await db.notes(acc.id); } catch (e) { logUnknown('notes', e); }
  return html(200, accountPage({ origin, acc, cred: credOf(acc), notes, ...extra }));
}

const OK = {
  zugang: 'isgy-intern-Zugang gespeichert.',
  neu: 'Konto erstellt. Hinterlege jetzt deinen isgy-intern-Zugang oder verbinde die Erweiterung.',
  passwort: 'Neues Passwort gespeichert.',
  'passwort-ueberall': 'Neues Passwort gespeichert. Alle KI-Assistenten und die Erweiterung wurden abgemeldet – melde sie mit dem neuen Passwort wieder an.',
};

// ---------- password reset by e-mail ----------
// The link must point at our own site, never at whatever Host header the request carried.
const linkOrigin = (origin) => (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ? origin : SITE);
// Best effort against mail floods: one e-mail per address every few minutes (per warm function instance).
const SENT = new Map();
const THROTTLE_MS = 3 * 60e3;

const resetMail = (link) => ({
  subject: 'Passwort zurücksetzen – ISGY Intern Plus',
  text: `Hallo,\n\njemand (hoffentlich du) möchte das Passwort deines ISGY-KI-Kontos zurücksetzen. Über diesen Link legst du ein neues fest:\n\n${link}\n\nDer Link ist ${RESET_MINUTES} Minuten gültig und funktioniert nur einmal. Wenn du das nicht warst, ignoriere diese E-Mail einfach – dein Passwort bleibt dann unverändert.\n\nISGY Intern Plus`,
  html: `<div style="font-family:system-ui,sans-serif;font-size:15px;line-height:1.5;color:#1d1b16;max-width:520px">
<p>Hallo,</p><p>jemand (hoffentlich du) möchte das Passwort deines ISGY-KI-Kontos zurücksetzen.</p>
<p><a href="${link}" style="display:inline-block;background:#e8590c;color:#fff;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:600">Neues Passwort festlegen</a></p>
<p style="color:#6b665c;font-size:13px">Der Link ist ${RESET_MINUTES} Minuten gültig und funktioniert nur einmal. Wenn du das nicht warst, ignoriere diese E-Mail einfach – dein Passwort bleibt dann unverändert.</p>
<p style="color:#6b665c;font-size:13px">ISGY Intern Plus</p></div>`,
});

async function forgotPost(origin, form) {
  if (!mailEnabled()) return html(200, forgotPage({ unavailable: true }));
  const email = String(form.email || '').trim().toLowerCase();
  if (!email) return html(200, forgotPage({ error: 'Bitte deine E-Mail-Adresse eingeben.' }));
  const last = SENT.get(email);
  if (!last || Date.now() - last > THROTTLE_MS) {
    try {
      const token = await resetTokenFor(email);
      if (token) {
        SENT.set(email, Date.now());
        if (SENT.size > 1000) SENT.delete(SENT.keys().next().value);
        await sendMail({ to: email, ...resetMail(`${linkOrigin(origin)}/konto?reset=${token}`) });
      }
    } catch (e) {
      SENT.delete(email);
      logUnknown('vergessen', e);
      return html(200, forgotPage({ email, error: e instanceof MailError ? e.message : loginErrorText(e) }));
    }
  }
  // Same answer whether or not the address has an account.
  return html(200, forgotPage({ sent: email }));
}

export async function kontoGet(origin, q, cookieHeader) {
  if (!dbEnabled()) return html(503, errorPage('Konten nicht verfügbar', 'Auf diesem Server sind keine Konten eingerichtet.'));
  if (q.vergessen !== undefined) return html(200, forgotPage({ unavailable: !mailEnabled() }));
  if (q.reset) {
    const row = await checkResetToken(q.reset);
    return html(200, row ? resetPage({ token: q.reset, email: row.email }) : forgotPage({ unavailable: !mailEnabled(), error: 'Der Link ist abgelaufen oder wurde schon benutzt. Fordere hier einen neuen an.' }));
  }
  const acc = await me(cookieHeader);
  if (!acc) return html(200, accountAuthPage({ register: !!q.neu, next: safeNext(q.next), forgot: mailEnabled() }));
  return dashboard(origin, acc, { message: OK[q.ok] || '' });
}

export async function kontoPost(origin, action, form, cookieHeader) {
  if (!dbEnabled()) return html(503, errorPage('Konten nicht verfügbar', 'Auf diesem Server sind keine Konten eingerichtet.'));
  const next = safeNext(form.next);

  if (action === 'anmelden' || action === 'registrieren') {
    try {
      const a = action === 'anmelden' ? await login(form.email, form.password) : await register(form.email, form.password, form.password2);
      return redirect(next || (action === 'registrieren' ? '/konto?ok=neu' : '/konto'), { cookie: signIn(origin, a) });
    } catch (e) {
      logUnknown('konto', e);
      return html(200, accountAuthPage({ register: action === 'registrieren', email: form.email, next, error: loginErrorText(e), forgot: mailEnabled() }));
    }
  }
  if (action === 'vergessen') return forgotPost(origin, form);
  if (action === 'neues-passwort') {
    const everywhere = form.everywhere === '1';
    try {
      const a = await resetPassword(form.token, form.password, form.password2, { everywhere });
      return redirect(everywhere ? '/konto?ok=passwort-ueberall' : '/konto?ok=passwort', { cookie: signIn(origin, a) });
    } catch (e) {
      logUnknown('neues-passwort', e);
      const row = await checkResetToken(form.token).catch(() => null);
      return html(200, row ? resetPage({ token: form.token, email: row.email, error: loginErrorText(e) }) : forgotPage({ unavailable: !mailEnabled(), error: loginErrorText(e) }));
    }
  }

  const acc = await me(cookieHeader);
  if (!acc) return redirect('/konto');
  switch (action) {
    case 'abmelden':
      return redirect('/', { cookie: signOut(origin) });
    case 'zugang':
      try {
        await saveCred(acc.id, await credentialsFromForm(form));
        return redirect('/konto?ok=zugang');
      } catch (e) {
        logUnknown('zugang', e);
        return dashboard(origin, await loadAccount(acc.id, { fresh: true }), { error: loginErrorText(e), mode: form.mode });
      }
    case 'passwort': {
      const everywhere = form.everywhere === '1';
      try {
        const a = await changePassword(acc, form.current, form.password, form.password2, { everywhere });
        return redirect(everywhere ? '/konto?ok=passwort-ueberall' : '/konto?ok=passwort', { cookie: signIn(origin, a) });
      } catch (e) {
        logUnknown('passwort', e);
        return dashboard(origin, acc, { error: loginErrorText(e), pwOpen: true });
      }
    }
    case 'zugang-entfernen':
      await saveCred(acc.id, null);
      return redirect('/konto');
    case 'ueberall-abmelden':
      await db.updateAccount(acc.id, { bump: true });
      forget(acc.id);
      return redirect('/konto', { cookie: signOut(origin) });
    case 'loeschen':
      if (form.confirm !== '1') return dashboard(origin, acc, { error: 'Bitte das Häkchen setzen, um das Konto zu löschen.' });
      await db.deleteAccount(acc.id);
      forget(acc.id);
      return redirect('/?geloescht=1', { cookie: signOut(origin) });
    default:
      return html(404, errorPage('Nicht gefunden', 'Diese Seite gibt es nicht.'));
  }
}

// ---------- extension API ----------
const NOTE_FIELDS = (n) => ({
  id: Number(n.id), type: n.type === 'note' ? 'note' : 'todo', text: String(n.text ?? '').slice(0, 5000),
  date: /^\d{4}-\d{2}-\d{2}$/.test(n.date || '') ? n.date : null, done: !!n.done, deleted: !!n.deleted,
  updated: Number(n.updated) || 0, source: 'ext',
});

const PAIR_SECONDS = 300; // phone: open the portal, the settings, allow the camera … 2 minutes were too short
const USED_PAIR = new Set();

export async function extApi(action, body, authHeader) {
  if (!dbEnabled()) return json(503, { error: 'Konten sind auf diesem Server nicht eingerichtet.' });
  if (action === 'login') {
    try {
      const a = await login(body?.email, body?.password);
      const acc = await loadAccount(a.id, { fresh: true });
      return json(200, { token: extToken(acc), email: acc.email });
    } catch (e) {
      logUnknown('ext-login', e);
      return json(e instanceof AccountError ? 401 : 500, { error: loginErrorText(e) });
    }
  }
  // QR pairing: a signed 5-minute code from a connected extension is exchanged for an extension token on the phone.
  if (action === 'redeem') {
    const p = unseal('pair', body?.code);
    const acc = p && !USED_PAIR.has(body.code) ? await accountFor(p) : null;
    if (!acc) return json(401, { error: 'Der QR-Code ist abgelaufen oder wurde schon benutzt. Bitte einen neuen erzeugen.' });
    USED_PAIR.add(body.code); // ponytail: per warm instance only; the 5-minute lifetime bounds replays across instances
    if (USED_PAIR.size > 200) USED_PAIR.delete(USED_PAIR.values().next().value);
    return json(200, { token: extToken(acc), email: acc.email });
  }
  const acc = await accountFor(extPayload(authHeader));
  if (!acc) return json(401, { error: 'Nicht (mehr) angemeldet. Bitte in den Einstellungen der Erweiterung neu anmelden.' });

  if (action === 'pair') return json(200, { code: seal('pair', { acc: acc.id, tv: acc.tv ?? acc.token_version }, PAIR_SECONDS), expires: PAIR_SECONDS });

  if (action === 'sync') {
    const out = { email: acc.email };
    // Fresh browser session → store it, unless the account uses a portal password (that one re-logs in by itself).
    if (body?.session && acc.cred_kind !== 'pw') {
      const cred = sessionCred(body.session);
      if (Object.keys(cred.c).length || cred.s) {
        if (JSON.stringify(credOf(acc)) === JSON.stringify(cred)) out.session = 'unverändert';
        else {
          try {
            await new Portal(cred).stundenplan();
            await saveCred(acc.id, cred);
            out.session = 'gespeichert';
          } catch (e) {
            logUnknown('ext-session', e);
            out.session = e instanceof AuthError ? 'ungültig' : 'fehler';
          }
        }
      }
    }
    try {
      const notes = Array.isArray(body?.notes) ? body.notes.slice(0, 1000).map(NOTE_FIELDS).filter((n) => Number.isSafeInteger(n.id) && n.id > 0) : null;
      out.notes = notes?.length ? await db.upsertNotes(acc.id, notes) : await db.notes(acc.id);
      // Extension settings (since 1.6): {data, updated}; the newer copy wins, the stored one comes back.
      const st = body?.settings;
      if (st && typeof st === 'object') {
        const data = st.data && typeof st.data === 'object' && !Array.isArray(st.data) && JSON.stringify(st.data).length <= 20000 ? st.data : null;
        const updated = Number.isSafeInteger(st.updated) && st.updated > 0 ? st.updated : 0;
        try { // a failure here (e.g. 0002_settings.sql not applied yet) must not stop the note sync
          const row = await db.syncSettings(acc.id, data, updated);
          out.settings = { data: row?.settings || null, updated: Number(row?.updated) || 0 };
        } catch (e) { logUnknown('ext-settings', e); }
      }
      await db.updateAccount(acc.id, { ext_seen: true });
    } catch (e) {
      logUnknown('ext-sync', e);
      return json(500, { error: loginErrorText(e) });
    }
    out.credKind = (await loadAccount(acc.id, { fresh: true }))?.cred_kind || null;
    return json(200, out);
  }
  return json(404, { error: 'Unbekannte Aktion.' });
}
