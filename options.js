const $ = (id) => document.getElementById(id);
const FIELDS = Object.keys(ISGY_DEFAULTS).filter((k) => k !== 'pins');

async function load() {
  const s = Object.assign({}, ISGY_DEFAULTS, await chrome.storage.sync.get(null));
  for (const k of FIELDS) {
    const el = $(k);
    if (el.type === 'checkbox') el.checked = s[k];
    else el.value = s[k];
  }
  const pins = $('pins');
  pins.replaceChildren(...(s.pins || []).map((p, i) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.className = 'ghost'; b.textContent = 'lösen';
    b.onclick = async () => { s.pins.splice(i, 1); await chrome.storage.sync.set({ pins: s.pins }); load(); };
    li.append(`${p.label} `, b);
    return li;
  }));
  if (!s.pins?.length) pins.textContent = 'Keine.';
  document.documentElement.style.setProperty('--accent', s.accent);
  const { kuerzel, kuerzelLoaded, stundenplan } = await chrome.storage.local.get(['kuerzel', 'kuerzelLoaded', 'stundenplan']);
  renderTimetable(stundenplan, kuerzel || {});
  $('kzInfo').textContent = kuerzel ? `${Object.keys(kuerzel).length} Kürzel gespeichert (geladen ${new Date(kuerzelLoaded).toLocaleString('de-DE')}).` : 'Noch keine Kürzel geladen.';
}

// Timetable saved by the content script; click a subject to toggle it in hiddenSubjects (saved right away).
const hiddenSet = () => new Set($('hiddenSubjects').value.split(',').map((x) => x.trim()).filter(Boolean));
function renderTimetable(sp, kz) {
  const box = $('tt');
  const plan = (sp?.plan || []).slice(0, 5);
  if (!plan.some((d) => d?.length)) {
    box.innerHTML = '<p>Noch kein Stundenplan gespeichert. Öffne einmal das Dashboard auf isgy-intern.de und lade diese Seite dann neu.</p>';
    return;
  }
  const hidden = hiddenSet();
  const hours = Math.max(...plan.map((d) => d?.length || 0));
  const el = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; e.append(...kids); return e; };
  const table = el('table', 'tt', el('tr', '', el('th', ''), ...['Mo', 'Di', 'Mi', 'Do', 'Fr'].map((d) => el('th', '', d))));
  for (let i = 0; i < hours; i++) {
    const tr = el('tr', '', el('th', '', String(i + 1)));
    for (const day of plan) {
      const td = el('td', '');
      for (const slot of day?.[i] || []) {
        const subj = String(slot.subject || '').trim();
        if (!subj) continue;
        const t = String(slot.teacher || '').trim();
        const chip = el('button', 'chip' + (hidden.has(subj) ? ' off' : ''), subj, el('small', '', kz[t] || t));
        chip.type = 'button';
        chip.dataset.subject = subj;
        chip.title = hidden.has(subj) ? `${subj} wieder einblenden` : `Ich habe ${subj} nicht`;
        td.append(chip);
      }
      tr.append(td);
    }
    table.append(tr);
  }
  if (sp.cls) box.replaceChildren(el('small', '', `Klasse ${sp.cls}`), table);
  else box.replaceChildren(table);
}
$('tt').onclick = async (e) => {
  const subj = e.target.closest('.chip')?.dataset.subject;
  if (!subj) return;
  const hidden = hiddenSet();
  hidden.has(subj) ? hidden.delete(subj) : hidden.add(subj);
  $('hiddenSubjects').value = [...hidden].join(', ');
  await chrome.storage.sync.set({ hiddenSubjects: $('hiddenSubjects').value });
  for (const c of document.querySelectorAll('.chip[data-subject]')) {
    const off = hidden.has(c.dataset.subject);
    c.classList.toggle('off', off);
    c.title = off ? `${c.dataset.subject} wieder einblenden` : `Ich habe ${c.dataset.subject} nicht`;
  }
};

