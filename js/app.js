/* Talent Lab — talent theorycrafting for WoW Forever.
 * Plain JS, no build step. Data format = talentsforever.com class export
 * (data/<class>.json). Edits are stored as a diff against that data, in
 * localStorage and (compressed) in share links.
 */
(() => {
'use strict';

// ---------------------------------------------------------------- config
const ICON_CDN = 'https://wow.zamimg.com/images/wow/icons/large/';
const FALLBACK_ICON = 'inv_misc_questionmark';
const REMOTE_EXPORT = id => `https://talentsforever.com/export/${id}.json`;
const MIN_ROWS = 7;
const MIN_COLS = 4;
const POINTS_PER_ROW = 5;
const FIRST_TALENT_LEVEL = 10;
const LS = 'talentlab:';
const EDIT_FIELDS = ['name', 'max', 'row', 'col', 'icon', 'desc', 'req', 'passive'];

// ---------------------------------------------------------------- state
const S = {
  classes: [],
  cls: null,          // class meta {id,name,...}
  raw: null,          // raw JSON of the class (base)
  base: [],           // normalized base trees
  trees: [],          // working trees (base + edits)
  ranks: new Map(),   // uid -> rank
  mode: 'build',
  sel: null,          // selected talent uid (edit mode)
  level: 60,
  undo: [], redo: [],
  iconPool: new Set(),
  pendingSnap: null,
};

// ---------------------------------------------------------------- utils
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clone = o => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
const norm = v => (v === undefined || v === '' ? null : v);
const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const newUid = () => 'n' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function h(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') {
      for (const [sk, sv] of Object.entries(v)) sk.startsWith('--') ? e.style.setProperty(sk, sv) : (e.style[sk] = sv);
    }
    else if (k === 'value') e.value = v;
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(k));
  return e;
}

function iconUrl(icon) {
  const name = (icon || FALLBACK_ICON).trim();
  if (/^(https?:)?\/\//.test(name) || name.includes('/') || /\.(png|jpe?g|gif|webp|svg)$/i.test(name)) return name;
  return ICON_CDN + name.toLowerCase() + '.jpg';
}
function iconImg(icon, attrs = {}) {
  return h('img', {
    src: iconUrl(icon), alt: '', loading: 'lazy', draggable: false,
    onerror: e => { if (!e.target.dataset.fb) { e.target.dataset.fb = 1; e.target.src = iconUrl(FALLBACK_ICON); } },
    ...attrs,
  });
}

function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}

const store = {
  get(k, d = null) { try { const v = localStorage.getItem(LS + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(LS + k, JSON.stringify(v)); } catch (e) { toast('Could not save to browser storage: ' + e.message); } },
  del(k) { try { localStorage.removeItem(LS + k); } catch {} },
};

// base64url + deflate for share links
const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function pack(obj) {
  const json = JSON.stringify(obj);
  if (!('CompressionStream' in window)) return 'j' + b64u(new TextEncoder().encode(json));
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return 'z' + b64u(await new Response(stream).arrayBuffer());
}
async function unpack(s) {
  const bytes = unb64u(s.slice(1));
  if (s[0] === 'j') return JSON.parse(new TextDecoder().decode(bytes));
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return JSON.parse(await new Response(stream).text());
}

// ---------------------------------------------------------------- data
function classKeyOf(json) {
  const c = json?.class;
  if (typeof c === 'string') return c.toLowerCase();
  if (c && typeof c === 'object') return String(c.id || c.slug || c.name || '').toLowerCase();
  return '';
}

function normalize(json) {
  const trees = json?.talents?.trees || json?.trees || [];
  return trees.map((t, ti) => ({
    name: t.name || `Tree ${ti + 1}`,
    icon: t.icon || null,
    bg: t.bg || null,
    talents: (t.talents || []).map((x, i) => {
      const n = clone(x);
      n.uid = n.oid = `${ti}-${i}`;
      n.max = +n.max || 1;
      n.row = +n.row || 1;
      n.col = +n.col || 1;
      n.desc = Array.isArray(n.desc) ? n.desc.slice() : [n.desc || ''];
      return n;
    }),
  }));
}

function baseTalent(oid) {
  const [ti, i] = oid.split('-').map(Number);
  return S.base[ti]?.talents[i];
}

function computeDiff() {
  const d = { trees: {}, t: {}, add: [], del: [] };
  S.trees.forEach((tree, ti) => {
    const b = S.base[ti];
    if (b && (tree.name !== b.name || tree.icon !== b.icon)) d.trees[ti] = { name: tree.name, icon: tree.icon };
  });
  const present = new Set();
  S.trees.forEach((tree, ti) => tree.talents.forEach(t => {
    if (t.oid) {
      present.add(t.oid);
      const b = baseTalent(t.oid);
      const ch = {};
      for (const f of EDIT_FIELDS) if (!same(t[f], b[f])) ch[f] = norm(clone(t[f]));
      if (ti !== +t.oid.split('-')[0]) ch.tree = ti;
      if (Object.keys(ch).length) d.t[t.oid] = ch;
    } else {
      const a = { tree: ti, uid: t.uid };
      for (const f of EDIT_FIELDS) if (t[f] != null) a[f] = clone(t[f]);
      d.add.push(a);
    }
  }));
  S.base.forEach(tree => tree.talents.forEach(t => { if (!present.has(t.oid)) d.del.push(t.oid); }));
  for (const k of Object.keys(d)) if (!Object.keys(d[k]).length) delete d[k];
  return d;
}

function applyDiff(base, d = {}) {
  const trees = base.map(t => ({ name: t.name, icon: t.icon, bg: t.bg, talents: [] }));
  for (const [ti, v] of Object.entries(d.trees || {})) if (trees[ti]) Object.assign(trees[ti], v);
  const del = new Set(d.del || []);
  base.forEach((bt, ti) => bt.talents.forEach(t => {
    if (del.has(t.oid)) return;
    const ch = d.t?.[t.oid] || {};
    const n = { ...clone(t), ...clone(ch) };
    delete n.tree;
    for (const k of Object.keys(n)) if (n[k] === null) delete n[k];
    (trees[ch.tree ?? ti] || trees[ti]).talents.push(n);
  }));
  (d.add || []).forEach(a => {
    const n = clone(a); delete n.tree;
    n.oid = null; n.uid = a.uid || newUid();
    n.max = +n.max || 1; n.row = +n.row || 1; n.col = +n.col || 1;
    if (!Array.isArray(n.desc)) n.desc = [n.desc || ''];
    (trees[a.tree] || trees[0])?.talents.push(n);
  });
  return trees;
}

function isEdited(t) {
  if (!t.oid) return true;
  const b = baseTalent(t.oid);
  if (!b) return true;
  return EDIT_FIELDS.some(f => !same(t[f], b[f])) || +t.oid.split('-')[0] !== treeIndexOf(t.uid);
}

function findTalent(uid) {
  for (let ti = 0; ti < S.trees.length; ti++) {
    const t = S.trees[ti].talents.find(x => x.uid === uid);
    if (t) return { t, ti, tree: S.trees[ti] };
  }
  return null;
}
const treeIndexOf = uid => findTalent(uid)?.ti ?? -1;
const talentAt = (tree, row, col, exceptUid) => tree.talents.find(t => t.row === row && t.col === col && t.uid !== exceptUid);
const byName = (tree, name) => name ? tree.talents.find(t => t.name === name) : null;

function gridSize() {
  let rows = MIN_ROWS, cols = MIN_COLS;
  for (const tree of S.trees) for (const t of tree.talents) { rows = Math.max(rows, t.row); cols = Math.max(cols, t.col); }
  if (S.mode === 'edit') rows += 1; // room to grow
  return { rows, cols };
}

function collectIcons(trees) {
  for (const tree of trees) {
    if (tree.icon) S.iconPool.add(tree.icon);
    for (const t of tree.talents) if (t.icon) S.iconPool.add(t.icon);
  }
}

async function fetchJson(url) {
  const r = await fetch(url, { cache: 'no-cache' });
  if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
  return r.json();
}

// ---------------------------------------------------------------- build rules
const rank = t => S.ranks.get(t.uid) || 0;
const treeSpent = tree => tree.talents.reduce((s, t) => s + rank(t), 0);
const totalSpent = () => S.trees.reduce((s, tr) => s + treeSpent(tr), 0);
const pointCap = () => Math.max(0, S.level - FIRST_TALENT_LEVEL + 1);
const spentBelow = (tree, row) => tree.talents.reduce((s, t) => s + (t.row < row ? rank(t) : 0), 0);
const rowNeed = row => (row - 1) * POINTS_PER_ROW;

function reqOk(tree, t) {
  if (!t.req) return true;
  const r = byName(tree, t.req);
  return !r || rank(r) >= r.max;
}

function canAdd(tree, t) {
  return rank(t) < t.max && totalSpent() < pointCap() && treeSpent(tree) >= rowNeed(t.row) && reqOk(tree, t);
}

function treeValid(tree) {
  return tree.talents.every(t => !rank(t) || (spentBelow(tree, t.row) >= rowNeed(t.row) && reqOk(tree, t)));
}

function canRemove(tree, t) {
  const r = rank(t);
  if (!r) return false;
  S.ranks.set(t.uid, r - 1);
  const ok = treeValid(tree);
  S.ranks.set(t.uid, r);
  return ok;
}

// After structural edits: drop points that are no longer legal.
function prune() {
  for (const [uid, r] of S.ranks) {
    const f = findTalent(uid);
    if (!f) S.ranks.delete(uid);
    else if (r > f.t.max) S.ranks.set(uid, f.t.max);
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const tree of S.trees) for (const t of [...tree.talents].sort((a, b) => b.row - a.row)) {
      if (rank(t) && (spentBelow(tree, t.row) < rowNeed(t.row) || !reqOk(tree, t))) { S.ranks.delete(t.uid); changed = true; }
    }
  }
}

