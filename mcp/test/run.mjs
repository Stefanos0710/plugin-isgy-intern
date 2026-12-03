// End-to-end test with the official MCP SDK client against a fake portal: node test/run.mjs
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { startMock, USER, D1, clearSessions, writes } from './mock-portal.mjs';
import { startSupabase, state as dbState, API_SECRET, KEY } from './mock-supabase.mjs';

process.env.ISGY_BASE_URL = 'http://127.0.0.1:4100';
process.env.GOOGLE_SITE_VERIFICATION = 'tok_ABC-123';
process.env.GOOGLE_VERIFICATION_FILE = 'google0123456789abcdef.html';
process.env.OPERATOR_NAME = 'Erika Mustermann';
process.env.OPERATOR_STREET = 'Musterweg 1';
process.env.OPERATOR_CITY = '85737 Ismaning';
process.env.OPERATOR_EMAIL = 'erika@example.org';
process.env.SUPABASE_URL = 'http://127.0.0.1:4200';
process.env.SUPABASE_KEY = KEY;
process.env.SUPABASE_API_SECRET = API_SECRET;
process.env.MCP_SECRET = 'test-secret-0123456789-0123456789-abcdef';
process.env.RESEND_API_KEY = 're_test';
process.env.MAIL_FROM = 'ISGY Intern Plus <konto@example.org>';
process.env.MAIL_API_URL = 'http://127.0.0.1:4300/emails';
const { default: handler } = await import('../api/index.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { UnauthorizedError } = await import('@modelcontextprotocol/sdk/client/auth.js');

const mock = await startMock(4100);
const supa = await startSupabase(4200);
const server = createServer(handler).listen(3100);
// Fake Resend: records the e-mails the server sends.
const mails = [];
const mailSrv = createServer(async (req, res) => {
  let b = '';
  for await (const c of req) b += c;
  if (req.headers.authorization !== 'Bearer re_test') { res.writeHead(401); return res.end(); }
  mails.push(JSON.parse(b));
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end('{"id":"m1"}');
}).listen(4300);
const BASE = 'http://localhost:3100';
const MCP = new URL(BASE + '/mcp');
let failures = 0;
const step = async (name, fn) => {
  try { await fn(); console.log('✓', name); } catch (e) { failures++; console.log('✗', name, '\n ', e.stack || e); }
};

// Logs in through the real HTML form, like a user would.
async function submitLogin(authUrl, fields) {
  const page = await (await fetch(authUrl)).text();
  const req = page.match(/name="req" value="([^"]+)"/)?.[1];
  assert.ok(req, 'login page has req field:\n' + page.slice(0, 500));
  const r = await fetch(BASE + '/authorize', { method: 'POST', redirect: 'manual', body: new URLSearchParams({ req, ...fields }) });
  return r;
}

function provider(fields) {
  const s = {};
  return {
    s,
    get redirectUrl() { return 'http://localhost:7777/oauth/callback'; },
    get clientMetadata() { return { client_name: 'Test Client', redirect_uris: ['http://localhost:7777/oauth/callback'], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'], token_endpoint_auth_method: 'none' }; },
    clientInformation: () => s.client,
    saveClientInformation: (c) => { s.client = c; },
    tokens: () => s.tokens,
    saveTokens: (t) => { s.tokens = t; },
    saveCodeVerifier: (v) => { s.verifier = v; },
    codeVerifier: () => s.verifier,
    redirectToAuthorization: async (url) => {
      const r = await submitLogin(url.href, fields);
      assert.equal(r.status, 302, 'login redirects');
      const loc = new URL(r.headers.get('location'));
      assert.equal(loc.searchParams.get('state'), url.searchParams.get('state'));
      s.code = loc.searchParams.get('code');
    },
  };
}

async function connect(p) {
  let t = new StreamableHTTPClientTransport(MCP, { authProvider: p });
  const client = new Client({ name: 'test', version: '1.0.0' });
  try { await client.connect(t); }
  catch (e) {
    if (!(e instanceof UnauthorizedError)) throw e;
    await t.finishAuth(p.s.code);
    t = new StreamableHTTPClientTransport(MCP, { authProvider: p });
    await client.connect(t);
  }
  return client;
}
const text = (r) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');

await step('401 + WWW-Authenticate without token', async () => {
  const r = await fetch(MCP, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 401);
  assert.match(r.headers.get('www-authenticate'), /resource_metadata="http:\/\/localhost:3100\/.well-known\/oauth-protected-resource"/);
  const meta = await (await fetch(BASE + '/.well-known/oauth-authorization-server')).json();
  assert.equal(meta.token_endpoint, BASE + '/token');
});

let client, prov;
await step('OAuth flow with password + initialize', async () => {
  prov = provider({ mode: 'pw', ...USER });
  client = await connect(prov);
  assert.equal(client.getServerVersion().name, 'isgy-intern');
  assert.ok(client.getInstructions().includes('tagesplan'));
});

await step('tools/list', async () => {
  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), ['aufgabe_erledigt', 'datei_lesen', 'dokumente', 'fach', 'hausaufgaben', 'lehrer', 'letzter_eintrag', 'nachricht', 'nachrichten', 'notiz_anlegen', 'notiz_loeschen', 'notizen', 'pruefungen', 'stundenplan', 'tagebuch', 'tagesplan', 'termine', 'uebersicht', 'vertretungen']);
  assert.equal(tools.find((t) => t.name === 'notiz_loeschen').annotations.destructiveHint, true);
  assert.ok(tools.filter((t) => !/^(notiz_|aufgabe_)/.test(t.name)).every((t) => t.annotations.readOnlyHint));
  assert.ok(!tools.find((t) => t.name === 'notiz_anlegen').annotations.readOnlyHint);
});

