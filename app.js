/* Label & Ingredients Maker — page logic */
(function () {
  'use strict';
  const C = window.LabelCore;
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const plural = (n, one, many) => `${n.toLocaleString()} ${n === 1 ? one : (many || one + 's')}`;
  const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const newId = () => 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  const DEF_SET = { paper: 'letter', margin: 0.4, gap: 0.15, cut: 'dashed', lcols: 3, lh: 1, icols: 3, order: 'lf', price: true, fit: true };
  const S = { items: new Map(), list: [], set: Object.assign({}, DEF_SET), q: '', f: 'all', qIng: false, tab: 'lib', showN: 150, mode: 'loading', loaded: false, readOnly: false };

  const LS = {
    get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* storage unavailable */ } },
  };

  /* ---------------- toast ---------------- */
  let toastTimer = null;
  function toast(msg, actLabel, act, ms) {
    const host = $('toastHost');
    clearTimeout(toastTimer);
    host.innerHTML = `<div class="toast" role="status"><span>${esc(msg)}</span>${actLabel ? `<button type="button">${esc(actLabel)}</button>` : ''}</div>`;
    if (actLabel) host.querySelector('button').addEventListener('click', () => { host.innerHTML = ''; act(); });
    toastTimer = setTimeout(() => { host.innerHTML = ''; }, ms || (actLabel ? 8000 : 4000));
  }

  /* ---------------- items ---------------- */
  function priceOf(it) {
    if (!it.ing) return '';
    const p = it.ing.find((q) => C.isPricePara(q));
    return p ? C.paraText(p).trim() : '';
  }
  function prep(it) {
    it._n = String(it.name || '').toLowerCase();
    it._t = (it._n + ' ' + C.parasToText(it.ing) + ' ' + C.parasToText(it.label)).toLowerCase().replace(/\s+/g, ' ');
    it._price = priceOf(it);
    return it;
  }
  function clean(it) {
    return { name: it.name, key: C.normKey(it.name), label: it.label || null, ing: it.ing || null, src: it.src || {}, seq: it.seq || 0, upd: Date.now() };
  }

  /* ---------------- store: shared db, or this browser ---------------- */
  let db = null;
  const COL = 'items';
  function saveLocal() {
    const arr = []; S.items.forEach((it) => arr.push(Object.assign({ id: it.id }, clean(it))));
    LS.set('lim.items', arr);
  }
  async function loadLocal() {
    const arr = LS.get('lim.items', []);
    S.items.clear();
    arr.forEach((it) => S.items.set(it.id, prep(it)));
    if (!arr.length) {
      // first visit in this browser: load the starter library shipped next to the page, if there is one
      try {
        const res = await fetch('library.json', { cache: 'no-cache' });
        if (res.ok) {
          const data = await res.json();
          const items = (data && Array.isArray(data.items) ? data.items : []).filter((it) => it && it.id && it.name);
          items.forEach((it) => S.items.set(it.id, prep(Object.assign({ id: it.id }, clean(it)))));
          if (items.length) saveLocal();
        }
      } catch (e) { /* no starter library: start empty */ }
    }
    S.loaded = true;
    onData();
  }
  async function useCap(name, ms) {
    if (!window.claude || typeof window.claude.use !== 'function') return null;
    try {
      return await Promise.race([window.claude.use(name), new Promise((r) => setTimeout(() => r(null), ms || 90000))]);
    } catch (e) { return null; }
  }
  /* ---------------- GitHub: one shared, encrypted library file in the repository ----------------
     library.json holds the library sealed with a random data key (AES-GCM).
     - Each approved store computer has its own key pair, made in its own browser. The private half is
       stored as a non-exportable key, so an approval works on that one computer only. The data key is
       wrapped for each approved computer's public key (ECDH P-256 + HKDF + AES-GCM).
     - The owner code (PBKDF2) also unwraps the data key and opens the list of approved computers. */
  const GH = { owner: '', repo: '', path: 'library.json', token: '', etag: '', saved: '', checked: 0, keyBad: false,
    text: '', file: null, key: null, code: '', admin: null, via: '', state: 'loading', unprotected: 0, ok: true,
    poll: null, pollUntil: 0, pollDone: false };
  const SS = {
    get(k) { try { return sessionStorage.getItem(k) || ''; } catch (e) { return ''; } },
    set(k, v) { try { if (v) sessionStorage.setItem(k, v); else sessionStorage.removeItem(k); } catch (e) { /* unavailable */ } },
  };
  const LSdel = (k) => { try { localStorage.removeItem(k); } catch (e) { /* unavailable */ } };
  function ghDetect() {
    const pick = (v) => { const m = String(v || '').trim().match(/^([\w.-]+)\/([\w.-]+)$/); return m ? { owner: m[1], repo: m[2] } : null; };
    const meta = document.querySelector('meta[name="library-repo"]');
    let r = pick(LS.get('lim.gh.repo', '')) || pick(meta && meta.content);
    if (!r && /\.github\.io$/i.test(location.hostname)) {
      const owner = location.hostname.split('.')[0];
      const seg = location.pathname.split('/').filter(Boolean)[0];
      r = { owner, repo: seg && !/\.html?$/i.test(seg) ? seg : `${owner}.github.io` };
    }
    if (!r) return false;
    GH.owner = r.owner; GH.repo = r.repo;
    GH.token = LS.get('lim.gh.token', '') || '';
    GH.code = LS.get('lim.owner', '') || SS.get('lim.owner');
    return true;
  }
  const ghApi = () => `https://api.github.com/repos/${encodeURIComponent(GH.owner)}/${encodeURIComponent(GH.repo)}/contents/${GH.path}`;
  function ghHeaders(accept, auth) {
    const h = { Accept: accept, 'X-GitHub-Api-Version': '2022-11-28' };
    if (auth && GH.token && !GH.keyBad) h.Authorization = 'Bearer ' + GH.token;
    return h;
  }
  function b64encode(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function b64decode(b64) {
    const bin = atob(String(b64).replace(/\s/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }
  function fileItem(it) {
    const o = { id: it.id, name: it.name, key: it.key || C.normKey(it.name), label: it.label || null, ing: it.ing || null, src: it.src || {}, seq: it.seq || 0 };
    if (it.upd) o.upd = it.upd;
    return o;
  }
  const sortItems = (items) => items.slice().sort((a, b) => (a.seq || 0) - (b.seq || 0) || String(a.id).localeCompare(String(b.id)));

  /* --- crypto (WebCrypto) --- */
  const K = window.LabelKeys;
  const { rand, toB64, fromB64 } = K;
  const CODE_ABC = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // owner code letters: no 0/O, 1/I/L
  function randChars(n) {
    let out = '';
    while (out.length < n) { for (const x of rand(n * 2)) { if (x < 248 && out.length < n) out += CODE_ABC[x % 31]; } }
    return out;
  }
  function genOwnerCode() { const t = randChars(16); return `ADMN-${t.slice(0, 4)}-${t.slice(4, 8)}-${t.slice(8, 12)}-${t.slice(12)}`; }
  const normCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const fmtCode = (c) => { const n = normCode(c); return (n.match(/.{1,4}/g) || []).join('-'); };
  const iterOf = (f) => (f && f.kdf && f.kdf.iter) || K.ITER;
  const isProtected = (f) => !!(f && f.version === 3 && f.lib && Array.isArray(f.devices) && f.admin && f.admin.slot);

  async function unlockOwner(code, f) {
    const c = normCode(code);
    if (c.length !== 20 || !c.startsWith('ADMN')) throw { code: 'bad_code' };
    let key;
    try { key = await K.unwrapWithCode(f.admin.slot, c, iterOf(f)); } catch (e) { throw { code: 'bad_code' }; }
    const payload = await K.unseal(key, f.lib);
    const listKey = await K.codeKey(c, fromB64(f.admin.salt), iterOf(f));
    return { key, payload, admin: { code: c, list: await K.unseal(listKey, f.admin) }, code: c };
  }
  async function unlockDevice(f) {
    const d = await K.getDevice(false);
    if (!d) return null;
    const slot = f.devices.find((x) => x.id === d.id);
    if (!slot) return null;
    const key = await K.unwrapForDevice(slot, d.priv);
    return { key, payload: await K.unseal(key, f.lib) };
  }
  function rememberOwner(code, remember) {
    if (remember) { LS.set('lim.owner', code); SS.set('lim.owner', ''); } else { LSdel('lim.owner'); SS.set('lim.owner', code); }
  }
  function forgetOwner() {
    LSdel('lim.owner'); SS.set('lim.owner', '');
    GH.code = ''; GH.admin = null; GH.key = null; GH.via = '';
  }

  /* --- the authorization screen --- */
  function startPoll() {
    if (GH.poll || GH.pollDone) return;
    GH.pollUntil = Date.now() + 60 * 60 * 1000;
    GH.poll = setInterval(() => {
      if (GH.state !== 'request' || Date.now() > GH.pollUntil) { stopPoll(); if (GH.state === 'request') GH.pollDone = true; return; }
      if (!document.hidden) ghRefresh();
    }, 2 * 60 * 1000);
  }
  function stopPoll() { if (GH.poll) { clearInterval(GH.poll); GH.poll = null; } }
  async function showRequest() {
    $('devName').value = LS.get('lim.devname', '') || '';
    try {
      const d = await K.getDevice(true);
      $('devCode').textContent = await K.requestCode(d.pub);
      $('devId').textContent = d.id;
      $('devErr').textContent = '';
      $('devCopy').disabled = false;
    } catch (e) {
      $('devCode').textContent = '';
      $('devId').textContent = '';
      $('devCopy').disabled = true;
      $('devErr').textContent = 'This browser can’t keep an approval. Open the page in a normal browser window (not private or incognito), and make sure site data isn’t blocked.';
    }
  }
  async function setGate(state, msg) {
    GH.state = state;
    const open = state === 'open';
    document.documentElement.classList.toggle('locked', !open);
    $('gateReq').hidden = state !== 'request';
    $('gateSetup').hidden = state !== 'setup';
    $('gateOwner').hidden = state !== 'request';
    if (state !== 'request') $('gateForm').hidden = true;
    $('gateMsg').textContent = msg || {
      loading: 'Checking access…',
      request: 'This page is only for approved store computers, and this computer hasn’t been approved yet.',
      setup: 'This page is only for approved store computers, and its library hasn’t been set up yet. Only the site owner can do that.',
      offline: 'Couldn’t reach the library. Check the internet connection, then reload the page.',
    }[state];
    if (!open) setStatus('Authorization required');
    if (state === 'request') { await showRequest(); startPoll(); } else stopPoll();
    updateEditUI();
  }
  // a copy of library.json arrived (from GitHub, the site, this computer's cache, or our own save)
  async function openFile(text, from) {
    let f = null;
    try { f = JSON.parse(text); } catch (e) { f = null; }
    if (!isProtected(f)) {
      GH.file = f; GH.unprotected = f && Array.isArray(f.items) ? f.items.length : 0;
      GH.key = null; S.items.clear(); S.loaded = false; onData();
      await setGate('setup');
      return;
    }
    if (from === 'pages' && GH.saved && f.saved && f.saved < GH.saved) return; // the site copy is older than ours
    GH.file = f;
    let payload = null;
    if (GH.key) { try { payload = await K.unseal(GH.key, f.lib); } catch (e) { payload = null; } }
    if (payload && GH.admin) {
      try { const listKey = await K.codeKey(GH.admin.code, fromB64(f.admin.salt), iterOf(f)); GH.admin.list = await K.unseal(listKey, f.admin); } catch (e) { /* keep the list we have */ }
    }
    if (!payload && GH.code) {
      try { const u = await unlockOwner(GH.code, f); GH.key = u.key; GH.admin = u.admin; GH.via = 'owner'; payload = u.payload; }
      catch (e) { forgetOwner(); }
    }
    if (!payload) {
      try { const u = await unlockDevice(f); if (u) { GH.key = u.key; GH.admin = null; GH.via = 'device'; payload = u.payload; } } catch (e) { /* not approved */ }
    }
    if (!payload) {
      GH.key = null; GH.via = ''; S.items.clear(); S.loaded = false; onData();
      const removed = !!LS.get('lim.dev.ok', false);
      if (removed) LS.set('lim.dev.ok', false);
      await setGate('request', removed ? 'This computer’s approval was removed. If that’s a mistake, send the request below to the main store again.' : '');
      return;
    }
    if (GH.via === 'device') LS.set('lim.dev.ok', true);
    GH.text = text; GH.saved = f.saved || '';
    LS.set('lim.gh.enc', { repo: `${GH.owner}/${GH.repo}`, etag: GH.etag, text }); // encrypted copy only
    S.items.clear();
    (payload.items || []).filter((it) => it && it.id && it.name).forEach((it) => S.items.set(it.id, prep(Object.assign({}, it))));
    S.loaded = true;
    await setGate('open');
    onData();
  }
  let ghBusy = null;
  async function ghRefresh(manual) {
    if (ghBusy) return ghBusy;
    ghBusy = (async () => {
      GH.checked = Date.now();
      let text = null, same = false, missing = false, ok = false, from = 'api';
      try {
        const h = ghHeaders('application/vnd.github.raw+json', true);
        if (GH.etag && GH.text) h['If-None-Match'] = GH.etag;
        const r = await fetch(ghApi(), { headers: h, cache: 'no-store' });
        if (r.status === 304) { same = true; ok = true; }
        else if (r.ok) { text = await r.text(); GH.etag = r.headers.get('ETag') || ''; ok = true; }
        else if (r.status === 404 && !h.Authorization) { missing = true; ok = true; }
        else if (r.status === 401 && h.Authorization) { GH.keyBad = true; }
      } catch (e) { /* GitHub not reachable: try the copy on the site */ }
      if (!ok) {
        try {
          const r = await fetch('library.json?v=' + Date.now(), { cache: 'no-store' });
          if (r.ok) { text = await r.text(); ok = true; from = 'pages'; } else if (r.status === 404) { missing = true; ok = true; }
        } catch (e) { /* offline */ }
      }
      GH.ok = ok;
      if (missing) { GH.file = null; GH.unprotected = 0; GH.key = null; S.items.clear(); S.loaded = false; await setGate('setup'); }
      else if (text != null) await openFile(text, from);
      else if (same && GH.state !== 'open' && GH.text) await openFile(GH.text, 'cache');
      else if (!same && !GH.text) await setGate('offline');
      onData();
      if (manual) toast(ok ? 'You have the latest library.' : 'Couldn’t reach GitHub. Showing the last copy saved on this computer.');
    })();
    try { await ghBusy; } finally { ghBusy = null; }
  }
  async function ghInit() {
    S.mode = 'github';
    ['lim.gh.cache', 'lim.access'].forEach(LSdel); // left by older versions
    await setGate('loading');
    const c = LS.get('lim.gh.enc', null);
    if (c && c.repo === `${GH.owner}/${GH.repo}` && typeof c.text === 'string') { GH.etag = c.etag || ''; GH.text = c.text; await openFile(c.text, 'cache'); }
    ghRefresh();
    setInterval(() => { if (!document.hidden) ghRefresh(); }, 10 * 60 * 1000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden && Date.now() - GH.checked > 3 * 60 * 1000) ghRefresh(); });
  }
  async function ghErr(r) {
    let message = '';
    try { message = (await r.json()).message || ''; } catch (e) { /* no body */ }
    let code = 'gh_' + r.status;
    if ((r.status === 403 || r.status === 429) && r.headers.get('X-RateLimit-Remaining') === '0') code = 'gh_rate';
    if (r.status === 401) { GH.keyBad = true; updateEditUI(); }
    return { code, status: r.status, message };
  }
  async function ghLatestForWrite() {
    const r = await fetch(ghApi(), { headers: ghHeaders('application/vnd.github+json', true), cache: 'no-store' });
    if (r.status === 404) return { sha: undefined, text: null };
    if (!r.ok) throw await ghErr(r);
    const j = await r.json();
    let text;
    if (j.content && j.encoding === 'base64') text = b64decode(j.content);
    else {
      const r2 = await fetch(ghApi(), { headers: ghHeaders('application/vnd.github.raw+json', true), cache: 'no-store' });
      if (!r2.ok) throw await ghErr(r2);
      text = await r2.text();
    }
    return { sha: j.sha, text };
  }
  // read the latest file, let `mutate` build the next one, and save it; retries if another computer saved first
  async function ghWriteFile(mutate, message, onStep) {
    if (!GH.token || GH.keyBad) throw { code: GH.keyBad ? 'gh_401' : 'gh_view_only' };
    for (let attempt = 0; attempt < 4; attempt++) {
      if (onStep) onStep(1, 3);
      const latest = await ghLatestForWrite();
      let cur = null;
      if (latest.text) { try { cur = JSON.parse(latest.text); } catch (e) { cur = null; } }
      const next = await mutate(cur);
      const text = JSON.stringify(next);
      if (onStep) onStep(2, 3);
      const body = { message, content: b64encode(text) };
      if (latest.sha) body.sha = latest.sha;
      const r = await fetch(ghApi(), { method: 'PUT', headers: Object.assign(ghHeaders('application/vnd.github+json', true), { 'Content-Type': 'application/json' }), body: JSON.stringify(body) });
      if (r.ok) {
        GH.etag = '';
        await openFile(text, 'self');
        if (onStep) onStep(3, 3);
        return next;
      }
      if ((r.status === 409 || r.status === 422) && attempt < 3) { await sleep(700 + attempt * 700); continue; }
      throw await ghErr(r);
    }
    throw { code: 'gh_conflict' };
  }
  async function keyFor(f) {
    if (GH.key) { try { await K.unseal(GH.key, f.lib); return GH.key; } catch (e) { /* key changed */ } }
    if (GH.code) { try { const u = await unlockOwner(GH.code, f); GH.key = u.key; GH.admin = u.admin; return u.key; } catch (e) { /* fall through */ } }
    try { const u = await unlockDevice(f); if (u) { GH.key = u.key; return u.key; } } catch (e) { /* fall through */ }
    throw { code: 'access_removed' };
  }
  async function computerListFor(f) {
    if (!GH.admin) throw { code: 'not_owner' };
    const listKey = await K.codeKey(GH.admin.code, fromB64(f.admin.salt), iterOf(f));
    return { listKey, list: await K.unseal(listKey, f.admin) };
  }
  function applyOps(map, ops) {
    ops.forEach((op) => {
      if (op.del) map.delete(op.del);
      else if (op.put) map.set(op.put.id, Object.assign({ id: op.put.id }, clean(op.put)));
      else if (op.patch) { const cur = map.get(op.patch); if (cur) map.set(op.patch, Object.assign({}, cur, op.fields, { upd: Date.now() })); }
    });
  }
  // commit messages are public on GitHub, so they never name items, stores or computers
  function ghCommit(ops, message, onStep) {
    return ghWriteFile(async (f) => {
      if (!isProtected(f)) throw { code: 'not_protected' };
      const key = await keyFor(f);
      const payload = await K.unseal(key, f.lib);
      const map = new Map();
      (payload.items || []).forEach((it) => { if (it && it.id) map.set(it.id, it); });
      applyOps(map, ops);
      return Object.assign({}, f, { saved: new Date().toISOString(), lib: await K.seal(key, { items: sortItems(Array.from(map.values()).map(fileItem)) }) });
    }, `Library update: ${ops.length} ${ops.length === 1 ? 'change' : 'changes'}`, onStep);
  }
  async function approveComputer(pub, name) {
    let made = null;
    await ghWriteFile(async (f) => {
      if (!isProtected(f)) throw { code: 'not_protected' };
      const key = await keyFor(f);
      const { listKey, list } = await computerListFor(f);
      const id = await K.deviceId(pub);
      if (f.devices.some((x) => x.id === id)) throw { code: 'already_approved' };
      const slot = Object.assign({ id, pub: toB64(pub) }, await K.wrapForDevice(key, pub));
      made = { id, name, added: new Date().toISOString() };
      return Object.assign({}, f, { saved: new Date().toISOString(), devices: f.devices.concat([slot]), admin: Object.assign({}, f.admin, await K.seal(listKey, list.concat([made]))) });
    }, 'Access update: computer approved');
    return made;
  }
  // removing a computer re-locks the library with a brand-new key, so that computer can't open new copies
  async function removeComputer(id) {
    await ghWriteFile(async (f) => {
      if (!isProtected(f)) throw { code: 'not_protected' };
      const key = await keyFor(f);
      const { listKey, list } = await computerListFor(f);
      const payload = await K.unseal(key, f.lib);
      const nk = await K.newDataKey();
      const devices = [];
      for (const d of f.devices) {
        if (d.id === id) continue;
        devices.push(Object.assign({ id: d.id, pub: d.pub }, await K.wrapForDevice(nk, fromB64(d.pub))));
      }
      const adminBox = Object.assign({ slot: await K.wrapWithCode(nk, GH.admin.code, iterOf(f)), salt: f.admin.salt }, await K.seal(listKey, list.filter((x) => x.id !== id)));
      return Object.assign({}, f, { saved: new Date().toISOString(), devices, admin: adminBox, lib: await K.seal(nk, payload) });
    }, 'Access update: computer removed');
  }
  async function setupProtection(items) {
    const ownerCode = genOwnerCode();
    const prev = GH.code;
    GH.code = normCode(ownerCode); GH.key = null; GH.admin = null;
    try {
      await ghWriteFile(async (f) => {
        if (isProtected(f)) throw { code: 'already_protected' };
        const dk = await K.newDataKey();
        const listSalt = rand(16);
        const listKey = await K.codeKey(ownerCode, listSalt, K.ITER);
        return {
          app: 'label-ingredients-maker', version: 3, saved: new Date().toISOString(),
          kdf: { name: 'PBKDF2', hash: 'SHA-256', iter: K.ITER },
          devices: [],
          admin: Object.assign({ slot: await K.wrapWithCode(dk, ownerCode, K.ITER), salt: toB64(listSalt) }, await K.seal(listKey, [])),
          lib: await K.seal(dk, { items: sortItems(items.map(fileItem)) }),
        };
      }, 'Set up protected library');
    } catch (e) { GH.code = prev; throw e; }
    rememberOwner(GH.code, true);
    return ownerCode;
  }
  function updateEditUI() {
    const gh = S.mode === 'github';
    const open = GH.state === 'open';
    if (gh) S.readOnly = !GH.token || GH.keyBad || !open;
    $('upBtn').hidden = gh && S.readOnly;
    $('newBtn').hidden = gh && S.readOnly;
    $('ghCheck').hidden = !gh || !open;
    $('ghConn').hidden = !gh || !open;
    $('ghConn').textContent = GH.token ? 'Editing settings for this computer' : 'Connect this computer to edit';
    $('accBtn').hidden = !gh || !GH.admin || !open;
    $('lockBtn').hidden = !gh || GH.via !== 'owner' || !open;
    $('bkSave').hidden = gh && !GH.admin;
    $('bkLoad').hidden = gh && S.readOnly;
  }

  async function initStore() {
    if (ghDetect()) { ghInit(); return; }
    const slow = setTimeout(() => { if (!S.loaded) setStatus('Still connecting to the saved library…'); }, 10000);
    db = await useCap('db');
    clearTimeout(slow);
    if (!db) { S.mode = 'local'; loadLocal(); return; }
    S.mode = 'db';
    let timer = setTimeout(() => { if (!S.loaded) setStatus('The saved library can’t be reached yet. Still trying…'); }, 10000);
    db.collection(COL).onSnapshot((snap) => {
      snap.docChanges().forEach((ch) => {
        const id = ch.doc.id;
        if (ch.type === 'removed') S.items.delete(id);
        else S.items.set(id, prep(Object.assign({ id }, JSON.parse(JSON.stringify(ch.doc.data())))));
      });
      if (!snap.metadata.fromCache) { clearTimeout(timer); timer = null; }
      S.loaded = true;
      onData();
    }, (err) => {
      clearTimeout(timer);
      S.loaded = true;
      setStatus('The saved library stopped responding. Reopen the page to reconnect. (' + (err && err.code) + ')');
    });
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function withRetry(fn) {
    let wait = 800;
    for (let k = 0; ; k++) {
      try { return await fn(); } catch (e) {
        const code = e && e.code;
        if ((code === 'resource_exhausted' || code === 'unavailable') && k < 6) { await sleep(wait + Math.random() * 400); wait *= 2; continue; }
        throw e;
      }
    }
  }
  function writeError(e) {
    const code = (e && e.code) || '';
    if (code === 'invalid_argument') { S.readOnly = true; return 'You can view this library but not change it. Ask the owner for edit access.'; }
    if (code === 'quota_exceeded') return 'The library is full, so this could not be saved. Delete some items first.';
    if (code === 'gh_view_only') return 'This computer is set to view only. To edit, use More → Connect this computer to edit.';
    if (code === 'gh_401') return 'GitHub didn’t accept this computer’s access key (it may have expired). Use More → Editing settings and paste a new key.';
    if (code === 'gh_403' || code === 'gh_404') return `The access key can’t change ${GH.owner}/${GH.repo}. Check that it has “Contents: Read and write” for this repository.`;
    if (code === 'gh_rate') return 'GitHub’s request limit was reached. Wait a few minutes, then save again.';
    if (code === 'gh_conflict') return 'Another computer saved at the same moment. Please save again.';
    if (code === 'access_removed') return 'This computer can no longer open the library, so nothing was saved.';
    if (code === 'not_owner') return 'Only the owner code can approve or remove computers.';
    if (code === 'not_protected') return 'The library in GitHub isn’t protected yet. Reload the page and set it up first.';
    if (code === 'already_protected') return 'The library is already protected. Reload the page and unlock it with your owner code.';
    if (code.startsWith('gh_')) return 'GitHub didn’t accept the change' + (e.message ? `: ${e.message}` : '.');
    if (e instanceof TypeError) return 'Couldn’t reach the server. Check the internet connection and try again.';
    return 'Could not save just now. Please try again.';
  }
  // every change goes through here: ops are {put: item} | {patch: id, fields} | {del: id}
  async function saveOps(ops, message, onStep) {
    if (S.mode === 'github') return ghCommit(ops, message, onStep);
    if (S.mode === 'db') {
      const tasks = ops.map((op) => () => withRetry(() => (op.del ? db.collection(COL).doc(op.del).delete()
        : op.put ? db.collection(COL).doc(op.put.id).set(clean(op.put))
          : db.collection(COL).doc(op.patch).update(Object.assign({}, op.fields, { upd: Date.now() })))));
      return runQueue(tasks, 4, onStep || (() => {}));
    }
    const map = new Map();
    S.items.forEach((it, id) => map.set(id, it));
    applyOps(map, ops);
    S.items.clear();
    map.forEach((it, id) => S.items.set(id, prep(Object.assign({}, it, { id }))));
    saveLocal(); onData();
    if (onStep) onStep(1, 1);
  }
  const putItem = (it, msg) => saveOps([{ put: it }], msg || `Save ${it.name}`);
  const delItem = (id, msg) => saveOps([{ del: id }], msg || 'Delete item');
  async function runQueue(tasks, conc, onStep) {
    let i = 0, done = 0, firstErr = null;
    const worker = async () => {
      while (i < tasks.length && !firstErr) {
        const t = tasks[i++];
        try { await t(); } catch (e) { firstErr = firstErr || e; }
        onStep(++done, tasks.length);
      }
    };
    await Promise.all(Array.from({ length: Math.min(conc, tasks.length) }, worker));
    if (firstErr) throw firstErr;
  }

  /* ---------------- status & data changes ---------------- */
  function setStatus(t) { $('status').textContent = t; }
  let dataTimer = null;
  function onData() {
    clearTimeout(dataTimer);
    dataTimer = setTimeout(() => {
      const n = S.items.size;
      let lab = 0, ing = 0;
      S.items.forEach((it) => { if (it.label) lab++; if (it.ing) ing++; });
      let where = S.mode === 'db' ? 'saved for everyone who opens this page' : 'saved in this browser only';
      if (S.mode === 'github' && GH.state !== 'open') { setStatus('Authorization required'); }
      else if (S.mode === 'github') {
        const when = GH.saved ? new Date(GH.saved) : null;
        const ago = when && !isNaN(when) ? ` · last changed ${when.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}` : '';
        where = `shared library${ago} · ${GH.admin ? 'owner · ' : ''}${GH.keyBad ? 'access key not accepted, reconnect to edit' : S.readOnly ? 'view only on this computer' : 'this computer can edit'}${GH.ok === false ? ' · offline copy' : ''}`;
      }
      if (!(S.mode === 'github' && GH.state !== 'open')) setStatus(n ? `${plural(n, 'item')} · ${lab.toLocaleString()} with a label · ${ing.toLocaleString()} with ingredients · ${where}`
        : (S.loaded ? (S.mode === 'github' ? 'Couldn’t load the shared library. Check the internet connection, then use More → Check for library updates.' : `Your library is empty. Upload your Word files to fill it (${where}).`) : 'Opening your library…'));
      $('libN').textContent = n ? n.toLocaleString() + ' items' : '';
      $('q').placeholder = n ? `Search ${n.toLocaleString()} items by name` : 'Search by name';
      const before = S.list.length;
      if (S.loaded && (S.mode === 'local' || n)) S.list = S.list.filter((e) => S.items.has(e.id));
      renderLib();
      if (before !== S.list.length) saveState();
      renderList();
      schedulePreview();
    }, 60);
  }

  /* ---------------- library ---------------- */
  function tokens() { return S.q.toLowerCase().split(/\s+/).filter(Boolean); }
  function filtered() {
    const toks = tokens();
    const qs = S.q.trim().toLowerCase();
    let arr = [];
    S.items.forEach((it) => {
      if (S.f === 'lab' && !it.label) return;
      if (S.f === 'nolab' && it.label) return;
      if (S.f === 'noing' && it.ing) return;
      if (toks.length) {
        const hay = S.qIng ? it._t : it._n;
        if (!toks.every((t) => hay.includes(t))) return;
      }
      arr.push(it);
    });
    const rank = (it) => (!toks.length ? 0 : it._n.startsWith(qs) ? 0 : toks.every((t) => it._n.includes(t)) ? 1 : 2);
    arr.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }));
    return arr;
  }
  function hl(name, toks) {
    if (!toks.length) return esc(name);
    const re = new RegExp('(' + toks.map(escRe).join('|') + ')', 'ig');
    return name.split(re).map((part, i) => (i % 2 ? `<mark>${esc(part)}</mark>` : esc(part))).join('');
  }
  function inList(id) { return S.list.some((e) => e.id === id); }
  function renderLib() {
    const arr = filtered();
    const toks = tokens();
    const shown = arr.slice(0, S.showN);
    const keep = keepFocus();
    $('resN').textContent = S.loaded ? (S.q || S.f !== 'all' ? `${plural(arr.length, 'match', 'matches')}` : `${plural(arr.length, 'item')}, A–Z`) : '';
    const notIn = arr.filter((it) => !inList(it.id)).length;
    $('addAll').hidden = !(S.q || S.f !== 'all') || !notIn;
    $('addAll').textContent = `Add all ${notIn.toLocaleString()}`;
    if (!S.loaded) { $('lib').innerHTML = '<p class="empty">Opening your library…</p>'; return; }
    if (!arr.length) {
      $('lib').innerHTML = S.items.size ? `<p class="empty">Nothing matches “${esc(S.q)}”.${S.qIng ? '' : ' Try ticking “Search ingredients too”.'}</p>`
        : '<p class="empty">No items yet. Use <b>Upload Word files</b> to read your label and ingredient files, or <b>New item</b> to type one.</p>';
      return;
    }
    $('lib').innerHTML = shown.map((it) => {
      const on = inList(it.id);
      return `<div class="row" role="listitem"><button type="button" class="add" data-add="${esc(it.id)}" data-k="add-${esc(it.id)}" aria-pressed="${on}" aria-label="${on ? 'Remove' : 'Add'} ${esc(it.name)} ${on ? 'from' : 'to'} the print list">${on ? '✓' : '+'}</button>`
        + `<button type="button" class="nm" data-edit="${esc(it.id)}" data-k="ed-${esc(it.id)}"><b>${hl(it.name, toks)}</b><span class="tags"><span class="tag${it.label ? ' on' : ''}">${it.label ? 'Label' : 'No label'}</span><span class="tag${it.ing ? ' on' : ''}">${it.ing ? 'Ingredients' : 'No ingredients'}</span></span></button>`
        + `<span class="price">${esc(it._price)}</span></div>`;
    }).join('') + (arr.length > shown.length ? `<button type="button" class="btn more" id="showMore">Show ${Math.min(150, arr.length - shown.length)} more of ${(arr.length - shown.length).toLocaleString()}</button>` : '');
    keep();
  }
  function keepFocus() {
    const a = document.activeElement;
    const k = a && a.dataset && a.dataset.k;
    return () => { if (k) { const el = document.querySelector(`[data-k="${CSS.escape(k)}"]`); if (el) el.focus({ preventScroll: true }); } };
  }

  /* ---------------- print list ---------------- */
  function addToList(id, quiet) {
    if (inList(id)) return false;
    const it = S.items.get(id);
    if (!it) return false;
    S.list.push({ id, label: !!it.label, ing: !!it.ing, qty: 1 });
    if (!it.label && !it.ing) S.list[S.list.length - 1].label = true;
    if (!quiet) afterListChange();
    return true;
  }
  function removeFromList(id) { S.list = S.list.filter((e) => e.id !== id); afterListChange(); }
  function afterListChange() { saveState(); renderLib(); renderList(); schedulePreview(); }
  function renderList() {
    const keep = keepFocus();
    const n = S.list.length;
    let labs = 0, ings = 0;
    S.list.forEach((e) => { const it = S.items.get(e.id); if (!it) return; if (e.label) labs += e.qty; if (e.ing && it.ing) ings += e.qty; });
    $('listN').textContent = n ? `${plural(n, 'item')} · ${plural(labs, 'label')} · ${plural(ings, 'ingredient card')}` : 'empty';
    $('tabListN').textContent = n ? `· ${n}` : '';
    if (!n) { $('list').innerHTML = '<p class="empty">Search the library and press <b>+</b> to add items here. Then choose for each one whether to print its label, its ingredients, or both.</p>'; keep(); return; }
    $('list').innerHTML = S.list.map((e) => {
      const it = S.items.get(e.id);
      if (!it) return '';
      const id = esc(e.id);
      const lab = `<button type="button" class="tog" data-tg="label" data-id="${id}" data-k="tl-${id}" aria-pressed="${e.label}">${it.label ? 'Label' : 'Label (from name)'}</button>`;
      const ing = it.ing ? `<button type="button" class="tog" data-tg="ing" data-id="${id}" data-k="ti-${id}" aria-pressed="${e.ing}">Ingredients</button>`
        : `<button type="button" class="tog missing" data-edit="${id}" data-k="tm-${id}">No ingredients · add</button>`;
      return `<div class="it"><button type="button" class="n" data-edit="${id}" data-k="ln-${id}">${esc(it.name)}${it._price ? ` <span class="hint">${esc(it._price)}</span>` : ''}</button>`
        + `<button type="button" class="x" data-rm="${id}" data-k="rm-${id}" aria-label="Take ${esc(it.name)} off the print list">×</button>`
        + `<div class="ctl">${lab}${ing}<span class="qty" aria-label="Copies"><button type="button" data-q="-1" data-id="${id}" data-k="qm-${id}" aria-label="One fewer copy">−</button><span>${e.qty}</span><button type="button" data-q="1" data-id="${id}" data-k="qp-${id}" aria-label="One more copy">+</button></span></div></div>`;
    }).join('');
    keep();
  }

  /* ---------------- measuring text ---------------- */
  const cv = document.createElement('canvas').getContext('2d');
  function measurePt(text, pt, bold, font) {
    cv.font = `${bold === false ? '' : 'bold '}${pt}pt ${font ? `"${font}", ` : ''}Arial, "Liberation Sans", Helvetica, sans-serif`;
    return cv.measureText(text).width * 0.75;
  }
  function fitSize(text, widthPt) { return C.fitLabelSize(text, widthPt * 0.97, (t, s) => measurePt(t, s, true, 'Arial'), 24, 12, 3); }
  function shrinkToFit(paras, widthPt) {
    let scale = 1;
    paras.forEach((p) => p.r.forEach((r) => {
      const s = (r.s || 22) / 2;
      r.t.split(/\s+/).forEach((w) => {
        if (!w) return;
        const ww = measurePt(w, s, !!r.b, r.f);
        if (ww > widthPt * 0.97) scale = Math.min(scale, (widthPt * 0.97) / ww);
      });
    }));
    if (scale >= 1) return paras;
    return paras.map((p) => ({ a: p.a, r: p.r.map((r) => Object.assign({}, r, { s: Math.max(20, Math.floor((r.s || 22) * scale)) })) }));
  }

  /* ---------------- html for cards ---------------- */
  function runHTML(r) {
    let st = `font-family:'${(r.f || 'Arial').replace(/['\\]/g, '')}',Arial,'Liberation Sans',sans-serif;font-size:${(r.s || 16) / 2}pt;`;
    if (r.b) st += 'font-weight:700;';
    if (r.i) st += 'font-style:italic;';
    if (r.u) st += 'text-decoration:underline;';
    if (r.c && /^[0-9A-F]{6}$/i.test(r.c)) st += `color:#${r.c};`;
    return `<span style="${st}">${esc(r.t).replace(/\n/g, '<br>')}</span>`;
  }
  function parasHTML(paras, kind) {
    return (paras || []).map((p, i) => {
      const price = kind === 'ing' && C.isPricePara(p);
      const before = price && i > 0 ? 2 : 0;
      const after = kind === 'ing' && !price && i < paras.length - 1 ? 1.5 : 0;
      const a = ['left', 'center', 'right', 'justify'].includes(p.a) ? p.a : 'left';
      // the paragraph's own size sets the CSS line strut; use the smallest run so lines match Word
      const sizes = p.r.map((r) => r.s || 16);
      const fs = sizes.length ? Math.min.apply(null, sizes) / 2 : 8;
      return `<p style="text-align:${a};margin:${before}pt 0 ${after}pt;font-size:${fs}pt">${p.r.map(runHTML).join('') || '<br>'}</p>`;
    }).join('');
  }
  const PX = (tw) => tw / 15;
  function cardStyle(kind, wpx) {
    const pad = kind === 'label' ? `${PX(72)}px ${PX(130)}px` : `${PX(72)}px ${PX(115)}px`;
    const mh = kind === 'label' && S.set.lh ? `min-height:${S.set.lh * 96}px;` : '';
    return `width:${wpx}px;padding:${pad};${mh}`;
  }

  /* ---------------- what gets printed ---------------- */
  function printSet() {
    return { paper: S.set.paper, margin: +S.set.margin, gap: +S.set.gap, labelHeight: +S.set.lh, cut: S.set.cut };
  }
  function buildPrint() {
    const L = C.layoutNumbers(printSet());
    const lW = L.colW(+S.set.lcols), iW = L.colW(+S.set.icols);
    const labWidthPt = (lW - 260) / 20;
    const lab = [], ing = [];
    S.list.forEach((e) => {
      const it = S.items.get(e.id);
      if (!it) return;
      const n = Math.max(1, e.qty | 0);
      if (e.label) {
        let paras = it.label ? it.label : C.autoLabel(it.name, fitSize(it.name, labWidthPt));
        if (it.label && S.set.fit) paras = shrinkToFit(paras, labWidthPt);
        for (let k = 0; k < n; k++) lab.push(paras);
      }
      if (e.ing && it.ing) {
        const paras = S.set.price ? it.ing : it.ing.filter((p) => !C.isPricePara(p));
        for (let k = 0; k < n; k++) ing.push(paras);
      }
    });
    const secs = [{ kind: 'label', cols: +S.set.lcols, cards: lab, w: lW }, { kind: 'ing', cols: +S.set.icols, cards: ing, w: iW }];
    if (S.set.order === 'if') secs.reverse();
    return { L, sections: secs, nLab: lab.length, nIng: ing.length, lW, iW };
  }

  /* ---------------- preview: measure + flow like Word columns ---------------- */
  const hCache = new Map();
  function measureAll(sec, wpx) {
    const meas = $('measure');
    const out = new Array(sec.cards.length);
    const todo = [];
    sec.cards.forEach((paras, i) => {
      const key = `${sec.kind}|${wpx}|${S.set.lh}|${JSON.stringify(paras)}`;
      if (hCache.has(key)) out[i] = hCache.get(key); else todo.push([i, key, paras]);
    });
    if (todo.length) {
      meas.innerHTML = todo.map(([, , paras]) => `<div class="card${sec.kind === 'label' ? ' lb' : ''}" style="${cardStyle(sec.kind, wpx)}">${parasHTML(paras, sec.kind)}</div>`).join('');
      const nodes = meas.children;
      todo.forEach(([i, key], j) => { const h = nodes[j].getBoundingClientRect().height; hCache.set(key, h); out[i] = h; });
      meas.innerHTML = '';
    }
    if (hCache.size > 4000) hCache.clear();
    return out;
  }
  function flow(secs, H, spacer) {
    const pages = [];
    let page = 0, top = 0;
    secs.forEach((s, si) => {
      const n = s.cols;
      let col = 0, colTop = top, y = top;
      const placed = [];
      s.h.forEach((h, i) => {
        if (y > colTop + 0.5 && y + h > H) {
          col++; y = colTop;
          if (col >= n) { page++; col = 0; colTop = 0; y = 0; }
        }
        placed.push({ page, col, y, h, i });
        y += h + spacer;
      });
      if (si < secs.length - 1 && placed.length) {
        const onLast = placed.filter((p) => p.page === page);
        const fits = (lim) => {
          let c = 0, yy = 0;
          for (const p of onLast) { if (yy > 0 && yy + p.h > lim) { c++; yy = 0; if (c >= n) return false; } yy += p.h + spacer; }
          return true;
        };
        let lo = Math.max(...onLast.map((p) => p.h)), hi = H - colTop;
        if (fits(hi)) { for (let k = 0; k < 24; k++) { const mid = (lo + hi) / 2; if (fits(mid)) hi = mid; else lo = mid; } }
        let c = 0, yy = 0, maxY = 0;
        onLast.forEach((p) => { if (yy > 0 && yy + p.h > hi) { c++; yy = 0; } p.col = c; p.y = colTop + yy; yy += p.h + spacer; maxY = Math.max(maxY, yy); });
        top = colTop + maxY;
        if (top >= H - 12) { page++; top = 0; }
      }
      placed.forEach((p) => { (pages[p.page] = pages[p.page] || []).push(Object.assign(p, { si })); });
    });
    return pages.filter(Boolean);
  }
  let prevTimer = null;
  function schedulePreview() { clearTimeout(prevTimer); prevTimer = setTimeout(renderPreview, 120); }
  let lastPages = 0;
  function renderPreview() {
    const P = buildPrint();
    const L = P.L;
    const secs = P.sections.filter((s) => s.cards.length).map((s) => {
      const wpx = PX(s.w);
      return Object.assign({}, s, { wpx, h: measureAll(s, wpx) });
    });
    const total = P.nLab + P.nIng;
    $('makeDoc').disabled = !total;
    if (!total) {
      lastPages = 0;
      $('sum').innerHTML = `<b>0 sheets</b>${S.list.length ? 'Every item has Label and Ingredients switched off' : 'Add items to the print list'}`;
      $('sheets').innerHTML = '';
      $('prevN').textContent = ''; $('tabPrevN').textContent = '';
      return;
    }
    const spacer = PX(Math.max(20, L.gap));
    const pages = flow(secs, PX(L.usableH), spacer);
    lastPages = pages.length;
    const lIn = (P.lW / 1440).toFixed(2), iIn = (P.iW / 1440).toFixed(2);
    const parts = [];
    if (P.nLab) parts.push(`${plural(P.nLab, 'label')} ${lIn} in wide`);
    if (P.nIng) parts.push(`${plural(P.nIng, 'ingredient card')} ${iIn} in wide`);
    $('sum').innerHTML = `<b>${plural(pages.length, 'sheet')} of paper</b>${esc(parts.join(' · '))}`;
    $('prevN').textContent = plural(pages.length, 'sheet');
    $('tabPrevN').textContent = `· ${pages.length}`;
    const box = $('sheets');
    const pw = PX(L.pw), ph = PX(L.ph), m = PX(L.m), gap = PX(L.gap);
    const avail = Math.max(200, (box.clientWidth || 360) - 12);
    const scale = Math.min(1, avail / pw);
    const MAXP = 20;
    box.innerHTML = pages.slice(0, MAXP).map((pl, pi) => {
      const cards = pl.map((p) => {
        const s = secs[p.si];
        const x = m + p.col * (s.wpx + gap);
        return `<div class="card${s.kind === 'label' ? ' lb' : ''}" style="${cardStyle(s.kind, s.wpx)}left:${x}px;top:${m + p.y}px;height:${p.h}px">${parasHTML(s.cards[p.i], s.kind)}</div>`;
      }).join('');
      return `<div class="sheetwrap" style="width:${pw * scale}px;height:${ph * scale}px;margin-top:16px"><span class="pg">Sheet ${pi + 1} of ${pages.length}</span><div class="sheet cut-${esc(S.set.cut)}" style="width:${pw}px;height:${ph}px;transform:scale(${scale})">${cards}</div></div>`;
    }).join('') + (pages.length > MAXP ? `<p class="note">…and ${pages.length - MAXP} more sheets.</p>` : '');
  }

  /* ---------------- Word file ---------------- */
  let dlCap; // promise
  function getDownloads() { if (!dlCap) dlCap = useCap('downloads', 20000); return dlCap; }
  async function saveFile(filename, data, mime) {
    const dl = await getDownloads();
    if (dl) {
      try { await dl.save({ filename, data }); toast(`Saved ${filename}`); return true; } catch (e) {
        const code = e && e.code;
        if (code === 'declined') return false;
        if (code === 'rate_limited') { toast('A save is already waiting for your answer.'); return false; }
        if (code === 'host_unavailable') { toast('This app can’t save files. Open the page in a browser or on a computer to save it.'); return false; }
        if (code !== 'unavailable' && code !== 'not_granted' && code !== 'capability_disabled') { toast('Could not save the file (' + (code || 'error') + ').'); return false; }
      }
    }
    try {
      const blob = data instanceof Blob ? data : new Blob([data], { type: mime || 'application/octet-stream' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      return true;
    } catch (e) { toast('Saving files isn’t available here.'); return false; }
  }
  async function makeDoc() {
    const btn = $('makeDoc');
    const P = buildPrint();
    if (!P.nLab && !P.nIng) return;
    btn.disabled = true; const old = btn.textContent; btn.textContent = 'Creating…';
    try {
      const parts = C.buildDocxParts(P.sections.map((s) => ({ kind: s.kind, cols: s.cols, cards: s.cards })), printSet());
      const zip = new JSZip();
      Object.keys(parts).forEach((p) => zip.file(p, parts[p]));
      const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
      await saveFile(`Labels and ingredients ${today()}.docx`, blob);
    } catch (e) { toast('Could not create the Word file: ' + (e && e.message ? e.message : e)); }
    btn.textContent = old; btn.disabled = false;
  }

  /* ---------------- editor ---------------- */
  const ED = { id: null, isNew: false, labAuto: false, labOff: false, ingOff: false, src: {} };
  const TEMPLATE = (name) => [
    { a: 'left', r: [{ t: name || 'Item name', b: 1, s: 24, f: 'Arial' }] },
    { a: 'left', r: [{ t: 'Ingredients: . Allergy Information: Packed on equipment that also processes products that may contain traces of peanuts, tree nuts, soy, sesame and gluten.', s: 16, f: 'Arial' }] },
    { a: 'left', r: [{ t: '$0.00 ½ LB', b: 1, s: 24, f: 'Arial' }] },
  ];
  function edWidths() {
    const L = C.layoutNumbers(printSet());
    return { lab: PX(L.colW(+S.set.lcols)), ing: PX(L.colW(+S.set.icols)), labPt: (L.colW(+S.set.lcols) - 260) / 20 };
  }
  function openEditor(id) {
    const it = id ? S.items.get(id) : null;
    if (id && !it) return;
    ED.id = it ? it.id : newId(); ED.isNew = !it; ED.src = it ? Object.assign({}, it.src) : {};
    const w = edWidths();
    $('edTitle').textContent = it ? 'Edit item' : 'New item';
    $('edName').value = it ? it.name : '';
    const lab = $('edLab'), ing = $('edIng');
    lab.setAttribute('style', cardStyle('label', w.lab));
    ing.setAttribute('style', cardStyle('ing', w.ing));
    ED.labOff = false; ED.ingOff = false;
    if (it && it.label) { ED.labAuto = false; lab.innerHTML = parasHTML(it.label, 'label'); }
    else { ED.labAuto = true; lab.innerHTML = parasHTML(C.autoLabel(it ? it.name : 'Item name', fitSize(it ? it.name : 'Item name', w.labPt)), 'label'); }
    ED.ingTemplate = false;
    if (it && it.ing) ing.innerHTML = parasHTML(it.ing, 'ing');
    else { ing.innerHTML = '<p><br></p>'; ED.ingOff = true; }
    updateNotes();
    $('edDelC').classList.remove('on'); $('edDel').hidden = !it || S.readOnly;
    const ro = S.readOnly;
    $('edRo').hidden = !ro;
    $('edSave').hidden = ro;
    $('edName').readOnly = ro;
    lab.contentEditable = String(!ro); ing.contentEditable = String(!ro);
    document.querySelectorAll('#ed .edtop button').forEach((b) => { b.hidden = ro; });
    document.querySelector('#ed .df [data-close]').textContent = ro ? 'Close' : 'Cancel';
    if (ro) $('edTitle').textContent = it ? it.name : 'Item';
    $('ed').showModal();
    if (!it) $('edName').focus();
  }
  function updateNotes() {
    const src = ED.src || {};
    $('labNote').textContent = ED.labOff ? 'No label for this item. Press “Make from name” to add one.'
      : ED.labAuto ? 'No saved label. This one is made from the item name each time you print. Edit it to keep your own version.'
        : (src.label ? `Read from ${src.label}. Click into the label to change it.` : 'Click into the label to change it.');
    $('ingNote').textContent = ED.ingOff ? 'No ingredients card yet. Type it in the box, or press “Start from template”.'
      : (src.ing ? `Read from ${src.ing}. Click into the card to change it.` : 'Click into the card to change it.');
    $('edLab').parentElement.style.opacity = ED.labOff ? '.45' : '';
  }

  // turn editor HTML back into paragraphs/runs (reads inline styles and b/i/u tags)
  function styleCtx(el, ctx) {
    const c = Object.assign({}, ctx);
    const tag = el.tagName;
    if (tag === 'B' || tag === 'STRONG') c.b = 1;
    if (tag === 'I' || tag === 'EM') c.i = 1;
    if (tag === 'U') c.u = 1;
    const st = el.style;
    if (st) {
      const fw = st.fontWeight;
      if (fw) c.b = (fw === 'bold' || fw === 'bolder' || parseInt(fw, 10) >= 600) ? 1 : 0;
      if (st.fontStyle) c.i = /italic|oblique/.test(st.fontStyle) ? 1 : 0;
      const td = st.textDecorationLine || st.textDecoration;
      if (td) c.u = /underline/.test(td) ? 1 : 0;
      const fs = st.fontSize;
      if (fs) {
        const v = parseFloat(fs);
        if (/pt$/.test(fs)) c.s = Math.round(v * 2);
        else if (/px$/.test(fs)) c.s = Math.round(v * 1.5);
      }
      if (st.fontFamily) c.f = st.fontFamily.split(',')[0].replace(/["']/g, '').trim();
      if (st.color) {
        const m = st.color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
        if (m) { const hex = [m[1], m[2], m[3]].map((x) => (+x).toString(16).padStart(2, '0')).join('').toUpperCase(); c.c = hex === '000000' ? 0 : hex; }
        else if (/^#[0-9a-f]{6}$/i.test(st.color)) c.c = st.color.slice(1).toUpperCase();
      }
    }
    return c;
  }
  function cleanRun(r) {
    const o = { t: r.t };
    ['b', 'i', 'u'].forEach((k) => { if (r[k]) o[k] = 1; });
    if (r.s) o.s = r.s;
    if (r.f) o.f = r.f;
    if (r.c) o.c = r.c;
    return o;
  }
  function blocksOf(el) {
    // wrap stray inline nodes at the top level into paragraphs
    let wrap = null;
    Array.from(el.childNodes).forEach((n) => {
      const isBlock = n.nodeType === 1 && /^(P|DIV|H[1-6]|LI|UL|OL|BLOCKQUOTE)$/.test(n.tagName);
      if (isBlock) { wrap = null; return; }
      if (n.nodeType === 3 && !n.nodeValue.trim() && !wrap) { return; }
      if (!wrap) { wrap = document.createElement('p'); el.insertBefore(wrap, n); }
      wrap.appendChild(n);
    });
    return Array.from(el.children);
  }
  function readBlock(b, defaults) {
    const runs = [];
    const walk = (node, ctx) => {
      if (node.nodeType === 3) { if (node.nodeValue) runs.push(Object.assign({}, ctx, { t: node.nodeValue })); return; }
      if (node.nodeType !== 1) return;
      if (node.tagName === 'BR') { runs.push(Object.assign({}, ctx, { t: '\n' })); return; }
      const nested = node !== b && /^(P|DIV|LI)$/.test(node.tagName);
      if (nested && runs.length) runs.push(Object.assign({}, ctx, { t: '\n' }));
      const c = styleCtx(node, ctx);
      node.childNodes.forEach((ch) => walk(ch, c));
    };
    walk(b, Object.assign({}, defaults || {}));
    const a = (b.style && b.style.textAlign) || 'left';
    return { a: ['left', 'center', 'right', 'justify'].includes(a) ? a : 'left', r: C.normSpace(C.mergeRuns(runs.map(cleanRun))) };
  }
  function readEditor(el, defaults) {
    return blocksOf(el).map((b) => readBlock(b, defaults)).filter((p) => p.r.length);
  }
  function selectedBlocks(el) {
    const blocks = blocksOf(el);
    const sel = window.getSelection();
    if (!sel.rangeCount || !el.contains(sel.anchorNode)) return blocks;
    const r = sel.getRangeAt(0);
    const hit = blocks.filter((b) => r.intersectsNode(b));
    return hit.length ? hit : blocks;
  }
  const DEF_RUN = { label: { s: 48, b: 1, f: 'Arial' }, ing: { s: 16, f: 'Arial' } };
  function edCommand(cmd, target) {
    const el = target === 'lab' ? $('edLab') : $('edIng');
    const kind = target === 'lab' ? 'label' : 'ing';
    if (target === 'lab' && ED.labOff) return;
    if (target === 'lab') ED.labAuto = false;
    if (target === 'ing') { ED.ingOff = false; ED.ingTemplate = false; }
    const sel = window.getSelection();
    const inside = sel.rangeCount && el.contains(sel.anchorNode) && !sel.isCollapsed;
    if (cmd === 'bold' || cmd === 'italic') {
      if (!inside) { el.focus(); const r = document.createRange(); r.selectNodeContents(el); sel.removeAllRanges(); sel.addRange(r); }
      document.execCommand('styleWithCSS', false, false);
      document.execCommand(cmd, false, null);
    } else if (cmd === 'smaller' || cmd === 'bigger') {
      const d = cmd === 'bigger' ? 2 : -2;
      selectedBlocks(el).forEach((b) => {
        const p = readBlock(b, DEF_RUN[kind]);
        p.r.forEach((r) => { r.s = Math.max(10, Math.min(160, (r.s || DEF_RUN[kind].s) + d)); });
        b.innerHTML = p.r.map(runHTML).join('') || '<br>';
      });
    } else if (cmd === 'left' || cmd === 'center' || cmd === 'justify') {
      selectedBlocks(el).forEach((b) => { b.style.textAlign = cmd; });
    } else if (cmd === 'fit') {
      const paras = readEditor(el, DEF_RUN.label);
      const text = paras.map((p) => C.paraText(p)).join(' ');
      const size = fitSize(text, edWidths().labPt);
      paras.forEach((p) => p.r.forEach((r) => { r.s = size * 2; }));
      el.innerHTML = parasHTML(paras, 'label');
    }
    updateNotes();
  }
  async function saveEditor() {
    const btn = $('edSave');
    const name = $('edName').value.replace(/\s+/g, ' ').trim();
    const lab = ED.labOff || ED.labAuto ? null : readEditor($('edLab'), DEF_RUN.label);
    let ing = readEditor($('edIng'), DEF_RUN.ing);
    if (!ing.length) ing = null;
    const fallbackName = name || (lab && lab.length ? lab.map((p) => C.paraText(p)).join(' ') : '') || (ing ? C.paraText(ing[0]) : '');
    if (!fallbackName) { $('edName').focus(); toast('Give the item a name first.'); return; }
    const prev = S.items.get(ED.id);
    const src = Object.assign({}, ED.src);
    if (prev && !C.parasEqual(prev.label, lab)) src.label = lab ? 'edited' : undefined;
    if (prev && !C.parasEqual(prev.ing, ing)) src.ing = ing ? 'edited' : undefined;
    if (!prev) { if (lab) src.label = 'typed in'; if (ing) src.ing = 'typed in'; }
    Object.keys(src).forEach((k) => { if (!src[k]) delete src[k]; });
    let seq = 0; S.items.forEach((it) => { seq = Math.max(seq, it.seq || 0); });
    const item = { id: ED.id, name: fallbackName.slice(0, 120), label: lab && lab.length ? lab : null, ing, src, seq: prev ? prev.seq : seq + 1 };
    btn.disabled = true; const label = btn.textContent; btn.textContent = 'Saving…';
    try {
      await putItem(item, `${prev ? 'Edit' : 'Add'} ${item.name}`);
      $('ed').close();
      if (ED.isNew) toast(`Saved “${item.name}”`, 'Add to print list', () => { addToList(item.id); }, 8000);
      else toast(`Saved “${item.name}”`);
    } catch (e) { toast(writeError(e)); }
    btn.disabled = false; btn.textContent = label;
  }
  async function deleteFromEditor() {
    const it = S.items.get(ED.id);
    if (!it) return;
    const copy = Object.assign({}, it);
    const listEntry = S.list.find((e) => e.id === it.id);
    try {
      await delItem(it.id, `Delete ${copy.name}`);
      $('ed').close();
      S.list = S.list.filter((e) => e.id !== it.id); afterListChange();
      toast(`Deleted “${copy.name}”`, 'Undo', async () => {
        try { await putItem(copy, `Restore ${copy.name}`); if (listEntry) { S.list.push(listEntry); afterListChange(); } } catch (e) { toast(writeError(e)); }
      });
    } catch (e) { toast(writeError(e)); }
  }

  /* ---------------- import from Word ---------------- */
  let IMP = null;
  async function startImport(fileList) {
    const files = Array.from(fileList || []);
    const docx = files.filter((f) => /\.docx$/i.test(f.name));
    const other = files.filter((f) => !/\.docx$/i.test(f.name));
    if (other.length && !docx.length) { toast(/\.doc$/i.test(other[0].name) ? 'That is an older .doc file. Open it in Word and save it as .docx, then upload it.' : 'Please choose Word .docx files.'); return; }
    if (S.readOnly) { toast(writeError({ code: S.mode === 'github' ? 'gh_view_only' : 'invalid_argument' })); return; }
    IMP = { files: [], busy: false };
    for (const f of docx) {
      try { IMP.files.push({ name: f.name, zip: await JSZip.loadAsync(await f.arrayBuffer()) }); }
      catch (e) { toast(`Couldn’t open ${f.name}. Is it a Word .docx file?`); }
    }
    if (!IMP.files.length) return;
    $('impFiles').textContent = IMP.files.map((f) => f.name).join(', ');
    $('impAs').value = ''; $('impTidy').checked = true; $('impRep').checked = true;
    $('impProg').hidden = true; $('impGo').disabled = false; $('impCancel').disabled = false;
    $('imp').showModal();
    await replan();
    if (other.length) toast(`Skipped ${plural(other.length, 'file')} that aren’t .docx.`);
  }
  async function replan() {
    if (!IMP) return;
    const as = $('impAs').value || undefined;
    const opts = { as, tidy: $('impTidy').checked, replace: $('impRep').checked };
    $('impRows').innerHTML = '<tr><td colspan="3">Reading…</td></tr>';
    const virtual = new Map();
    S.items.forEach((it) => virtual.set(it.id, Object.assign({}, it)));
    const adds = new Map(), changes = new Map();
    const tot = { found: 0, lab: 0, ing: 0, same: 0, dup: 0, rows: [] };
    try {
      for (const f of IMP.files) {
        const res = await C.parseDocx(f.zip, DOMParser, opts);
        res.sections.forEach((s) => { tot.found++; if (s.kind === 'label') tot.lab++; else tot.ing++; });
        const p = C.planImport(res.sections, Array.from(virtual.values()), f.name, opts);
        p.adds.forEach((it) => { it.id = newId() + adds.size; adds.set(it.id, it); virtual.set(it.id, it); });
        p.changes.forEach((ch) => {
          const v = virtual.get(ch.id);
          Object.assign(v, ch.set);
          if (!adds.has(ch.id)) changes.set(ch.id, Object.assign(changes.get(ch.id) || {}, ch.set));
        });
        tot.same += p.same; tot.dup += p.dupInFile;
        tot.rows = tot.rows.concat(p.rows.map((r) => Object.assign(r, { file: f.name })));
      }
    } catch (e) {
      $('impRows').innerHTML = `<tr><td colspan="3">Couldn’t read this file: ${esc(e.message || e)}</td></tr>`;
      $('impGo').disabled = true; return;
    }
    IMP.adds = Array.from(adds.values()); IMP.changes = changes;
    const parts = tot.rows.filter((r) => r.status === 'add-part').length;
    const upd = tot.rows.filter((r) => r.status === 'update').length;
    const kept = tot.rows.filter((r) => r.status === 'kept').length;
    $('impSum').innerHTML = [
      [tot.found, `found (${tot.lab} labels, ${tot.ing} ingredient cards)`],
      [IMP.adds.length, 'new items'],
      [parts, 'added to items you already have'],
      [upd || kept, upd ? 'saved items with new text' : 'differ, kept as saved'],
      [tot.same + tot.dup, 'already saved or repeated'],
    ].filter(([n], i) => i < 2 || n).map(([n, t]) => `<div><b>${n.toLocaleString()}</b>${esc(t)}</div>`).join('');
    const label = { new: 'New item', 'add-part': 'Added to existing item', update: 'Text replaced', same: 'Already saved', dup: 'Repeated in file, skipped', kept: 'Different, kept saved version' };
    const MAX = 300;
    $('impRows').innerHTML = tot.rows.slice(0, MAX).map((r) => `<tr><td>${esc(r.name)}</td><td>${r.field === 'label' ? 'Label' : 'Ingredients'}</td><td><span class="st ${r.status === 'new' || r.status === 'add-part' ? 'new' : r.status === 'update' ? 'update' : ''}">${label[r.status] || r.status}</span></td></tr>`).join('')
      + (tot.rows.length > MAX ? `<tr><td colspan="3">…and ${(tot.rows.length - MAX).toLocaleString()} more</td></tr>` : '')
      + (!tot.rows.length ? '<tr><td colspan="3">No text sections were found in this file.</td></tr>' : '');
    const work = IMP.adds.length + changes.size;
    $('impGo').disabled = !work;
    $('impGo').textContent = work ? `Add to library (${work.toLocaleString()})` : 'Nothing new to add';
  }
  async function commitImport() {
    if (!IMP || IMP.busy) return;
    IMP.busy = true;
    $('impGo').disabled = true; $('impCancel').disabled = true;
    $('impProg').hidden = false;
    const ops = IMP.adds.map((it) => ({ put: it }));
    IMP.changes.forEach((fields, id) => ops.push({ patch: id, fields }));
    const names = IMP.files.map((f) => f.name).join(', ');
    const step = (d, n) => {
      $('impBar').style.width = `${Math.round((d / n) * 100)}%`;
      $('impProgT').textContent = S.mode === 'github' ? (d < 2 ? 'Reading the latest shared library…' : d < 3 ? 'Saving to GitHub…' : 'Saved.') : `Saving ${d.toLocaleString()} of ${n.toLocaleString()}…`;
    };
    try {
      await saveOps(ops, `Add ${IMP.adds.length} and update ${IMP.changes.size} items from ${names}`, step);
      $('imp').close();
      const a = IMP.adds.length, c = IMP.changes.size;
      toast(a && c ? `Added ${plural(a, 'new item')} and updated ${plural(c, 'item')}.` : a ? `Added ${plural(a, 'new item')} to the library.` : `Updated ${plural(c, 'item')}.`);
    } catch (e) {
      $('impProgT').textContent = writeError(e);
      $('impCancel').disabled = false;
    }
    IMP.busy = false;
  }

  /* ---------------- backup ---------------- */
  async function backupSave() {
    const items = [];
    S.items.forEach((it) => items.push(Object.assign({ id: it.id }, clean(it))));
    const json = JSON.stringify({ app: 'label-ingredients-maker', version: 1, saved: new Date().toISOString(), items });
    await saveFile(`Label library backup ${today()}.json`, json, 'application/json');
  }
  async function backupLoad(file) {
    let data;
    try { data = JSON.parse(await file.text()); } catch (e) { toast('That backup file could not be read.'); return; }
    const items = (data && Array.isArray(data.items) ? data.items : []).filter((it) => it && it.id && it.name && /^[\w\-.~:@+]{1,190}$/.test(it.id));
    if (!items.length) { toast('No items found in that backup.'); return; }
    toast(`Restore ${plural(items.length, 'item')} from this backup? Items with the same id are replaced.`, 'Restore', async () => {
      if (S.readOnly) { toast(writeError({ code: S.mode === 'github' ? 'gh_view_only' : 'invalid_argument' })); return; }
      try {
        let shown = 0;
        await saveOps(items.map((it) => ({ put: it })), `Restore ${items.length} items from a backup`, (d, n) => { if (S.mode === 'db' && (d - shown > 25 || d === n)) { shown = d; toast(`Restoring ${d} of ${n}…`); } });
        toast(`Restored ${plural(items.length, 'item')}.`);
      } catch (e) { toast(writeError(e)); }
    }, 12000);
  }

  /* ---------------- connect a computer for editing (GitHub) ---------------- */
  function openConnect() {
    $('ghRepo').value = GH.owner ? `${GH.owner}/${GH.repo}` : '';
    $('ghToken').value = '';
    $('ghToken').placeholder = GH.token ? 'A key is saved on this computer. Paste a new one to replace it.' : 'github_pat_…';
    $('ghOff').hidden = !GH.token;
    $('ghMsg').textContent = '';
    $('gh').showModal();
  }
  async function ghConnect() {
    const say = (t) => { $('ghMsg').textContent = t; };
    const repo = $('ghRepo').value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
    const m = repo.match(/^([\w.-]+)\/([\w.-]+)$/);
    const tok = $('ghToken').value.trim() || GH.token;
    if (!m) { say('Type the repository as username/repository-name, for example rg-store/label-maker.'); return; }
    if (!tok) { say('Paste the access key first.'); return; }
    say('Checking with GitHub…');
    $('ghSave').disabled = true;
    try {
      const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(m[1])}/${encodeURIComponent(m[2])}/contents/library.json`, { headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + tok, 'X-GitHub-Api-Version': '2022-11-28' }, cache: 'no-store' });
      if (r.status === 401) { say('GitHub didn’t accept this key. Check that you copied all of it and that it hasn’t expired.'); return; }
      if (r.status === 403 || r.status === 404) { say(`This key can’t open library.json in ${m[1]}/${m[2]}. Check the repository name, and that the key was given access to this repository.`); return; }
      if (!r.ok) { say(`GitHub answered with an error (${r.status}). Try again in a minute.`); return; }
    } catch (e) { say('Couldn’t reach GitHub. Check the internet connection.'); return; }
    finally { $('ghSave').disabled = false; }
    const changedRepo = `${m[1]}/${m[2]}` !== `${GH.owner}/${GH.repo}`;
    GH.owner = m[1]; GH.repo = m[2]; GH.token = tok; GH.keyBad = false;
    LS.set('lim.gh.token', tok);
    LS.set('lim.gh.repo', `${m[1]}/${m[2]}`);
    if (changedRepo) { GH.etag = ''; GH.saved = ''; }
    $('gh').close();
    updateEditUI(); onData();
    toast('This computer can now edit the shared library. Every save goes to GitHub.');
    ghRefresh();
  }

  /* ---------------- authorization screen, owner setup, approved computers ---------------- */
  async function ownerSubmit(e) {
    e.preventDefault();
    const err = $('gateErr');
    const code = $('gateCode').value;
    const c = normCode(code);
    if (c.length !== 20 || !c.startsWith('ADMN')) { err.textContent = 'The owner code starts with ADMN and has 20 letters and numbers.'; return; }
    if (!isProtected(GH.file)) { await ghRefresh(); if (!isProtected(GH.file)) { err.textContent = 'The library isn’t available yet. Try again in a minute.'; return; } }
    $('gateGo').disabled = true; err.textContent = 'Checking…';
    try {
      const u = await unlockOwner(code, GH.file);
      GH.key = u.key; GH.admin = u.admin; GH.code = u.code; GH.via = 'owner';
      rememberOwner(u.code, $('gateRemember').checked);
      $('gateCode').value = ''; err.textContent = '';
      await openFile(JSON.stringify(GH.file), 'self');
      toast('Unlocked with the owner code.');
    } catch (x) { err.textContent = 'That owner code didn’t work.'; }
    $('gateGo').disabled = false;
  }
  function requestMessage() {
    const name = $('devName').value.replace(/\s+/g, ' ').trim();
    return `Label maker access request\nComputer: ${name || '(no name given)'}\nComputer ID: ${$('devId').textContent}\nRequest code: ${$('devCode').textContent}`;
  }
  async function copyText(t, what) {
    try { await navigator.clipboard.writeText(t); toast(`${what} copied`); return true; }
    catch (e) { toast('Copy isn’t available here. Select the text and copy it by hand.'); return false; }
  }
  async function devCheckNow() {
    $('devWait').textContent = 'Checking…';
    GH.pollDone = false;
    await ghRefresh();
    if (GH.state === 'request') {
      $('devWait').textContent = `Not approved yet (checked ${new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}). This page keeps checking every 2 minutes for the next hour.`;
      startPoll();
    }
  }

  let SETUP = { items: null };
  function openSetup() {
    $('suRepo').value = GH.owner ? `${GH.owner}/${GH.repo}` : '';
    $('suToken').value = '';
    $('suToken').placeholder = GH.token ? 'A key is saved on this computer. Leave empty to use it.' : 'github_pat_…';
    $('suHasRepo').hidden = !GH.unprotected;
    $('suRepoN').textContent = GH.unprotected ? plural(GH.unprotected, 'item') : '';
    $('suWarn').hidden = !GH.unprotected;
    document.querySelector(`input[name=suSrc][value=${GH.unprotected ? 'repo' : 'file'}]`).checked = true;
    $('suFileInfo').textContent = 'No file chosen'; $('suFile').value = ''; SETUP.items = null;
    $('suMsg').textContent = '';
    $('suForm').hidden = false; $('suDone').hidden = true;
    $('setup').showModal();
  }
  async function suReadFile() {
    const f = $('suFile').files[0];
    SETUP.items = null;
    if (!f) { $('suFileInfo').textContent = 'No file chosen'; return; }
    try {
      const data = JSON.parse(await f.text());
      const items = (data && Array.isArray(data.items) ? data.items : []).filter((it) => it && it.id && it.name);
      if (!items.length) throw new Error('empty');
      SETUP.items = items;
      $('suFileInfo').textContent = `${f.name}: ${plural(items.length, 'item')}`;
      document.querySelector('input[name=suSrc][value=file]').checked = true;
    } catch (e) { $('suFileInfo').textContent = 'That file isn’t a library backup. Choose the .json backup file.'; }
  }
  async function suGo() {
    const say = (t) => { $('suMsg').textContent = t; };
    const repo = $('suRepo').value.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
    const m = repo.match(/^([\w.-]+)\/([\w.-]+)$/);
    const tok = $('suToken').value.trim() || GH.token;
    const src = (document.querySelector('input[name=suSrc]:checked') || {}).value;
    if (!m) { say('Type the repository as username/repository-name.'); return; }
    if (!tok) { say('Paste the GitHub access key first.'); return; }
    let items = [];
    if (src === 'repo') items = (GH.file && Array.isArray(GH.file.items) ? GH.file.items : []).filter((it) => it && it.id && it.name);
    else if (src === 'file') { if (!SETUP.items) { say('Choose the library backup file first.'); return; } items = SETUP.items; }
    $('suGo').disabled = true; say('Checking the access key…');
    try {
      const r = await fetch(`https://api.github.com/repos/${encodeURIComponent(m[1])}/${encodeURIComponent(m[2])}`, { headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + tok, 'X-GitHub-Api-Version': '2022-11-28' }, cache: 'no-store' });
      if (r.status === 401) { say('GitHub didn’t accept this key. Check that you copied all of it.'); return; }
      if (!r.ok) { say(`This key can’t open ${m[1]}/${m[2]}. Check the name, and that the key was given this repository.`); return; }
      GH.owner = m[1]; GH.repo = m[2]; GH.token = tok; GH.keyBad = false;
      LS.set('lim.gh.token', tok); LS.set('lim.gh.repo', `${m[1]}/${m[2]}`);
      say('Locking the library and saving it to GitHub…');
      const owner = await setupProtection(items);
      $('suCode').textContent = owner;
      $('suForm').hidden = true; $('suDone').hidden = false;
    } catch (e) { say(writeError(e)); }
    finally { $('suGo').disabled = false; }
  }

  let ACC = { pub: null };
  async function accParse() {
    ACC.pub = null;
    const t = $('accReq').value;
    if (!t.trim()) { $('accPreview').textContent = ''; return; }
    const r = await K.parseRequest(t);
    if (!r) { $('accPreview').textContent = 'That doesn’t look like a complete request code. Ask the store to copy it again.'; return; }
    ACC.pub = r.pub;
    if (r.name && !$('accName').value.trim()) $('accName').value = r.name;
    const id = await K.deviceId(r.pub);
    const done = GH.admin && (GH.admin.list || []).find((x) => x.id === id);
    $('accPreview').textContent = done ? `Computer ${id} is already approved as “${done.name}”.` : `Computer ID ${id}. Check that it matches the ID on the store’s screen.`;
  }
  function renderAccess() {
    const list = (GH.admin && GH.admin.list) || [];
    $('accOwner').textContent = GH.admin ? fmtCode(GH.admin.code) : '';
    $('accNeedKey').hidden = !!GH.token && !GH.keyBad;
    $('accN').textContent = list.length ? plural(list.length, 'computer') : 'none yet';
    $('accList').innerHTML = list.length ? list.slice().sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' })).map((x) => `<div class="acc-row">
        <div class="acc-n"><b>${esc(x.name)}</b><code>ID ${esc(x.id)} · approved ${esc(new Date(x.added).toLocaleDateString())}</code></div>
        <div class="acc-b"><button type="button" class="tb txt danger" data-del="${esc(x.id)}">Remove</button></div>
        <div class="acc-c" hidden>Remove ${esc(x.name)}? It’s locked out at its next check, within 10 minutes. <button type="button" class="btn danger" data-yes="${esc(x.id)}">Yes, remove</button> <button type="button" class="btn" data-no="1">No</button></div>
      </div>`).join('') : '<p class="src">No computers approved yet. When a store sends you a request, paste it above.</p>';
  }
  async function accApprove(e) {
    e.preventDefault();
    await accParse();
    const name = $('accName').value.replace(/\s+/g, ' ').trim();
    if (!ACC.pub) { $('accMsg').textContent = 'Paste the request the store sent you first.'; return; }
    if (!name) { $('accName').focus(); $('accMsg').textContent = 'Give this computer a name, like “Store 14 – front counter”.'; return; }
    $('accGo').disabled = true; $('accMsg').textContent = 'Approving…';
    try {
      const made = await approveComputer(ACC.pub, name.slice(0, 80));
      $('accReq').value = ''; $('accName').value = ''; $('accPreview').textContent = ''; ACC.pub = null;
      renderAccess();
      $('accMsg').textContent = `${made.name} (${made.id}) is approved. It opens by itself within 2 minutes, or when the store presses “Check now”.`;
    } catch (x) { $('accMsg').textContent = x && x.code === 'already_approved' ? 'This computer is already approved.' : writeError(x); }
    $('accGo').disabled = false;
  }
  async function accRemove(id) {
    const it = ((GH.admin && GH.admin.list) || []).find((x) => x.id === id);
    $('accMsg').textContent = 'Re-locking the library without this computer…';
    document.querySelectorAll('#accList button').forEach((b) => { b.disabled = true; });
    try {
      await removeComputer(id);
      renderAccess();
      $('accMsg').textContent = `${it ? it.name : 'That computer'} can no longer open the library.`;
    } catch (x) { $('accMsg').textContent = writeError(x); renderAccess(); }
  }

  /* ---------------- settings & state ---------------- */
  const SET_IDS = { 's-paper': 'paper', 's-margin': 'margin', 's-gap': 'gap', 's-cut': 'cut', 's-lcols': 'lcols', 's-lh': 'lh', 's-icols': 'icols', 's-order': 'order' };
  function syncSetUI() {
    Object.entries(SET_IDS).forEach(([id, k]) => { $(id).value = String(S.set[k]); });
    $('s-price').checked = !!S.set.price; $('s-fit').checked = !!S.set.fit;
    layoutSum();
  }
  function layoutSum() {
    const st = S.set;
    const bits = [st.paper === 'a4' ? 'A4' : 'Letter', `${st.lcols} labels per row`, `${st.icols} ingredient cards per row`, +st.gap ? `${st.gap} in gaps` : 'no gaps', st.cut === 'none' ? 'no cut lines' : `${st.cut} cut lines`];
    $('layoutSum').innerHTML = `<b>Page layout</b> ${esc(bits.join(' · '))}`;
  }
  function saveState() {
    LS.set('lim.state', { list: S.list, set: S.set, qIng: S.qIng });
  }
  function snapState() { return { list: S.list, set: S.set, q: S.q, f: S.f, qIng: S.qIng, tab: S.tab }; }
  function setTab(t) {
    S.tab = t;
    [['lib', 'p-lib'], ['list', 'p-list'], ['prev', 'p-prev']].forEach(([k, pid]) => {
      $('tab-' + k).setAttribute('aria-selected', String(k === t));
      if (k === t) $(pid).removeAttribute('hidden-tab'); else $(pid).setAttribute('hidden-tab', '');
    });
    if (t === 'prev') schedulePreview();
  }
  function setFilter(f) {
    S.f = f; S.showN = 150;
    document.querySelectorAll('.chip').forEach((c) => c.setAttribute('aria-pressed', String(c.dataset.f === f)));
    renderLib();
  }

  /* ---------------- events ---------------- */
  function bind() {
    let qTimer;
    $('q').addEventListener('input', () => { clearTimeout(qTimer); qTimer = setTimeout(() => { S.q = $('q').value; S.showN = 150; renderLib(); }, 90); });
    $('q').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { S.q = $('q').value; const top = filtered()[0]; if (top) { if (addToList(top.id)) toast(`Added “${top.name}” to the print list`); else toast(`“${top.name}” is already on the list`); } }
      if (e.key === 'Escape') { $('q').value = ''; S.q = ''; renderLib(); }
    });
    $('qIng').addEventListener('change', () => { S.qIng = $('qIng').checked; saveState(); renderLib(); });
    document.querySelectorAll('.chip').forEach((c) => c.addEventListener('click', () => setFilter(c.dataset.f)));
    $('lib').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.id === 'showMore') { S.showN += 150; renderLib(); return; }
      if (b.dataset.add) { if (inList(b.dataset.add)) removeFromList(b.dataset.add); else addToList(b.dataset.add); return; }
      if (b.dataset.edit) openEditor(b.dataset.edit);
    });
    $('addAll').addEventListener('click', () => {
      const before = S.list.map((e) => Object.assign({}, e));
      let n = 0;
      filtered().forEach((it) => { if (addToList(it.id, true)) n++; });
      afterListChange();
      toast(`Added ${plural(n, 'item')} to the print list`, 'Undo', () => { S.list = before; afterListChange(); });
    });
    $('list').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      if (b.dataset.edit) { openEditor(b.dataset.edit); return; }
      if (b.dataset.rm) { removeFromList(b.dataset.rm); return; }
      const ent = S.list.find((x) => x.id === b.dataset.id);
      if (!ent) return;
      if (b.dataset.tg) { ent[b.dataset.tg] = !ent[b.dataset.tg]; afterListChange(); return; }
      if (b.dataset.q) { ent.qty = Math.max(1, Math.min(99, ent.qty + +b.dataset.q)); afterListChange(); }
    });
    document.querySelectorAll('[data-all]').forEach((b) => b.addEventListener('click', () => {
      const k = b.dataset.all, v = b.dataset.v === '1';
      S.list.forEach((e) => { const it = S.items.get(e.id); if (k === 'ing' && it && !it.ing) return; e[k] = v; });
      afterListChange();
    }));
    $('sortAZ').addEventListener('click', () => {
      S.list.sort((a, b) => ((S.items.get(a.id) || {}).name || '').localeCompare((S.items.get(b.id) || {}).name || '', undefined, { sensitivity: 'base', numeric: true }));
      afterListChange();
    });
    $('clearList').addEventListener('click', () => {
      if (!S.list.length) return;
      const before = S.list.slice();
      S.list = []; afterListChange();
      toast('Print list cleared', 'Undo', () => { S.list = before; afterListChange(); });
    });
    Object.entries(SET_IDS).forEach(([id, k]) => $(id).addEventListener('change', () => {
      const v = $(id).value; S.set[k] = /^-?\d+(\.\d+)?$/.test(v) ? +v : v; saveState(); layoutSum(); schedulePreview();
    }));
    $('s-price').addEventListener('change', () => { S.set.price = $('s-price').checked; saveState(); schedulePreview(); });
    $('s-fit').addEventListener('change', () => { S.set.fit = $('s-fit').checked; saveState(); schedulePreview(); });
    $('makeDoc').addEventListener('click', makeDoc);
    document.querySelectorAll('.tabs [data-tab]').forEach((b) => b.addEventListener('click', () => setTab(b.dataset.tab)));

    // header
    $('upBtn').addEventListener('click', () => $('upFile').click());
    $('upFile').addEventListener('change', () => { const f = $('upFile').files; startImport(f); $('upFile').value = ''; });
    $('newBtn').addEventListener('click', () => openEditor(null));
    const pop = $('morePop');
    $('moreBtn').addEventListener('click', (e) => { e.stopPropagation(); const o = pop.classList.toggle('open'); $('moreBtn').setAttribute('aria-expanded', String(o)); });
    document.addEventListener('click', (e) => { if (!pop.contains(e.target)) { pop.classList.remove('open'); $('moreBtn').setAttribute('aria-expanded', 'false'); } });
    $('bkSave').addEventListener('click', () => { pop.classList.remove('open'); backupSave(); });
    $('ghCheck').addEventListener('click', () => { pop.classList.remove('open'); ghRefresh(true); });
    $('ghConn').addEventListener('click', () => { pop.classList.remove('open'); openConnect(); });
    $('ghSave').addEventListener('click', ghConnect);
    $('ghOff').addEventListener('click', () => {
      LS.set('lim.gh.token', ''); GH.token = ''; GH.keyBad = false;
      $('gh').close(); updateEditUI(); onData(); toast('This computer is now view only.');
    });
    document.querySelectorAll('#gh [data-close]').forEach((b) => b.addEventListener('click', () => $('gh').close()));
    // authorization screen, owner setup, approved computers
    $('gateForm').addEventListener('submit', ownerSubmit);
    $('gateOwner').addEventListener('click', () => { $('gateForm').hidden = !$('gateForm').hidden; if (!$('gateForm').hidden) $('gateCode').focus(); });
    $('gateSetup').addEventListener('click', openSetup);
    $('devName').addEventListener('input', () => LS.set('lim.devname', $('devName').value.slice(0, 80)));
    $('devCopy').addEventListener('click', () => copyText(requestMessage(), 'Request'));
    $('devCheck').addEventListener('click', devCheckNow);
    $('suPick').addEventListener('click', () => $('suFile').click());
    $('suFile').addEventListener('change', suReadFile);
    $('suGo').addEventListener('click', suGo);
    $('suCopy').addEventListener('click', () => copyText($('suCode').textContent, 'Owner code'));
    $('suOk').addEventListener('click', () => $('setup').close());
    document.querySelectorAll('#setup [data-close]').forEach((b) => b.addEventListener('click', () => $('setup').close()));
    $('accBtn').addEventListener('click', () => { pop.classList.remove('open'); $('accMsg').textContent = ''; renderAccess(); $('acc').showModal(); });
    $('accForm').addEventListener('submit', accApprove);
    $('accReq').addEventListener('input', accParse);
    $('accOwnerCopy').addEventListener('click', () => copyText(fmtCode(GH.admin.code), 'Owner code'));
    $('accList').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (!b) return;
      const row = b.closest('.acc-row');
      if (b.dataset.del) row.querySelector('.acc-c').hidden = false;
      else if (b.dataset.no) row.querySelector('.acc-c').hidden = true;
      else if (b.dataset.yes) accRemove(b.dataset.yes);
    });
    document.querySelectorAll('#acc [data-close]').forEach((b) => b.addEventListener('click', () => $('acc').close()));
    $('lockBtn').addEventListener('click', async () => {
      pop.classList.remove('open');
      forgetOwner();
      if (GH.text) await openFile(GH.text, 'self'); else await setGate('request');
      toast('This computer no longer has owner access.');
    });
    $('bkLoad').addEventListener('click', () => { pop.classList.remove('open'); $('bkFile').click(); });
    $('bkFile').addEventListener('change', () => { const f = $('bkFile').files[0]; $('bkFile').value = ''; if (f) backupLoad(f); });

    // editor
    document.querySelectorAll('#ed [data-close]').forEach((b) => b.addEventListener('click', () => $('ed').close()));
    document.querySelectorAll('#ed .tb[data-cmd]').forEach((b) => {
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => edCommand(b.dataset.cmd, b.dataset.t));
    });
    $('labReset').addEventListener('click', () => {
      ED.labOff = false; ED.labAuto = true;
      const name = $('edName').value.trim() || 'Item name';
      $('edLab').innerHTML = parasHTML(C.autoLabel(name, fitSize(name, edWidths().labPt)), 'label');
      updateNotes();
    });
    $('labRemove').addEventListener('click', () => { ED.labOff = true; ED.labAuto = false; $('edLab').innerHTML = '<p><br></p>'; updateNotes(); });
    $('ingAdd').addEventListener('click', () => { ED.ingOff = false; ED.ingTemplate = true; $('edIng').innerHTML = parasHTML(TEMPLATE($('edName').value.trim()), 'ing'); updateNotes(); });
    $('ingRemove').addEventListener('click', () => { ED.ingOff = true; ED.ingTemplate = false; $('edIng').innerHTML = '<p><br></p>'; updateNotes(); });
    $('edLab').addEventListener('input', () => { if (ED.labOff) ED.labOff = false; ED.labAuto = false; updateNotes(); });
    $('edIng').addEventListener('input', () => { ED.ingTemplate = false; if (ED.ingOff) { ED.ingOff = false; updateNotes(); } });
    $('edName').addEventListener('input', () => {
      if (ED.ingTemplate) $('edIng').innerHTML = parasHTML(TEMPLATE($('edName').value.trim()), 'ing');
      if (ED.labAuto && !ED.labOff) {
        const name = $('edName').value.trim() || 'Item name';
        $('edLab').innerHTML = parasHTML(C.autoLabel(name, fitSize(name, edWidths().labPt)), 'label');
      }
    });
    ['edLab', 'edIng'].forEach((id) => $(id).addEventListener('paste', (e) => {
      e.preventDefault();
      const t = (e.clipboardData || window.clipboardData).getData('text/plain');
      document.execCommand('insertText', false, t);
    }));
    $('edSave').addEventListener('click', saveEditor);
    $('edDel').addEventListener('click', () => $('edDelC').classList.add('on'));
    $('edDelNo').addEventListener('click', () => $('edDelC').classList.remove('on'));
    $('edDelYes').addEventListener('click', deleteFromEditor);

    // import dialog
    $('impAs').addEventListener('change', replan);
    $('impTidy').addEventListener('change', replan);
    $('impRep').addEventListener('change', replan);
    $('impGo').addEventListener('click', commitImport);
    const closeImp = () => { if (IMP && IMP.busy) return; $('imp').close(); IMP = null; };
    $('impCancel').addEventListener('click', closeImp);
    $('impX').addEventListener('click', closeImp);
    $('imp').addEventListener('cancel', (e) => { if (IMP && IMP.busy) e.preventDefault(); });

    // drag & drop
    let depth = 0;
    const hasFiles = (e) => e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
    window.addEventListener('dragenter', (e) => { if (!hasFiles(e)) return; depth++; $('drop').classList.add('on'); });
    window.addEventListener('dragleave', () => { depth = Math.max(0, depth - 1); if (!depth) $('drop').classList.remove('on'); });
    window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
    window.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); depth = 0; $('drop').classList.remove('on'); startImport(e.dataTransfer.files); });

    // keyboard: "/" to search
    document.addEventListener('keydown', (e) => {
      if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !document.activeElement.isContentEditable && !document.querySelector('dialog[open]')) {
        e.preventDefault(); if (window.innerWidth < 1180) setTab('lib'); $('q').focus();
      }
    });
    let rw;
    window.addEventListener('resize', () => { clearTimeout(rw); rw = setTimeout(schedulePreview, 150); });

    addEventListener('claude:export', (e) => {
      const rows = S.list.map((x) => { const it = S.items.get(x.id) || {}; return { Item: it.name || '', Label: x.label ? 'Yes' : 'No', Ingredients: x.ing && it.ing ? 'Yes' : 'No', Copies: String(x.qty) }; });
      e.detail.setRows('#list', rows);
    });
  }



  /* ---------------- start ---------------- */
  function start(d) {
    const saved = LS.get('lim.state', {});
    const src = d && (d.list || d.set) ? d : saved;
    if (Array.isArray(src.list)) S.list = src.list.filter((e) => e && typeof e.id === 'string').map((e) => ({ id: e.id, label: !!e.label, ing: !!e.ing, qty: Math.max(1, Math.min(99, e.qty | 0 || 1)) }));
    if (src.set) Object.keys(DEF_SET).forEach((k) => { if (src.set[k] !== undefined) S.set[k] = src.set[k]; });
    S.qIng = !!src.qIng;
    if (d && typeof d.q === 'string') { S.q = d.q; $('q').value = d.q; }
    $('qIng').checked = S.qIng;
    syncSetUI();
    bind();
    setTab(d && d.tab ? d.tab : 'lib');
    if (d && d.f) setFilter(d.f);
    renderLib(); renderList(); schedulePreview();
    const hot = window.claude && window.claude.hot;
    if (hot && hot.snapshot) hot.snapshot(snapState);
    getDownloads();
    initStore();
  }
  const hot = window.claude && window.claude.hot;
  if (hot && hot.ready) hot.ready(start); else start((hot && hot.data) || {});
})();