// Build string: per tree, talents sorted by row/col, one base36 digit per talent.
const sorted = tree => [...tree.talents].sort((a, b) => a.row - b.row || a.col - b.col || (a.uid > b.uid ? 1 : -1));
function encodeBuild() {
  const parts = S.trees.map(tree => sorted(tree).map(t => rank(t).toString(36)).join('').replace(/0+$/, ''));
  return parts.join('-').replace(/-+$/, '');
}
function decodeBuild(str) {
  S.ranks.clear();
  (str || '').split('-').forEach((part, ti) => {
    const tree = S.trees[ti];
    if (!tree) return;
    sorted(tree).forEach((t, i) => {
      const r = parseInt(part[i] || '0', 36) || 0;
      if (r) S.ranks.set(t.uid, Math.min(r, t.max));
    });
  });
  prune();
}

// ---------------------------------------------------------------- persistence
function saveEdits() {
  if (!S.cls) return;
  const d = computeDiff();
  if (Object.keys(d).length) store.set('edits:' + S.cls.id, d); else store.del('edits:' + S.cls.id);
}
function saveBuild() {
  if (!S.cls) return;
  store.set('build:' + S.cls.id, encodeBuild());
  store.set('level', S.level);
}

function snapshot() { return JSON.stringify(computeDiff()); }
function pushUndo(snap = snapshot()) {
  S.undo.push(snap);
  if (S.undo.length > 200) S.undo.shift();
  S.redo.length = 0;
  updateUndoButtons();
}
function restore(snap) {
  const build = encodeBuild();
  S.trees = applyDiff(S.base, JSON.parse(snap));
  decodeBuild(build);
  if (S.sel && !findTalent(S.sel)) S.sel = null;
  afterEdit(true);
}
function undo() { if (!S.undo.length) return; S.redo.push(snapshot()); restore(S.undo.pop()); toast('Undone'); }
function redo() { if (!S.redo.length) return; S.undo.push(snapshot()); restore(S.redo.pop()); toast('Redone'); }
function updateUndoButtons() { $('#btnUndo').disabled = !S.undo.length; $('#btnRedo').disabled = !S.redo.length; }

// Wrap a structural edit with undo + save + re-render.
function edit(fn, { editor = true } = {}) {
  pushUndo();
  fn();
  afterEdit(editor);
}
function afterEdit(rerenderEditor = true) {
  prune();
  saveEdits(); saveBuild();
  renderTrees();
  if (rerenderEditor) renderEditor();
  renderChanges();
  updateUndoButtons();
}

// ---------------------------------------------------------------- class loading
async function loadClasses() {
  try { S.classes = await fetchJson('data/classes.json'); }
  catch (e) {
    showNotice(`<h2>Can't load data/classes.json</h2>
      <p>${esc(e.message)}</p>
      <p>If you opened <code>index.html</code> straight from disk, browsers block loading the data files.
      Run a local server instead (for example <code>npx serve</code> or <code>python -m http.server</code> in the repo folder),
      or open the GitHub Pages site.</p>`);
    return false;
  }
  renderClassBar();
  return true;
}

async function getClassJson(id) {
  const custom = store.get('base:' + id);
  if (custom) return { json: custom, source: 'imported' };
  try { return { json: await fetchJson(`data/${id}.json`), source: 'repo' }; }
  catch (e) { return { json: null, error: e }; }
}