const calls = [
  ['uebersicht', {}, [/^Stand: /, /Überblick für Klasse 10b/, /PRÜFUNGEN/, /Schulaufgabe/, /S\. 42 Nr\. 3a–c/, /nächste Stunde/]],
  ['pruefungen', {}, [/📝 .*Schulaufgabe/, /Themen im Unterricht \(M/, /Quadratische Funktionen/]],
  ['pruefungen', { fach: 'Englisch' }, [/Keine Prüfungen in E_1/]],
  ['fach', { fach: 'Mathe' }, [/Fach M – Klasse 10b/, /Lehrkraft: Max Mustermann \(Mm\)/, /Wochenstunden: 4/, /Anstehende Prüfungen/, /Nächste Stunden/]],
  ['tagesplan', { datum: 'morgen' }, [/Klasse 10b/]],
  // Another group's Entfall (Religion) in the same hour must not cancel this lesson or show up at all.
  ['tagesplan', { datum: D1 }, [/1\.–2\. Std 07:55–09:25  M/, /^(?![\s\S]*Religion-Gruppe)/]],
  ['tagesplan', { datum: D1 }, [/Klasse 10b/, /ENTFÄLLT/, /Lehrkraft: Max Mustermann \(Mm\)/, /Raum: 204/, /Schulaufgabe/, /Unterricht 07:55–10:30/, /an diesem Tag fällig/,
    /- M: nichts fällig – die Hausaufgabe vom Fr, 16\.10\. ist laut Text erst am Freitag, 23\.10\.2026 fällig/, // "bis Freitag" in the text
    /- E_1: Stunde ENTFÄLLT laut Vertretungsplan .* Mittwoch, 21\.10\.2026/, /- D: Für die Stunde davor \(Do, 15\.10\.\) kein Tagebucheintrag/]],
  // "Hausaufgaben für morgen": due tomorrow = given in the previous lesson, not tomorrow's diary.
  ['hausaufgaben', { faellig: 'morgen' }, [/Fällig am Montag, 19\.10\.2026 \(morgen\)/, /- E_1: Stunde ENTFÄLLT/, /- M: nichts fällig/]],
  ['hausaufgaben', { faellig: 'heute' },[/ist schulfrei \(Wochenende\) – stattdessen der nächste Schultag/, /Fällig am Montag, 19\.10\.2026/]],
  // Friday: the previous M lesson (Wed) is still ahead, but the "bis Freitag" homework from 16.10. is due.
  ['hausaufgaben', { faellig: '23.10.2026', fach: 'Mathe' }, [/- M: Hausaufgaben dafür werden erst in der Stunde am Mittwoch, 21\.10\.2026 aufgegeben/, /- M: S\. 42 Nr\. 3a–c[\s\S]*im Text steht dieser Termin/]],
  // Holidays from the diary's `holiday` field (Herbstferien 02.–06.11.) move the due day.
  ['hausaufgaben', { faellig: '02.11.2026' }, [/ist schulfrei \(Herbstferien\) – stattdessen der nächste Schultag\. Fällig am Montag, 09\.11\.2026/]],
  ['tagesplan', { datum: '03.11.2026' }, [/Unterrichtsfrei: Herbstferien/]],
  // Files: diary attachments, Dokumente, message attachments – read as text. Refs are checked, no arbitrary URLs.
  ['tagebuch', { datum: '16.10.2026', fach: 'Englisch' }, [/Anhänge: AB Vokabeln\.pdf \[datei_lesen ref „tb:2026-10-16:5“\]/]],
  ['datei_lesen', { ref: 'tb:2026-10-16:5' }, [/Datei: AB Vokabeln\.pdf \(application\/pdf/, /Max Mustermann/]],
  ['tagebuch', { datum: '16.10.2026', fach: 'Englisch' }, [/Tafelbild\.png \[datei_lesen ref „tb:2026-10-16:6“\]/]],
  ['dokumente', {}, [/Allgemein \(1\):/, /Hausordnung\.pdf \[datei_lesen ref „dl:32:Hausordnung\.pdf“\]/, /Formulare für Eltern/]],
  ['dokumente', { suche: 'sport' }, [/Befreiung Sportunterricht/, /^(?![\s\S]*Hausordnung)/]],
  ['datei_lesen', { ref: 'dl:32:Hausordnung.pdf' }, [/Max Mustermann/]],
  ['datei_lesen', { ref: 'dl:99:x.pdf' }, [/nicht gefunden/]],
  ['datei_lesen', { ref: 'https://evil.example/x.pdf' }, [/Unbekannte ref/]],
  // Messages: list, read (stays unread), attachment.
  ['nachrichten', {}, [/Posteingang: 2 Treffer/, /\[id 101\] 16\.10\.2026 10:56 · Von: Sabine Weber · „Wandertag“ · UNGELESEN · 📎1/]],
  ['nachricht', { id: '101' }, [/Betreff: Wandertag/, /Liebe Klasse,\nbitte „Brotzeit“ mitbringen\./, /Infos \(https:\/\/example\.org\/info\)/, /Elternbrief\.pdf \[datei_lesen ref „msg:abc123“\]/, /bleibt im Portal ungelesen/]],
  ['nachrichten', { nur_ungelesen: true }, [/\[id 101\]/]],
  ['nachrichten', { suche: 'mathe' }, [/\[id 102\]/]],
  ['datei_lesen', { ref: 'msg:abc123' }, [/Max Mustermann/]],
  // Test preparation is due on the test day (Ex in Ph on Wed 21.10.), not at the next Ph lesson (Tue 20.10.).
  ['hausaufgaben', { fach: 'Physik' }, [/Ph bei Karl Klein \(Kl\) \(aufgegeben Do, 15\.10\.\): Lernen auf die angesagte Ex\n  → fällig Mittwoch, 21\.10\.2026 \(in 3 Tagen, Tag der Prüfung: Stegreifaufgabe\)/]],
  ['hausaufgaben', { faellig: '20.10.2026', fach: 'Physik' }, [/- Ph: nichts fällig – die Hausaufgabe vom Do, 15\.10\. ist für die Prüfung \(Stegreifaufgabe\) am Mittwoch, 21\.10\.2026 fällig/]],
  ['hausaufgaben', { faellig: '21.10.2026', fach: 'Physik' }, [/- Ph: Lernen auf die angesagte Ex  \(aufgegeben Do, 15\.10\., heute ist die Prüfung: Stegreifaufgabe\)/]],
  ['tagebuch', { datum: 'morgen' },[/noch keine Tagebucheinträge/, /Fällig am Montag, 19\.10\.2026/]],
  ['hausaufgaben', {}, [/nach Fälligkeit sortiert/, /NOCH FÄLLIG/, /M bei Max Mustermann \(Mm\) \(aufgegeben Fr, 16\.10\.\): S\. 42[\s\S]*fällig Freitag, 23\.10\.2026 \(in 5 Tagen, Datum aus dem Text\)/, /Anhänge: AB Vokabeln\.pdf \[datei_lesen ref „tb:2026-10-16:5“\]/,
    /E_1 bei Hans Bauer \(Hb\) \(aufgegeben Fr, 16\.10\.\): Vocab unit 3\n  → fällig Mittwoch, 21\.10\.2026 \(in 3 Tagen, nächste Stunde; übersprungen: Mo, 19\.10\. entfällt\)/]],
  ['tagesplan', {}, [/Klasse 10b/]],
  ['stundenplan', {}, [/Montag:/, /1\.–2\. Std 07:55–09:25  M · Max Mustermann \(Mm\) · Raum 204/, /Wochenstunden je Fach: .*M 4/]],
  ['vertretungen', {}, [/Vertretungen \(Klasse 10b\)/, /3\. Std \(09:45–10:30\): D bei Sabine Weber \(Sw\), Raum 101 → VERTRETUNG/, /Veröffentlichte Tage/]],
  ['vertretungen', { alle_klassen: true }, [/9a/]],
  ['hausaufgaben', { tage: 3 }, [/S\. 42 Nr\. 3a–c/, /Vocab unit 3/]],
  ['tagebuch', { fach: 'Mathe' }, [/Quadratische Funktionen/]],
  ['tagebuch', { fach: 'Latein' }, [/nicht im Stundenplan gefunden/]],
  ['letzter_eintrag', { fach: 'englisch', anzahl: 2 }, [/Reported speech/]],
  ['termine', { tage: 30 }, [/Schulaufgabe/, /Wandertag/, /Ebersberger Forst/]],
  ['lehrer', { suche: 'weber' }, [/Sw: Sabine Weber/]],
  ['tagesplan', { datum: 'quatsch' }, [/Unbekanntes Datum/]],
];
for (const [name, args, res] of calls) {
  await step(`tools/call ${name} ${JSON.stringify(args)}`, async () => {
    const r = await client.callTool({ name, arguments: args });
    const t = text(r);
    for (const re of res) assert.match(t, re, t);
    if (process.env.VERBOSE) console.log(t.replace(/^/gm, '    '));
  });
}

await step('datei_lesen sends images as image blocks', async () => {
  const r = await client.callTool({ name: 'datei_lesen', arguments: { ref: 'tb:2026-10-16:6' } });
  assert.match(text(r), /Datei: Tafelbild\.png \(image\/png/);
  const img = r.content.find((c) => c.type === 'image');
  assert.equal(img?.mimeType, 'image/png');
  assert.equal(Buffer.from(img.data, 'base64').subarray(1, 4).toString(), 'PNG');
});

await step('reading messages writes nothing except restoring "unread"', async () => {
  assert.deepEqual(writes, ['setUnread 101']);
});

await step('prompts', async () => {
  const { prompts } = await client.listPrompts();
  assert.ok(prompts.some((p) => p.name === 'lernplan'));
  const r = await client.getPrompt({ name: 'lernplan', arguments: { fach: 'Physik' } });
  assert.match(r.messages[0].content.text, /fach="Physik"/);
});

await step('refresh token grant', async () => {
  const r = await fetch(BASE + '/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: prov.s.tokens.refresh_token, client_id: prov.s.client.client_id }) });
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j));
  assert.ok(j.access_token && j.refresh_token);
});

await step('wrong password shows portal error on the login page', async () => {
  const reg = await (await fetch(BASE + '/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude' }) })).json();
  const url = `${BASE}/authorize?response_type=code&client_id=${reg.client_id}&redirect_uri=${encodeURIComponent('https://claude.ai/api/mcp/auth_callback')}&code_challenge=abc&code_challenge_method=S256&state=xyz`;
  const r = await submitLogin(url, { mode: 'pw', username: USER.username, password: 'falsch' });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Unbekannter Benutzer oder falsches Passwort/);
  const bad = await fetch(url.replace('claude.ai', 'evil.example'));
  assert.equal(bad.status, 400);
});

