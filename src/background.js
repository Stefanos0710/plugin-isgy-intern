// Content scripts can't open the options page themselves.
const portalCookies = async (url) => Object.fromEntries((await chrome.cookies.getAll({ url: new URL(url).origin + '/' })).map((c) => [c.name, c.value]));

// KI-Konto (ISGY Intern MCP server): log in once, then sync notes and the portal session. Token stays in storage.local.
async function aiCall(path, body, token, server) {
  const r = await fetch(server + '/api/ext/' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
    body: JSON.stringify(body),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}
async function aiLogin({ email, password, server }) {
  if (!(await dcGranted())) return { error: 'Ohne deine Zustimmung zur Datenübertragung kann das KI-Konto nicht verbunden werden.' };
  const { status, data } = await aiCall('login', { email, password }, null, server);
  if (status !== 200 || !data.token) return { error: data.error || `Anmeldung fehlgeschlagen (${status}).` };
  await chrome.storage.local.set({ aiAccount: { server, token: data.token, email: data.email }, aiLastSync: 0 });
  await chrome.storage.local.remove(['settingsLast', 'settingsUpdated']); // the account's settings win on connect
  return { ok: true, email: data.email };
}
// QR pairing: a connected browser asks for a 5-minute code (shown as QR); the phone swaps it for its own token.
async function aiPair() {
  const { aiAccount: a } = await chrome.storage.local.get('aiAccount');
  if (!a?.token) return { error: 'Nicht verbunden.' };
  const { status, data } = await aiCall('pair', {}, a.token, a.server).catch((e) => ({ status: 0, data: { error: e.message } }));
  return status === 200 && data.code ? { code: data.code, expires: data.expires } : { error: data.error || `Server nicht erreichbar (${status}).` };
}
async function aiRedeem({ code, server }) {
  if (!(await dcGranted())) return { error: 'Ohne deine Zustimmung zur Datenübertragung kann das KI-Konto nicht verbunden werden.' };
  const { status, data } = await aiCall('redeem', { code }, null, server).catch((e) => ({ status: 0, data: { error: e.message } }));
  if (status !== 200 || !data.token) return { error: data.error || `Verbinden fehlgeschlagen (${status}).` };
  await chrome.storage.local.set({ aiAccount: { server, token: data.token, email: data.email }, aiLastSync: 0 });
  await chrome.storage.local.remove(['settingsLast', 'settingsUpdated']); // the account's settings win on connect
  return { ok: true, email: data.email };
}
// Firefox: the KI-Konto sends data only after the user agreed (optional data_collection_permissions, asked in the
// settings). Other browsers have no such permission.
const DC = chrome.runtime.getManifest().browser_specific_settings?.gecko?.data_collection_permissions?.optional || [];
// A browser whose permissions API doesn't know data_collection has no such consent: then nothing blocks the sync.
const dcGranted = async () => !DC.length || chrome.permissions.contains({ data_collection: DC }).catch(() => true);

async function aiSync({ session, notes }, sender) {
  const { aiAccount: a } = await chrome.storage.local.get('aiAccount');
  if (!a?.token) return { off: true };
  if (!(await dcGranted())) {
    await chrome.storage.local.set({ aiAccount: { ...a, error: 'Bitte in den Einstellungen die Datenübertragung erlauben.' } });
    return { error: 'consent' };
  }
  const body = { notes };
  if (session) body.session = { ...session, c: await portalCookies(sender.url) };
  // Settings (chrome.storage.sync: subjects, pins, shortcuts ...) follow the account; the newer copy wins.
  // Changed since the last sync → stamped now; never synced on this device → 1, so the account's copy wins.
  const settings = await chrome.storage.sync.get(null);
  const { settingsLast, settingsUpdated = 0 } = await chrome.storage.local.get(['settingsLast', 'settingsUpdated']);
  const json = stableJson(settings);
  const updated = settingsLast === undefined ? 1 : json !== settingsLast ? Date.now() : settingsUpdated;
  body.settings = { data: settings, updated };
  const { status, data } = await aiCall('sync', body, a.token, a.server).catch((e) => ({ status: 0, data: { error: e.message } }));
  if (status === 401) {
    await chrome.storage.local.set({ aiAccount: { ...a, token: '', error: data.error || 'Abgemeldet.' } });
    return { error: data.error };
  }
  if (status !== 200) return { error: data.error || `Server nicht erreichbar (${status}).` };
  await chrome.storage.local.set({ aiAccount: { ...a, error: '', lastSync: Date.now(), credKind: data.credKind, session: data.session || a.session } });
  const st = data.settings;
  if (st?.data && st.updated > updated) {
    // ponytail: a setting changed during the request is overwritten by the account's newer copy
    const keep = new Set(Object.keys(st.data));
    await chrome.storage.sync.remove(Object.keys(settings).filter((k) => !keep.has(k))); // missing → default
    await chrome.storage.sync.set(st.data);
    await chrome.storage.local.set({ settingsLast: stableJson(await chrome.storage.sync.get(null)), settingsUpdated: st.updated });
  } else if (st) await chrome.storage.local.set({ settingsLast: json, settingsUpdated: updated });
  return data;
}
const stableJson = (o) => JSON.stringify(Object.keys(o).sort().map((k) => [k, o[k]]));

// Update notice: GitHub's latest release vs. the installed version. Only the version number is compared; no user data is sent.
const REPO = 'Stefanos0710/plugin-isgy-intern';
const isNewer = (a, b) => { const x = a.split('.').map(Number), y = b.split('.').map(Number); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };
async function checkUpdate() {
  const { updateCheck = true } = await chrome.storage.sync.get('updateCheck');
  const { updateCheckedAt = 0 } = await chrome.storage.local.get('updateCheckedAt');
  if (!updateCheck) { chrome.action.setBadgeText({ text: '' }); return chrome.storage.local.remove('update'); }
  if (Date.now() - updateCheckedAt < 12 * 36e5) return;
  await chrome.storage.local.set({ updateCheckedAt: Date.now() });
  const r = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } });
  if (!r.ok) return;
  const rel = await r.json();
  const version = String(rel.tag_name || '').replace(/^v/, '');
  if (!/^\d+\.\d+\.\d+$/.test(version)) return;
  const firefox = chrome.runtime.getURL('').startsWith('moz-');
  const file = firefox ? 'isgy-intern-plus-firefox.xpi' : 'isgy-intern-plus-chromium.zip';
  // Firefox only installs files signed by Mozilla, which may come later than the release: announce the update once the
  // signed file of exactly this version (isgy-intern-plus-<version>-firefox.xpi) is attached.
  const ready = !firefox || (rel.assets || []).some((a) => a.name === `isgy-intern-plus-${version}-firefox.xpi`);
  const newer = ready && isNewer(version, chrome.runtime.getManifest().version);
  await chrome.storage.local.set({ update: newer ? { version, url: `https://github.com/${REPO}/releases/latest/download/${file}` } : null });
  chrome.action.setBadgeText({ text: newer ? '1' : '' });
  if (newer) chrome.action.setBadgeBackgroundColor({ color: '#e8730c' });
}
const safeCheck = () => checkUpdate().catch(() => {});
chrome.runtime.onStartup.addListener(safeCheck);
chrome.runtime.onInstalled.addListener(safeCheck);

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg === 'update-check') { checkUpdate().catch(() => {}).then(() => reply(true)); return true; }
  if (msg === 'open-options') chrome.runtime.openOptionsPage();
  // QR scanner on the portal page: jsQR is a plain script, so it goes into the content-script world of that frame.
  if (msg === 'load-jsqr') {
    chrome.scripting.executeScript({ target: { tabId: sender.tab.id, frameIds: [sender.frameId] }, files: ['lib/jsqr.js'] })
      .then(() => reply(true), (e) => reply({ error: e.message }));
    return true;
  }
  if (msg?.type === 'ai-login') { aiLogin(msg).then(reply, (e) => reply({ error: e.message })); return true; }
  if (msg?.type === 'ai-pair') { aiPair().then(reply, (e) => reply({ error: e.message })); return true; }
  if (msg?.type === 'ai-redeem') { aiRedeem(msg).then(reply, (e) => reply({ error: e.message })); return true; }
  if (msg?.type === 'ai-sync') { aiSync(msg, sender).then(reply, (e) => reply({ error: e.message })); return true; }
  // Portal cookies for the AI connection code; content scripts can't read HttpOnly cookies.
  if (msg === 'portal-cookies') {
    portalCookies(sender.url).then(reply, () => reply({}));
    return true;
  }
});
chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());