async function selectClass(id, { build = null, diff = null } = {}) {
  const meta = S.classes.find(c => c.id === id) || { id, name: id };
  const { json, error, source } = await getClassJson(id);
  S.cls = meta;
  store.set('lastClass', id);
  renderClassBar();
  if (!json) {
    S.trees = []; S.base = []; S.raw = null;
    renderTrees(); renderEditor(); renderChanges(); updateStats();
    showNotice(`<h2>No talent data for ${esc(meta.name)} yet</h2>
      <p>The repo doesn't have <code>data/${esc(id)}.json</code> (${esc(error?.message || 'missing')}).</p>
      <p>To fill it, run the <b>Update talent data</b> action on GitHub (Actions tab → Update talent data → Run workflow),
      or run <code>node tools/fetch-data.mjs</code> locally and commit the <code>data</code> folder.</p>
      <p><button id="tryRemote" class="primary">Try loading straight from talentsforever.com</button>
         <button id="tryImport">Import a JSON file…</button></p>
      <p class="muted">The direct load only works if that site allows cross-site requests.</p>`);
    $('#tryRemote')?.addEventListener('click', async () => {
      try {
        const j = await fetchJson(REMOTE_EXPORT(id));
        store.set('base:' + id, j);
        toast('Loaded from talentsforever.com');
        selectClass(id);
      } catch (e) { toast('Direct load blocked: ' + e.message, 4000); }
    });
    $('#tryImport')?.addEventListener('click', () => $('#fileInput').click());
    return;
  }
  hideNotice();
  S.raw = json;
  S.base = normalize(json);
  const d = diff || store.get('edits:' + id) || {};
  S.trees = applyDiff(S.base, d);
  collectIcons(S.base);
  S.undo = []; S.redo = []; S.sel = null;
  decodeBuild(build ?? store.get('build:' + id, ''));
  if (diff) saveEdits();
  saveBuild();
  if (source === 'imported') toast(`${meta.name}: using imported data (More → Use repo data again to switch back)`, 3500);
  renderAll();
}

// ---------------------------------------------------------------- rendering
function renderAll() {
  document.body.classList.toggle('mode-edit', S.mode === 'edit');
  document.body.classList.toggle('show-edited', true);
  $('#modeBuild').classList.toggle('active', S.mode === 'build');
  $('#modeEdit').classList.toggle('active', S.mode === 'edit');
  $('#editHint').hidden = S.mode !== 'edit';
  renderTrees();
  renderEditor();
  renderChanges();
  updateUndoButtons();
}

function renderClassBar() {
  const bar = $('#classBar');
  bar.replaceChildren(...S.classes.map(c => h('button', {
    class: 'class-btn' + (S.cls?.id === c.id ? ' active' : ''),
    style: { '--cc': c.color || '' },
    title: c.name,
    onclick: () => { if (S.cls?.id !== c.id) selectClass(c.id); },
  }, iconImg(c.icon || 'classicon_' + c.id), c.name)));
}

function updateStats() {
  const spent = totalSpent(), cap = pointCap();
  const left = cap - spent;
  const pl = $('#pointsLeft');
  pl.textContent = left; pl.classList.toggle('over', left < 0);
  $('#levelNeeded').textContent = spent ? spent + FIRST_TALENT_LEVEL - 1 : '–';
  $('#split').textContent = S.trees.map(treeSpent).join('/') || '0/0/0';
  $$('.tree').forEach((el, i) => { const p = $('.tree-pts', el); if (p && S.trees[i]) p.textContent = treeSpent(S.trees[i]); });
}

function renderTrees() {
  const wrap = $('#trees');
  document.body.classList.toggle('has-sel', !!S.sel);
  const { rows, cols } = gridSize();
  wrap.style.setProperty('--rows', rows);
  wrap.style.setProperty('--cols', cols);
  wrap.replaceChildren(...S.trees.map((tree, ti) => renderTree(tree, ti, rows, cols)));
  updateStats();
  requestAnimationFrame(drawArrows);
}

function renderTree(tree, ti, rows, cols) {
  const head = h('div', { class: 'tree-head' },
    iconImg(tree.icon, S.mode === 'edit' ? { title: 'Click to change tree icon', style: { cursor: 'pointer' }, onclick: () => pickIcon(tree.icon, ic => edit(() => { tree.icon = ic; }, { editor: false })) } : {}),
    S.mode === 'edit'
      ? h('input', {
          class: 'tree-name-input', value: tree.name,
          onfocus: () => (S.pendingSnap = snapshot()),
          oninput: e => { flushPending(); tree.name = e.target.value; saveEdits(); renderChanges(); },
        })
      : h('span', { class: 'tree-name' }, tree.name),
    h('span', { class: 'tree-pts' }, String(treeSpent(tree))),
    S.mode === 'build' ? h('button', {
      class: 'tree-reset', title: 'Reset this tree',
      onclick: () => { tree.talents.forEach(t => S.ranks.delete(t.uid)); saveBuild(); renderTrees(); },
    }, '↺') : null,
  );

  const grid = h('div', { class: 'grid', 'data-tree': ti });
  grid.innerHTML = '<svg class="arrows" xmlns="http://www.w3.org/2000/svg"></svg>';

  const seen = new Set();
  for (let r = 1; r <= rows; r++) for (let c = 1; c <= cols; c++) {
    const here = tree.talents.filter(t => t.row === r && t.col === c);
    if (!here.length) { grid.append(renderEmpty(ti, r, c)); continue; }
    here.forEach((t, k) => { grid.append(renderTalent(tree, ti, t, k > 0)); seen.add(t.uid); });
  }
  // talents outside the visible grid (shouldn't happen, but don't lose them)
  tree.talents.filter(t => !seen.has(t.uid)).forEach(t => grid.append(renderTalent(tree, ti, t, true)));

  const sec = h('section', { class: 'tree', 'data-tree': ti }, head, grid);
  if (tree.icon) sec.style.setProperty('--tree-bg', `url("${iconUrl(tree.icon)}")`);
  return sec;
}

function renderEmpty(ti, row, col) {
  const s = h('div', { class: 'slot empty', 'data-tree': ti, 'data-row': row, 'data-col': col, style: { gridRow: row, gridColumn: col } });
  if (S.mode === 'edit') {
    s.addEventListener('click', () => {
      if (S.sel) moveTalent(S.sel, ti, row, col);
      else createTalent(ti, row, col);
    });
    s.addEventListener('dblclick', () => createTalent(ti, row, col));
    addDropHandlers(s, ti, row, col);
  }
  return s;
}