await step('connection code (Office 365 path)', async () => {
  // What the extension produces: the browser's cookies + localStorage session + app key.
  const login = await fetch('http://127.0.0.1:4100/index.php?page=login&authorize=1', { method: 'POST', body: (() => { const f = new FormData(); f.set('username', USER.username); f.set('password', USER.password); return f; })() });
  const s = login.headers.getSetCookie()[0].match(/PHPSESSID=(\w+)/)[1];
  const code = 'isgy1.' + Buffer.from(JSON.stringify({ c: { PHPSESSID: s }, s, k: 'AppKey123' })).toString('base64url');
  const p = provider({ mode: 'code', code });
  const c2 = await connect(p);
  const r = await c2.callTool({ name: 'vertretungen', arguments: { datum: D1 } });
  assert.match(text(r), /ENTFÄLLT/);
  const bad = provider({ mode: 'code', code: 'isgy1.' + Buffer.from(JSON.stringify({ c: { PHPSESSID: 'nope' } })).toString('base64url') });
  await assert.rejects(connect(bad));
});

await step('expired portal session → automatic re-login (password)', async () => {
  clearSessions();
  assert.match(text(await client.callTool({ name: 'stundenplan', arguments: {} })), /Montag:/);
  clearSessions();
  const r = await client.callTool({ name: 'vertretungen', arguments: { datum: D1 } });
  assert.ok(!r.isError, text(r));
  assert.match(text(r), /ENTFÄLLT/);
});

