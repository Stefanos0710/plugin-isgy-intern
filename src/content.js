/* ISGY Intern Plus – content script. Runs on every isgy-intern.de page. */
(async () => {
  'use strict';
  if (window.__isgyPlus) return;
  window.__isgyPlus = true;

  const sync = chrome.storage.sync;
  const local = chrome.storage.local;
  const S = Object.assign({}, ISGY_DEFAULTS, await sync.get(null));
  const cleanPins = (pins) => (Array.isArray(pins) ? pins : []).filter((p) => p && typeof p.href === 'string' && p.href)
    .map((p) => ({ href: p.href, label: typeof p.label === 'string' && p.label.trim() && !/^(null|undefined)+$/i.test(p.label.trim()) ? p.label.trim() : p.href.replace(/^index\.php\?page=(ext_)?/, '').split('&')[0] }));
  S.pins = cleanPins(S.pins);
  chrome.storage.onChanged.addListener((ch, area) => {
    if (area !== 'sync') return;
    for (const [k, { newValue }] of Object.entries(ch)) S[k] = newValue ?? ISGY_DEFAULTS[k];
    S.pins = cleanPins(S.pins);
    if (ch.pins) renderPins();
    queueSync(true); // settings follow the KI-Konto (see aiSync in background.js)
  });
  document.documentElement.style.setProperty('--ip-accent', S.accent);
  // Geist ships with the extension (fonts/, OFL); injected here so the URL is right in Chromium and Firefox.
  document.head.append(Object.assign(document.createElement('style'), {
    textContent: `@font-face{font-family:'Geist Plus';src:url(${chrome.runtime.getURL('fonts/geist.woff2')}) format('woff2');font-weight:100 900;font-display:swap}`,
  }));
  document.documentElement.classList.toggle('ip-no-theme', !S.modernTheme);
  const page = new URLSearchParams(location.search).get('page') || '';

  // ---------- helpers ----------
  function h(tag, props = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(props)) {
      if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'class') el.className = v;
      else if (v != null && v !== false) el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false && c !== '') el.append(c instanceof Node ? c : String(c));
    return el;
  }
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const deShort = (d) => `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.`;
  const deFull = (d) => `${deShort(d)}${d.getFullYear()}`;
  const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
  const isWeekend = (d) => d.getDay() === 0 || d.getDay() === 6;
  const today = () => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; };
  const DAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
  const TIMES = { 1: '07:55', 2: '08:40', 3: '09:45', 4: '10:30', 5: '11:30', 6: '12:15', 7: '13:55', 8: '14:40' };
  const clean = (s) => String(s ?? '').trim();
  // Subject codes compared loosely: case, course suffix ("_1") and trailing digits ignored. Never by prefix (K ≠ Ku, E ≠ Eth).
  const subjKey = (s) => clean(s).toLowerCase().split('_')[0].replace(/\d+$/, '');
  // Subject codes as ISGY writes them (Sp = Spanisch, Win = Wirtschaftsinformatik); unknown codes stay as they are.
  const SUBJECTS = { m: 'Mathematik', d: 'Deutsch', e: 'Englisch', f: 'Französisch', l: 'Latein', sp: 'Spanisch', it: 'Italienisch', gr: 'Griechisch',
    ph: 'Physik', c: 'Chemie', b: 'Biologie', g: 'Geschichte', geo: 'Geographie', inf: 'Informatik', win: 'Wirtschaftsinformatik', wr: 'Wirtschaft und Recht',
    mu: 'Musik', ku: 'Kunst', eth: 'Ethik', ev: 'Ev. Religion', k: 'Kath. Religion', pug: 'Politik und Gesellschaft', sk: 'Sozialkunde', nut: 'Natur und Technik' };
  const subjectName = (code) => SUBJECTS[subjKey(code)] || clean(code);
  // One calm colour per subject (same subject, same colour everywhere).
  const HUES = ['#d9653b', '#2f7fd1', '#3a9a6a', '#b0499a', '#c99a1c', '#4b5bd6', '#1f9aa6', '#8a6a3c', '#c2475b', '#5f8a2e'];
  const subjColor = (code) => { let x = 0; for (const ch of subjKey(code)) x = (x * 31 + ch.charCodeAt(0)) >>> 0; return HUES[x % HUES.length]; };
  // The clock decides "jetzt" and when the school day is over (the portal's currentStunde is not reliable after school).
  const minOf = (t) => { const [hh, mm] = String(t || '').split(':').map(Number); return hh * 60 + mm; };
  const nowMin = () => { const d = new Date(); return d.getHours() * 60 + d.getMinutes(); };
  const curLesson = () => +(Object.keys(TIMES).find((n) => nowMin() >= minOf(TIMES[n]) && nowMin() < minOf(TIMES[n]) + 45) || 0);
  const getJSON = async (url, opt) => {
    const r = await fetch(url, opt);
    if (!r.ok) throw new Error(`${url} → ${r.status}`);
    return r.json();
  };

  // The site's REST endpoints for vplan/klassenkalender want the app key that the page embeds in an inline script.
  const KEY_RE = /(?:apiKey["']?\s*[:=]\s*|_widget_vplan_apiKey\s*=\s*)["']([0-9a-zA-Z]{6,})["']/;
  async function apiKey() {
    let m = [...document.scripts].map((s) => s.textContent).join('\n').match(KEY_RE);
    if (!m) {
      const { apiKey: cached } = await local.get('apiKey');
      if (cached) return cached;
      m = (await (await fetch('index.php?page=ext_klassenkalender')).text()).match(KEY_RE);
    }
    if (m) local.set({ apiKey: m[1] });
    return m ? m[1] : '';
  }
  const authHeaders = async () => ({
    'auth-app': await apiKey(),
    'auth-session': (localStorage.getItem('session') || '').replace('__q_strn|', ''),
  });

  // Persistent response cache in chrome.storage.local, so reloads don't refetch everything.
  let CACHE = (await local.get('cache')).cache || {};
  const cachedJSON = async (url, opt, ttl) => {
    const hit = CACHE[url];
    if (hit && Date.now() - hit.t < ttl) return hit.v;
    const v = await getJSON(url, opt);
    CACHE[url] = { t: Date.now(), v };
    for (const k in CACHE) if (Date.now() - CACHE[k].t > 864e5) delete CACHE[k];
    local.set({ cache: CACHE });
    return v;
  };

  // ---------- Kürzel (teacher codes) ----------
  // The PDF is fetched from the school server with the user's session, parsed in memory,
  // and only the code → name map is kept in chrome.storage.local. The PDF itself is never stored.
  let KZ = (await local.get('kuerzel')).kuerzel || null;

  function parseKuerzelPage(items) {
    const head = Object.fromEntries(items.filter((i) => /^(Kürzel|Person|Tätigkeit)$/.test(i.str.trim())).map((i) => [i.str.trim(), i.transform[4]]));
    const nameFrom = (head.Person ?? 76) - 10, nameTo = (head['Tätigkeit'] ?? 236) - 5;
    const rows = {};
    for (const i of items) {
      if (!i.str.trim()) continue;
      const y = Math.round(i.transform[5]), x = i.transform[4];
      const r = (rows[y] ??= { k: '', n: '' });
      if (x < nameFrom) r.k += i.str;
      else if (x < nameTo) r.n += i.str;
    }
    return Object.values(rows);
  }
  function rowsToMap(rows) {
    const map = {};
    for (const { k, n } of rows) if (/^[A-ZÄÖÜ][a-zäöüß]{0,2}$/.test(k.trim()) && n.trim()) map[k.trim()] = n.trim().replace(/\s+/g, ' ');
    return map;
  }
  async function loadKuerzel(force = false) {
    if (KZ && !force) return KZ;
    const pdfjs = await import(chrome.runtime.getURL('lib/pdf.min.mjs'));
    // Run the pdf.js worker on the main thread: a cross-origin Worker can't be created from a content script.
    globalThis.pdfjsWorker ??= await import(chrome.runtime.getURL('lib/pdf.worker.min.mjs'));
    pdfjs.GlobalWorkerOptions.workerSrc = chrome.runtime.getURL('lib/pdf.worker.min.mjs');
    const res = await fetch(S.kuerzelPdfUrl);
    if (!res.ok || !(res.headers.get('content-type') || '').includes('pdf')) throw new Error('Kürzel-PDF nicht gefunden – URL in den Einstellungen prüfen.');
    const doc = await pdfjs.getDocument({ data: await res.arrayBuffer(), isEvalSupported: false }).promise;
    const rows = [];
    for (let p = 1; p <= doc.numPages; p++) rows.push(...parseKuerzelPage((await (await doc.getPage(p)).getTextContent()).items));
    await doc.destroy();
    const map = rowsToMap(rows);
    if (Object.keys(map).length < 5) throw new Error('Kürzel-PDF konnte nicht gelesen werden.');
    KZ = map;
    await local.set({ kuerzel: KZ, kuerzelLoaded: new Date().toISOString() });
    return KZ;
  }
  const teacher = (code) => {
    const n = KZ?.[clean(code)];
    if (!n || S.kuerzelFormat === 'off') return clean(code);
    return S.kuerzelFormat === 'name' ? n : `${n} (${clean(code)})`;
  };

  // Replace codes inside the site's own timetable slots. Only the text node's value is changed so Vue keeps control of it.
  function replaceCodes() {
    if (!KZ || S.kuerzelFormat === 'off') return;
    for (const el of document.querySelectorAll('.stundenplan-slot-meta')) {
      // The code may share its text node with other text (room, separators), so replace per token.
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let tn; (tn = walker.nextNode());) {
        const out = tn.nodeValue.replace(/[^\s,;/|·•()]+/g, (tok, i, str) => (KZ[clean(tok)] && str[i - 1] !== '(' ? teacher(tok) : tok));
        if (out !== tn.nodeValue) { el.title = tn.nodeValue.trim(); tn.nodeValue = out; }
      }
    }
  }
  // Hide site clutter by text, since the markup has no stable ids: the "keine E-Mail Adresse" system notice
  // (whole notice box) and the "Dashboard" title badge on the dashboard. Sidebar links and our own UI are kept.
  function hideClutter() {
    document.querySelectorAll('.su-sidebar-nav__header:not(.ip-pinned)').forEach((x) => { if (/^\s*Schuljahr/i.test(x.textContent)) x.classList.add('ip-hidden'); });
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n; (n = w.nextNode());) {
      const t = n.nodeValue.trim();
      const el = n.parentElement;
      if (!t || !el || el.closest('#isgy-plus, .ip-modal, nav, [class*="sidebar"], .ip-hidden')) continue;
      if (/keine E-Mail[- ]Adresse hinzugefügt/i.test(t)) {
        // Only the notice itself (.callout); never a page container, or the whole page would disappear.
        (el.closest('.callout, .alert') || el).classList.add('ip-hidden');
      } else if (page === 'ext_dashboard' && t === 'Dashboard') {
        let x = el;
        while (x.parentElement && x.parentElement.textContent.trim() === 'Dashboard' && x.parentElement.tagName !== 'MAIN' && x.parentElement !== document.body) x = x.parentElement;
        x.classList.add('ip-hidden');
      }
    }
  }
  let rafQueued = false;
  new MutationObserver(() => {
    if (rafQueued) return;
    rafQueued = true;
    requestAnimationFrame(() => { rafQueued = false; replaceCodes(); hideClutter(); syncActive(); });
  }).observe(document.body, { childList: true, subtree: true, characterData: true });

  // ---------- Tagebuch ----------
  const dayCache = new Map();
  const tagebuchDay = (ds) => {
    if (!dayCache.has(ds)) dayCache.set(ds, cachedJSON(`rest.php/tagebuch/getList/${ds}`, undefined, 36e5).then((j) => j.data?.entries || []).catch(() => []));
    return dayCache.get(ds);
  };
  // Newest entry for a subject on or before `from` (default today), searching up to lookbackDays back.
  const subjectCache = new Map();
  function lastEntry(subject, from = today()) {
    const key = subject + '|' + iso(from);
    if (!subjectCache.has(key)) subjectCache.set(key, (async () => {
      const days = [];
      for (let i = 0; i <= S.lookbackDays; i++) { const d = addDays(from, -i); if (!isWeekend(d)) days.push(d); }
      for (let i = 0; i < days.length; i += 5) {
        const chunk = days.slice(i, i + 5);
        const lists = await Promise.all(chunk.map((d) => tagebuchDay(iso(d))));
        for (let j = 0; j < chunk.length; j++) {
          const es = lists[j].filter((e) => e.subject === subject);
          if (es.length) return { date: chunk[j], entries: es };
        }
      }
      return null;
    })());
    return subjectCache.get(key);
  }
  function entryBody(res) {
    const seen = new Set();
    return [
      res.entries.map((e) => {
        const key = e.topic + '|' + e.homework;
        if (seen.has(key)) return null;
        seen.add(key);
        return h('div', { class: 'ip-entry-item' },
          h('div', { class: 'ip-muted' }, `${e.lesson}. Std · ${teacherName(e.teacher)}${e.substitution ? ' · Vertretung' : ''}${e.cancelled ? ' · entfallen' : ''}`),
          e.topic && h('p', {}, h('b', {}, 'Thema: '), e.topic),
          clean(e.homework) ? h('p', { class: 'ip-hw' }, h('b', {}, 'Hausaufgabe: '), clean(e.homework).replace(/(\r?\n\s*)+/g, '\n')) : h('p', { class: 'ip-muted' }, 'Keine Hausaufgabe eingetragen.'),
          e.notes && h('p', {}, h('b', {}, 'Notiz: '), e.notes));
      }),
      h('a', { class: 'ip-link', href: `index.php?page=ext_tagebuch&view=default&date=${iso(res.date)}` }, 'Im Tagebuch öffnen →'),
    ];
  }
  // Entry view with arrows at the top to step back to earlier entries (‹ older, › newer again).
  function entryView(first, subject) {
    if (!first) return h('div', { class: 'ip-muted' }, `Kein Tagebucheintrag für ${subject} in den letzten ${S.lookbackDays} Tagen.`);
    const history = [first];
    let at = 0, busy = false;
    const title = h('div', { class: 'ip-entry-title' });
    const prev = h('button', { class: 'ip-nav', type: 'button', title: 'Früherer Eintrag', 'aria-label': 'Früherer Eintrag' }, '‹');
    const next = h('button', { class: 'ip-nav', type: 'button', title: 'Neuerer Eintrag', 'aria-label': 'Neuerer Eintrag' }, '›');
    const body = h('div', {});
    const box = h('div', { class: 'ip-entry' }, h('div', { class: 'ip-entry-head' }, prev, title, next), body);
    function draw() {
      const res = history[at];
      title.textContent = `${at === 0 ? 'Letzter Eintrag' : 'Eintrag'}: ${DAYS[res.date.getDay()]}, ${deShort(res.date)}`;
      next.disabled = at === 0;
      prev.disabled = busy || history.exhausted === at;
      body.replaceChildren(...entryBody(res).flat().filter(Boolean));
    }
    prev.onclick = async () => {
      if (at + 1 < history.length) { at++; return draw(); }
      busy = true; prev.disabled = true;
      const older = await lastEntry(subject, addDays(history[at].date, -1));
      busy = false;
      if (older) { history.push(older); at++; } else { history.exhausted = at; prev.title = 'Kein früherer Eintrag gefunden'; }
      draw();
    };
    next.onclick = () => { if (at > 0) { at--; draw(); } };
    draw();
    return box;
  }
  function showModal(title, body) {
    const dlg = h('dialog', { class: 'ip-modal', onclose: () => dlg.remove() },
      h('div', { class: 'ip-modal-head' }, h('b', {}, title), h('button', { class: 'ip-x', onclick: () => dlg.close(), 'aria-label': 'Schließen' }, '×')),
      body);
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    document.body.append(dlg);
    dlg.showModal();
    return dlg;
  }
  async function showLastEntry(subject) {
    const body = h('div', {}, h('div', { class: 'ip-muted' }, 'Suche letzten Eintrag …'));
    showModal(subject, body);
    body.replaceChildren(entryView(await lastEntry(subject), subject));
  }
  // Click on any timetable slot of the site (Stundenplan page + original dashboard widget).
  document.addEventListener('click', (e) => {
    const slot = e.target.closest('.stundenplan-slot');
    if (!slot || e.target.closest('a,button')) return;
    const subj = clean(slot.querySelector('.stundenplan-slot-subject')?.textContent);
    if (subj) showLastEntry(subj);
  });

  // ---------- Notes ----------
  let notes = (await local.get('notes')).notes || [];
  // KI-Konto sync: every changed note gets an `updated` timestamp, deleted ones become tombstones until the
  // server has them. The background script talks to the server (see aiSync there).
  const noteKey = (n) => JSON.stringify([n.type || 'todo', n.text, n.date || '', !!n.done]);
  let known = new Map(notes.map((n) => [n.id, noteKey(n)]));
  let notesDeleted = (await local.get('notesDeleted')).notesDeleted || [];
  let notesRev = 0;
  const saveNotes = () => {
    const now = Date.now(), ids = new Set();
    for (const n of notes) {
      ids.add(n.id);
      if (known.get(n.id) !== noteKey(n)) { n.updated = now; known.set(n.id, noteKey(n)); }
    }
    for (const id of [...known.keys()]) if (!ids.has(id)) { known.delete(id); notesDeleted.push({ id, deleted: true, updated: now }); }
    notesRev++;
    local.set({ notes, notesDeleted });
    queueSync(true);
  };
  let syncTimer;
  const queueSync = (changed) => { clearTimeout(syncTimer); syncTimer = setTimeout(() => aiSync(changed).catch((e) => console.warn('[ISGY Plus] KI-Sync', e)), changed ? 1500 : 300); };
  async function aiSync(force) {
    const { aiAccount, aiLastSync = 0 } = await local.get(['aiAccount', 'aiLastSync']);
    if (!aiAccount?.token || (!force && Date.now() - aiLastSync < 120e3)) return;
    // Only from logged-in pages: then the session handed over is the current one.
    const session = document.querySelector('.su-sidebar-nav')
      ? { s: (localStorage.getItem('session') || '').replace('__q_strn|', ''), k: await apiKey().catch(() => '') } : undefined;
    const rev = notesRev, sentDeleted = notesDeleted.slice();
    const toServer = (n) => ({ id: n.id, type: n.type === 'note' ? 'note' : 'todo', text: n.text, date: n.date || '', done: !!n.done, updated: n.updated || 0 });
    const res = await chrome.runtime.sendMessage({ type: 'ai-sync', session, notes: [...notes.map(toServer), ...sentDeleted] });
    if (!Array.isArray(res?.notes)) return;
    notesDeleted = notesDeleted.filter((d) => !sentDeleted.includes(d));
    if (rev !== notesRev) return queueSync(true); // edited meanwhile: send that first
    notes = res.notes.map((n) => ({ id: Number(n.id), type: n.type, text: n.text, date: n.date || '', done: !!n.done, updated: Number(n.updated) || 0 }));
    known = new Map(notes.map((n) => [n.id, noteKey(n)]));
    await local.set({ notes, notesDeleted, aiLastSync: Date.now() });
    document.dispatchEvent(new CustomEvent('ip-notes-synced'));
  }
  queueSync(false);

  // ---------- Dashboard ----------
  const lessonsOf = (s) => {
    const [a, b] = String(s).split('-').map((x) => parseInt(x, 10));
    return b ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a];
  };
  const classMatch = (k, cls) => String(k).split(/[,\s]+/).some((t) => t === cls || t.startsWith(cls + '_'));

  // Always the real name (never the code); falls back to the code only while the Kürzel list is missing.
  const teacherName = (code, fallback = '') => KZ?.[clean(code)] || clean(fallback) || clean(code);

  // One substitution: what it changes (new teacher / subject / room) plus a short "kind · info" line.
  function subLine(v, full = false) {
    const kind = clean(v.info_2) || 'Änderung';
    const neuT = clean(v.user_neu_kurz) ? teacherName(v.user_neu_kurz, v.user_neu_title) : clean(v.user_neu_title);
    const neu = neuT && neuT !== 'XXX' ? neuT : '';
    const neuF = clean(v.fach_neu) && clean(v.fach_neu) !== clean(v.fach_alt) ? clean(v.fach_neu_kurz || v.fach_neu) : '';
    const neuR = clean(v.raum_neu) && clean(v.raum_neu) !== clean(v.raum_alt) ? clean(v.raum_neu) : '';
    const parts = [];
    if (full) parts.push(...[neu, neuF && subjectName(neuF), neuR && 'Raum ' + neuR].filter(Boolean));
    if (clean(v.info_1)) parts.push(clean(v.info_1));
    const cancel = /entf|fällt aus|frei/i.test(kind) || neuT === 'XXX';
    // A "Vertretung" without a teacher (XXX) is an Entfall in practice: say so, keep the portal's word after it.
    const label = cancel && !/entf|fällt aus/i.test(kind) ? 'Entfällt' : kind;
    if (label !== kind) parts.unshift(kind);
    return { cancel, neu, neuF, neuR, el: h('div', { class: 'ip-sub' }, h('b', {}, label), parts.length ? ' · ' + parts.join(' · ') : '') };
  }
  // Old value struck through, new value after it.
  const changed = (old, neu) => neu && neu !== old ? [h('s', { class: 'ip-old' }, old), ' → ', h('b', { class: 'ip-new' }, neu)] : old;

  function hideSubject(subject) {
    S.hiddenSubjects = [...new Set([...S.hiddenSubjects.split(','), subject].map((s) => s.trim()).filter(Boolean))].join(', ');
    sync.set({ hiddenSubjects: S.hiddenSubjects });
    document.getElementById('isgy-plus')?.remove();
    dashboard();
  }

  function lessonRow(it, isNow) {
    const { slot } = it;
    const subs = it.subs.map((v) => subLine(v));
    const cancelled = subs.some((s) => s.cancel);
    const detail = h('div', { class: 'ip-detail', hidden: true, onclick: (e) => e.stopPropagation() });
    const hw = h('span', { class: 'ip-pill', hidden: true, title: 'Im letzten Eintrag steht eine Hausaufgabe' }, 'HA');
    const row = h('div', {
      class: 'ip-lesson' + (subs.length ? ' is-sub' : '') + (cancelled ? ' is-cancel' : '') + (isNow && !cancelled ? ' is-now' : '') + (it.par ? ' is-par' : '') + (it.parFirst ? ' is-par-first' : ''),
      style: `--subj:${subjColor(slot.subject)}`,
      tabindex: 0, role: 'button', 'aria-expanded': 'false',
      onclick: async (e) => {
        if (e.target.closest('a, .ip-hide')) return;
        // Only one lesson open at a time.
        if (detail.hidden) document.querySelectorAll('.ip-lesson[aria-expanded="true"]').forEach((o) => { if (o !== row) { o.querySelector('.ip-detail').hidden = true; o.setAttribute('aria-expanded', 'false'); } });
        detail.hidden = !detail.hidden;
        row.setAttribute('aria-expanded', String(!detail.hidden));
        if (!detail.hidden && !detail.childElementCount) {
          detail.append(h('div', { class: 'ip-muted' }, 'Suche letzten Tagebucheintrag …'));
          detail.replaceChildren(entryView(await lastEntry(slot.subject), slot.subject),
            h('button', { class: 'ip-textbtn', title: 'Rückgängig in den Einstellungen', onclick: () => hideSubject(slot.subject) }, `Ich habe ${subjectName(slot.subject)} (${slot.subject}) nicht – ausblenden`));
        }
      },
      onkeydown: (e) => { if (e.target === row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); row.click(); } },
    },
    h('div', { class: 'ip-when' },
      h('div', { class: 'ip-num' }, it.from === it.to ? it.from : `${it.from}–${it.to}`),
      h('div', { class: 'ip-time' }, TIMES[it.from] || '')),
    h('div', { class: 'ip-what' },
      h('div', { class: 'ip-subj', title: slot.subject }, changed(subjectName(slot.subject), subjectName(subs.map((x) => x.neuF).find(Boolean) || '') || ''),
        // Parallel groups differ only by their course code (C_2 / C_3): show it there.
        it.par && subjectName(slot.subject) !== slot.subject ? h('span', { class: 'ip-code' }, slot.subject) : null, hw, isNow && !cancelled ? h('span', { class: 'ip-pill ip-pill-now' }, 'jetzt') : null),
      h('div', { class: 'ip-teacher', title: clean(slot.teacher) }, changed(teacherName(slot.teacher), subs.map((x) => x.neu).find(Boolean))),
      subs.map((s) => s.el)),
    h('div', { class: 'ip-room' }, changed(slot.room, subs.map((x) => x.neuR).find(Boolean))),
    // Parallel courses (Religion/Ethik, groups): one click hides the one the user doesn't take.
    it.par ? h('button', { class: 'ip-hide', type: 'button', title: `Ich habe ${subjectName(slot.subject)} nicht – ausblenden (rückgängig in den Einstellungen)`, 'aria-label': `${subjectName(slot.subject)} ausblenden`, onclick: (e) => { e.stopPropagation(); hideSubject(slot.subject); } }, 'Nicht meins') : null,
    detail);
    lastEntry(slot.subject).then((r) => { if (r?.entries.some((e) => clean(e.homework))) hw.hidden = false; });
    return row;
  }

  // A Vertretungsplan entry belongs to a slot when subject or teacher match. An entry without either goes to the
  // only lesson of that hour; an entry for another subject never does (Ethik must not show Religion's Entfall).
  const slotMatch = (v, s) => (clean(v.fach_alt) && subjKey(v.fach_alt) === subjKey(s.subject)) || (clean(v.user_alt_kurz) && clean(v.user_alt_kurz) === clean(s.teacher));
  const anonymous = (v) => !clean(v.fach_alt) && !clean(v.user_alt_kurz);
  // What a substitution changes, without the hour: equal keys in consecutive hours read as one double lesson.
  const subsKey = (subs) => JSON.stringify(subs.map((v) => [v.info_2, v.info_1, v.user_neu_kurz, v.user_neu_title, v.fach_neu, v.raum_neu].map(clean)));

  function dayView(date, sp, vplan, hidden, mine) {
    const plan = sp.plan?.[(date.getDay() + 6) % 7] || [];
    const vp = vplan.filter((v) => v.date === deFull(date));
    const items = [];
    const used = new Set();
    plan.forEach((slots, i) => {
      const n = i + 1;
      const subsHere = vp.filter((v) => lessonsOf(v.stunde).includes(n));
      const shown = slots.filter((s) => !hidden.has(s.subject));
      // Entries for a subject the user has hidden (a parallel group) are not theirs: drop them.
      slots.filter((s) => hidden.has(s.subject)).forEach((s) => subsHere.filter((v) => slotMatch(v, s)).forEach((v) => used.add(v)));
      for (const s of shown) {
        const subs = subsHere.filter((v) => slotMatch(v, s) || (shown.length === 1 && anonymous(v)));
        subs.forEach((v) => used.add(v));
        // Merge double lessons (same slot in consecutive hours, and the same change on both, if any).
        const prev = items.find((it) => it.to === n - 1 && it.slot.subject === s.subject && it.slot.teacher === s.teacher && it.slot.room === s.room);
        if (prev && subsKey(prev.subs) === subsKey(subs)) prev.to = n;
        else items.push({ from: n, to: n, slot: s, subs });
      }
    });
    // Several lessons in the same hours = parallel courses; the first of each group carries the time.
    items.forEach((it) => {
      const same = items.filter((o) => o.from === it.from && o.to === it.to);
      it.par = same.length > 1;
      it.parFirst = it.par && same[0] === it;
    });
    const now = iso(date) === iso(today()) ? curLesson() : -1;
    // Unmatched entries are only shown when they could be the user's: no subject given, or a subject they have.
    const orphan = vp.filter((v) => !used.has(v) && (!clean(v.fach_alt) || mine.has(subjKey(v.fach_alt))));
    const dayNotes = notes.filter((x) => x.type !== 'note' && x.date === iso(date) && !x.done);
    const real = items.filter((it) => !it.subs.some((v) => subLine(v).cancel));
    return {
      subCount: items.reduce((n, it) => n + it.subs.length, 0) + orphan.length,
      hours: real.flatMap((it) => lessonsOf(`${it.from}-${it.to}`)),
      real,
      el: h('div', { class: 'ip-day' },
        dayNotes.map((x) => h('div', { class: 'ip-callout' }, h('b', {}, 'Aufgabe'), x.text)),
        items.length ? h('div', { class: 'ip-lessons' }, items.map((it, i) => { const r = lessonRow(it, now >= it.from && now <= it.to); r.style.setProperty('--i', i); return r; })) : h('div', { class: 'ip-empty' }, 'Kein Unterricht.'),
        orphan.length ? h('div', { class: 'ip-lessons ip-orphans' }, h('div', { class: 'ip-label' }, 'Weitere Vertretungen'),
          orphan.map((v) => {
            const s = subLine(v, true);
            return h('div', { class: 'ip-lesson is-sub' + (s.cancel ? ' is-cancel' : '') },
              h('div', { class: 'ip-when' }, h('div', { class: 'ip-num' }, clean(v.stunde))),
              h('div', { class: 'ip-what' }, h('div', { class: 'ip-subj', title: clean(v.fach_alt) }, subjectName(v.fach_alt)), s.el));
          })) : null),
    };
  }

  // Calendar titles look like "9a: SA - M - La" (kind, subject code, teacher code); free titles stay as they are.
  // The portal's fach_title is not reliable (it said "Biologie" for "SA - WR - Fb"), so the code in the title wins.
  function eventInfo(e, cls) {
    const title = clean(e.title).replace(new RegExp('^' + cls + ':\\s*'), '');
    const m = /^([A-Za-zÄÖÜäöü]{1,4})\s+[-–]\s+(\S+)\s+[-–]\s+(\S+)$/.exec(title);
    if (!m) return { name: title, subj: '', teacher: '' };
    return { name: SUBJECTS[subjKey(m[2])] || clean(e.fach_title) || m[2], subj: m[2], teacher: teacherName(m[3]) };
  }
  async function eventsCard(cls, hiddenKeys = new Set()) {
    const list = h('div', { class: 'ip-events' }, h('div', { class: 'ip-muted' }, 'Lade …'));
    const card = h('section', { class: 'ip-card' }, h('h3', {}, 'Termine'), list);
    try {
      const H = await authHeaders();
      const kals = await getJSON('rest.php/klassenkalender/getKalenders', { headers: H });
      const ids = kals.filter((k) => k.title === cls || k.preSelect).map((k) => k.id);
      const fd = new FormData();
      fd.append('kalenders', ids.join(','));
      const ev = await getJSON('rest.php/klassenkalender/getEvents', { method: 'POST', body: fd, headers: H });
      const from = iso(today()), to = iso(addDays(today(), S.eventDays));
      // Exams of a course the user doesn't take (hidden subjects, e.g. the other Religion) are left out.
      const items = (Array.isArray(ev) ? ev : []).filter((e) => (e.dateEnd || e.dateStart) >= from && e.dateStart <= to)
        .map((e) => ({ e, ...eventInfo(e, cls) })).filter((x) => !x.subj || !hiddenKeys.has(subjKey(x.subj)))
        .sort((a, b) => (a.e.dateStart + a.e.timeStart).localeCompare(b.e.dateStart + b.e.timeStart));
      const thisMonth = today().getMonth();
      let lastDay = '', lastMonth = thisMonth;
      list.replaceChildren(...items.flatMap(({ e, name, subj, teacher }) => {
        const d = new Date(e.dateStart + 'T00:00');
        // A month line where a new month starts; the date only once per day.
        const month = d.getMonth() !== lastMonth ? h('div', { class: 'ip-ev-month' }, d.toLocaleDateString('de-DE', { month: 'long' })) : null;
        lastMonth = d.getMonth();
        const first = e.dateStart !== lastDay;
        lastDay = e.dateStart;
        const hours = clean(e.stunde) && `${clean(e.stunde).replace(/,\s*/g, '.–')}. Std`;
        return [month, h('div', { class: 'ip-event' + (first ? '' : ' is-same-day'), style: subj ? `--subj:${subjColor(subj)}` : '' },
          h('div', { class: 'ip-datebox' }, first ? [h('b', {}, d.getDate()), h('span', {}, DAYS[d.getDay()].slice(0, 2))] : null),
          h('div', { class: 'ip-ev-body' },
            h('div', { class: 'ip-ev-title' }, e.lnw ? h('span', { class: 'ip-tag', style: `--tag:${e.lnw.color || '#888'}`, title: e.lnw.title }, e.lnw.short) : null, name),
            h('div', { class: 'ip-muted' }, [teacher, hours, clean(e.place)].filter(Boolean).join(' · '))))];
      }).filter(Boolean));
      if (!items.length) list.replaceChildren(h('div', { class: 'ip-empty' }, `Keine Termine in den nächsten ${S.eventDays} Tagen.`));
    } catch (err) {
      list.replaceChildren(h('div', { class: 'ip-empty' }, 'Klassenkalender nicht erreichbar.'));
      console.warn('[ISGY Plus]', err);
    }
    return card;
  }

  // Two kinds in one list: to-dos (checkbox, optional due date) and free-text notes. Old entries have no type → to-do.
  function notesCard() {
    const isNote = (n) => n.type === 'note';
    let tab = 'todo';
    const body = h('div', {});
    const tabs = h('div', { class: 'ip-seg', role: 'tablist' });
    const card = h('section', { class: 'ip-card' }, h('h3', {}, 'Aufgaben & Notizen'), tabs, body);
    document.addEventListener('ip-notes-synced', () => { if (!card.contains(document.activeElement)) draw(); });
    const save = () => { saveNotes(); draw(); };
    const dueLabel = (ds) => {
      const diff = Math.round((new Date(ds + 'T00:00') - today()) / 864e5);
      return { text: diff === 0 ? 'Heute' : diff === 1 ? 'Morgen' : diff < 0 ? `überfällig · ${deShort(new Date(ds + 'T00:00'))}` : `${DAYS[new Date(ds + 'T00:00').getDay()].slice(0, 2)}, ${deShort(new Date(ds + 'T00:00'))}`, cls: diff < 0 ? ' is-late' : diff <= 1 ? ' is-soon' : '' };
    };

    function todoView() {
      const text = h('input', { type: 'text', placeholder: 'Neue Aufgabe …', class: 'ip-input', 'aria-label': 'Neue Aufgabe' });
      const date = h('input', { type: 'date', class: 'ip-input ip-date-in is-empty', oninput: () => date.classList.toggle('is-empty', !date.value), title: 'Optional: fällig am (erscheint dann auch im Stundenplan)', 'aria-label': 'Fällig am (optional)' });
      const add = () => {
        if (!text.value.trim()) return;
        notes.push({ id: Date.now(), type: 'todo', text: text.value.trim(), date: date.value || '', done: false });
        save();
        body.querySelector('.ip-input')?.focus();
      };
      text.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
      const todos = notes.filter((n) => !isNote(n)).sort((a, b) => a.done - b.done || (a.date || '9').localeCompare(b.date || '9') || a.id - b.id);
      const done = todos.filter((n) => n.done).length;
      return [
        h('div', { class: 'ip-note-add' }, text, date, h('button', { class: 'ip-btn', onclick: add, 'aria-label': 'Hinzufügen' }, '+')),
        h('div', { class: 'ip-notes' }, todos.length ? todos.map((n) => {
          const due = n.date && !n.done ? dueLabel(n.date) : null;
          return h('label', { class: 'ip-note' + (n.done ? ' is-done' : '') },
            h('input', { type: 'checkbox', checked: n.done, onchange: (e) => { n.done = e.target.checked; save(); } }),
            h('span', { class: 'ip-note-text' }, n.text, due ? h('span', { class: 'ip-due' + due.cls }, due.text) : null),
            h('button', { class: 'ip-x', title: 'Löschen', onclick: (e) => { e.preventDefault(); notes = notes.filter((x) => x !== n); save(); } }, '×'));
        }) : h('div', { class: 'ip-empty' }, 'Alles erledigt.')),
        done ? h('button', { class: 'ip-textbtn', onclick: () => { notes = notes.filter((n) => isNote(n) || !n.done); save(); } }, `${done} erledigte entfernen`) : null,
      ];
    }

    function noteView() {
      const text = h('textarea', { class: 'ip-input ip-note-area', rows: 2, placeholder: 'Neue Notiz … (Strg+Enter speichert)', 'aria-label': 'Neue Notiz' });
      const add = () => {
        if (!text.value.trim()) return;
        notes.push({ id: Date.now(), type: 'note', text: text.value.trim() });
        save();
      };
      text.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) add(); });
      const list = notes.filter(isNote).sort((a, b) => b.id - a.id);
      return [
        h('div', { class: 'ip-note-add' }, text, h('button', { class: 'ip-btn', onclick: add, 'aria-label': 'Hinzufügen' }, '+')),
        h('div', { class: 'ip-memos' }, list.length ? list.map((n) => {
          // Edit in place; saved when leaving the field.
          const area = h('div', { class: 'ip-memo-text', contenteditable: 'plaintext-only', spellcheck: 'false',
            onblur: () => { const v = area.innerText.trim(); if (v && v !== n.text) { n.text = v; saveNotes(); } else if (!v) { notes = notes.filter((x) => x !== n); save(); } } }, n.text);
          return h('div', { class: 'ip-memo' }, area,
            h('div', { class: 'ip-memo-foot' }, new Date(n.id).toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit' }),
              h('button', { class: 'ip-x', title: 'Löschen', onclick: () => { notes = notes.filter((x) => x !== n); save(); } }, '×')));
        }) : h('div', { class: 'ip-empty' }, 'Noch keine Notizen.')),
      ];
    }

    function draw() {
      const open = notes.filter((n) => !isNote(n) && !n.done).length;
      tabs.replaceChildren(
        h('button', { class: 'ip-seg-btn' + (tab === 'todo' ? ' is-active' : ''), role: 'tab', onclick: () => { tab = 'todo'; draw(); } }, 'Aufgaben', open ? h('span', { class: 'ip-count' }, open) : null),
        h('button', { class: 'ip-seg-btn' + (tab === 'note' ? ' is-active' : ''), role: 'tab', onclick: () => { tab = 'note'; draw(); } }, 'Notizen'));
      body.replaceChildren(...(tab === 'todo' ? todoView() : noteView()).filter(Boolean));
    }
    draw();
    return card;
  }

  async function dashboard() {
    const main = document.querySelector('main.dashboard-front-main') || document.querySelector('main');
    if (!main) return;
    const toggleBtn = h('button', { class: 'ip-textbtn' });
    const setHidden = (v) => {
      main.classList.toggle('ip-hide-original', v);
      toggleBtn.textContent = v ? 'Altes Dashboard anzeigen' : 'Altes Dashboard ausblenden';
    };
    toggleBtn.onclick = () => { S.hideOriginalDashboard = !S.hideOriginalDashboard; sync.set({ hideOriginalDashboard: S.hideOriginalDashboard }); setHidden(S.hideOriginalDashboard); };

    const hr = new Date().getHours();
    const greeting = hr < 11 ? 'Guten Morgen' : hr < 17 ? 'Hallo' : 'Guten Abend';
    const firstName = clean(document.querySelector('.su-sidebar-user__info p')?.textContent).split(/\s+/)[0];
    const dateText = new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
    const chips = h('div', { class: 'ip-chips' });
    const tabs = h('div', { class: 'ip-tabs', role: 'tablist' });
    const skeleton = h('div', { class: 'ip-lessons' }, Array.from({ length: 5 }, (_, i) => h('div', { class: 'ip-skel', style: `--i:${i}` })));
    const dayBox = h('div', {}, skeleton);
    const side = h('div', { class: 'ip-side' });
    const panel = h('div', { id: 'isgy-plus' },
      h('header', { class: 'ip-head' },
        h('div', { class: 'ip-date-kicker' }, dateText),
        h('h2', {}, firstName ? `${greeting}, ${firstName}` : greeting),
        chips,
        h('div', { class: 'ip-actions' },
          h('button', { class: 'ip-search', onclick: openPalette, title: 'Seiten & Befehle suchen' }, 'Suchen', h('kbd', {}, 'Strg K')),
          h('button', { class: 'ip-icon', title: 'Einstellungen', 'aria-label': 'Einstellungen', onclick: openOptions }, '⚙'))),
      h('div', { class: 'ip-layout' },
        h('section', { class: 'ip-card ip-main' }, tabs, dayBox),
        side),
      h('footer', { class: 'ip-foot' }, h('span', {}, 'Stunde anklicken für den letzten Tagebucheintrag · ', h('kbd', {}, '?'), ' Tastenkürzel'), toggleBtn));
    main.prepend(panel);
    setHidden(S.hideOriginalDashboard);

    try {
      const sp = await cachedJSON('rest.php/stundenplan/getStundenplan', { method: 'POST', body: new FormData() }, 18e5);
      const cls = sp.active;
      local.set({ stundenplan: { plan: sp.plan, cls } }); // for the subject picker on the options page
      const hidden = new Set(S.hiddenSubjects.split(',').map((s) => s.trim()).filter(Boolean));
      // Subjects the user actually has (every visible slot of the week).
      const mine = new Set((sp.plan || []).flat(2).filter((s) => s && !hidden.has(s.subject)).map((s) => subjKey(s.subject)));
      const hiddenKeys = new Set([...hidden].map(subjKey));
      let vplan = [];
      try {
        const vl = await getJSON('rest.php/vplan/getList', { headers: await authHeaders() });
        vplan = Object.values(vl).flatMap((x) => x?.data || []).filter((v) => classMatch(v.klasse, cls) && !hiddenKeys.has(subjKey(v.fach_alt)));
      } catch (err) { console.warn('[ISGY Plus] vplan', err); }
      // Six school days from today; five of them are shown (see `start` below).
      const days = [];
      for (let d = today(); days.length < 6; d = addDays(d, 1)) if (!isWeekend(d)) days.push(d);
      const label = (d) => { const diff = Math.round((d - today()) / 864e5); return diff === 0 ? 'Heute' : diff === 1 ? 'Morgen' : DAYS[d.getDay()]; };
      const views = days.map((d) => dayView(d, sp, vplan, hidden, mine));
      // After the last lesson of today, open the next day first.
      // Counts only the user's own lessons that take place (hidden subjects and Entfall left out).
      const lastToday = Math.max(0, ...views[0].hours);
      const isToday = iso(days[0]) === iso(today());
      // After the last lesson that takes place today (or on a day without any), open the next school day.
      const start = isToday && (!lastToday || nowMin() >= minOf(TIMES[lastToday]) + 45) ? 1 : 0;
      // Status chips under the greeting: class, what is now / next, when school ends / starts, substitutions.
      const hoursOf = (i) => [...new Set(views[i].hours)].sort((a, b) => a - b);
      const endOf = (n) => { const t = minOf(TIMES[n]) + 45; return isNaN(t) ? '' : `${pad(Math.floor(t / 60))}:${pad(t % 60)}`; };
      const chip = (text, cls2 = '') => h('span', { class: 'ip-chip ' + cls2 }, text);
      const focus = days[start], hrs = hoursOf(start);
      const subs = views[start].subCount;
      const roomOf = (it) => it.subs.map((v) => clean(v.raum_neu)).find(Boolean) || clean(it.slot.room);
      const live = isToday && !start ? views[0].real.find((it) => curLesson() >= it.from && curLesson() <= it.to) : null;
      const next = isToday && !start ? views[0].real.find((it) => nowMin() < minOf(TIMES[it.from])) : null;
      chips.replaceChildren(...[
        cls ? chip(`Klasse ${cls}`) : null,
        live ? chip(`Jetzt ${subjectName(live.slot.subject)} bis ${endOf(live.to)}`, 'is-live')
          : next ? chip(`Gleich ${subjectName(next.slot.subject)} um ${TIMES[next.from]}${roomOf(next) ? ' in ' + roomOf(next) : ''}`, 'is-live') : null,
        hrs.length ? chip(iso(focus) === iso(today()) ? `Heute ${hrs.length} Std · Schluss ${endOf(hrs.at(-1))}` : `${label(focus)} ab ${TIMES[hrs[0]] || hrs[0] + '. Std'} · ${hrs.length} Std`) : null,
        start === 1 && isToday ? chip(lastToday ? 'Schulschluss für heute' : 'Heute kein Unterricht', 'is-ok') : null,
        subs ? chip(`${subs} ${subs === 1 ? 'Vertretung' : 'Vertretungen'} ${iso(focus) === iso(today()) ? 'heute' : label(focus) === 'Morgen' ? 'morgen' : 'am ' + label(focus)}`, 'is-warn') : null].filter(Boolean));
      // Five tabs: from today, or (school is over for today) from the next school day.
      const shown = days.slice(start, start + 5);
      const btns = shown.map((d, k) => { const i = k + start; return h('button', { class: 'ip-tab' + (k && d.getDay() === 1 ? ' is-newweek' : ''), role: 'tab', onclick: () => select(k) },
        // The day written out ("Heute", "Morgen", "Freitag"), the substitution count right next to it, the date below.
        h('b', {}, label(d), views[i].subCount ? h('span', { class: 'ip-count', title: `${views[i].subCount} Vertretung(en)` }, views[i].subCount) : null),
        h('span', {}, /Heute|Morgen/.test(label(d)) ? `${DAYS[d.getDay()].slice(0, 2)}, ${deShort(d)}` : deShort(d))); });
      let cur = 0;
      const select = (k) => {
        // The new day slides in from the side of the tab that was clicked.
        dayBox.style.setProperty('--ip-dir', `${k < cur ? -16 : 16}px`);
        cur = k;
        btns.forEach((b, j) => { b.classList.toggle('is-active', j === k); b.setAttribute('aria-selected', String(j === k)); });
        dayBox.replaceChildren(views[k + start].el);
      };
      tabs.replaceChildren(...btns);
      select(0);
      if (S.showNotes) side.append(notesCard());
      side.append(await eventsCard(cls, hiddenKeys));
    } catch (err) {
      dayBox.replaceChildren(h('div', { class: 'ip-empty' }, 'Stundenplan konnte nicht geladen werden: ' + err.message));
    }
  }

  // ---------- Sidebar pins ----------
  const linkLabel = (a) => clean([...a.childNodes].filter((n) => !(n.classList?.contains('ip-pin-btn'))).map((n) => n.textContent).join(''));
  const navList = () => document.querySelector('.su-sidebar-nav__list');
  function togglePin(href, label) {
    const pins = S.pins || [];
    S.pins = cleanPins(pins.some((p) => p.href === href) ? pins.filter((p) => p.href !== href) : [...pins, { href, label }]);
    sync.set({ pins: S.pins });
    renderPins();
  }
  // If the current page is pinned, show the site's "active" marker (orange bar) on the pinned entry only, not on the original.
  const here = () => { const u = new URL(location.href); u.hash = ''; return u.href; };
  function syncActive() {
    const list = navList();
    if (!list) return;
    const isActive = (c) => /active|current|selected/i.test(c) && !c.startsWith('ip-');
    const pinned = [...list.querySelectorAll('.ip-pinned a.su-sidebar-nav__link')].find((a) => a.href === here());
    for (const a of list.querySelectorAll('a.su-sidebar-nav__link')) {
      if (a.closest('.ip-pinned')) continue;
      for (const el of [a, a.closest('li')]) {
        if (!el) continue;
        for (const c of [...el.classList].filter(isActive)) {
          if (pinned) { el.classList.remove(c); el.dataset.ipActive = (el.dataset.ipActive || '') + ' ' + c; }
        }
        if (!pinned && el.dataset.ipActive) { el.classList.add(...el.dataset.ipActive.trim().split(/\s+/)); delete el.dataset.ipActive; }
      }
    }
    if (pinned) {
      // Copy the active classes the original link had (stored above, or still present if the original is not in the list).
      const src = [...list.querySelectorAll('a.su-sidebar-nav__link')].find((a) => !a.closest('.ip-pinned') && a.href === pinned.href);
      for (const [from, to] of [[src, pinned], [src?.closest('li'), pinned.closest('li')]]) {
        const cls = (from?.dataset.ipActive || '').trim().split(/\s+/).filter(Boolean);
        if (cls.length) to.classList.add(...cls);
      }
    }
  }
  function renderPins() {
    const list = navList();
    if (!list) return;
    list.querySelectorAll('.ip-pinned').forEach((x) => x.remove());
    const pinned = new Set((S.pins || []).map((p) => p.href));
    list.querySelectorAll('.ip-pin-btn').forEach((b) => b.classList.toggle('is-pinned', pinned.has(b.dataset.href)));
    if (!S.pins?.length) return;
    const items = S.pins.map((p, i) => {
      const orig = list.querySelector(`a.su-sidebar-nav__link[href="${CSS.escape(p.href)}"] i`);
      return h('li', { class: 'su-sidebar-nav__item ip-pinned' },
        h('a', { class: 'su-sidebar-nav__link', href: p.href, title: i < 9 ? `Alt+${i + 1}` : null },
          orig ? orig.cloneNode(true) : h('i', { class: 'fas fa-thumbtack' }), h('span', {}, ' ' + p.label),
          h('span', { class: 'ip-pin-btn is-pinned', title: 'Lösen', onclick: (e) => { e.preventDefault(); e.stopPropagation(); togglePin(p.href); } }, '✕')));
    });
    const header = h('li', { class: 'su-sidebar-nav__header ip-pinned' }, h('b', {}, 'Angepinnt'));
    const first = list.querySelector('.su-sidebar-nav__header');
    items.at(-1).classList.add('ip-pin-last');
    (first ? first.after.bind(first) : list.prepend.bind(list))(header, ...items);
    syncActive();
  }
  function sidebar() {
    const list = navList();
    if (!list) return;
    for (const a of list.querySelectorAll('a.su-sidebar-nav__link[href]')) {
      const href = a.getAttribute('href');
      a.append(h('span', { class: 'ip-pin-btn', 'data-href': href, title: 'Anpinnen / lösen', onclick: (e) => { e.preventDefault(); e.stopPropagation(); togglePin(href, linkLabel(a)); } }));
    }
    renderPins();
  }

  // ---------- Command palette & shortcuts ----------
  // Settings open in a centered dialog (the options page in an iframe) instead of a new tab.
  function openOptions() {
    if (document.querySelector('.ip-settings')) return;
    const dlg = showModal('Einstellungen', h('iframe', { class: 'ip-settings', src: chrome.runtime.getURL('options.html') }));
    dlg.classList.add('ip-modal-wide');
  }
  // Connection code for the ISGY Intern MCP server (mcp/): the browser session, for Office-365 accounts without a portal password.
  // The session cookies are HttpOnly, so the background script reads them.
  async function aiCode() {
    const c = await chrome.runtime.sendMessage('portal-cookies');
    const s = (localStorage.getItem('session') || '').replace('__q_strn|', '');
    const json = JSON.stringify({ c: c || {}, s, k: await apiKey() });
    return 'isgy1.' + btoa(json).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  // The options page asks the open portal tab for the code (only the page has the session).
  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg !== 'ai-code' || window !== top) return;
    aiCode().then((code) => reply({ code }), (e) => reply({ error: e.message }));
    return true;
  });
  // QR pairing scanner (phone side). It runs here on the portal page, not on the options page: Firefox for Android
  // never shows the camera prompt for extension pages (tab or iframe) and just refuses. Here it asks for isgy-intern.de.
  async function scanQr() {
    if (window !== top) return;
    document.querySelector('.ip-settings')?.closest('dialog')?.close();
    const video = h('video', { class: 'ip-qr-video', playsinline: true, muted: true, autoplay: true });
    video.muted = true; video.playsInline = true; // the attributes alone don't set the properties autoplay checks
    const msg = h('p', {}, 'Halte die Kamera auf den QR-Code in den Einstellungen am Computer.');
    let stream;
    const stop = () => { stream?.getTracks().forEach((t) => t.stop()); stream = null; };
    const dlg = showModal('QR-Code scannen', h('div', { class: 'ip-qr' }, video, msg));
    dlg.addEventListener('close', stop);
    try {
      // jsQR is a UMD script, not a module: the background injects it into this content-script world.
      if (!window.jsQR) await chrome.runtime.sendMessage('load-jsqr').catch(() => {});
      if (!window.jsQR) await import(chrome.runtime.getURL('lib/jsqr.js'));
      if (!window.jsQR) throw new Error('QR-Erkennung konnte nicht geladen werden.');
      // Without a size hint Firefox gives 640×480, too coarse for a QR code on a laptop screen.
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } } })
        .catch(() => navigator.mediaDevices.getUserMedia({ video: true }));
    } catch (e) {
      msg.textContent = e.name === 'NotAllowedError'
        ? 'Kein Kamerazugriff. Erlaube die Kamera für isgy-intern.de (Schloss-Symbol neben der Adresse) und versuche es erneut.'
        : 'Kamera konnte nicht gestartet werden: ' + e.message;
      return;
    }
    video.srcObject = stream;
    // If the browser blocks playback the picture freezes on the first frame: then a tap starts it.
    await video.play().catch(() => { msg.textContent = 'Tippe auf das Bild, um die Kamera zu starten.'; video.addEventListener('click', () => video.play().then(() => { msg.textContent = 'Halte die Kamera auf den QR-Code in den Einstellungen am Computer.'; }), { once: true }); });
    const cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
    const PREFIX = 'isgy-plus:';
    const tick = async () => {
      if (!stream) return;
      if (video.videoWidth) {
        const k = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight)); // big frames make jsQR slow on phones
        cv.width = Math.round(video.videoWidth * k); cv.height = Math.round(video.videoHeight * k);
        cx.drawImage(video, 0, 0, cv.width, cv.height);
        const hit = window.jsQR(cx.getImageData(0, 0, cv.width, cv.height).data, cv.width, cv.height, { inversionAttempts: 'dontInvert' });
        if (hit?.data.startsWith(PREFIX)) {
          stop();
          msg.textContent = 'Verbinde …';
          const res = await chrome.runtime.sendMessage({ type: 'ai-redeem', code: hit.data.slice(PREFIX.length), server: ISGY_AI_SERVER }).catch((e) => ({ error: e.message }));
          if (res?.error) { msg.textContent = res.error + ' Erzeuge am Computer einen neuen QR-Code und scanne ihn noch einmal.'; return; }
          msg.textContent = `Verbunden als ${res.email}.`;
          aiSync(true).catch(() => {});
          return;
        }
      }
      setTimeout(tick, 150);
    };
    tick();
  }
  // The options page in the settings dialog hands the scan over to this page.
  // Compared as text: Firefox's URL parser gives moz-extension:// URLs the origin "null", so new URL().origin never matched.
  const EXT_ORIGIN = chrome.runtime.getURL('').replace(/\/$/, '');
  window.addEventListener('message', (e) => { if (e.origin === EXT_ORIGIN && e.data?.ip === 'qr-scan') scanQr(); });
  async function copyAiCode() {
    try {
      const code = await aiCode();
      try {
        await navigator.clipboard.writeText(code);
        alert('KI-Verbindungscode kopiert.\n\nJetzt im Anmeldefenster von „ISGY Intern“ (Claude, ChatGPT, Gemini …) unter „Office 365 (Schüler)“ einfügen.\n\nDer Code ist wie ein Passwort – nicht weitergeben.');
      } catch {
        prompt('Verbindungscode (Strg+C zum Kopieren):', code);
      }
    } catch (e) {
      alert('Verbindungscode konnte nicht erstellt werden: ' + e.message);
    }
  }
  const gotoMap = () => Object.fromEntries(String(S.gotoKeys).split('\n').map((l) => l.split('=')).filter((p) => p.length >= 2 && p[0].trim()).map(([k, ...v]) => [k.trim(), v.join('=').trim()]));
  function commands() {
    const seen = new Set();
    const nav = [...document.querySelectorAll('.su-sidebar-nav a[href]')].map((a) => ({ label: linkLabel(a), href: a.getAttribute('href') }))
      .filter((c) => c.label && !c.href.startsWith('#') && !seen.has(c.href) && seen.add(c.href));
    const current = location.pathname.slice(1) + location.search;
    const pageTitle = clean(document.querySelector('h1, .content-header h1, main h2')?.textContent) || document.title;
    // Right-hand hint: the g-shortcut of a page, else what kind of entry it is.
    const keyOf = Object.fromEntries(Object.entries(gotoMap()).map(([k, href]) => [href, 'g ' + k]));
    return [
      ...(S.pins || []).map((p, i) => ({ label: p.label, href: p.href, kbd: i < 9 ? 'Alt ' + (i + 1) : '', meta: 'Angepinnt' })),
      ...nav.map((c) => ({ ...c, kbd: keyOf[c.href] || '', meta: 'Seite' })),
      { label: 'Einstellungen öffnen', run: openOptions },
      { label: 'Aktuelle Seite anpinnen / lösen', run: () => togglePin(current, pageTitle) },
      { label: 'Notiz hinzufügen', run: () => { const t = prompt('Notiz:'); if (t) { notes.push({ id: Date.now(), text: t, date: '', done: false }); saveNotes(); } } },
      { label: 'Letzten Tagebucheintrag für ein Fach suchen …', run: () => { const s = prompt('Fach-Kürzel (z. B. M_1, D, E_1):'); if (s) showLastEntry(s.trim()); } },
      { label: 'Kürzel-Liste neu laden', run: async () => { try { await loadKuerzel(true); alert(`${Object.keys(KZ).length} Kürzel geladen.`); location.reload(); } catch (e) { alert(e.message); } } },
      { label: 'Tastenkürzel anzeigen', kbd: '?', run: showHelp },
      { label: 'KI-Verbindungscode kopieren', keys: 'ki-code kicode mcp ai claude chatgpt gemini', run: copyAiCode },
      { label: 'KI-Konto: anmelden / verwalten', keys: 'login anmelden konto account mcp', run: openOptions },
      { label: '📷 QR-Code vom Computer scannen (KI-Konto)', keys: 'qr kamera handy verbinden', run: scanQr },
      { label: 'Mit KI-Konto synchronisieren', keys: 'mcp sync', run: async () => {
        if (!(await local.get('aiAccount')).aiAccount?.token) return openOptions();
        try { await aiSync(true); const { aiAccount: a } = await local.get('aiAccount'); alert(a.error ? 'KI-Konto: ' + a.error : 'Mit dem KI-Konto synchronisiert.'); } catch (e) { alert(e.message); }
      } },
    ];
  }
  function openPalette() {
    if (document.querySelector('.ip-palette')) return;
    const all = commands();
    let sel = 0, shown = all;
    const input = h('input', { class: 'ip-input', placeholder: 'Seite oder Befehl suchen …' });
    const list = h('div', { class: 'ip-pal-list' });
    const draw = () => {
      list.replaceChildren(...(shown.length ? shown.map((c, i) => h('div', { class: 'ip-pal-item' + (i === sel ? ' is-sel' : ''), onmousedown: (e) => { e.preventDefault(); run(c); } },
        h('span', {}, c.label), c.kbd ? h('kbd', {}, c.kbd) : h('span', { class: 'ip-pal-meta' }, c.meta || 'Aktion'))) : [h('div', { class: 'ip-empty' }, 'Nichts gefunden.')]));
      list.children[sel]?.scrollIntoView({ block: 'nearest' });
    };
    const norm = (s) => s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
    const filter = () => { const q = norm(input.value).split(/\s+/).filter(Boolean); shown = all.filter((c) => q.every((w) => norm(c.label + ' ' + (c.keys || '')).includes(w))); sel = 0; draw(); };
    const dlg = showModal('Befehle', h('div', { class: 'ip-palette' }, input, list));
    const run = (c) => { dlg.close(); if (c.href) location.href = c.href; else c.run(); };
    input.addEventListener('input', filter);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') { sel = Math.min(sel + 1, shown.length - 1); draw(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { sel = Math.max(sel - 1, 0); draw(); e.preventDefault(); }
      else if (e.key === 'Enter' && shown[sel]) run(shown[sel]);
    });
    draw();
    input.focus();
  }
  function showHelp() {
    const rows = [
      [S.paletteKey + '  oder  /', 'Befehlspalette (Seiten & Aktionen suchen)'],
      ['Alt+1 … Alt+9', 'Angepinnte Seite 1–9 öffnen'],
      ...Object.entries(gotoMap()).map(([k, v]) => ['g dann ' + k, v.replace(/^index\.php\?page=(ext_)?/, '')]),
      ['?', 'Diese Hilfe'],
    ];
    showModal('Tastenkürzel', h('table', { class: 'ip-help' }, rows.map(([k, v]) => h('tr', {}, h('td', {}, h('kbd', {}, k)), h('td', {}, v)))));
  }
  const keyMatches = (e, spec) => {
    const parts = String(spec).toLowerCase().split('+').map((s) => s.trim());
    const key = parts.pop();
    return e.key.toLowerCase() === key && (parts.includes('ctrl') === (e.ctrlKey || e.metaKey)) && parts.includes('alt') === e.altKey && parts.includes('shift') === e.shiftKey;
  };
  const typing = (t) => t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName);
  let gAt = 0;
  document.addEventListener('keydown', (e) => {
    if (!S.shortcutsEnabled || document.querySelector('dialog[open]')) return;
    if (keyMatches(e, S.paletteKey)) { e.preventDefault(); openPalette(); return; }
    if (typing(e.target)) return;
    if (e.altKey && !e.ctrlKey && /^Digit[1-9]$/.test(e.code)) {
      const p = S.pins?.[+e.code.slice(5) - 1];
      if (p) { e.preventDefault(); location.href = p.href; }
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (gAt && Date.now() - gAt < 1500) {
      gAt = 0;
      const url = gotoMap()[e.key];
      if (url) { e.preventDefault(); location.href = url; }
      return;
    }
    if (e.key === 'g') gAt = Date.now();
    else if (e.key === '/') { e.preventDefault(); openPalette(); }
    else if (e.key === '?') { e.preventDefault(); showHelp(); }
  });

  // ---------- boot ----------
  // Each step on its own: an error in one must not stop the others (sidebar, Kürzel, clutter removal ...).
  const step = (name, fn) => { try { const r = fn(); if (r?.catch) r.catch((e) => console.warn('[ISGY Plus]', name, e)); } catch (e) { console.warn('[ISGY Plus]', name, e); } };
  step('sidebar', sidebar);
  if (page === 'ext_dashboard') step('dashboard', dashboard);
  const { kuerzelFailed = 0 } = await local.get('kuerzelFailed');
  if (!KZ && Date.now() - kuerzelFailed > 36e5) {
    loadKuerzel().then(() => { replaceCodes(); if (page === 'ext_dashboard') { document.getElementById('isgy-plus')?.remove(); dashboard(); } })
      .catch((err) => { local.set({ kuerzelFailed: Date.now() }); console.warn('[ISGY Plus] Kürzel', err); });
  }
  step('replaceCodes', replaceCodes);
  step('hideClutter', hideClutter);
  // Update notice (the background script asks the website at most every 6 h).
  step('update', async () => {
    if (window !== top) return;
    await chrome.runtime.sendMessage('update-check').catch(() => {});
    const { update, updateDismissed } = await local.get(['update', 'updateDismissed']);
    const num = (v) => v.split('.').reduce((a, n) => a * 1000 + Number(n), 0); // 1.6.2 → 1006002
    if (!update || num(update.version) <= num(chrome.runtime.getManifest().version) || updateDismissed === update.version) return;
    const chromium = update.browser === 'chromium';
    const bar = h('div', { id: 'ip-update' },
      h('span', {}, `ISGY Intern Plus ${update.version} ist verfügbar.`,
        chromium ? h('small', {}, ' ZIP entpacken, den alten Ordner damit ersetzen und unter chrome://extensions auf ↻ (Neu laden) tippen.') : null),
      h('a', { href: update.url, target: '_blank', rel: 'noopener' }, chromium ? 'Herunterladen' : 'Jetzt installieren'),
      h('button', { title: 'Ausblenden', 'aria-label': 'Ausblenden', onclick: () => { bar.remove(); local.set({ updateDismissed: update.version }); } }, '×'));
    document.body.append(bar);
  });
})();