function talentState(tree, t) {
  const r = rank(t);
  if (r >= t.max) return 'max';
  if (r > 0) return 'partial';
  return canAdd(tree, t) ? 'open' : 'locked';
}

function renderTalent(tree, ti, t, collide) {
  const state = S.mode === 'build' ? talentState(tree, t) : '';
  const edited = isEdited(t);
  const b = h('button', {
    class: ['slot', 'talent', state, edited && 'edited', !t.oid && 'new-talent', S.sel === t.uid && 'selected', collide && 'collide'].filter(Boolean).join(' '),
    style: { gridRow: t.row, gridColumn: t.col },
    'data-uid': t.uid,
    draggable: S.mode === 'edit',
    'aria-label': `${t.name} ${rank(t)}/${t.max}`,
  },
    iconImg(t.icon),
    h('span', { class: 'rank' }, `${rank(t)}/${t.max}`),
    h('span', { class: 'badge-edited', title: t.oid ? 'Edited' : 'New talent' }),
  );

  b.addEventListener('mouseenter', e => showTooltip(t, e.currentTarget));
  b.addEventListener('mouseleave', hideTooltip);

  if (S.mode === 'build') {
    b.addEventListener('click', e => {
      if (e.shiftKey) return removePoint(tree, t, b);
      addPoint(tree, t, b);
    });
    b.addEventListener('contextmenu', e => { e.preventDefault(); removePoint(tree, t, b); });
    // touch: long-press shows tooltip without spending
    let timer;
    b.addEventListener('touchstart', () => { timer = setTimeout(() => { b.dataset.held = 1; showTooltip(t, b); }, 450); }, { passive: true });
    b.addEventListener('touchend', e => { clearTimeout(timer); if (b.dataset.held) { e.preventDefault(); delete b.dataset.held; } });
  } else {
    b.addEventListener('click', e => {
      if ((e.altKey || e.ctrlKey || e.metaKey) && S.sel && S.sel !== t.uid) {
        const other = findTalent(S.sel);
        if (other) return moveTalent(S.sel, ti, t.row, t.col);
      }
      select(S.sel === t.uid ? null : t.uid);
    });
    b.addEventListener('dragstart', e => {
      e.dataTransfer.setData('text/plain', t.uid);
      e.dataTransfer.effectAllowed = 'move';
      b.classList.add('dragging'); hideTooltip();
    });
    b.addEventListener('dragend', () => b.classList.remove('dragging'));
    addDropHandlers(b, ti, t.row, t.col);
  }
  return b;
}

function addDropHandlers(node, ti, row, col) {
  node.addEventListener('dragover', e => { e.preventDefault(); node.classList.add('drop-target'); });
  node.addEventListener('dragleave', () => node.classList.remove('drop-target'));
  node.addEventListener('drop', e => {
    e.preventDefault(); node.classList.remove('drop-target');
    const uid = e.dataTransfer.getData('text/plain');
    if (uid) moveTalent(uid, ti, row, col);
  });
}

function drawArrows() {
  const css = getComputedStyle(document.documentElement);
  const cell = parseFloat(css.getPropertyValue('--cell'));
  const gx = parseFloat(css.getPropertyValue('--gap-x'));
  const gy = parseFloat(css.getPropertyValue('--gap-y'));
  const cx = c => (c - 1) * (cell + gx) + cell / 2;
  const cy = r => (r - 1) * (cell + gy) + cell / 2;
  const half = cell / 2 + 2;

  $$('.grid').forEach(grid => {
    const tree = S.trees[+grid.dataset.tree];
    const svg = $('svg.arrows', grid);
    if (!tree || !svg) return;
    let paths = '';
    for (const t of tree.talents) {
      const r = byName(tree, t.req);
      if (!r) continue;
      let d;
      const x1 = cx(r.col), y1 = cy(r.row), x2 = cx(t.col), y2 = cy(t.row);
      if (r.col === t.col) d = `M${x1},${y1 + (y2 > y1 ? half : -half)} L${x2},${y2 + (y2 > y1 ? -half - 4 : half + 4)}`;
      else if (r.row === t.row) d = `M${x1 + (x2 > x1 ? half : -half)},${y1} L${x2 + (x2 > x1 ? -half - 4 : half + 4)},${y2}`;
      else d = `M${x1 + (x2 > x1 ? half : -half)},${y1} L${x2},${y1} L${x2},${y2 + (y2 > y1 ? -half - 4 : half + 4)}`;
      const cls = S.mode === 'edit' ? 'edit' : (rank(r) >= r.max ? 'ok' : '');
      paths += `<path class="${cls}" d="${d}" marker-end="url(#ah-${cls || 'off'}-${grid.dataset.tree})"/>`;
    }
    const ti = grid.dataset.tree;
    const marker = (id, color) => `<marker id="ah-${id}-${ti}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${color}" stroke="none"/></marker>`;
    svg.innerHTML = `<defs>${marker('off', '#6b6b6b')}${marker('ok', '#f2c94c')}${marker('edit', '#c77dff')}</defs>${paths}`;
  });
}

// ---------------------------------------------------------------- tooltip
function showTooltip(t, anchor) {
  const f = findTalent(t.uid);
  if (!f) return;
  const { tree } = f;
  const r = rank(t);
  const tip = $('#tooltip');
  const lines = [];
  lines.push(`<div class="tt-name">${esc(t.name)}</div>`);
  lines.push(`<div class="tt-rank">Rank ${r}/${t.max}${t.passive === false ? ' · Active ability' : ''}</div>`);
  if (S.mode === 'build') {
    if (treeSpent(tree) < rowNeed(t.row) && r < t.max) lines.push(`<div class="tt-req">Requires ${rowNeed(t.row)} points in ${esc(tree.name)}</div>`);
    const req = byName(tree, t.req);
    if (req && rank(req) < req.max) lines.push(`<div class="tt-req">Requires ${req.max} point${req.max > 1 ? 's' : ''} in ${esc(req.name)}</div>`);
  } else if (t.req) lines.push(`<div class="tt-rank">Requires: ${esc(t.req)}</div>`);
  const cur = t.desc[Math.max(0, r - 1)] ?? '';
  lines.push(`<div class="tt-desc">${esc(cur)}</div>`);
  if (r > 0 && r < t.max) lines.push(`<div class="tt-next">Next rank:</div><div class="tt-desc">${esc(t.desc[r] ?? '')}</div>`);
  if (S.mode === 'build') {
    if (canAdd(tree, t)) lines.push('<div class="tt-hint">Click to learn</div>');
    if (r && canRemove(tree, t)) lines.push('<div class="tt-hint" style="color:#aaa">Right-click to unlearn</div>');
  }
  if (isEdited(t)) lines.push(`<div class="tt-edited">${t.oid ? '● Edited from original' : '● New talent'}</div>`);
  tip.innerHTML = lines.join('');
  tip.hidden = false;
  const a = anchor.getBoundingClientRect();
  const tr = tip.getBoundingClientRect();
  let x = a.right + 10, y = a.top;
  if (x + tr.width > innerWidth - 8) x = a.left - tr.width - 10;
  if (y + tr.height > innerHeight - 8) y = innerHeight - tr.height - 8;
  tip.style.left = Math.max(8, x) + 'px';
  tip.style.top = Math.max(8, y) + 'px';
}
function hideTooltip() { $('#tooltip').hidden = true; }