await step('personal key page', async () => {
  const r = await fetch(BASE + '/schluessel', { method: 'POST', body: new URLSearchParams({ mode: 'pw', ...USER }) });
  const page = await r.text();
  const key = page.match(/<code id="k">([^<]+)<\/code>/)?.[1];
  assert.ok(key, page.slice(0, 300));
  const rpc = await fetch(MCP, { method: 'POST', headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'lehrer', arguments: { suche: 'Mm' } } }) });
  const j = await rpc.json();
  assert.match(j.result.content[0].text, /Max Mustermann/);
});


// ---------- accounts ----------
const jar = { c: '' };
const web = async (path, form) => {
  const r = await fetch(BASE + path, { method: form ? 'POST' : 'GET', redirect: 'manual', headers: { cookie: jar.c, origin: BASE }, body: form ? new URLSearchParams(form) : undefined });
  const sc = r.headers.get('set-cookie');
  if (sc) jar.c = sc.split(';')[0].replace(/^isgy_s=$/, '');
  return r;
};
const EMAIL = 'Max@Example.org', PW = 'kontopasswort1';
let acctClient, acctProv, extToken;

await step('register account + cookie session', async () => {
  let r = await web('/konto/registrieren', { email: EMAIL, password: PW, password2: 'anders123' });
  assert.match(await r.text(), /stimmen nicht überein/);
  r = await web('/konto/registrieren', { email: EMAIL, password: PW, password2: PW });
  assert.equal(r.status, 303);
  assert.ok(jar.c.startsWith('isgy_s='));
  const page = await (await web('/konto')).text();
  assert.match(page, /max@example\.org/);
  assert.match(page, /Noch kein isgy-intern-Login hinterlegt/);
  r = await web('/konto/registrieren', { email: 'max@example.org', password: PW, password2: PW });
  assert.match(await r.text(), /gibt es schon ein Konto/);
  // pw hash, not the password, is stored
  const acc = [...dbState.accounts.values()][0];
  assert.ok(acc.pw_hash.startsWith('scrypt$') && !acc.pw_hash.includes(PW));
});

await step('store isgy-intern login in the account (encrypted)', async () => {
  let r = await web('/konto/zugang', { mode: 'pw', username: USER.username, password: 'falsch' });
  assert.match(await r.text(), /Unbekannter Benutzer/);
  r = await web('/konto/zugang', { mode: 'pw', username: USER.username, password: USER.password });
  assert.equal(r.status, 303);
  const page = await (await web('/konto?ok=zugang')).text();
  assert.match(page, /Passwort für <b>max\.muster<\/b> gespeichert/);
  const acc = [...dbState.accounts.values()][0];
  assert.equal(acc.cred_kind, 'pw');
  assert.ok(!acc.cred.includes(USER.password) && !acc.cred.includes(USER.username));
});

await step('cross-site form post is rejected', async () => {
  const r = await fetch(BASE + '/konto/loeschen', { method: 'POST', redirect: 'manual', headers: { cookie: jar.c, origin: 'https://evil.example' }, body: new URLSearchParams({ confirm: '1' }) });
  assert.equal(r.status, 403);
});

await step('OAuth with account → tools use the stored login', async () => {
  acctProv = provider({ mode: 'acct', email: EMAIL, account_password: PW });
  acctClient = await connect(acctProv);
  const r = await acctClient.callTool({ name: 'tagesplan', arguments: { datum: D1 } });
  assert.match(text(r), /ENTFÄLLT/);
  assert.ok(!acctProv.s.tokens.access_token.includes(USER.username));
  const bad = provider({ mode: 'acct', email: EMAIL, account_password: 'falsch!!' });
  await assert.rejects(connect(bad));
});