$('save').onclick = async () => {
  const out = {};
  for (const k of FIELDS) {
    const el = $(k);
    out[k] = el.type === 'checkbox' ? el.checked : el.type === 'number' ? Number(el.value) || ISGY_DEFAULTS[k] : el.value;
  }
  await chrome.storage.sync.set(out);
  $('status').textContent = 'Gespeichert ✓';
  setTimeout(() => ($('status').textContent = ''), 2000);
};
$('reset').onclick = async () => {
  const { pins } = await chrome.storage.sync.get('pins');
  await chrome.storage.sync.clear();
  if (pins) await chrome.storage.sync.set({ pins });
  load();
};
$('kzReset').onclick = async () => { await chrome.storage.local.remove(['kuerzel', 'kuerzelLoaded', 'kuerzelFailed', 'cache']); load(); };
$('exportNotes').onclick = async () => {
  const { notes = [] } = await chrome.storage.local.get('notes');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(notes, null, 2)], { type: 'application/json' }));
  a.download = 'isgy-notizen.json';
  a.click();
};
load();

// ---------- KI-Konto ----------
// Firefox asks for consent before the KI-Konto may send data (optional data_collection_permissions in the manifest).
const DC = chrome.runtime.getManifest().browser_specific_settings?.gecko?.data_collection_permissions?.optional || [];
// request() fails in some places (e.g. the settings dialog on Firefox for Android): then the answer from contains() counts,
// and a browser whose API doesn't know data_collection at all has no such consent.
const askConsent = async () => {
  if (!DC.length) return true;
  try { if (await chrome.permissions.request({ data_collection: DC })) return true; } catch {}
  return chrome.permissions.contains({ data_collection: DC }).catch(() => true);
};
const NO_CONSENT = 'Ohne deine Zustimmung zur Datenübertragung kann das KI-Konto nicht verbunden werden. Kam keine Abfrage? Dann öffne die Einstellungen über das Add-on-Menü des Browsers (Erweiterungen → ISGY Intern Plus → Einstellungen) und verbinde dort.';
$('aiGrant').onclick = async () => { if (await askConsent()) { const { aiAccount: a } = await chrome.storage.local.get('aiAccount'); await chrome.storage.local.set({ aiAccount: { ...a, error: '' } }); } loadAi(); };
async function loadAi() {
  const { aiAccount: a } = await chrome.storage.local.get('aiAccount');
  const server = a?.server || ISGY_AI_SERVER;
  $('aiOpen').href = server + '/konto';
  $('aiReg').href = server + '/konto?neu=1';
  $('aiForgot').href = server + '/konto?vergessen';
  const on = !!a?.token;
  $('aiOn').hidden = !on;
  $('aiOff').hidden = on;
  $('aiGrant').hidden = !on || !DC.length || await chrome.permissions.contains({ data_collection: DC }).catch(() => true);
  if (on) {
    $('aiEmail').textContent = a.email;
    $('aiDot').classList.toggle('err', !!a.error);
    $('aiInfo').textContent = a.error ? a.error
      : a.lastSync ? `· zuletzt synchronisiert ${new Date(a.lastSync).toLocaleString('de-DE')}${a.credKind === 's' ? ' · Sitzung wird automatisch erneuert' : a.credKind === 'pw' ? ' · Portal-Passwort im Konto' : ''}`
        : '· synchronisiert beim nächsten Öffnen von isgy-intern.de';
  } else {
    $('aiErr').textContent = a?.error ? `Abgemeldet: ${a.error}` : '';
    if (a?.email) $('aiMail').value = a.email;
  }
}
$('aiLogin').onclick = async () => {
  // First thing in the click handler: Firefox only shows the consent prompt during a user action.
  if (!(await askConsent())) { $('aiErr').textContent = NO_CONSENT; return; }
  const btn = $('aiLogin');
  btn.disabled = true;
  $('aiErr').textContent = '';
  const res = await chrome.runtime.sendMessage({ type: 'ai-login', email: $('aiMail').value.trim(), password: $('aiPw').value, server: ISGY_AI_SERVER })
    .catch((e) => ({ error: e.message }));
  btn.disabled = false;
  $('aiPw').value = '';
  if (res?.error) $('aiErr').textContent = res.error;
  loadAi();
};
$('aiPw').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('aiLogin').click(); });
$('aiLogout').onclick = async () => {
  const { aiAccount: a } = await chrome.storage.local.get('aiAccount');
  await chrome.storage.local.set({ aiAccount: { server: a?.server, email: a?.email, token: '' } });
  loadAi();
};
// KI-Verbindungscode: built by the content script in an open isgy-intern.de tab (only it has the session).
$('aiCodeShow').onclick = async () => {
  $('aiCodeErr').textContent = '';
  const tabs = await chrome.tabs.query({ url: ['https://www.isgy-intern.de/*', 'https://isgy-intern.de/*'] }).catch(() => []);
  tabs.sort((a, b) => b.active - a.active);
  let res;
  for (const t of tabs) {
    res = await chrome.tabs.sendMessage(t.id, 'ai-code').catch(() => null);
    if (res?.code) break;
  }
  if (!res?.code) { $('aiCodeErr').textContent = res?.error || 'Öffne isgy-intern.de, melde dich an und versuche es erneut.'; return; }
  $('aiCode').value = res.code;
  $('aiCode').hidden = $('aiCodeCopy').hidden = false;
  $('aiCode').select();
};
$('aiCodeCopy').onclick = async () => {
  await navigator.clipboard.writeText($('aiCode').value).catch(() => { $('aiCode').select(); document.execCommand('copy'); });
  $('aiCodeCopy').textContent = 'Kopiert ✓';
  setTimeout(() => { $('aiCodeCopy').textContent = 'Kopieren'; }, 1500);
};
// QR pairing. The QR only carries a signed 2-minute code; the server address is always the built-in one.
const QR_PREFIX = 'isgy-plus:';
let qrTimer, camStream;
function qrHide() { clearInterval(qrTimer); $('qrBox').hidden = true; $('qrImg').removeAttribute('src'); }
$('qrShow').onclick = async () => {
  const res = await chrome.runtime.sendMessage({ type: 'ai-pair' }).catch((e) => ({ error: e.message }));
  if (!res?.code) { $('qrBox').hidden = false; $('qrInfo').textContent = res?.error || 'Fehler.'; return; }
  const qr = qrcode(0, 'L');
  qr.addData(QR_PREFIX + res.code);
  qr.make();
  $('qrImg').src = qr.createDataURL(8, 4); // big, crisp modules: phones scan it from a screen more reliably
  $('qrBox').hidden = false;
  let left = res.expires || 300;
  clearInterval(qrTimer);
  const tick = () => { if (left-- <= 0) qrHide(); else $('qrInfo').textContent = `Öffne am Handy isgy-intern.de → ⚙ Einstellungen → „QR-Code vom Computer scannen“. Gültig noch ${Math.floor((left + 1) / 60)}:${String((left + 1) % 60).padStart(2, '0')} Min., nur einmal benutzbar. Nicht weitergeben.`; };
  tick();
  qrTimer = setInterval(tick, 1000);
};
function camStop() { camStream?.getTracks().forEach((t) => t.stop()); camStream = null; $('qrCam').hidden = true; }
$('qrStop').onclick = camStop;
$('qrScan').onclick = async () => {
  $('qrErr').textContent = '';
  if (!(await askConsent())) { $('qrErr').textContent = NO_CONSENT; return; }
  // Inside the portal's settings dialog the page scans (it gets the camera prompt; extension pages don't on Android).
  if (window !== top) { parent.postMessage({ ip: 'qr-scan' }, '*'); return; }
  try { camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } }); }
  catch { $('qrErr').textContent = 'Kein Kamerazugriff. Am Handy: isgy-intern.de öffnen, dort ⚙ Einstellungen → „QR-Code vom Computer scannen“.'; return; }
  const video = $('qrVideo');
  video.srcObject = camStream;
  $('qrCam').hidden = false;
  await video.play();
  const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
  const scan = async () => {
    if (!camStream) return;
    if (video.videoWidth) {
      cv.width = video.videoWidth; cv.height = video.videoHeight;
      cx.drawImage(video, 0, 0);
      const hit = jsQR(cx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height, { inversionAttempts: 'dontInvert' });
      if (hit?.data.startsWith(QR_PREFIX)) {
        camStop();
        const res = await chrome.runtime.sendMessage({ type: 'ai-redeem', code: hit.data.slice(QR_PREFIX.length), server: ISGY_AI_SERVER }).catch((e) => ({ error: e.message }));
        if (res?.error) $('qrErr').textContent = res.error + ' Erzeuge am Computer einen neuen QR-Code.';
        loadAi();
        return;
      }
    }
    setTimeout(scan, 150);
  };
  scan();
};
window.addEventListener('pagehide', camStop);
chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && ch.aiAccount) loadAi(); });
loadAi();