// ---------------------------------------------------------------- build actions
function addPoint(tree, t, node) {
  if (!canAdd(tree, t)) return;
  S.ranks.set(t.uid, rank(t) + 1);
  saveBuild(); renderTrees();
  const n = $(`.talent[data-uid="${CSS.escape(t.uid)}"]`);
  if (n) showTooltip(t, n);
}
function removePoint(tree, t) {
  if (!canRemove(tree, t)) return;
  const r = rank(t) - 1;
  if (r) S.ranks.set(t.uid, r); else S.ranks.delete(t.uid);
  saveBuild(); renderTrees();
  const n = $(`.talent[data-uid="${CSS.escape(t.uid)}"]`);
  if (n) showTooltip(t, n);
}

// ---------------------------------------------------------------- edit actions
function select(uid) {
  S.sel = uid;
  hideTooltip();
  renderTrees();
  renderEditor();
}

function moveTalent(uid, ti, row, col) {
  const f = findTalent(uid);
  if (!f) return;
  const { t, ti: fromTi } = f;
  if (fromTi === ti && t.row === row && t.col === col) return;
  edit(() => {
    const dest = S.trees[ti];
    const occupant = talentAt(dest, row, col, uid);
    if (occupant) { // swap
      if (fromTi !== ti) { moveBetweenTrees(occupant, ti, fromTi); }
      occupant.row = t.row; occupant.col = t.col;
    }
    if (fromTi !== ti) moveBetweenTrees(t, fromTi, ti);
    t.row = row; t.col = col;
  });
}

function moveBetweenTrees(t, from, to) {
  const src = S.trees[from], dst = S.trees[to];
  src.talents.splice(src.talents.indexOf(t), 1);
  dst.talents.push(t);
  // requirement names only resolve inside a tree
  if (t.req && !byName(dst, t.req)) t.req = null;
  src.talents.forEach(o => { if (o.req === t.name) o.req = null; });
}

function nudge(dr, dc) {
  const f = findTalent(S.sel);
  if (!f) return;
  const { cols } = gridSize();
  const row = Math.max(1, f.t.row + dr);
  const col = clamp(f.t.col + dc, 1, Math.max(cols, MIN_COLS));
  moveTalent(S.sel, f.ti, row, col);
}

function createTalent(ti, row, col) {
  const t = { uid: newUid(), oid: null, name: 'New Talent', max: 1, row, col, icon: FALLBACK_ICON, desc: ['Describe what this talent does.'], passive: true };
  edit(() => { S.trees[ti].talents.push(t); S.sel = t.uid; });
  setTimeout(() => { const n = $('#ed-name'); n?.focus(); n?.select(); }, 0);
}

function deleteTalent(uid) {
  const f = findTalent(uid);
  if (!f) return;
  edit(() => {
    f.tree.talents.splice(f.tree.talents.indexOf(f.t), 1);
    f.tree.talents.forEach(o => { if (o.req === f.t.name) o.req = null; });
    S.ranks.delete(uid);
    S.sel = null;
  });
  toast(`Deleted ${f.t.name} — Ctrl+Z to undo`);
}

function duplicateTalent(uid) {
  const f = findTalent(uid);
  if (!f) return;
  const { rows, cols } = gridSize();
  let spot = null;
  for (let r = f.t.row; r <= rows && !spot; r++) for (let c = 1; c <= cols && !spot; c++) if (!talentAt(f.tree, r, c)) spot = { r, c };
  if (!spot) spot = { r: rows, c: 1 };
  const n = { ...clone(f.t), uid: newUid(), oid: null, name: f.t.name + ' (copy)', row: spot.r, col: spot.c, req: null };
  edit(() => { f.tree.talents.push(n); S.sel = n.uid; });
}

function revertTalent(uid) {
  const f = findTalent(uid);
  if (!f?.t.oid) return;
  const b = baseTalent(f.t.oid);
  const bti = +f.t.oid.split('-')[0];
  edit(() => {
    for (const k of EDIT_FIELDS) f.t[k] = clone(b[k]);
    if (f.ti !== bti) moveBetweenTrees(f.t, f.ti, bti);
    const occ = talentAt(S.trees[bti], f.t.row, f.t.col, uid);
    if (occ) { // original slot is taken now: push occupant to first free slot
      const { rows, cols } = gridSize();
      outer: for (let r = 1; r <= rows + 1; r++) for (let c = 1; c <= cols; c++) if (!talentAt(S.trees[bti], r, c)) { occ.row = r; occ.col = c; break outer; }
    }
  });
}

// Live field edits (typing): one undo step per focus session.
function flushPending() { if (S.pendingSnap) { pushUndo(S.pendingSnap); S.pendingSnap = null; } }
function liveField(t, key, value, opts = {}) {
  flushPending();
  if (key === 'name') {
    const tree = findTalent(t.uid).tree;
    tree.talents.forEach(o => { if (o !== t && o.req === t.name) o.req = value; });
  }
  t[key] = value;
  saveEdits();
  if (opts.prune) { prune(); saveBuild(); }
  renderTrees();
  renderChanges();
}

// Rank template: "Increases damage by {2/4/6}%" -> one line per rank.
function expandTemplate(tpl, max) {
  return Array.from({ length: max }, (_, i) => tpl.replace(/\{([^{}]+)\}/g, (_, g) => {
    const parts = g.split('/');
    return parts[Math.min(i, parts.length - 1)].trim();
  }));
}
// Best-effort reverse: turn per-rank texts back into a {a/b/c} template.
function guessTemplate(desc) {
  if (desc.length < 2) return desc[0] || '';
  const all = desc.map(x => String(x).split(/(\d+(?:\.\d+)?)/));
  if (!all.every(a => a.length === all[0].length)) return desc[0];
  let out = '';
  for (let i = 0; i < all[0].length; i++) {
    const vals = all.map(a => a[i]);
    const allSame = vals.every(v => v === vals[0]);
    if (i % 2 === 0) { if (!allSame) return desc[0]; out += vals[0]; }
    else out += allSame ? vals[0] : `{${vals.join('/')}}`;
  }
  return out;
}