await step('one-click connect when signed in on the site', async () => {
  const reg = await (await fetch(BASE + '/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], client_name: 'Claude' }) })).json();
  const url = `/authorize?response_type=code&client_id=${reg.client_id}&redirect_uri=${encodeURIComponent('https://claude.ai/api/mcp/auth_callback')}&code_challenge=abc&code_challenge_method=S256&state=s9`;
  const page = await (await web(url)).text();
  assert.match(page, /Angemeldet als<b>max@example\.org<\/b>/);
  const req = page.match(/name="req" value="([^"]+)"/)[1];
  const r = await web('/authorize', { req, mode: 'web' });
  assert.equal(r.status, 302);
  assert.match(r.headers.get('location'), /^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?code=.+&state=s9$/);
});

await step('notes tools via MCP', async () => {
  let r = await acctClient.callTool({ name: 'notiz_anlegen', arguments: { text: 'Bio-Referat fertig machen', faellig: D1 } });
  assert.match(text(r), /Aufgabe gespeichert/);
  r = await acctClient.callTool({ name: 'notiz_anlegen', arguments: { text: 'Pinsel kaufen', art: 'notiz' } });
  r = await acctClient.callTool({ name: 'notizen', arguments: {} });
  const t = text(r);
  assert.match(t, /\[ \] Bio-Referat fertig machen – fällig/);
  assert.match(t, /Pinsel kaufen/);
  const id = t.match(/Bio-Referat.*\(id (\d+)\)/)[1];
  r = await acctClient.callTool({ name: 'tagesplan', arguments: { datum: D1 } });
  assert.match(text(r), /Eigene offene Aufgaben bis zu diesem Tag/);
  r = await acctClient.callTool({ name: 'aufgabe_erledigt', arguments: { id } });
  assert.match(text(r), /als erledigt abgehakt/);
  r = await acctClient.callTool({ name: 'notizen', arguments: { art: 'alle' } });
  assert.match(text(r), /\[x\] Bio-Referat/);
  r = await client.callTool({ name: 'notizen', arguments: {} });
  assert.ok(r.isError && /nur mit einem ISGY-KI-Konto/.test(text(r)));
});

await step('extension: login + two-way note sync + session refresh', async () => {
  const api = (path, body, token) => fetch(BASE + '/api/ext/' + path, { method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
  let r = await api('login', { email: EMAIL, password: 'falsch!!' });
  assert.equal(r.status, 401);
  r = await api('login', { email: EMAIL, password: PW });
  const j = await r.json();
  assert.equal(j.email, 'max@example.org');
  extToken = j.token;
  // local notes: one new to-do, plus an edit of the AI's note, plus deleting the done task
  const server = (await (await api('sync', {}, extToken)).json()).notes;
  const memo = server.find((n) => n.type === 'note'), task = server.find((n) => n.type === 'todo');
  r = await api('sync', { notes: [
    { id: 1700000000000, type: 'todo', text: 'Mathe S. 42', date: '', done: false, updated: Date.now() },
    { ...memo, text: 'Pinsel + Farben kaufen', updated: Date.now() },
    { id: task.id, deleted: true, updated: Date.now() },
    { ...memo, text: 'veraltet', updated: 1 },
  ] }, extToken);
  const out = await r.json();
  assert.deepEqual(out.notes.map((n) => n.text).sort(), ['Mathe S. 42', 'Pinsel + Farben kaufen']);
  const t = text(await acctClient.callTool({ name: 'notizen', arguments: { art: 'alle' } }));
  assert.match(t, /Mathe S\. 42/);
  assert.ok(!/Bio-Referat/.test(t));
  // account uses a portal password → the extension's session is not stored over it
  r = await api('sync', { session: { c: { PHPSESSID: 'x'.repeat(20) }, s: 'y', k: 'AppKey123' } }, extToken);
  assert.equal((await r.json()).credKind, 'pw');
  assert.equal(dbState.accounts.values().next().value.cred_kind, 'pw');
  // QR pairing: connected extension makes a short-lived code, the phone swaps it once for its own token
  assert.equal((await api('pair', {})).status, 401);
  const pair = (await (await api('pair', {}, extToken)).json()).code;
  assert.ok(pair);
  assert.equal((await api('sync', {}, pair)).status, 401); // a pair code is not a token
  assert.equal((await api('redeem', { code: extToken })).status, 401); // a token is not a pair code
  r = await api('redeem', { code: pair });
  const phone = await r.json();
  assert.equal(phone.email, 'max@example.org');
  assert.equal((await api('sync', {}, phone.token)).status, 200);
  // settings: the newer copy wins; a fresh device (updated 1) gets the account's settings
  r = await api('sync', { settings: { data: { hiddenSubjects: 'Ev, Eth', pins: [{ href: 'index.php?page=ext_news', label: 'News' }] }, updated: 5000 } }, extToken);
  assert.equal((await r.json()).settings.data.hiddenSubjects, 'Ev, Eth');
  r = await api('sync', { settings: { data: { hiddenSubjects: '' }, updated: 1 } }, phone.token);
  const st = (await r.json()).settings;
  assert.equal(st.updated, 5000);
  assert.equal(st.data.pins[0].label, 'News');
  assert.equal((await (await api('sync', { settings: { data: [], updated: 9000 } }, phone.token)).json()).settings.updated, 5000); // not an object → ignored
  assert.equal((await api('redeem', { code: pair })).status, 401); // single use
  const page = await (await web('/konto')).text();
  assert.match(page, /Verbunden · zuletzt synchronisiert/);
  assert.match(page, /Mathe S\. 42/);
});

await step('extension session refresh for Office-365 accounts', async () => {
  const api = (path, body, token) => fetch(BASE + '/api/ext/' + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify(body) });
  await web('/konto/zugang-entfernen', {});
  assert.equal(dbState.accounts.values().next().value.cred, null);
  let r = await acctClient.callTool({ name: 'stundenplan', arguments: {} });
  assert.ok(r.isError && /noch kein isgy-intern-Zugang hinterlegt/.test(text(r)));
  r = await api('sync', { session: { c: { PHPSESSID: 'invalidsession123456' }, s: 'x', k: 'AppKey123' } }, extToken);
  assert.equal((await r.json()).session, 'ungültig');
  const login = await fetch('http://127.0.0.1:4100/index.php?page=login&authorize=1', { method: 'POST', body: (() => { const f = new FormData(); f.set('username', USER.username); f.set('password', USER.password); return f; })() });
  const sid = login.headers.getSetCookie()[0].match(/PHPSESSID=(\w+)/)[1];
  r = await api('sync', { session: { c: { PHPSESSID: sid }, s: sid, k: 'AppKey123' } }, extToken);
  assert.equal((await r.json()).session, 'gespeichert');
  r = await api('sync', { session: { c: { PHPSESSID: sid }, s: sid, k: 'AppKey123' } }, extToken);
  assert.equal((await r.json()).session, 'unverändert');
  r = await acctClient.callTool({ name: 'vertretungen', arguments: { datum: D1 } });
  assert.match(text(r), /ENTFÄLLT/);
});

await step('sign out everywhere → all account tokens stop working', async () => {
  await web('/konto/ueberall-abmelden', {});
  assert.equal(jar.c, ''); // cookie cleared
  const r = await fetch(MCP, { method: 'POST', headers: { authorization: 'Bearer ' + acctProv.s.tokens.access_token, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
  assert.equal(r.status, 401);
  const e = await fetch(BASE + '/api/ext/sync', { method: 'POST', headers: { authorization: 'Bearer ' + extToken, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(e.status, 401);
  const rt = await fetch(BASE + '/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: acctProv.s.tokens.refresh_token, client_id: acctProv.s.client.client_id }) });
  assert.equal(rt.status, 400);
});

await step('forgot password: e-mail link sets a new password once', async () => {
  const PW2 = 'neuespasswort2';
  let page = await (await web('/konto')).text();
  assert.ok(page.includes('href="/konto?vergessen"'));
  assert.match(await (await web('/konto?vergessen')).text(), /Link schicken/);
  // unknown address: same answer, no e-mail
  let r = await web('/konto/vergessen', { email: 'niemand@example.org' });
  assert.match(await r.text(), /Wenn es für <b>niemand@example\.org<\/b> ein Konto gibt/);
  assert.equal(mails.length, 0);
  r = await web('/konto/vergessen', { email: EMAIL });
  assert.match(await r.text(), /ein Konto gibt/);
  assert.equal(mails.length, 1);
  assert.deepEqual(mails[0].to, ['max@example.org']);
  assert.equal(mails[0].from, process.env.MAIL_FROM);
  const link = mails[0].text.match(/http:\/\/localhost:3100\/konto\?reset=\S+/)?.[0];
  assert.ok(link && mails[0].html.includes(link), mails[0].text);
  // throttled: no second e-mail right away
  await web('/konto/vergessen', { email: EMAIL });
  assert.equal(mails.length, 1);
  const token = new URL(link).searchParams.get('reset');
  page = await (await web(link.replace('http://localhost:3100', ''))).text();
  assert.match(page, /Neues Passwort festlegen/);
  assert.match(page, /max@example\.org/);
  r = await web('/konto/neues-passwort', { token, password: PW2, password2: 'anders123' });
  assert.match(await r.text(), /stimmen nicht überein/);
  r = await web('/konto/neues-passwort', { token: token.slice(0, 20) + (token[20] === 'A' ? 'B' : 'A') + token.slice(21), password: PW2, password2: PW2 });
  assert.match(await r.text(), /abgelaufen oder wurde schon benutzt/);
  const tv = [...dbState.accounts.values()][0].token_version;
  r = await web('/konto/neues-passwort', { token, password: PW2, password2: PW2 });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get('location'), '/konto?ok=passwort');
  assert.match(await (await web('/konto?ok=passwort')).text(), /Neues Passwort gespeichert/);
  assert.equal([...dbState.accounts.values()][0].token_version, tv, 'no sign-out without the checkbox');
  // link works only once; old password is gone
  r = await web('/konto/neues-passwort', { token, password: 'drittespw3', password2: 'drittespw3' });
  assert.match(await r.text(), /abgelaufen oder wurde schon benutzt/);
  assert.match(await (await web(link.replace('http://localhost:3100', ''))).text(), /abgelaufen oder wurde schon benutzt/);
  assert.match(await (await web('/konto/anmelden', { email: EMAIL, password: PW })).text(), /E-Mail-Adresse oder Passwort ist falsch/);
  assert.equal((await web('/konto/anmelden', { email: EMAIL, password: PW2 })).status, 303);
});

await step('change password on the account page', async () => {
  const PW2 = 'neuespasswort2';
  let r = await web('/konto/passwort', { current: 'falsch!!', password: PW, password2: PW });
  assert.match(await r.text(), /aktuelle Passwort ist falsch/);
  r = await web('/konto/passwort', { current: PW2, password: 'kurz', password2: 'kurz' });
  assert.match(await r.text(), /mindestens 8 Zeichen/);
  const tv = [...dbState.accounts.values()][0].token_version;
  r = await web('/konto/passwort', { current: PW2, password: PW, password2: PW, everywhere: '1' });
  assert.equal(r.status, 303);
  assert.equal([...dbState.accounts.values()][0].token_version, tv + 1, 'signed out everywhere');
  // the fresh cookie still works
  assert.match(await (await web('/konto?ok=passwort-ueberall')).text(), /Alle KI-Assistenten und die Erweiterung wurden abgemeldet/);
  assert.equal((await web('/konto/anmelden', { email: EMAIL, password: PW })).status, 303);
});

await step('delete account', async () => {
  let r = await web('/konto/anmelden', { email: EMAIL, password: PW });
  assert.equal(r.status, 303);
  r = await web('/konto/loeschen', {});
  assert.match(await r.text(), /Häkchen/);
  r = await web('/konto/loeschen', { confirm: '1' });
  assert.equal(r.status, 303);
  assert.equal(dbState.accounts.size, 0);
  assert.equal(dbState.notes.size, 0);
});

await step('SEO: home page meta, canonical, Open Graph, JSON-LD', async () => {
  const r = await fetch(BASE + '/');
  const h = await r.text();
  assert.equal(r.status, 200);
  assert.match(r.headers.get('x-robots-tag'), /index, follow/);
  assert.match(r.headers.get('cache-control'), /s-maxage=3600/);
  const title = h.match(/<title>([^<]+)<\/title>/)[1];
  assert.ok(title.length >= 30 && title.length <= 65, `title length ${title.length}: ${title}`);
  const desc = h.match(/<meta name="description" content="([^"]+)"/)[1];
  assert.ok(desc.length >= 100 && desc.length <= 165, `description length ${desc.length}`);
  assert.match(h, /<meta name="robots" content="index,follow/);
  assert.match(h, /<link rel="canonical" href="https:\/\/isgy-intern-plus\.vercel\.app\/">/);
  assert.match(h, /<meta property="og:image" content="https:\/\/isgy-intern-plus\.vercel\.app\/assets\/og\.png">/);
  assert.match(h, /<meta name="twitter:card" content="summary_large_image">/);
  assert.equal((h.match(/<h1[ >]/g) || []).length, 1, 'exactly one h1');
  assert.ok(!/<img(?![^>]*\balt=)[^>]*>/.test(h), 'every img has an alt');
  assert.ok(h.includes('id="ai-claude"') && h.includes('id="ai-openai"') && h.includes('id="ai-gemini"'), 'logo sprite');
  assert.ok(h.includes('<use href="#ai-claude"/>'));
  const ld = [...h.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)].map((m) => JSON.parse(m[1]));
  assert.deepEqual(ld.map((x) => x['@type']), ['WebSite', 'SoftwareApplication', 'FAQPage']);
  const faq = ld.find((x) => x['@type'] === 'FAQPage').mainEntity;
  assert.ok(faq.length >= 5);
  for (const q of faq) assert.ok(h.includes(q.name.replace(/&/g, '&amp;')), 'FAQ question is visible on the page: ' + q.name);
  // the AI page at /mcp is indexable too, with its own title, canonical and structured data
  const mp = await fetch(BASE + '/mcp', { headers: { accept: 'text/html,application/xhtml+xml' } });
  const mh = await mp.text();
  assert.equal(mp.status, 200);
  assert.match(mp.headers.get('x-robots-tag'), /index, follow/);
  assert.doesNotMatch(mp.headers.get('cache-control'), /s-maxage/, 'the MCP endpoint page is not CDN-cached');
  const mtitle = mh.match(/<title>([^<]+)<\/title>/)[1];
  assert.ok(mtitle.length >= 30 && mtitle.length <= 65 && mtitle !== title, `/mcp title: ${mtitle}`);
  const mdesc = mh.match(/<meta name="description" content="([^"]+)"/)[1];
  assert.ok(mdesc.length >= 100 && mdesc.length <= 165 && mdesc !== desc, `/mcp description length ${mdesc.length}`);
  assert.match(mh, /<link rel="canonical" href="https:\/\/isgy-intern-plus\.vercel\.app\/mcp">/);
  assert.equal((mh.match(/<h1[ >]/g) || []).length, 1, 'exactly one h1 on /mcp');
  const mld = [...mh.matchAll(/<script type="application\/ld\+json">([^<]+)<\/script>/g)].map((m) => JSON.parse(m[1]));
  assert.deepEqual(mld.map((x) => x['@type']), ['SoftwareApplication', 'BreadcrumbList', 'FAQPage']);
  for (const q of mld[2].mainEntity) assert.ok(mh.includes(q.name.replace(/&/g, '&amp;')), 'FAQ question on /mcp: ' + q.name);
  // pages that must not be indexed
  for (const path of ['/konto', '/schluessel', '/nirgends']) {
    const x = await fetch(BASE + path);
    assert.match(x.headers.get('x-robots-tag'), /noindex/);
    assert.match(await x.text(), /<meta name="robots" content="noindex,nofollow">/);
  }
  assert.equal((await fetch(BASE + '/nirgends')).status, 404);
});

await step('SEO: robots, sitemap, manifest, llms.txt, HEAD, legacy redirect', async () => {
  const robots = await (await fetch(BASE + '/robots.txt')).text();
  assert.match(robots, /Sitemap: https:\/\/isgy-intern-plus\.vercel\.app\/sitemap\.xml/);
  assert.match(robots, /Disallow: \/konto/);
  const sm = await fetch(BASE + '/sitemap.xml');
  assert.match(sm.headers.get('content-type'), /xml/);
  const smt = await sm.text();
  assert.match(smt, /<loc>https:\/\/isgy-intern-plus\.vercel\.app\/<\/loc>/);
  assert.match(smt, /image:loc/);
  assert.match(smt, /<loc>https:\/\/isgy-intern-plus\.vercel\.app\/mcp<\/loc>/);
  assert.doesNotMatch(robots, /Disallow: \/mcp/);
  const man = await (await fetch(BASE + '/site.webmanifest')).json();
  assert.equal(man.lang, 'de');
  for (const i of man.icons) assert.equal((await fetch(BASE + i.src)).status, 200, i.src);
  assert.match(await (await fetch(BASE + '/llms.txt')).text(), /^# ISGY Intern Plus/);
  const head = await fetch(BASE + '/', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal((await head.text()), '');
  const legacy = await fetch(BASE + '/', { redirect: 'manual', headers: { 'x-forwarded-host': 'isgy-intern-mcp.vercel.app' } });
  assert.equal(legacy.status, 301);
  assert.equal(legacy.headers.get('location'), 'https://isgy-intern-plus.vercel.app/');
  const legacyMcp = await fetch(BASE + '/mcp', { redirect: 'manual', headers: { accept: 'text/html', 'x-forwarded-host': 'isgy-intern-mcp.vercel.app' } });
  assert.equal(legacyMcp.status, 301);
  assert.equal(legacyMcp.headers.get('location'), 'https://isgy-intern-plus.vercel.app/mcp');
  // the old address still serves the connection itself
  const oauth = await fetch(BASE + '/.well-known/oauth-authorization-server', { headers: { 'x-forwarded-host': 'isgy-intern-mcp.vercel.app' } });
  assert.equal(oauth.status, 200);
});

await step('legal pages: Impressum + Datenschutzerklärung', async () => {
  for (const [path, must] of [['/impressum', [/Angaben gemäß § 5 Digitale-Dienste-Gesetz/, /Erika Mustermann/, /Musterweg 1/, /85737 Ismaning/, /mailto:erika@example\.org/]],
    ['/datenschutz', [/Verantwortlicher/, /Erika Mustermann/, /Art\. 6 Abs\. 1 lit\. b DSGVO/, /Vercel/, /Supabase/, /BayLDA/, /Beschwerderecht/, /AES-256-GCM/, /Kinder und Jugendliche/]]]) {
    const r = await fetch(BASE + path);
    const t = await r.text();
    assert.equal(r.status, 200, path);
    assert.match(r.headers.get('x-robots-tag'), /noindex, follow/);
    for (const re of must) assert.match(t, re, path + ' ' + re);
    assert.ok(t.includes('href="/impressum"') && t.includes('href="/datenschutz"'), 'footer links on ' + path);
  }
  // the legal pages are linked from the start page and the login pages, but not listed in the sitemap
  const home = await (await fetch(BASE + '/')).text();
  assert.ok(home.includes('href="/impressum"') && home.includes('href="/datenschutz"'));
  assert.ok(!(await (await fetch(BASE + '/sitemap.xml')).text()).includes('impressum'));
  // missing operator data is shown as a visible warning, not as empty fields
  const saved = process.env.OPERATOR_NAME; process.env.OPERATOR_NAME = '';
  assert.match(await (await fetch(BASE + '/impressum')).text(), /noch nicht hinterlegt/);
  process.env.OPERATOR_NAME = saved;
});

await step('search console verification (meta tag + html file)', async () => {
  assert.match(await (await fetch(BASE + '/')).text(), /<meta name="google-site-verification" content="tok_ABC-123">/);
  const f = await fetch(BASE + '/google0123456789abcdef.html');
  assert.equal(f.status, 200);
  assert.equal(await f.text(), 'google-site-verification: google0123456789abcdef.html');
  assert.equal((await fetch(BASE + '/google0123456789abcdee.html')).status, 404);
  assert.ok(!(await (await fetch(BASE + '/impressum')).text()).includes('google-site-verification'), 'only on the start page');
});

await step('logos and icons are served with the right types', async () => {
  const want = { '/assets/logo-512.png': 'image/png', '/assets/og.png': 'image/png', '/assets/claude.svg': 'image/svg+xml', '/assets/openai.svg': 'image/svg+xml', '/assets/gemini.svg': 'image/svg+xml', '/favicon.ico': 'image/x-icon', '/apple-touch-icon.png': 'image/png' };
  for (const [path, type] of Object.entries(want)) {
    const r = await fetch(BASE + path);
    assert.equal(r.status, 200, path);
    assert.equal(r.headers.get('content-type'), type, path);
    assert.match(r.headers.get('cache-control'), /max-age/);
    const buf = Buffer.from(await r.arrayBuffer());
    if (type === 'image/png') assert.equal(buf.subarray(1, 4).toString(), 'PNG', path + ' is a real PNG');
    else if (type === 'image/svg+xml') assert.match(buf.toString(), /^<svg/, path);
  }
  assert.equal(await (await fetch(BASE + '/assets/../lib/db.js')).status, 404);
  assert.equal(await (await fetch(BASE + '/assets/nope.png')).status, 404);
});

await step('login page shows the real logo of the connecting assistant', async () => {
  const reg = async (name, uri) => (await (await fetch(BASE + '/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: [uri], client_name: name }) })).json()).client_id;
  for (const [name, uri, brand] of [['Claude', 'https://claude.ai/api/mcp/auth_callback', 'claude'], ['ChatGPT', 'https://chatgpt.com/connector_platform_oauth_redirect', 'openai'], ['Gemini CLI', 'http://localhost:7777/oauth/callback', 'gemini'], ['Cursor', 'https://cursor.com/cb', null]]) {
    const id = await reg(name, uri);
    const page = await (await fetch(`${BASE}/authorize?response_type=code&client_id=${id}&redirect_uri=${encodeURIComponent(uri)}&code_challenge=abc&code_challenge_method=S256`)).text();
    if (brand) assert.ok(page.includes(`<use href="#ai-${brand}"/>`), name);
    else assert.ok(!page.includes('class="av brand"'), name);
    assert.ok(page.includes('/assets/logo-96.png'), 'ISGY logo on the login page');
  }
});

await step('Firefox update manifest offers the AMO version', async () => {
  const { updatesJson, GECKO_ID } = await import('../lib/site.js');
  assert.deepEqual(updatesJson({ version: '1.6.3', firefox: { version: '1.6.3', file: 'https://x/a.xpi' } }).addons[GECKO_ID].updates, [{ version: '1.6.3', update_link: 'https://x/a.xpi' }]);
  assert.deepEqual(updatesJson({ version: '1.6.3', firefox: null }).addons[GECKO_ID].updates, []);
});

await step('download buttons send other browsers to Firefox', async () => {
  const go = async (path, ua) => { const r = await fetch(BASE + path, { redirect: 'manual', headers: { 'user-agent': ua } }); assert.equal(r.status, 302); assert.match(r.headers.get('cache-control'), /no-store/); return r.headers.get('location'); };
  const chrome = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/131.0 Safari/537.36';
  const chromeAndroid = 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';
  const fxAndroid = 'Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0';
  assert.match(await go('/download/firefox.xpi', chrome), /mozilla\.org\/de\/firefox/);
  assert.match(await go('/download/firefox.xpi', chromeAndroid), /play\.google\.com.*org\.mozilla\.firefox/);
  assert.match(await go('/download/android', chromeAndroid), /play\.google\.com/);
  assert.match(await go('/download/android', fxAndroid), /addons\.mozilla\.org\/de\/firefox\/addon\/isgy-intern-plus\/$/);
  assert.match(await go('/download/firefox.xpi', 'Mozilla/5.0 (Windows NT 10.0; rv:133.0) Gecko/20100101 Firefox/133.0'), /addons\.mozilla\.org/);
  assert.match(await (await fetch(BASE + '/')).text(), /href="\/download\/android"/);
});

await step('start page (/) and AI page (/mcp); MCP clients still get the endpoint', async () => {
  const home = await (await fetch(BASE + '/')).text();
  for (const id of ['funktionen', 'installieren', 'ki', 'datenschutz', 'faq']) assert.ok(home.includes(`id="${id}"`), 'section ' + id);
  assert.ok(home.includes('href="/mcp"') && home.includes('<use href="#ai-claude"/>') && home.includes('/assets/kit/system.css'), 'links to /mcp, AI logos, design kit');
  assert.ok(!(await (await fetch(BASE + '/konto')).text()).includes('id="br-chrome"'), 'browser logos only where used');
  const page = await (await fetch(BASE + '/mcp', { headers: { accept: 'text/html' } })).text();
  assert.match(page, /<code id="url">http:\/\/localhost:3100\/mcp<\/code>/);
  assert.ok(page.includes('aria-current="page"'));
  // MCP clients: no HTML, same behaviour as before
  for (const headers of [{ accept: 'application/json, text/event-stream' }, { accept: 'text/html', authorization: 'Bearer nope' }]) {
    const r = await fetch(BASE + '/mcp', { headers });
    assert.equal(r.status, 401, JSON.stringify(headers));
    assert.match(r.headers.get('www-authenticate'), /resource_metadata=/);
  }
  const post = await fetch(BASE + '/mcp', { method: 'POST', headers: { accept: 'text/html, application/json', 'content-type': 'application/json' }, body: '{}' });
  assert.equal(post.status, 401);
  assert.equal((await (await fetch(BASE + '/.well-known/oauth-protected-resource')).json()).resource_documentation, BASE + '/mcp');
});

server.close(); mock.close(); supa.close(); mailSrv.close();
console.log(failures ? `\n${failures} Fehler` : '\nAlle Tests bestanden.');
process.exit(failures ? 1 : 0);