function renderEditor() {
  const ed = $('#editor');
  if (S.mode !== 'edit' || !S.trees.length) { ed.hidden = true; return; }
  ed.hidden = false;
  const f = S.sel && findTalent(S.sel);
  if (!f) {
    ed.replaceChildren(
      h('h3', {}, 'Talent editor'),
      h('div', { class: 'empty-msg', html: `Select a talent to edit its name, ranks, text and icon.<br><br>
        Click an <b>empty slot</b> to create a new talent there.<br>
        Drag talents between slots or trees to move them; dropping on another talent swaps them.<br><br>
        <b>Shortcuts</b> (with a talent selected): arrow keys move it · Delete removes it · Ctrl+D duplicates · Esc deselects · Ctrl+Z / Ctrl+Y undo / redo.` }),
    );
    return;
  }
  const { t, ti, tree } = f;
  const b = t.oid ? baseTalent(t.oid) : null;
  const onFocus = () => (S.pendingSnap = snapshot());
  const inp = (attrs) => h('input', { onfocus: onFocus, ...attrs });

  const iconBtn = iconImg(t.icon, { class: 'ed-icon', title: 'Pick an icon', onclick: () => pickIcon(t.icon, ic => edit(() => { t.icon = ic; })) });

  const reqSelect = h('select', {
    onfocus: onFocus,
    onchange: e => { liveField(t, 'req', e.target.value || null, { prune: true }); },
  }, h('option', { value: '' }, '— none —'),
    ...tree.talents.filter(o => o !== t).sort((a, c) => a.row - c.row || a.col - c.col)
      .map(o => h('option', { value: o.name, selected: o.name === t.req }, `${o.name} (row ${o.row})`)));

  const treeSelect = h('select', {
    onchange: e => moveTalent(t.uid, +e.target.value, t.row, t.col),
  }, ...S.trees.map((tr, i) => h('option', { value: i, selected: i === ti }, tr.name)));

  const numField = (label, key, min, max, onSet) => h('label', { class: 'field' }, label, inp({
    type: 'number', min, max, value: t[key],
    onchange: e => { const v = clamp(parseInt(e.target.value, 10) || min, min, max); e.target.value = v; onSet(v); },
  }));

  const descBox = h('div');
  const renderDescs = () => {
    descBox.replaceChildren(...Array.from({ length: t.max }, (_, i) => h('label', { class: 'field' }, `Rank ${i + 1}`,
      h('textarea', {
        onfocus: onFocus, value: t.desc[i] ?? '',
        oninput: e => { const d = t.desc.slice(); d[i] = e.target.value; liveField(t, 'desc', d); },
      }))));
  };
  renderDescs();

  const tplInput = inp({ placeholder: 'e.g. Increases damage by {2/4/6/8/10}%.', value: '' });

  ed.replaceChildren(...[
    h('h3', {}, t.oid ? 'Edit talent' : 'New talent', h('button', { class: 'small-btn', onclick: () => select(null), title: 'Esc' }, 'Close')),
    h('div', { class: 'ed-icon-row' }, iconBtn,
      h('div', { class: 'grow' },
        h('label', { class: 'field', style: { margin: 0 } }, 'Name', inp({ id: 'ed-name', value: t.name, oninput: e => liveField(t, 'name', e.target.value) })),
        h('label', { class: 'field', style: { margin: 0 } }, 'Icon name or image URL',
          inp({ value: t.icon || '', list: 'iconList', onchange: e => { edit(() => { t.icon = e.target.value.trim() || FALLBACK_ICON; }); } })),
      )),
    h('div', { class: 'row-fields' },
      h('label', { class: 'field' }, 'Tree', treeSelect),
      numField('Row', 'row', 1, 12, v => moveTalent(t.uid, ti, v, t.col)),
      numField('Col', 'col', 1, 6, v => moveTalent(t.uid, ti, t.row, v)),
      numField('Ranks', 'max', 1, 9, v => edit(() => {
        t.max = v;
        const d = t.desc.slice(0, v);
        while (d.length < v) d.push(d[d.length - 1] ?? '');
        t.desc = d;
      })),
    ),
    h('label', { class: 'field' }, 'Requires (talent must be maxed)', reqSelect),
    h('label', { class: 'field check' }, h('input', { type: 'checkbox', checked: t.passive !== false, onchange: e => edit(() => { t.passive = e.target.checked; }, { editor: false }) }), 'Passive (uncheck for an active ability)'),

    h('div', { class: 'ed-section' },
      h('div', { class: 'ed-section-title' }, 'Description per rank',
        h('button', { class: 'small-btn', title: 'Turn the rank texts into a {a/b/c} template', onclick: () => { tplInput.value = guessTemplate(t.desc); tplInput.focus(); } }, 'Make template')),
      h('label', { class: 'field' }, 'Quick fill — write once, use {a/b/c} for numbers that change per rank',
        h('div', { class: 'template-row' }, tplInput,
          h('button', { onclick: () => { if (!tplInput.value.trim()) return; edit(() => { t.desc = expandTemplate(tplInput.value, t.max); }); } }, 'Fill'))),
      descBox,
    ),

    b ? h('div', { class: 'ed-section' },
      h('div', { class: 'ed-section-title' }, 'Original',
        isEdited(t) ? h('button', { class: 'small-btn', onclick: () => revertTalent(t.uid) }, 'Revert talent') : null),
      h('div', { class: 'orig', html:
        `<b>${esc(b.name)}</b> — ${esc(S.base[+t.oid.split('-')[0]].name)}, row ${b.row} col ${b.col}, ${b.max} rank${b.max > 1 ? 's' : ''}${b.req ? `, requires ${esc(b.req)}` : ''}<br>` +
        b.desc.map((d, i) => `<span style="color:#777">${i + 1}.</span> ${esc(d)}`).join('<br>') +
        (b.classic?.text ? `<br><br><span style="color:#777">Classic:</span> ${esc(b.classic.text)}` : '') }),
    ) : null,

    h('div', { class: 'ed-buttons' },
      h('button', { onclick: () => duplicateTalent(t.uid) }, 'Duplicate'),
      h('button', { class: 'danger', onclick: () => deleteTalent(t.uid) }, 'Delete talent'),
    ),
  ].filter(Boolean));

  // datalist of known icons for quick typing
  let dl = $('#iconList');
  if (!dl) { dl = h('datalist', { id: 'iconList' }); document.body.append(dl); }
  if (dl.childElementCount !== S.iconPool.size) dl.replaceChildren(...[...S.iconPool].sort().map(i => h('option', { value: i })));
}

// ---------------------------------------------------------------- icon picker
function pickIcon(current, onPick) {
  const dlg = $('#iconDialog');
  const search = $('#iconSearch');
  const grid = $('#iconGrid');
  search.value = '';
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    let list = [...S.iconPool].sort();
    if (q) list = list.filter(i => i.toLowerCase().includes(q));
    const items = list.slice(0, 600);
    if (q && !S.iconPool.has(q)) items.unshift(q); // allow any typed name / URL
    grid.replaceChildren(...items.map(ic => h('button', {
      type: 'button', title: ic,
      onclick: () => { S.iconPool.add(ic); dlg.close(); onPick(ic); },
    }, iconImg(ic))));
  };
  search.oninput = draw;
  search.onkeydown = e => { if (e.key === 'Enter' && search.value.trim()) { e.preventDefault(); const ic = search.value.trim(); S.iconPool.add(ic); dlg.close(); onPick(ic); } };
  draw();
  dlg.showModal();
  search.focus();
}

// ---------------------------------------------------------------- changes list
function describeChanges() {
  const out = [];
  const d = computeDiff();
  for (const [ti, v] of Object.entries(d.trees || {})) out.push(`Tree <b>${esc(S.base[ti].name)}</b>${v.name !== S.base[ti].name ? ` renamed to <b>${esc(v.name)}</b>` : ''}${v.icon !== S.base[ti].icon ? ' (new icon)' : ''}`);
  for (const [oid, ch] of Object.entries(d.t || {})) {
    const b = baseTalent(oid);
    const cur = findTalent(oid)?.t;
    const bits = [];
    if ('name' in ch) bits.push(`renamed to <b>${esc(ch.name)}</b>`);
    if ('tree' in ch || 'row' in ch || 'col' in ch) {
      const toTree = 'tree' in ch ? ` in ${esc(S.trees[ch.tree].name)}` : '';
      bits.push(`moved R${b.row}C${b.col} → R${cur?.row}C${cur?.col}${toTree}`);
    }
    if ('max' in ch) bits.push(`ranks ${b.max} → ${ch.max}`);
    if ('icon' in ch) bits.push('new icon');
    if ('req' in ch) bits.push(ch.req ? `now requires ${esc(ch.req)}` : 'no longer has a requirement');
    if ('passive' in ch) bits.push(ch.passive ? 'now passive' : 'now an active ability');
    if ('desc' in ch) bits.push(`text: “${esc(ch.desc?.[ch.desc.length - 1] ?? '')}”`);
    out.push(`<b>${esc(b.name)}</b> (${esc(S.base[+oid.split('-')[0]].name)}): ${bits.join('; ')}`);
  }
  for (const a of d.add || []) out.push(`<span style="color:var(--blue)">New</span> <b>${esc(a.name)}</b> in ${esc(S.trees[a.tree]?.name)} R${a.row}C${a.col}, ${a.max} rank${a.max > 1 ? 's' : ''}: “${esc(a.desc?.[a.desc.length - 1] ?? '')}”`);
  for (const oid of d.del || []) out.push(`<span style="color:var(--red)">Removed</span> <b>${esc(baseTalent(oid).name)}</b> (${esc(S.base[+oid.split('-')[0]].name)})`);
  return out;
}

function renderChanges() {
  const list = S.trees.length ? describeChanges() : [];
  $('#changesPanel').hidden = !list.length;
  $('#changesCount').textContent = list.length;
  $('#changesList').replaceChildren(...list.map(x => h('li', { html: x })));
}

// ---------------------------------------------------------------- share / export
async function shareLink() {
  const p = new URLSearchParams();
  p.set('c', S.cls.id);
  const b = encodeBuild();
  if (b) p.set('b', b);
  if (S.level !== 60) p.set('l', S.level);
  const d = computeDiff();
  if (Object.keys(d).length) p.set('e', await pack(d));
  const url = `${location.origin}${location.pathname}#${p}`;
  history.replaceState(null, '', '#' + p);
  await copy(url, Object.keys(d).length ? 'Link copied — includes your talent edits' : 'Link copied');
}

async function copy(text, msg = 'Copied') {
  try { await navigator.clipboard.writeText(text); toast(msg); }
  catch { prompt('Copy this:', text); }
}

function buildText() {
  const lines = [`${S.cls.name} — ${S.trees.map(treeSpent).join('/')} (level ${totalSpent() + FIRST_TALENT_LEVEL - 1})`];
  S.trees.forEach(tree => {
    const picked = sorted(tree).filter(t => rank(t));
    if (!picked.length) return;
    lines.push('', `${tree.name} (${treeSpent(tree)})`);
    picked.forEach(t => lines.push(`- ${t.name} ${rank(t)}/${t.max}${isEdited(t) ? ' [edited]' : ''}: ${t.desc[rank(t) - 1] ?? ''}`));
  });
  return lines.join('\n');
}

function changesText() {
  const tmp = document.createElement('div');
  return describeChanges().map(x => { tmp.innerHTML = x; return '- ' + tmp.textContent; }).join('\n');
}

function exportJson() {
  const out = clone(S.raw);
  const trees = S.trees.map((tree, ti) => {
    const src = out?.talents?.trees?.[ti] || out?.trees?.[ti] || {};
    return {
      ...src, name: tree.name, icon: tree.icon,
      talents: sorted(tree).map(t => { const c = clone(t); delete c.uid; delete c.oid; for (const k of Object.keys(c)) if (c[k] == null) delete c[k]; return c; }),
    };
  });
  if (out?.talents?.trees) out.talents.trees = trees; else if (out) out.trees = trees;
  out._talentlab = { edited: new Date().toISOString(), note: 'Exported from Talent Lab with edits applied' };
  const blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `${S.cls.id}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Downloaded ${S.cls.id}.json — put it in data/ to make the edits the new default`, 4000);
}

async function importJson(file) {
  let json;
  try { json = JSON.parse(await file.text()); } catch (e) { return toast('Not valid JSON: ' + e.message, 4000); }
  if (!normalize(json).length) return toast('No talent trees found in that file', 4000);
  const id = classKeyOf(json) || S.cls?.id;
  if (!id) return toast('Could not tell which class this file is for', 4000);
  if (store.get('edits:' + id) && !confirm(`Importing replaces the ${id} data and clears your current edits for it. Continue?`)) return;
  store.set('base:' + id, json);
  store.del('edits:' + id);
  if (!S.classes.some(c => c.id === id)) { S.classes.push({ id, name: id[0].toUpperCase() + id.slice(1) }); }
  await selectClass(id);
  toast(`Imported ${file.name}`);
}

// ---------------------------------------------------------------- saved theorycrafts
function saveTheorycraft() {
  const name = prompt('Name this theorycraft:', `${S.cls.name} ${S.trees.map(treeSpent).join('/')}`);
  if (!name) return;
  const saves = store.get('saves', []);
  saves.unshift({ name, cls: S.cls.id, diff: computeDiff(), build: encodeBuild(), level: S.level, date: Date.now() });
  store.set('saves', saves);
  toast('Saved “' + name + '”');
}
function showSaves() {
  const list = $('#savesList');
  const draw = () => {
    const s = store.get('saves', []);
    list.replaceChildren(...(s.length ? s.map((sv, i) => h('li', {},
      h('span', {}, sv.name, h('br'), h('small', {}, `${sv.cls} · ${new Date(sv.date).toLocaleString()} · ${Object.keys(sv.diff || {}).length ? 'with edits' : 'build only'}`)),
      h('button', { class: 'primary', onclick: async () => {
        $('#savesDialog').close();
        S.level = sv.level || 60; $('#levelInput').value = S.level;
        await selectClass(sv.cls, { build: sv.build, diff: sv.diff || {} });
        if (!Object.keys(sv.diff || {}).length) store.del('edits:' + sv.cls);
        toast('Loaded “' + sv.name + '”');
      } }, 'Load'),
      h('button', { class: 'danger', onclick: () => { const all = store.get('saves', []); all.splice(i, 1); store.set('saves', all); draw(); } }, 'Delete'),
    )) : [h('li', {}, h('span', {}, 'Nothing saved yet. Use More → Save theorycraft…'))]));
  };
  draw();
  $('#savesDialog').showModal();
}

// ---------------------------------------------------------------- notice
function showNotice(html) { const n = $('#notice'); n.innerHTML = html; n.hidden = false; }
function hideNotice() { $('#notice').hidden = true; }

// ---------------------------------------------------------------- mode
function setMode(m) {
  S.mode = m;
  if (m === 'build') S.sel = null;
  store.set('mode', m);
  hideTooltip();
  renderAll();
}

// ---------------------------------------------------------------- wiring
function wire() {
  $('#modeBuild').onclick = () => setMode('build');
  $('#modeEdit').onclick = () => setMode('edit');
  $('#levelInput').onchange = e => {
    S.level = clamp(parseInt(e.target.value, 10) || 60, 10, 80);
    e.target.value = S.level; saveBuild(); renderTrees();
  };
  $('#btnResetBuild').onclick = () => { S.ranks.clear(); saveBuild(); renderTrees(); };
  $('#btnUndo').onclick = undo;
  $('#btnRedo').onclick = redo;
  $('#btnShare').onclick = () => S.cls && S.trees.length && shareLink();

  const menu = $('#moreMenu');
  $('#btnMore').onclick = e => { e.stopPropagation(); menu.hidden = !menu.hidden; };
  document.addEventListener('click', e => { if (!menu.contains(e.target)) menu.hidden = true; });
  menu.addEventListener('click', e => {
    const act = e.target.dataset.act;
    if (!act) return;
    menu.hidden = true;
    if (act === 'import') return $('#fileInput').click();
    if (!S.cls) return;
    if (act === 'revertBase') {
      if (!store.get('base:' + S.cls.id)) return toast('Already using the repo data');
      store.del('base:' + S.cls.id); return selectClass(S.cls.id);
    }
    if (!S.trees.length) return;
    ({
      save: saveTheorycraft,
      saves: showSaves,
      copyText: () => copy(buildText(), 'Build copied as text'),
      copyChanges: () => { const t = changesText(); t ? copy(t, 'Changes copied') : toast('No changes yet'); },
      export: exportJson,
      resetEdits: () => {
        if (!confirm(`Discard every talent edit for ${S.cls.name}? (You can still Ctrl+Z.)`)) return;
        edit(() => { S.trees = applyDiff(S.base, {}); S.sel = null; });
      },
    })[act]?.();
  });
  $('#fileInput').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) importJson(f); };

  document.addEventListener('keydown', e => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || e.target.isContentEditable;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'z' && !typing) { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
    if (mod && e.key.toLowerCase() === 'y' && !typing) { e.preventDefault(); redo(); return; }
    if (typing || document.querySelector('dialog[open]')) return;
    if (e.key === 'e' || e.key === 'E') return setMode('edit');
    if (e.key === 'b' || e.key === 'B') return setMode('build');
    if (S.mode !== 'edit' || !S.sel) return;
    const keys = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (keys[e.key]) { e.preventDefault(); nudge(...keys[e.key]); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteTalent(S.sel); }
    else if (e.key === 'Escape') select(null);
    else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateTalent(S.sel); }
  });
  // commit a pending (unchanged) snapshot when leaving a field
  document.addEventListener('focusout', () => { S.pendingSnap = null; });
  addEventListener('resize', () => requestAnimationFrame(drawArrows));
  addEventListener('hashchange', () => bootFromHash());
}

async function bootFromHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  const c = p.get('c');
  if (!c) return false;
  let diff = null;
  if (p.get('e')) {
    try { diff = await unpack(p.get('e')); }
    catch { toast('Could not read the edits in this link', 4000); }
    const mine = store.get('edits:' + c);
    if (diff && mine && JSON.stringify(mine) !== JSON.stringify(diff) &&
        !confirm('This link contains talent edits. Load them? (Your current edits for this class will be replaced — save them first via More → Save theorycraft if you want to keep them.)')) diff = null;
  } else if (p.has('b')) {
    // plain build link: use original talents so the build lines up
    if (store.get('edits:' + c) && confirm('This link is for the original talents. Ignore your local edits for this class while viewing it?')) diff = {};
  }
  if (p.get('l')) { S.level = clamp(+p.get('l') || 60, 10, 80); $('#levelInput').value = S.level; }
  await selectClass(c, { build: p.get('b') || '', diff });
  history.replaceState(null, '', location.pathname + location.search); // loaded; local state takes over
  return true;
}

async function boot() {
  wire();
  S.level = store.get('level', 60);
  $('#levelInput').value = S.level;
  S.mode = store.get('mode', 'build');
  if (!(await loadClasses())) return;
  if (await bootFromHash()) return;
  const last = store.get('lastClass');
  const first = S.classes.find(c => c.id === last) || S.classes[0];
  if (first) await selectClass(first.id);
}

boot();
})();
