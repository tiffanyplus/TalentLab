/* WoW Forever Talent Lab — talent calculator and theorycrafting for WoW Forever.
 * Plain JS, no build step.
 * Data: talentsforever.com class export (data/<class>.json if present in the repo,
 * otherwise loaded live from talentsforever.com/export/<class>.json).
 * Edits are stored as a diff against that data, in localStorage and (compressed)
 * in share links.
 */
(() => {
'use strict';

// ---------------------------------------------------------------- config
const ICON_CDN = 'https://wow.zamimg.com/images/wow/icons/large/';
const FALLBACK_ICON = 'inv_misc_questionmark';
const REMOTE_EXPORT = id => `https://talentsforever.com/export/${id}.json`;
const ROWS = 7;               // hard grid limit
const COLS = 4;
const POINTS_PER_ROW = 5;
const FIRST_TALENT_LEVEL = 10;
const LS = 'talentlab2:';
const T_FIELDS = ['name', 'max', 'row', 'col', 'icon', 'desc', 'req', 'passive', 'effects'];
const S_FIELDS = ['name', 'icon', 'tab', 'talent', 'ranks', 'effects'];
const R_KEYS = ['rank', 'level', 'lines', 'desc'];
const ICON_RE = /^[a-z][a-z0-9]*_[a-z0-9_]+$/i;
// The export has no icons for the General tab; use the usual in-game ones.
const GENERAL_ICONS = {
  'Attack': 'inv_sword_04', 'Throw': 'ability_throw', 'Shoot': 'ability_shootwand', 'Shoot Wand': 'ability_shootwand',
  'Shoot Bow': 'inv_weapon_bow_08', 'Shoot Crossbow': 'inv_weapon_crossbow_02', 'Shoot Gun': 'inv_weapon_rifle_01',
  'Dual Wield': 'ability_dualwield', 'Armor Proficiency': 'inv_chest_plate01', 'Block': 'ability_defend',
  'Dodge': 'spell_nature_invisibilty', 'Parry': 'ability_parry', 'Languages': 'inv_misc_book_09',
};

// ---------------------------------------------------------------- state
const S = {
  classes: [],
  cls: null,
  raw: null, source: '',
  base: [], baseIdx: new Map(),          // talents
  trees: [],
  baseSpells: [], baseSpellIdx: new Map(), // abilities
  spells: [], spellTabs: [],
  ranks: new Map(),
  mode: 'build',
  sel: null,
  level: 60,
  undo: [], redo: [],
  classIcons: new Set(),
  pendingSnap: null,
  jsonCache: new Map(),
};

// ---------------------------------------------------------------- utils
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const clone = o => (o === undefined ? undefined : JSON.parse(JSON.stringify(o)));
const norm = v => (v === undefined || v === '' ? null : v);
const same = (a, b) => JSON.stringify(norm(a)) === JSON.stringify(norm(b));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const newUid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const isSpellUid = u => !!u && (u.startsWith('s:') || u.startsWith('sn'));
const oidTree = oid => +oid.slice(0, oid.indexOf(':'));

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

const b64u = buf => { let s = ''; const a = new Uint8Array(buf); for (let i = 0; i < a.length; i++) s += String.fromCharCode(a[i]); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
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

// ---------------------------------------------------------------- data: talents
function className(json) {
  const c = json?.class;
  if (typeof c === 'string') return c;
  return c?.name || c?.id || '';
}
function classKeyOf(json) { return className(json).toLowerCase(); }

function normalize(json) {
  const trees = json?.talents?.trees || json?.trees || [];
  return trees.map((t, ti) => ({
    name: t.name || `Tree ${ti + 1}`,
    icon: t.icon || null,
    talents: (t.talents || []).map(x => {
      const n = clone(x);
      n.uid = n.oid = `${ti}:${x.name}`;
      n.max = +n.max || 1;
      n.row = +n.row || 1;
      n.col = +n.col || 1;
      n.desc = Array.isArray(n.desc) ? n.desc.slice() : [n.desc || ''];
      return n;
    }),
  }));
}

// ---------------------------------------------------------------- data: abilities
// One entry per spell with every rank: { name, icon, tab, talent, ranks: [{ rank, level, lines, desc }] }
const topRank = s => s.ranks[s.ranks.length - 1] || { rank: '', level: null, lines: [], desc: '' };
const rankNum = r => parseInt(String(r).replace(/\D+/g, ''), 10) || 0;
const toLines = l => (l || []).map(p => Array.isArray(p) ? (p[1] ? `${p[0]} | ${p[1]}` : p[0]) : String(p)).filter(Boolean);

// Older saves/links kept only the top rank as rank/level/lines/desc on the spell itself.
function legacyRank(o) {
  return { rank: o.rank || '', level: o.level ?? null, lines: Array.isArray(o.lines) ? o.lines : [], desc: o.desc || '' };
}
function ensureRanks(sp) {
  if (!Array.isArray(sp.ranks) || !sp.ranks.length) sp.ranks = [legacyRank(sp)];
  for (const k of R_KEYS) delete sp[k];
  sp.ranks = sp.ranks.map(r => ({ rank: r.rank || '', level: r.level ?? null, lines: Array.isArray(r.lines) ? r.lines : [], desc: r.desc || '' }));
  return sp;
}

function normalizeSpells(json) {
  if (Array.isArray(json?._talentlab_spells)) {
    S.spellTabs = json._talentlab_spell_tabs || [];
    return json._talentlab_spells.map(sp => ensureRanks({ ...clone(sp), uid: 's:' + sp.name, oid: sp.name }));
  }
  const sb = json?.spellbook;
  if (!sb) { S.spellTabs = []; return []; }
  const cname = className(json);
  const sd = json.spell_desc || {};
  const tabs = (sb.tabs || []).map(t => ({ name: t.name, spells: t.spells || [] }));
  const fromTalent = new Set(sb.talents || []);
  const out = [], seen = new Set();
  tabs.forEach((tab, tabi) => {
    const byName = new Map();
    for (const entry of tab.spells) {
      const [name, rank = ''] = Array.isArray(entry) ? entry : [entry, ''];
      if (!byName.has(name)) byName.set(name, []);
      byName.get(name).push(rank || '');
    }
    for (const [name, rankList] of byName) {
      if (seen.has(name)) continue;
      seen.add(name);
      const sortedRanks = [...rankList].sort((a, b) => rankNum(a) - rankNum(b));
      const lvls = Array.isArray(sb.levels?.[name]) ? sb.levels[name] : [];
      const ranks = sortedRanks.map((rk, i) => {
        const info = sd[`${cname}|${name}|${rk}`] || {};
        const fromLv = parseInt(String(info.lv || '').replace(/\D+/g, ''), 10) || null;
        const level = lvls.length === sortedRanks.length ? lvls[i] : (fromLv ?? (i === sortedRanks.length - 1 && lvls.length ? lvls[lvls.length - 1] : null));
        return { rank: rk, level: level ?? null, lines: toLines(info.l), desc: info.d || '' };
      });
      out.push({
        uid: 's:' + name, oid: name, name, tab: tabi,
        icon: sb.icons?.[name] || GENERAL_ICONS[name] || FALLBACK_ICON,
        talent: fromTalent.has(name),
        ranks,
      });
    }
  });
  S.spellTabs = tabs.map(t => t.name);
  return out;
}

// ---------------------------------------------------------------- diff
function computeDiff() {
  const d = { trees: {}, t: {}, add: [], del: [], sp: {}, spadd: [], spdel: [] };
  S.trees.forEach((tree, ti) => {
    const b = S.base[ti];
    if (b && (tree.name !== b.name || tree.icon !== b.icon)) d.trees[ti] = { name: tree.name, icon: tree.icon };
  });
  const present = new Set();
  S.trees.forEach((tree, ti) => tree.talents.forEach(t => {
    if (t.oid && S.baseIdx.has(t.oid)) {
      present.add(t.oid);
      const b = S.baseIdx.get(t.oid);
      const ch = {};
      for (const f of T_FIELDS) if (!same(t[f], b[f])) ch[f] = norm(clone(t[f]));
      if (ti !== oidTree(t.oid)) ch.tree = ti;
      if (Object.keys(ch).length) d.t[t.oid] = ch;
    } else {
      const a = { tree: ti, uid: t.uid };
      for (const f of T_FIELDS) if (t[f] != null) a[f] = clone(t[f]);
      d.add.push(a);
    }
  }));
  for (const oid of S.baseIdx.keys()) if (!present.has(oid)) d.del.push(oid);

  const sPresent = new Set();
  S.spells.forEach(s => {
    if (s.oid && S.baseSpellIdx.has(s.oid)) {
      sPresent.add(s.oid);
      const b = S.baseSpellIdx.get(s.oid);
      const ch = {};
      for (const f of S_FIELDS) if (!same(s[f], b[f])) ch[f] = norm(clone(s[f]));
      if (Object.keys(ch).length) d.sp[s.oid] = ch;
    } else {
      const a = { uid: s.uid };
      for (const f of S_FIELDS) if (s[f] != null) a[f] = clone(s[f]);
      d.spadd.push(a);
    }
  });
  for (const oid of S.baseSpellIdx.keys()) if (!sPresent.has(oid)) d.spdel.push(oid);

  for (const k of Object.keys(d)) if (!Object.keys(d[k]).length) delete d[k];
  return d;
}

function applyDiff(base, d = {}) {
  const trees = base.map(t => ({ name: t.name, icon: t.icon, talents: [] }));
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
    n.oid = null; n.uid = a.uid || newUid('n');
    n.max = +n.max || 1; n.row = clamp(+n.row || 1, 1, ROWS); n.col = clamp(+n.col || 1, 1, COLS);
    if (!Array.isArray(n.desc)) n.desc = [n.desc || ''];
    (trees[a.tree] || trees[0])?.talents.push(n);
  });
  return trees;
}

function applySpellDiff(base, d = {}) {
  const del = new Set(d.spdel || []);
  const out = [];
  for (const b of base) {
    if (del.has(b.oid)) continue;
    const ch = clone(d.sp?.[b.oid] || {});
    const n = { ...clone(b) };
    for (const k of ['name', 'icon', 'tab', 'talent', 'ranks', 'effects']) if (k in ch && ch[k] !== null) n[k] = ch[k];
    if ('effects' in ch && ch.effects === null) delete n.effects;
    if (!('ranks' in ch) && R_KEYS.some(k => k in ch)) { // old single-rank edit: apply to the top rank
      const top = n.ranks[n.ranks.length - 1];
      for (const k of R_KEYS) if (k in ch) top[k] = ch[k] ?? (k === 'lines' ? [] : k === 'level' ? null : '');
    }
    out.push(ensureRanks(n));
  }
  for (const a of d.spadd || []) {
    const n = clone(a);
    n.oid = null; n.uid = a.uid || newUid('sn');
    n.tab = +n.tab || 0;
    out.push(ensureRanks(n));
  }
  return out;
}

function isEdited(t) {
  if (!t.oid || !S.baseIdx.has(t.oid)) return true;
  const b = S.baseIdx.get(t.oid);
  return T_FIELDS.some(f => !same(t[f], b[f])) || oidTree(t.oid) !== treeIndexOf(t.uid);
}
function spellEdited(s) {
  if (!s.oid || !S.baseSpellIdx.has(s.oid)) return true;
  const b = S.baseSpellIdx.get(s.oid);
  return S_FIELDS.some(f => !same(s[f], b[f]));
}

function findTalent(uid) {
  for (let ti = 0; ti < S.trees.length; ti++) {
    const t = S.trees[ti].talents.find(x => x.uid === uid);
    if (t) return { t, ti, tree: S.trees[ti] };
  }
  return null;
}
const findSpell = uid => S.spells.find(s => s.uid === uid) || null;
const treeIndexOf = uid => findTalent(uid)?.ti ?? -1;
const talentAt = (tree, row, col, exceptUid) => tree.talents.find(t => t.row === row && t.col === col && t.uid !== exceptUid);
const byName = (tree, name) => name ? tree.talents.find(t => t.name === name) : null;

function gridSize() {
  let rows = ROWS, cols = COLS;
  for (const tree of S.trees) for (const t of tree.talents) { rows = Math.max(rows, t.row); cols = Math.max(cols, t.col); }
  return { rows, cols };
}

function collectIcons(json, set) {
  const walk = o => {
    if (typeof o === 'string') { if (o.length < 80 && ICON_RE.test(o) && !o.includes(' ')) set.add(o.toLowerCase()); }
    else if (Array.isArray(o)) o.forEach(walk);
    else if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (k !== 'spell_desc' && k !== '_readme') walk(v); }
  };
  walk(json);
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

// ---------------------------------------------------------------- persistence + undo
function saveEdits() {
  if (!S.cls) return;
  scheduleLiveSync();
  const d = computeDiff();
  if (Object.keys(d).length) store.set('edits:' + S.cls.id, d); else store.del('edits:' + S.cls.id);
}
function saveBuild() {
  if (!S.cls) return;
  scheduleLiveSync();
  store.set('build:' + S.cls.id, encodeBuild());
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
  const d = JSON.parse(snap);
  S.trees = applyDiff(S.base, d);
  S.spells = applySpellDiff(S.baseSpells, d);
  decodeBuild(build);
  if (S.sel && !findTalent(S.sel) && !findSpell(S.sel)) S.sel = null;
  afterEdit(true);
}
function undo() { if (!S.undo.length) return; S.redo.push(snapshot()); restore(S.undo.pop()); toast('Undone'); }
function redo() { if (!S.redo.length) return; S.undo.push(snapshot()); restore(S.redo.pop()); toast('Redone'); }
function updateUndoButtons() { $('#btnUndo').disabled = !S.undo.length; $('#btnRedo').disabled = !S.redo.length; }

function edit(fn, { editor = true } = {}) { pushUndo(); fn(); afterEdit(editor); }
function afterEdit(rerenderEditor = true) {
  prune();
  saveEdits(); saveBuild();
  renderTrees();
  renderSpells();
  if (rerenderEditor) renderEditor();
  renderChanges();
  updateUndoButtons();
}
function flushPending() { if (S.pendingSnap) { pushUndo(S.pendingSnap); S.pendingSnap = null; } }

// ---------------------------------------------------------------- class loading
async function loadClasses() {
  try { S.classes = await fetchJson('data/classes.json'); }
  catch (e) {
    showNotice(`<h2>Can't load data/classes.json</h2><p>${esc(e.message)}</p>
      <p>If you opened <code>index.html</code> straight from disk, browsers block loading the data files.
      Run a local server instead (<code>npx serve</code> or <code>python -m http.server</code>), or open the GitHub Pages site.</p>`);
    return false;
  }
  renderClassBar();
  return true;
}

// Order: imported file (browser only) → data/<id>.json in the repo → live talentsforever.com export.
async function getClassJson(id) {
  if (S.jsonCache.has(id)) return S.jsonCache.get(id);
  let res;
  const custom = store.get('base:' + id);
  if (custom) res = { json: custom, source: 'imported file' };
  else {
    try { res = { json: await fetchJson(`data/${id}.json`), source: 'repo snapshot' }; }
    catch {
      try { res = { json: await fetchJson(REMOTE_EXPORT(id)), source: 'talentsforever.com (live)' }; }
      catch (e) { res = { json: null, error: e }; }
    }
  }
  if (res.json) S.jsonCache.set(id, res);
  return res;
}

// Live game changes not yet in talentsforever's data (data/hotfixes.json). A patch only applies
// while the data still has the old value, so it stops by itself once talentsforever updates.
let hotfixesPromise = null;
async function applyHotfixes(cls) {
  if (!hotfixesPromise) hotfixesPromise = fetchJson('data/hotfixes.json').catch(() => ({ patches: [] }));
  const hf = await hotfixesPromise;
  let applied = 0;
  for (const p of hf.patches || []) {
    if (p.class !== cls) continue;
    const talents = S.base.flatMap(t => t.talents).filter(t => t.name === p.name);
    const spell = S.baseSpells.find(sp => sp.name === p.name);
    if (p.type === 'talent') {
      for (const t of talents) {
        if (Object.entries(p.when || {}).every(([k, v]) => same(t[k], v))) { Object.assign(t, clone(p.set)); applied++; }
      }
    } else if (p.type === 'text') {
      let hit = false;
      for (const t of talents) t.desc = t.desc.map(d => d.includes(p.find) ? (hit = true, d.split(p.find).join(p.replace)) : d);
      if (spell) for (const r of spell.ranks) if (r.desc.includes(p.find)) { r.desc = r.desc.split(p.find).join(p.replace); hit = true; }
      if (hit) applied++;
    } else if (p.type === 'lines' && spell) {
      let hit = false;
      for (const r of spell.ranks) r.lines = r.lines.map(l => l.includes(p.find) ? (hit = true, l.split(p.find).join(p.replace)) : l);
      if (hit) applied++;
    }
  }
  return applied ? (hf.label || 'recent hotfixes') : '';
}

async function selectClass(id, opts = {}) {
  suppressLive = true;
  try { await selectClassInner(id, opts); } finally { suppressLive = false; }
}
async function selectClassInner(id, { build = null, diff = null } = {}) {
  const meta = S.classes.find(c => c.id === id) || { id, name: id };
  S.cls = meta;
  store.set('lastClass', id);
  document.title = meta.id === 'example' ? 'WoW Forever Talent Lab — Talent Calculator & Theorycrafting' : `${meta.name} Talents — WoW Forever Talent Lab`;
  renderClassBar();
  const { json, error, source } = await getClassJson(id);
  if (S.cls !== meta) return; // user clicked another class meanwhile
  if (!json) {
    S.trees = []; S.base = []; S.spells = []; S.baseSpells = []; S.raw = null;
    renderAll();
    showNotice(`<h2>Couldn't load ${esc(meta.name)}</h2>
      <p>No <code>data/${esc(id)}.json</code> in the repo, and loading the class data online failed (${esc(error?.message || 'unknown error')}).</p>
      <p>Check your connection and reload, or use More → Import class JSON.</p>`);
    return;
  }
  hideNotice();
  S.raw = json; S.source = source;
  S.base = normalize(json);
  S.baseIdx = new Map(S.base.flatMap(t => t.talents.map(x => [x.oid, x])));
  S.baseSpells = normalizeSpells(json);
  S.baseSpellIdx = new Map(S.baseSpells.map(s => [s.oid, s]));
  S.hotfixNote = await applyHotfixes(id);
  const d = diff || store.get('edits:' + id) || {};
  S.trees = applyDiff(S.base, d);
  S.spells = applySpellDiff(S.baseSpells, d);
  S.classIcons = new Set(); collectIcons(json, S.classIcons);
  S.undo = []; S.redo = []; S.sel = null;
  decodeBuild(build ?? store.get('build:' + id, ''));
  if (diff) saveEdits();
  saveBuild();
  renderAll();
}

// ---------------------------------------------------------------- rendering
function renderAll() {
  document.body.classList.toggle('mode-edit', S.mode === 'edit');
  $('#modeBuild').classList.toggle('active', S.mode === 'build');
  $('#modeEdit').classList.toggle('active', S.mode === 'edit');
  $('#editHint').hidden = S.mode !== 'edit';
  renderTrees();
  renderSpells();
  renderEditor();
  renderChanges();
  updateUndoButtons();
}

function renderClassBar() {
  $('#classBar').replaceChildren(...S.classes.map(c => h('button', {
    class: 'class-btn' + (S.cls?.id === c.id ? ' active' : ''),
    style: { '--cc': c.color || '' },
    title: c.name,
    onclick: () => { if (S.cls?.id !== c.id) selectClass(c.id); },
  }, iconImg(c.icon || 'classicon_' + c.id), c.name)));
}

function updateStats() {
  const spent = totalSpent(), left = pointCap() - spent;
  const pl = $('#pointsLeft');
  pl.textContent = left; pl.classList.toggle('over', left < 0);
  $('#levelNeeded').textContent = spent ? spent + FIRST_TALENT_LEVEL - 1 : '–';
  $('#split').textContent = S.trees.map(treeSpent).join('/') || '0/0/0';
}

function renderTrees() {
  const wrap = $('#trees');
  document.body.classList.toggle('has-sel', !!S.sel && !isSpellUid(S.sel));
  const { rows, cols } = gridSize();
  wrap.style.setProperty('--rows', rows);
  wrap.style.setProperty('--cols', cols);
  wrap.replaceChildren(...S.trees.map((tree, ti) => renderTree(tree, ti, rows, cols)));
  updateStats();
  requestAnimationFrame(drawArrows);
}

function renderTree(tree, ti, rows, cols) {
  const editing = S.mode === 'edit';
  const head = h('div', { class: 'tree-head' },
    iconImg(tree.icon, editing ? { title: 'Change tree icon', class: 'clickable', onclick: () => pickIcon(tree.icon, ic => edit(() => { tree.icon = ic; }, { editor: false })) } : {}),
    editing
      ? h('input', {
          class: 'tree-name-input', value: tree.name,
          onfocus: () => (S.pendingSnap = snapshot()),
          oninput: e => { flushPending(); tree.name = e.target.value; saveEdits(); renderChanges(); },
        })
      : h('span', { class: 'tree-name' }, tree.name),
    h('span', { class: 'tree-pts' }, String(treeSpent(tree))),
    !editing ? h('button', {
      class: 'tree-reset', title: 'Reset this tree',
      onclick: () => { tree.talents.forEach(t => S.ranks.delete(t.uid)); saveBuild(); renderTrees(); },
    }, '↺') : null,
  );

  const grid = h('div', { class: 'grid', 'data-tree': ti });
  grid.innerHTML = '<svg class="arrows" xmlns="http://www.w3.org/2000/svg"></svg>';
  const seen = new Set();
  for (let r = 1; r <= rows; r++) for (let c = 1; c <= cols; c++) {
    const here = tree.talents.filter(t => t.row === r && t.col === c);
    if (!here.length) { grid.append(renderEmpty(ti, r, c, r > ROWS || c > COLS)); continue; }
    here.forEach((t, k) => { grid.append(renderTalent(tree, ti, t, k > 0)); seen.add(t.uid); });
  }
  tree.talents.filter(t => !seen.has(t.uid)).forEach(t => grid.append(renderTalent(tree, ti, t, true)));

  const sec = h('section', { class: 'tree', 'data-tree': ti }, head, grid);
  if (tree.icon) sec.style.setProperty('--tree-bg', `url("${iconUrl(tree.icon)}")`);
  return sec;
}

function renderEmpty(ti, row, col, outside) {
  const s = h('div', { class: 'slot empty' + (outside ? ' outside' : ''), 'data-tree': ti, 'data-row': row, 'data-col': col, style: { gridRow: row, gridColumn: col } });
  // Faded icon of the talent that sat here in the original data
  const orig = S.base[ti]?.talents.find(t => t.row === row && t.col === col);
  if (orig) {
    s.classList.add('ghost');
    s.append(iconImg(orig.icon, { class: 'ghost-icon' }));
    const where = findTalent(orig.oid);
    s.title = `Originally: ${orig.name}` + (where ? ` (now at row ${where.t.row}, column ${where.t.col}${where.ti !== ti ? ' in ' + where.tree.name : ''})` : ' (removed)');
  }
  if (S.mode === 'edit' && !outside) {
    s.addEventListener('click', () => {
      if (S.sel && !isSpellUid(S.sel)) moveTalent(S.sel, ti, row, col);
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
  const b = h('button', {
    class: ['slot', 'talent', state, isEdited(t) && 'edited', !t.oid && 'new-talent', S.sel === t.uid && 'selected', collide && 'collide'].filter(Boolean).join(' '),
    style: { gridRow: t.row, gridColumn: t.col },
    'data-uid': t.uid,
    draggable: S.mode === 'edit',
    'aria-label': `${t.name} ${rank(t)}/${t.max}`,
  },
    iconImg(t.icon),
    h('span', { class: 'rank' }, `${rank(t)}/${t.max}`),
    h('span', { class: 'badge-edited', title: t.oid ? 'Edited' : 'New talent' }),
  );
  b.addEventListener('mouseenter', e => showTalentTip(t, e.currentTarget));
  b.addEventListener('mouseleave', hideTooltip);

  if (S.mode === 'build') {
    b.addEventListener('click', e => (e.shiftKey ? removePoint(tree, t) : addPoint(tree, t)));
    b.addEventListener('contextmenu', e => { e.preventDefault(); removePoint(tree, t); });
    let timer;
    b.addEventListener('touchstart', () => { timer = setTimeout(() => { b.dataset.held = 1; showTalentTip(t, b); }, 450); }, { passive: true });
    b.addEventListener('touchend', e => { clearTimeout(timer); if (b.dataset.held) { e.preventDefault(); delete b.dataset.held; } });
  } else {
    b.addEventListener('click', e => {
      if ((e.altKey || e.ctrlKey || e.metaKey) && S.sel && S.sel !== t.uid && findTalent(S.sel)) return moveTalent(S.sel, ti, t.row, t.col);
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
    if (uid && !isSpellUid(uid)) moveTalent(uid, ti, row, col);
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
    const ti = grid.dataset.tree;
    const tree = S.trees[+ti];
    const svg = $('svg.arrows', grid);
    if (!tree || !svg) return;
    let paths = '';
    for (const t of tree.talents) {
      const r = byName(tree, t.req);
      if (!r) continue;
      const x1 = cx(r.col), y1 = cy(r.row), x2 = cx(t.col), y2 = cy(t.row);
      const down = y2 > y1, right = x2 > x1;
      let d;
      if (r.col === t.col) d = `M${x1},${y1 + (down ? half : -half)} L${x2},${y2 + (down ? -half - 4 : half + 4)}`;
      else if (r.row === t.row) d = `M${x1 + (right ? half : -half)},${y1} L${x2 + (right ? -half - 4 : half + 4)},${y2}`;
      else d = `M${x1 + (right ? half : -half)},${y1} L${x2},${y1} L${x2},${y2 + (down ? -half - 4 : half + 4)}`;
      const cls = S.mode === 'edit' ? 'edit' : (rank(r) >= r.max ? 'ok' : 'off');
      paths += `<path class="${cls}" d="${d}" marker-end="url(#ah-${cls}-${ti})"/>`;
    }
    const marker = (id, color) => `<marker id="ah-${id}-${ti}" viewBox="0 0 10 10" refX="5" refY="5" markerWidth="4" markerHeight="4" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${color}"/></marker>`;
    svg.innerHTML = `<defs>${marker('off', '#6b6b6b')}${marker('ok', '#f2c94c')}${marker('edit', '#c77dff')}</defs>${paths}`;
  });
}

// ---------------------------------------------------------------- abilities
function renderSpells() {
  renderEffects();
  const sec = $('#abilities');
  if (!S.spells.length && !S.baseSpells.length) { sec.hidden = true; return; }
  sec.hidden = false;
  const editing = S.mode === 'edit';
  const tabs = S.spellTabs.length ? S.spellTabs : ['Abilities'];
  const collapsed = new Set(store.get('collapsed:' + S.cls.id, []));
  const toggle = name => {
    collapsed.has(name) ? collapsed.delete(name) : collapsed.add(name);
    store.set('collapsed:' + S.cls.id, [...collapsed]);
    renderSpells();
  };
  const cols = tabs.map((name, tabi) => {
    const lvl = sp => sp.ranks[0]?.level ?? 99;
    const list = S.spells.filter(s => (s.tab ?? 0) === tabi).sort((a, b) => lvl(a) - lvl(b) || a.name.localeCompare(b.name));
    const shut = collapsed.has(name);
    const changed = list.filter(spellEdited).length;
    return h('div', { class: 'ab-col' + (shut ? ' shut' : '') },
      h('button', { class: 'ab-head', title: shut ? 'Show' : 'Hide', onclick: () => toggle(name) },
        h('span', { class: 'ab-caret' }, shut ? '▸' : '▾'), name,
        h('span', { class: 'ab-count' }, String(list.length)),
        changed ? h('span', { class: 'ab-changed', title: `${changed} changed` }, `● ${changed}`) : null),
      shut ? null : h('div', { class: 'ab-list' }, ...list.map(renderSpellCard)),
      editing && !shut ? h('button', { class: 'ab-add', onclick: () => createSpell(tabi) }, '+ Add ability') : null,
    );
  });
  $('#abilityCols').replaceChildren(...cols);
}

function renderSpellCard(s) {
  const card = h('button', {
    class: ['ab-card', spellEdited(s) && 'edited', !s.oid && 'new-talent', S.sel === s.uid && 'selected'].filter(Boolean).join(' '),
    'data-uid': s.uid,
  },
    h('span', { class: 'ab-icon' }, iconImg(s.icon), h('span', { class: 'badge-edited' })),
    h('span', { class: 'ab-text' },
      h('span', { class: 'ab-name' }, s.name, s.talent ? h('span', { class: 'ab-tag' }, 'talent') : null),
      h('span', { class: 'ab-meta' }, [topRank(s).rank, s.ranks.length > 1 ? `${s.ranks.length} ranks` : null,
        s.ranks[0]?.level ? `Lv ${s.ranks[0].level}${s.ranks.length > 1 && topRank(s).level ? '–' + topRank(s).level : ''}` : null].filter(Boolean).join(' · ') || ' '),
      topRank(s).desc ? h('span', { class: 'ab-desc' }, topRank(s).desc) : null,
    ),
  );
  card.addEventListener('mouseenter', () => showSpellTip(s, card));
  card.addEventListener('mouseleave', hideTooltip);
  card.addEventListener('click', () => {
    if (S.mode !== 'edit') setMode('edit');
    select(S.sel === s.uid ? null : s.uid);
  });
  return card;
}

function createSpell(tab) {
  const s = { uid: newUid('sn'), oid: null, name: 'New Ability', icon: FALLBACK_ICON, tab, talent: false,
    ranks: [{ rank: 'Rank 1', level: 10, lines: ['50 Mana | 30 yd range', 'Instant'], desc: 'Describe what this ability does.' }] };
  edit(() => { S.spells.push(s); S.sel = s.uid; });
  setTimeout(() => { const n = $('#ed-name'); n?.focus(); n?.select(); }, 0);
}
function deleteSpell(uid) {
  const s = findSpell(uid);
  if (!s) return;
  edit(() => { S.spells.splice(S.spells.indexOf(s), 1); S.sel = null; });
  toast(`Deleted ${s.name} — Ctrl+Z to undo`);
}
// Talent -> baseline ability; a blank talent takes its slot (anything that required it now requires the blank).
function talentToBaseline(uid) {
  const f = findTalent(uid);
  if (!f) return;
  const { t, tree, ti } = f;
  const tabi = Math.max(0, S.spellTabs.indexOf(tree.name));
  const blank = { uid: newUid('n'), oid: null, name: 'New Talent', max: 1, row: t.row, col: t.col, icon: FALLBACK_ICON, desc: ['Describe what this talent does.'], passive: true, req: t.req || null };
  edit(() => {
    const existing = S.spells.find(s => s.name === t.name);
    if (existing) { existing.talent = false; existing.icon = t.icon; topRank(existing).desc = t.desc[t.desc.length - 1] || topRank(existing).desc; }
    else S.spells.push({
      uid: newUid('sn'), oid: null, name: t.name, icon: t.icon, tab: tabi, talent: false,
      ranks: [{ rank: '', level: null, lines: t.passive === false ? ['Instant'] : ['Passive'], desc: t.desc[t.desc.length - 1] || '' }],
    });
    tree.talents.splice(tree.talents.indexOf(t), 1);
    tree.talents.forEach(o => { if (o.req === t.name) o.req = blank.name; });
    S.ranks.delete(uid);
    tree.talents.push(blank);
    S.sel = blank.uid;
  });
  toast(`${t.name} is now a baseline ability. Fill in the new talent in its slot.`, 3500);
  setTimeout(() => { const n = $('#ed-name'); n?.focus(); n?.select(); }, 0);
}

// Ability -> talent in the matching tree's first free slot.
function spellToTalent(uid) {
  const s = findSpell(uid);
  if (!s) return;
  let ti = S.trees.findIndex(t => t.name === S.spellTabs[s.tab]);
  if (ti < 0) ti = 0;
  const tree = S.trees[ti];
  if (!tree) return;
  if (tree.talents.some(t => t.name === s.name)) return toast(`${tree.name} already has a talent called ${s.name}`);
  const spot = freeSlot(tree);
  if (!spot) return toast(`${tree.name} is full (7 × 4)`);
  const t = { uid: newUid('n'), oid: null, name: s.name, max: 1, row: spot.r, col: spot.c, icon: s.icon, desc: [topRank(s).desc || ''], passive: false };
  edit(() => { s.talent = true; tree.talents.push(t); S.sel = t.uid; });
  toast(`${s.name} added to ${tree.name} at row ${spot.r}, column ${spot.c}. Drag it where you want it.`, 3500);
}

// Put a removed talentsforever talent back: its original tree and slot, or the first free slot there.
function restoreTalent(oid) {
  const b = S.baseIdx.get(oid);
  if (!b || findTalent(oid)) return;
  const ti = oidTree(oid);
  const tree = S.trees[ti];
  let row = b.row, col = b.col;
  if (talentAt(tree, row, col)) {
    const spot = freeSlot(tree, b.row);
    if (!spot) return toast(`${tree.name} is full — free a slot first`);
    row = spot.r; col = spot.c;
  }
  edit(() => { tree.talents.push({ ...clone(b), row, col }); });
  toast(row === b.row && col === b.col ? `Restored ${b.name}` : `Restored ${b.name} at row ${row}, column ${col} (its old slot is taken)`, 3000);
}
function restoreSpell(oid) {
  const b = S.baseSpellIdx.get(oid);
  if (!b || S.spells.some(s => s.oid === oid)) return;
  edit(() => { S.spells.push(clone(b)); });
  toast(`Restored ${b.name}`);
}
function restoreAll() {
  const d = computeDiff();
  const tal = d.del || [], sp = d.spdel || [];
  if (!tal.length && !sp.length) return;
  const skipped = [];
  edit(() => {
    for (const oid of tal) {
      const b = S.baseIdx.get(oid), tree = S.trees[oidTree(oid)];
      let row = b.row, col = b.col;
      if (talentAt(tree, row, col)) { const spot = freeSlot(tree, b.row); if (!spot) { skipped.push(b.name); continue; } row = spot.r; col = spot.c; }
      tree.talents.push({ ...clone(b), row, col });
    }
    for (const oid of sp) S.spells.push(clone(S.baseSpellIdx.get(oid)));
  });
  toast(skipped.length ? `Restored all except ${skipped.join(', ')} (tree full)` : 'Restored everything you removed', 3000);
}
function revertTree(ti) {
  const b = S.base[ti];
  if (!b) return;
  edit(() => { S.trees[ti].name = b.name; S.trees[ti].icon = b.icon; }, { editor: false });
}

// Original texts fitted to the current number of ranks (extra ranks repeat the last original text)
function fitDescs(orig, n) {
  const out = orig.slice(0, n);
  while (out.length < n) out.push(orig[orig.length - 1] ?? '');
  return out;
}
function revertTalentText(uid) {
  const f = findTalent(uid);
  const b = f?.t.oid && S.baseIdx.get(f.t.oid);
  if (!b) return;
  edit(() => {
    f.t.desc = fitDescs(b.desc, f.t.max);
    const sp = linkedSpell(f.t), bsp = sp?.oid && S.baseSpellIdx.get(sp.oid);
    if (bsp) sp.ranks = sp.ranks.map((r, i) => ({ ...r, desc: fitDescs(bsp.ranks.map(x => x.desc), sp.ranks.length)[i] }));
    else syncToSpell(f.t, sp, 'desc');
  });
  toast('Original text restored');
}
function revertSpellText(uid) {
  const s = findSpell(uid);
  const b = s?.oid && S.baseSpellIdx.get(s.oid);
  if (!b) return;
  edit(() => {
    const orig = fitDescs(b.ranks.map(r => r.desc), s.ranks.length);
    s.ranks = s.ranks.map((r, i) => ({ ...r, desc: orig[i] }));
    syncToTalent(s, linkedTalent(s), 'desc');
  });
  toast('Original text restored');
}

function revertSpell(uid) {
  const s = findSpell(uid);
  const b = s?.oid && S.baseSpellIdx.get(s.oid);
  if (!b) return;
  edit(() => { for (const f of S_FIELDS) s[f] = clone(b[f]); });
}

// ---------------------------------------------------------------- tooltips
function placeTip(anchor) {
  const tip = $('#tooltip');
  tip.hidden = false;
  const a = anchor.getBoundingClientRect();
  const tr = tip.getBoundingClientRect();
  let x = a.right + 10, y = a.top;
  if (x + tr.width > innerWidth - 8) x = a.left - tr.width - 10;
  if (y + tr.height > innerHeight - 8) y = innerHeight - tr.height - 8;
  tip.style.left = Math.max(8, x) + 'px';
  tip.style.top = Math.max(8, y) + 'px';
}

function showTalentTip(t, anchor) {
  const f = findTalent(t.uid);
  if (!f) return;
  const { tree } = f;
  const r = rank(t);
  const L = [];
  L.push(`<div class="tt-name">${esc(t.name)}</div>`);
  L.push(`<div class="tt-rank">Rank ${r}/${t.max}${t.passive === false ? ' · Active ability' : ''}</div>`);
  if (S.mode === 'build') {
    if (treeSpent(tree) < rowNeed(t.row) && r < t.max) L.push(`<div class="tt-req">Requires ${rowNeed(t.row)} points in ${esc(tree.name)}</div>`);
    const req = byName(tree, t.req);
    if (req && rank(req) < req.max) L.push(`<div class="tt-req">Requires ${req.max} point${req.max > 1 ? 's' : ''} in ${esc(req.name)}</div>`);
  } else if (t.req) L.push(`<div class="tt-rank">Requires: ${esc(t.req)}</div>`);
  L.push(`<div class="tt-desc">${esc(t.desc[Math.max(0, r - 1)] ?? '')}</div>`);
  if (r > 0 && r < t.max) L.push(`<div class="tt-next">Next rank:</div><div class="tt-desc">${esc(t.desc[r] ?? '')}</div>`);
  if (S.mode === 'build') {
    if (canAdd(tree, t)) L.push('<div class="tt-hint">Click to learn</div>');
    if (r && canRemove(tree, t)) L.push('<div class="tt-hint" style="color:#aaa">Right-click to unlearn</div>');
  }
  if (t.effects?.length) L.push(effectsTipHtml(t.effects));
  if (isEdited(t)) L.push(`<div class="tt-edited">${t.oid ? '● Changed from the original' : '● New talent'}</div>`);
  $('#tooltip').innerHTML = L.join('');
  placeTip(anchor);
}

function showSpellTip(s, anchor) {
  const L = [];
  const tr = topRank(s);
  L.push(`<div class="tt-row"><span class="tt-name">${esc(s.name)}</span><span class="tt-rank">${esc(tr.rank || '')}</span></div>`);
  for (const line of tr.lines || []) {
    const [l, r] = String(line).split(' | ');
    L.push(`<div class="tt-row"><span>${esc(l)}</span><span>${esc(r || '')}</span></div>`);
  }
  if (tr.desc) L.push(`<div class="tt-desc">${esc(tr.desc)}</div>`);
  if (s.ranks.length > 1) L.push(`<div class="tt-rank">${s.ranks.length} ranks, learned at level ${s.ranks.map(r => r.level ?? '?').join(', ')}</div>`);
  else if (tr.level) L.push(`<div class="tt-rank">Learned at level ${esc(tr.level)}</div>`);
  if (s.talent) L.push('<div class="tt-rank">Comes from a talent</div>');
  if (s.effects?.length) L.push(effectsTipHtml(s.effects));
  if (spellEdited(s)) L.push(`<div class="tt-edited">${s.oid ? '● Changed from the original' : '● New ability'}</div>`);
  if (S.mode === 'build') L.push('<div class="tt-hint" style="color:#aaa">Click to edit</div>');
  $('#tooltip').innerHTML = L.join('');
  placeTip(anchor);
}
function hideTooltip() { $('#tooltip').hidden = true; }

// ---------------------------------------------------------------- build actions
function refreshTip(t) { const n = $(`.talent[data-uid="${CSS.escape(t.uid)}"]`); if (n) showTalentTip(t, n); }
function addPoint(tree, t) {
  if (!canAdd(tree, t)) return;
  S.ranks.set(t.uid, rank(t) + 1);
  saveBuild(); renderTrees(); refreshTip(t);
}
function removePoint(tree, t) {
  if (!canRemove(tree, t)) return;
  const r = rank(t) - 1;
  if (r) S.ranks.set(t.uid, r); else S.ranks.delete(t.uid);
  saveBuild(); renderTrees(); refreshTip(t);
}

// ---------------------------------------------------------------- talent edit actions
function select(uid) {
  S.sel = uid;
  hideTooltip();
  renderTrees();
  renderSpells();
  renderEditor();
  if (uid) {
    const ed = $('#editor');
    if (ed.getBoundingClientRect().top > innerHeight || ed.getBoundingClientRect().bottom < 0) ed.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
}

function moveTalent(uid, ti, row, col) {
  const f = findTalent(uid);
  if (!f) return;
  if (row < 1 || row > ROWS || col < 1 || col > COLS) return toast(`Talent grid is ${ROWS} rows × ${COLS} columns`);
  const { t, ti: fromTi } = f;
  if (fromTi === ti && t.row === row && t.col === col) return;
  edit(() => {
    const occupant = talentAt(S.trees[ti], row, col, uid);
    if (occupant) {
      if (fromTi !== ti) moveBetweenTrees(occupant, ti, fromTi);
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
  if (t.req && !byName(dst, t.req)) t.req = null;
  src.talents.forEach(o => { if (o.req === t.name) o.req = null; });
}

function nudge(dr, dc) {
  const f = findTalent(S.sel);
  if (!f) return;
  const row = f.t.row + dr, col = f.t.col + dc;
  if (row < 1 || row > ROWS || col < 1 || col > COLS) return;
  moveTalent(S.sel, f.ti, row, col);
}

function freeSlot(tree, fromRow = 1) {
  for (let r = fromRow; r <= ROWS; r++) for (let c = 1; c <= COLS; c++) if (!talentAt(tree, r, c)) return { r, c };
  for (let r = 1; r < fromRow; r++) for (let c = 1; c <= COLS; c++) if (!talentAt(tree, r, c)) return { r, c };
  return null;
}

function createTalent(ti, row, col) {
  const t = { uid: newUid('n'), oid: null, name: 'New Talent', max: 1, row, col, icon: FALLBACK_ICON, desc: ['Describe what this talent does.'], passive: true };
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
  const spot = freeSlot(f.tree, f.t.row);
  if (!spot) return toast('This tree is full (7 × 4)');
  const n = { ...clone(f.t), uid: newUid('n'), oid: null, name: f.t.name + ' (copy)', row: spot.r, col: spot.c, req: null };
  edit(() => { f.tree.talents.push(n); S.sel = n.uid; });
}

function revertTalent(uid) {
  const f = findTalent(uid);
  if (!f?.t.oid || !S.baseIdx.has(f.t.oid)) return;
  const b = S.baseIdx.get(f.t.oid);
  const bti = oidTree(f.t.oid);
  edit(() => {
    for (const k of T_FIELDS) f.t[k] = clone(b[k]);
    if (f.ti !== bti) moveBetweenTrees(f.t, f.ti, bti);
    // the text is shared with a same-named ability: put its rank texts back too
    const sp = linkedSpell(f.t), bsp = sp?.oid && S.baseSpellIdx.get(sp.oid);
    if (bsp) sp.ranks = sp.ranks.map((r, i) => ({ ...r, desc: bsp.ranks[i]?.desc ?? r.desc }));
    const occ = talentAt(S.trees[bti], f.t.row, f.t.col, uid);
    if (occ) { const spot = freeSlot(S.trees[bti]); if (spot) { occ.row = spot.r; occ.col = spot.c; } }
  });
}

// A talent and an ability with the same name are the same spell: name, icon and description stay in sync.
const linkedSpell = t => (t?.name ? S.spells.find(s => s.name === t.name) : null) || null;
function linkedTalent(s) {
  if (!s?.name) return null;
  for (const tree of S.trees) { const t = tree.talents.find(x => x.name === s.name); if (t) return t; }
  return null;
}
// ---------------------------------------------------------------- buffs & debuffs
// effect: { name, kind, icon, duration (sec), stacks, dispel, desc }
const EFFECT_KINDS = [
  ['debuff', 'Debuff on target'], ['buff', 'Buff on you'], ['party', 'Buff on party/raid'],
  ['self-debuff', 'Debuff on you'], ['aoe', 'Area effect'],
];
const DISPELS = ['', 'Magic', 'Curse', 'Poison', 'Disease', 'Enrage'];
const kindName = k => (EFFECT_KINDS.find(x => x[0] === k) || [k, k])[1];
const fmtDur = d => !d ? '' : d >= 3600 && d % 3600 === 0 ? `${d / 3600} hr` : d >= 60 && d % 60 === 0 ? `${d / 60} min` : `${d} sec`;
function effectMeta(e) {
  return [kindName(e.kind), fmtDur(+e.duration), +e.stacks > 1 ? `stacks to ${e.stacks}` : '', e.dispel ? `${e.dispel}` : ''].filter(Boolean).join(' · ');
}
function effectsTipHtml(list) {
  if (!list?.length) return '';
  return '<div class="tt-effects">' + list.map(e =>
    `<div class="tt-eff tt-eff-${esc(e.kind)}"><img src="${esc(iconUrl(e.icon))}" alt=""><div><div class="tt-eff-name">${esc(e.name || 'Effect')}</div>` +
    `<div class="tt-eff-meta">${esc(effectMeta(e))}</div>${e.desc ? `<div class="tt-eff-desc">${esc(e.desc)}</div>` : ''}</div></div>`).join('') + '</div>';
}
function describeEffects(before = [], after = []) {
  const bn = new Map(before.map(e => [e.name, e])), an = new Map(after.map(e => [e.name, e]));
  const out = [];
  for (const [n] of an) if (!bn.has(n)) out.push(`+ <b>${esc(n || 'effect')}</b>`);
  for (const [n] of bn) if (!an.has(n)) out.push(`− ${esc(n || 'effect')}`);
  for (const [n, e] of an) if (bn.has(n) && !same(e, bn.get(n))) out.push(`${esc(n)} changed`);
  return out.length ? 'buffs/debuffs: ' + out.join(', ') : '';
}

// Editor section: list of effects with add / remove; typing is live, the rest is one undo step each.
function effectsEditor(obj, onFocus, after) {
  const list = clone(obj.effects || []);
  const save = (structural) => {
    const fn = () => { if (list.length) obj.effects = clone(list); else delete obj.effects; after(); };
    if (structural) edit(fn);
    else { flushPending(); fn(); saveEdits(); renderTrees(); renderSpells(); renderChanges(); }
  };
  const row = (e, i) => {
    const inp = (key, attrs) => h('input', { onfocus: onFocus, value: e[key] ?? '', oninput: ev => { e[key] = attrs?.type === 'number' ? (ev.target.value === '' ? null : +ev.target.value) : ev.target.value; save(false); }, ...attrs });
    const sel = (key, opts) => h('select', { onfocus: onFocus, onchange: ev => { e[key] = ev.target.value; save(true); } },
      ...opts.map(([v, n]) => h('option', { value: v, selected: (e[key] || '') === v }, n)));
    return h('div', { class: 'eff-row eff-' + e.kind },
      h('div', { class: 'eff-top' },
        h('button', { class: 'eff-icon', title: 'Choose icon', onclick: () => pickIcon(e.icon, ic => { e.icon = ic; save(true); }) }, iconImg(e.icon)),
        inp('name', { placeholder: 'Name, e.g. Mortal Wound', class: 'eff-name' }),
        h('button', { class: 'small-btn rk-del', title: 'Remove', onclick: () => { list.splice(i, 1); save(true); } }, '✕')),
      h('div', { class: 'eff-grid' },
        h('label', {}, 'Type', sel('kind', EFFECT_KINDS)),
        h('label', {}, 'Duration (sec)', inp('duration', { type: 'number', min: 0, step: 'any', placeholder: '–' })),
        h('label', {}, 'Stacks', inp('stacks', { type: 'number', min: 1, step: 1, placeholder: '1' })),
        h('label', {}, 'Dispel', sel('dispel', DISPELS.map(d => [d, d || 'None'])))),
      h('textarea', { onfocus: onFocus, rows: 2, placeholder: 'What it does, e.g. Healing received reduced by 50%.', value: e.desc || '', oninput: ev => { e.desc = ev.target.value; save(false); } }),
    );
  };
  return h('div', { class: 'ed-section' },
    h('div', { class: 'ed-section-title' }, `Buffs & debuffs (${list.length})`,
      h('button', { class: 'small-btn', onclick: () => {
        list.push({ name: '', kind: 'debuff', icon: obj.icon || FALLBACK_ICON, duration: 10, stacks: null, dispel: '', desc: '' });
        save(true);
        setTimeout(() => $$('.eff-name').pop()?.focus(), 0);
      } }, '+ Add effect')),
    list.length ? null : h('div', { class: 'hint' }, 'Effects this applies, like a debuff on the target or a buff on you. They show in the tooltip and in the Buffs & debuffs overview.'),
    ...list.map(row));
}

// Overview of every effect in the class, with its source
function renderEffects() {
  const sec = $('#effectsPanel');
  if (!sec) return;
  const seen = new Set(), items = [];
  for (const tree of S.trees) for (const t of tree.talents) for (const e of t.effects || []) {
    const linked = linkedSpell(t);
    items.push({ e, src: t.name, srcKind: linked && same(linked.effects, t.effects) ? 'talent + ability' : 'talent', uid: t.uid });
    if (linked && same(linked.effects, t.effects)) seen.add(linked.uid);
  }
  for (const sp of S.spells) if (!seen.has(sp.uid)) for (const e of sp.effects || []) items.push({ e, src: sp.name, srcKind: 'ability', uid: sp.uid });
  sec.hidden = !items.length;
  if (!items.length) return;
  const groups = [['Debuffs', x => x.e.kind === 'debuff' || x.e.kind === 'self-debuff' || x.e.kind === 'aoe'], ['Buffs', x => x.e.kind === 'buff' || x.e.kind === 'party']];
  $('#effectCols').replaceChildren(...groups.map(([title, f]) => {
    const list = items.filter(f).sort((a, b) => (a.e.name || '').localeCompare(b.e.name || ''));
    return h('div', { class: 'ab-col' },
      h('div', { class: 'ab-head static' }, title, h('span', { class: 'ab-count' }, String(list.length))),
      h('div', { class: 'ab-list' }, ...list.map(x => {
        const card = h('button', { class: 'ab-card eff-card eff-' + x.e.kind, onclick: () => { if (S.mode !== 'edit') setMode('edit'); select(x.uid); } },
          h('span', { class: 'ab-icon' }, iconImg(x.e.icon)),
          h('span', { class: 'ab-text' },
            h('span', { class: 'ab-name' }, x.e.name || 'Effect'),
            h('span', { class: 'ab-meta' }, `${effectMeta(x.e)} · from ${x.src} (${x.srcKind})`),
            x.e.desc ? h('span', { class: 'ab-desc' }, x.e.desc) : null));
        card.addEventListener('mouseenter', () => { $('#tooltip').innerHTML = `<div class="tt-name">${esc(x.src)}</div>` + effectsTipHtml([x.e]); placeTip(card); });
        card.addEventListener('mouseleave', hideTooltip);
        return card;
      })));
  }));
}

function syncToSpell(t, sp, key) {
  if (!sp) return;
  if (key === 'name') sp.name = t.name;
  if (key === 'icon') sp.icon = t.icon;
  if (key === 'effects') { if (t.effects?.length) sp.effects = clone(t.effects); else delete sp.effects; }
  if (key === 'desc') {
    sp.ranks = clone(sp.ranks);
    if (sp.ranks.length >= t.max) t.desc.forEach((d, i) => { if (sp.ranks[i]) sp.ranks[i].desc = d; });
    else topRank(sp).desc = t.desc[t.desc.length - 1] ?? '';
  }
}
function syncToTalent(sp, t, key) {
  if (!t) return;
  if (key === 'icon') t.icon = sp.icon;
  if (key === 'effects') { if (sp.effects?.length) t.effects = clone(sp.effects); else delete t.effects; }
  if (key === 'desc') {
    if (t.max <= sp.ranks.length) t.desc = sp.ranks.slice(0, t.max).map(r => r.desc);
    else { const d = t.desc.slice(); d[d.length - 1] = topRank(sp).desc; t.desc = d; }
  }
  if (key === 'name') {
    const tree = findTalent(t.uid)?.tree;
    tree?.talents.forEach(o => { if (o !== t && o.req === t.name) o.req = sp.name; });
    t.name = sp.name;
  }
}

function liveTalentField(t, key, value, opts = {}) {
  flushPending();
  const sp = linkedSpell(t);
  if (key === 'name') {
    const tree = findTalent(t.uid).tree;
    tree.talents.forEach(o => { if (o !== t && o.req === t.name) o.req = value; });
  }
  t[key] = value;
  syncToSpell(t, sp, key);
  saveEdits();
  if (opts.prune) { prune(); saveBuild(); }
  renderTrees();
  if (sp) renderSpells();
  renderChanges();
}
function liveSpellField(s, key, value) {
  flushPending();
  const t = linkedTalent(s);
  s[key] = value;
  syncToTalent(s, t, key);
  saveEdits();
  renderSpells();
  if (t) renderTrees();
  renderChanges();
}
function linkNote(other, what) {
  return other ? h('div', { class: 'link-note' }, '🔗 Same spell as the ', h('a', { href: '#', onclick: e => { e.preventDefault(); select(other.uid); } }, `${other.name} ${what}`),
    ' — name, icon and description are shared.') : null;
}

// ---- rank text: one description with {a}, {b}… tokens, each token has a value per rank
const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const fmtNum = n => (typeof n === 'number' && isFinite(n)) ? String(+n.toFixed(2)) : String(n ?? '?');
const tokensIn = tpl => [...new Set([...String(tpl).matchAll(/\{([a-z])\}/g)].map(m => m[1]))];

// Per-rank texts -> one text where every number that changes between ranks becomes {a}, {b}, …
function parseRanks(desc) {
  const last = desc[desc.length - 1] || '';
  if (desc.length < 2) return { tpl: last, vals: {}, dec: {}, ok: true };
  const all = desc.map(x => String(x ?? '').split(/(\d+(?:\.\d+)?)/));
  if (!all.every(a => a.length === all[0].length)) return { tpl: last, vals: {}, dec: {}, ok: false };
  let tpl = '', k = 0;
  const vals = {}, dec = {};
  for (let i = 0; i < all[0].length; i++) {
    const v = all.map(a => a[i]);
    const same = v.every(x => x === v[0]);
    if (i % 2 === 0) { if (!same) return { tpl: last, vals: {}, dec: {}, ok: false }; tpl += v[0]; }
    else if (same) tpl += v[0];
    else { const L = LETTERS[k++] || 'z'; tpl += `{${L}}`; vals[L] = v.map(Number); dec[L] = Math.max(...v.map(decimalsOf)); }
  }
  return { tpl, vals, dec, ok: true };
}
function stepOf(arr) {
  if (arr.length < 2) return null;
  const st = +(arr[1] - arr[0]).toFixed(4);
  return arr.every((v, i) => i === 0 || Math.abs(v - arr[i - 1] - st) < 1e-6) ? st : null;
}
function fitVals(arr, max) {
  const out = arr.slice(0, max);
  const st = stepOf(arr) ?? 0;
  while (out.length < max) out.push(out.length ? +(out[out.length - 1] + st).toFixed(2) : 1);
  return out;
}
const decimalsOf = x => (String(x).split('.')[1] || '').length;
// Keep the original number style: if the text said 1.0, keep writing 1.0 (unless the value needs more decimals)
function fmtTok(v, d = 0) {
  if (typeof v !== 'number' || !isFinite(v)) return String(v ?? '?');
  const natural = String(+v.toFixed(4));
  return decimalsOf(natural) >= d ? natural : v.toFixed(d);
}
function renderRanks(tpl, vals, max, dec = {}) {
  return Array.from({ length: max }, (_, i) => String(tpl).replace(/\{([a-z])\}/g, (m, L) => vals[L] ? fmtTok(vals[L][i], dec[L] || 0) : m));
}
let rankEd = null; // { uid, tpl, vals, ok } for the talent open in the editor

// ---------------------------------------------------------------- editor panel
function renderEditor() {
  const ed = $('#editor');
  if (S.mode !== 'edit' || !S.cls || (!S.trees.length && !S.spells.length)) { ed.hidden = true; return; }
  ed.hidden = false;
  const spell = isSpellUid(S.sel) && findSpell(S.sel);
  const f = !spell && S.sel && findTalent(S.sel);
  if (spell) return renderSpellEditor(ed, spell);
  if (f) return renderTalentEditor(ed, f);
  ed.replaceChildren(
    h('h3', {}, 'Editor'),
    h('div', { class: 'empty-msg', html: `Click a talent or an ability to edit it.<br>
      Click an <b>empty slot</b> to add a talent there (the grid is ${ROWS} rows × ${COLS} columns).<br>
      Drag talents to move them; dropping on another talent swaps them.<br><br>
      <b>Shortcuts</b> with a talent selected: arrow keys move it · Delete removes it · Ctrl+D duplicates · Esc deselects · Ctrl+Z / Ctrl+Y undo / redo.` }),
  );
}

function iconField(current, onPick) {
  return h('button', { class: 'ed-icon-btn', title: 'Choose an icon', onclick: () => pickIcon(current, onPick) },
    iconImg(current, { class: 'ed-icon' }),
    h('span', {}, 'Change icon'));
}

function renderTalentEditor(ed, { t, ti, tree }) {
  const b = t.oid ? S.baseIdx.get(t.oid) : null;
  const onFocus = () => (S.pendingSnap = snapshot());
  const inp = attrs => h('input', { onfocus: onFocus, ...attrs });

  const reqSelect = h('select', { onchange: e => edit(() => { t.req = e.target.value || null; }, { editor: false }) },
    h('option', { value: '' }, '— none —'),
    ...tree.talents.filter(o => o !== t).sort((a, c) => a.row - c.row || a.col - c.col)
      .map(o => h('option', { value: o.name, selected: o.name === t.req }, `${o.name} (row ${o.row})`)));

  const treeSelect = h('select', {
    onchange: e => moveTalent(t.uid, +e.target.value, t.row, t.col),
  }, ...S.trees.map((tr, i) => h('option', { value: i, selected: i === ti }, tr.name)));

  const numSelect = (label, cur, max, onSet) => h('label', { class: 'field' }, label,
    h('select', { onchange: e => onSet(+e.target.value) },
      ...Array.from({ length: max }, (_, i) => h('option', { value: i + 1, selected: cur === i + 1 }, String(i + 1)))));

  const rankSection = renderRankText(textCtx('talent', t), onFocus);

  ed.replaceChildren(...[
    h('h3', {}, t.oid ? 'Edit talent' : 'New talent', h('button', { class: 'small-btn', onclick: () => select(null), title: 'Esc' }, 'Close')),
    h('div', { class: 'ed-icon-row' },
      iconField(t.icon, ic => edit(() => { t.icon = ic; syncToSpell(t, linkedSpell(t), 'icon'); })),
      h('label', { class: 'field grow' }, 'Name', inp({ id: 'ed-name', value: t.name, oninput: e => liveTalentField(t, 'name', e.target.value) })),
    ),
    linkNote(linkedSpell(t), 'ability'),
    h('div', { class: 'row-fields' },
      h('label', { class: 'field' }, 'Tree', treeSelect),
      numSelect('Row', t.row, ROWS, v => moveTalent(t.uid, ti, v, t.col)),
      numSelect('Column', t.col, COLS, v => moveTalent(t.uid, ti, t.row, v)),
      numSelect('Ranks', t.max, 9, v => edit(() => {
        t.max = v;
        if (rankEd?.uid === t.uid && rankEd.ok) {
          for (const L of Object.keys(rankEd.vals)) rankEd.vals[L] = fitVals(rankEd.vals[L], v);
          t.desc = renderRanks(rankEd.tpl, rankEd.vals, v, rankEd.dec);
        } else {
          const d = t.desc.slice(0, v);
          while (d.length < v) d.push(d[d.length - 1] ?? '');
          t.desc = d;
        }
        syncToSpell(t, linkedSpell(t), 'desc');
      })),
    ),
    h('label', { class: 'field' }, 'Requires (that talent must be maxed)', reqSelect),
    h('label', { class: 'field check' }, h('input', { type: 'checkbox', checked: t.passive !== false, onchange: e => edit(() => { t.passive = e.target.checked; }, { editor: false }) }), 'Passive (untick for an active ability)'),
    rankSection,
    effectsEditor(t, onFocus, () => syncToSpell(t, linkedSpell(t), 'effects')),
    b ? h('div', { class: 'ed-section' },
      h('div', { class: 'ed-section-title' }, 'Original',
        h('button', { class: 'small-btn', id: 'ed-revert-text', disabled: same(t.desc, fitDescs(b.desc, t.max)), title: 'Put back only the original text; position, ranks and the rest stay as they are', onclick: () => revertTalentText(t.uid) }, '↺ Revert text')),
      h('div', { class: 'orig', html:
        `<b>${esc(b.name)}</b> — ${esc(S.base[oidTree(t.oid)].name)}, row ${b.row} col ${b.col}, ${b.max} rank${b.max > 1 ? 's' : ''}${b.req ? `, requires ${esc(b.req)}` : ''}<br>` +
        b.desc.map((d, i) => `<span class="dim">${i + 1}.</span> ${esc(d)}`).join('<br>') +
        (b.classic?.text ? `<br><br><span class="dim">Classic:</span> ${esc(b.classic.text)}` : '') }),
    ) : null,
    h('div', { class: 'ed-buttons' },
      b ? h('button', { class: 'revert-btn', id: 'ed-revert', disabled: !isEdited(t), onclick: () => revertTalent(t.uid), title: 'Undo every change to this talent' }, '↺ Revert talent') : null,
      h('button', { onclick: () => duplicateTalent(t.uid) }, 'Duplicate'),
      h('button', { onclick: () => talentToBaseline(t.uid), title: 'Move it to the abilities list and leave a new blank talent in this slot' }, 'Make baseline ability'),
      h('button', { class: 'danger', onclick: () => deleteTalent(t.uid) }, 'Delete talent'),
    ),
  ].filter(Boolean));
}

// One description box + a value row per {token}: start value, increase per rank, and each rank's value.
// Text context for a talent or ability. A talent and a same-named ability share one text:
// the one with more ranks owns it; the talent shows the ability's first ranks.
function textCtx(kind, obj) {
  const t = kind === 'talent' ? obj : linkedTalent(obj);
  const sp = kind === 'spell' ? obj : linkedSpell(obj);
  if (sp && (!t || sp.ranks.length >= t.max)) {
    return {
      key: sp.uid, count: sp.ranks.length, descs: sp.ranks.map(r => r.desc), base: sp.oid ? S.baseSpellIdx.get(sp.oid)?.ranks.map(r => r.desc) : null,
      title: t && sp.ranks.length > 1 ? `Description · all ${sp.ranks.length} ranks of ${sp.name}` : 'Description',
      note: t ? (kind === 'talent'
        ? `Shared with the ${sp.name} ability. ${t.max === 1 ? 'The talent shows rank 1.' : `The talent shows ranks 1–${t.max}.`}`
        : `Shared with the ${t.name} talent, which shows ${t.max === 1 ? 'rank 1' : `ranks 1–${t.max}`}.`) : null,
      apply: d => {
        flushPending();
        sp.ranks = sp.ranks.map((r, i) => ({ ...r, desc: d[i] ?? r.desc }));
        if (t) syncToTalent(sp, t, 'desc');
        saveEdits(); renderSpells(); if (t) renderTrees(); renderChanges();
      },
    };
  }
  return {
    key: t.uid, count: t.max, descs: t.desc, base: t.oid ? S.baseIdx.get(t.oid)?.desc : null, title: 'Description',
    note: sp ? `Shared with the ${sp.name} ability.` : null,
    apply: d => liveTalentField(t, 'desc', d),
  };
}

function renderRankText(ctx, onFocus) {
  if (!rankEd || rankEd.uid !== ctx.key || JSON.stringify(renderRanks(rankEd.tpl, rankEd.vals, ctx.count, rankEd.dec)) !== JSON.stringify(ctx.descs)) {
    rankEd = { uid: ctx.key, ...parseRanks(ctx.descs) };
    // also take the number style from the original data (repairs texts where 1.0 had become 1)
    if (ctx.base) { const b = parseRanks(ctx.base); for (const L in b.dec) if (L in rankEd.dec) rankEd.dec[L] = Math.max(rankEd.dec[L], b.dec[L]); }
  }
  const R = rankEd;
  const multi = ctx.count > 1;
  const preview = h('ol', { class: 'rank-preview' });
  const tokenBox = h('div', { class: 'tokens' });

  const apply = () => {
    const d = renderRanks(R.tpl, R.vals, ctx.count, R.dec);
    R.ok = true;
    ctx.apply(d);
    drawPreview();
  };
  const drawPreview = () => {
    const d = renderRanks(R.tpl, R.vals, ctx.count, R.dec);
    preview.replaceChildren(...(multi ? d.map(x => h('li', {}, x)) : []));
    preview.hidden = !multi;
  };
  const ensureVals = () => {
    for (const L of tokensIn(R.tpl)) if (!R.vals[L]) R.vals[L] = Array.from({ length: ctx.count }, (_, i) => i + 1);
  };
  const drawTokens = () => {
    const toks = tokensIn(R.tpl);
    tokenBox.replaceChildren(...toks.map(L => {
      const arr = (R.vals[L] = fitVals(R.vals[L] || [1], ctx.count));
      const st = stepOf(arr);
      const startIn = h('input', { type: 'number', step: 'any', value: fmtNum(arr[0]), onfocus: onFocus, title: 'Value at rank 1' });
      const stepIn = h('input', { type: 'number', step: 'any', value: st == null ? '' : fmtNum(st), placeholder: 'mixed', onfocus: onFocus, title: 'Added each rank' });
      const cells = arr.map((v, i) => h('input', {
        type: 'number', step: 'any', value: fmtNum(v), class: 'tok-cell', title: `Rank ${i + 1}`, onfocus: onFocus,
        oninput: e => {
          const n = parseFloat(e.target.value);
          if (!isFinite(n)) return;
          R.vals[L][i] = n;
          const s2 = stepOf(R.vals[L]);
          stepIn.value = s2 == null ? '' : fmtNum(s2);
          if (i === 0) startIn.value = fmtNum(n);
          apply();
        },
      }));
      const fill = () => {
        const a = parseFloat(startIn.value), d = parseFloat(stepIn.value);
        if (!isFinite(a)) return;
        R.vals[L] = Array.from({ length: ctx.count }, (_, i) => +(a + (isFinite(d) ? d : 0) * i).toFixed(2));
        R.vals[L].forEach((v, i) => (cells[i].value = fmtNum(v)));
        apply();
      };
      startIn.addEventListener('input', fill);
      stepIn.addEventListener('input', fill);
      return h('div', { class: 'tok-row' },
        h('span', { class: 'tok-chip' }, `{${L}}`),
        h('label', { class: 'tok-field' }, 'Rank 1', startIn),
        multi ? h('label', { class: 'tok-field' }, '+ per rank', stepIn) : null,
        multi ? h('div', { class: 'tok-cells' }, ...cells.map((c, i) => h('label', {}, h('span', {}, i + 1), c))) : null,
      );
    }));
  };

  const area = h('textarea', {
    class: 'rank-text', value: R.tpl, rows: 4, onfocus: onFocus,
    oninput: e => {
      const before = tokensIn(R.tpl).join();
      R.tpl = e.target.value;
      ensureVals();
      if (tokensIn(R.tpl).join() !== before) drawTokens();
      apply();
    },
  });
  const insertToken = () => {
    const used = new Set(tokensIn(R.tpl));
    const L = [...LETTERS].find(x => !used.has(x)) || 'z';
    const pos = area.selectionStart ?? area.value.length;
    S.pendingSnap = S.pendingSnap || snapshot();
    area.value = area.value.slice(0, pos) + `{${L}}` + area.value.slice(area.selectionEnd ?? pos);
    area.dispatchEvent(new Event('input'));
    area.focus();
    area.selectionStart = area.selectionEnd = pos + 3;
  };

  drawTokens(); drawPreview();
  return h('div', { class: 'ed-section' },
    h('div', { class: 'ed-section-title' }, ctx.title || 'Description',
      h('button', { class: 'small-btn', title: 'Insert a value that changes per rank', onclick: insertToken }, '+ {x} value')),
    h('div', { class: 'hint' }, multi
      ? 'Write it once. Put {a}, {b}… where a number changes per rank, then set its rank 1 value and how much it goes up each rank.'
      : 'Single-rank talent: {a} tokens work here too.'),
    ctx.note ? h('div', { class: 'hint link-hint' }, ctx.note) : null,
    R.ok ? null : h('div', { class: 'hint warn' }, 'The ranks had different wording; editing here makes every rank use this text.'),
    area,
    tokenBox,
    preview,
  );
}

// ---- ability stats: tooltip lines <-> structured fields
const RESOURCES = ['Mana', 'Rage', 'Energy', 'Health', 'Focus'];
function parseStats(lines) {
  const st = { costType: '', cost: '', range: '', rangeMin: '', rangeMax: '', cast: '', castTime: '', cd: '', cdUnit: 'sec', extra: [] };
  const parts = [];
  for (const line of lines || []) for (const p of String(line).split(' | ')) if (p.trim()) parts.push(p.trim());
  for (const p of parts) {
    let m;
    if (!st.costType && (m = p.match(/^(\d+(?:\.\d+)?)\s*(Mana|Rage|Energy|Health|Focus)$/i))) { st.cost = m[1]; st.costType = RESOURCES.find(r => r.toLowerCase() === m[2].toLowerCase()); }
    else if (!st.costType && (m = p.match(/^(\d+(?:\.\d+)?)% of base mana$/i))) { st.cost = m[1]; st.costType = '% base mana'; }
    else if (!st.range && /^melee range$/i.test(p)) st.range = 'melee';
    else if (!st.range && /^unlimited range$/i.test(p)) st.range = 'unlimited';
    else if (!st.range && (m = p.match(/^(?:(\d+)\s*-\s*)?(\d+)\s*yd range$/i))) { st.range = 'ranged'; st.rangeMin = m[1] || ''; st.rangeMax = m[2]; }
    else if (!st.cast && /^instant( cast)?$/i.test(p)) st.cast = 'instant';
    else if (!st.cast && /^passive$/i.test(p)) st.cast = 'passive';
    else if (!st.cast && /^next melee$/i.test(p)) st.cast = 'next';
    else if (!st.cast && /^channeled$/i.test(p)) st.cast = 'channel';
    else if (!st.cast && (m = p.match(/^(\d+(?:\.\d+)?) sec cast$/i))) { st.cast = 'cast'; st.castTime = m[1]; }
    else if (!st.cd && (m = p.match(/^(\d+(?:\.\d+)?) (sec|min|hr) cooldown$/i))) { st.cd = m[1]; st.cdUnit = m[2].toLowerCase(); }
    else st.extra.push(p);
  }
  return st;
}
function statsToLines(st) {
  const cost = st.costType && st.cost !== '' ? (st.costType === '% base mana' ? `${st.cost}% of base mana` : `${st.cost} ${st.costType}`) : '';
  const range = st.range === 'melee' ? 'Melee Range' : st.range === 'unlimited' ? 'Unlimited range'
    : st.range === 'ranged' && st.rangeMax !== '' ? `${st.rangeMin !== '' ? st.rangeMin + '-' : ''}${st.rangeMax} yd range` : '';
  const cast = { instant: 'Instant', passive: 'Passive', next: 'Next melee', channel: 'Channeled', cast: st.castTime !== '' ? `${st.castTime} sec cast` : '' }[st.cast] || '';
  const cd = st.cd !== '' && +st.cd > 0 ? `${st.cd} ${st.cdUnit} cooldown` : '';
  const out = [];
  const pair = (a, b) => (a && b ? `${a} | ${b}` : a || b);
  if (cost || range) out.push(pair(cost, range));
  if (cast || cd) out.push(pair(cast, cd));
  return out.concat(st.extra.filter(Boolean));
}

function statSummary(r) {
  const st = parseStats(r.lines);
  const bits = [];
  if (st.costType && st.cost !== '') bits.push(st.costType === '% base mana' ? `${st.cost}% mana` : `${st.cost} ${st.costType}`);
  if (st.cast === 'cast' && st.castTime !== '') bits.push(`${st.castTime}s cast`);
  else if (st.cast) bits.push({ instant: 'Instant', passive: 'Passive', next: 'Next melee', channel: 'Channeled' }[st.cast]);
  if (st.cd !== '' && +st.cd > 0) bits.push(`${st.cd} ${st.cdUnit} cd`);
  return bits.join(' · ');
}

// Cost / range / cast / cooldown fields for one rank; calls onChange(lines) on every edit.
function statsEditor(r, onFocus, onChange) {
  const st = parseStats(r.lines);
  const commit = () => onChange(statsToLines(st));
  const sel = (opts, cur, set) => h('select', { onfocus: onFocus, onchange: e => { flushPending(); set(e.target.value); } },
    ...opts.map(([v, n]) => h('option', { value: v, selected: v === cur }, n)));
  const num = (key, ph, show = true) => {
    const n = h('input', { type: 'number', min: 0, step: 'any', value: st[key], placeholder: ph, class: 'stat-num', onfocus: onFocus, oninput: e => { st[key] = e.target.value; commit(); } });
    n.hidden = !show;
    return n;
  };
  const costNum = num('cost', 'amount', !!st.costType);
  const rangeMin = num('rangeMin', 'min', st.range === 'ranged');
  const rangeMax = num('rangeMax', 'yd', st.range === 'ranged');
  const castNum = num('castTime', 'sec', st.cast === 'cast');
  return h('div', { class: 'stats-grid' },
    h('label', {}, 'Cost'), h('div', { class: 'stat-row' },
      sel([['', 'No cost'], ...RESOURCES.map(x => [x, x]), ['% base mana', '% of base mana']], st.costType, v => { st.costType = v; costNum.hidden = !v; if (v && st.cost === '') { st.cost = '10'; costNum.value = '10'; } commit(); }),
      costNum),
    h('label', {}, 'Range'), h('div', { class: 'stat-row' },
      sel([['', 'None / self'], ['melee', 'Melee'], ['ranged', 'Ranged'], ['unlimited', 'Unlimited']], st.range, v => {
        st.range = v; rangeMin.hidden = rangeMax.hidden = v !== 'ranged';
        if (v === 'ranged' && st.rangeMax === '') { st.rangeMax = '30'; rangeMax.value = '30'; }
        commit();
      }),
      rangeMin, rangeMax),
    h('label', {}, 'Cast'), h('div', { class: 'stat-row' },
      sel([['', '—'], ['instant', 'Instant'], ['cast', 'Cast time'], ['channel', 'Channeled'], ['next', 'Next melee'], ['passive', 'Passive']], st.cast, v => {
        st.cast = v; castNum.hidden = v !== 'cast';
        if (v === 'cast' && st.castTime === '') { st.castTime = '1.5'; castNum.value = '1.5'; }
        commit();
      }),
      castNum),
    h('label', {}, 'Cooldown'), h('div', { class: 'stat-row' },
      num('cd', '0'),
      sel([['sec', 'sec'], ['min', 'min'], ['hr', 'hr']], st.cdUnit, v => { st.cdUnit = v; commit(); })),
    h('label', {}, 'Other lines'), h('textarea', {
      class: 'stat-extra', rows: 2, onfocus: onFocus, value: st.extra.join('\n'), placeholder: 'e.g. Requires Bows',
      oninput: e => { st.extra = e.target.value.split('\n').map(x => x.trim()).filter(Boolean); commit(); },
    }),
  );
}

const openRanks = new Map(); // spell uid -> Set of open rank indexes
const relabel = ranks => ranks.forEach((r, i) => { if (/^Rank \d+$/.test(r.rank) || (!r.rank && ranks.length > 1)) r.rank = `Rank ${i + 1}`; });

function renderSpellEditor(ed, s) {
  const b = s.oid ? S.baseSpellIdx.get(s.oid) : null;
  const onFocus = () => (S.pendingSnap = snapshot());
  const inp = attrs => h('input', { onfocus: onFocus, ...attrs });
  const tabs = S.spellTabs.length ? S.spellTabs : ['Abilities'];
  if (!openRanks.has(s.uid)) openRanks.set(s.uid, new Set([s.ranks.length - 1]));
  const open = openRanks.get(s.uid);

  // live edit of one rank's field (typing); top-rank text stays in sync with a same-named talent
  const liveRank = (i, key, value, summaryEl) => {
    flushPending();
    s.ranks[i][key] = value;
    if (key === 'desc' && i === s.ranks.length - 1) syncToTalent(s, linkedTalent(s), 'desc');
    if (summaryEl) summaryEl.textContent = rankSummaryText(s.ranks[i]);
    saveEdits();
    renderSpells();
    if (key === 'desc' && linkedTalent(s)) renderTrees();
    renderChanges();
  };
  const rankSummaryText = r => [r.level ? `Lv ${r.level}` : null, statSummary(r)].filter(Boolean).join(' · ');

  const addRank = () => edit(() => {
    const last = topRank(s);
    const n = clone(last);
    const m = String(last.rank).match(/^Rank (\d+)$/);
    n.rank = m ? `Rank ${+m[1] + 1}` : (s.ranks.length ? `Rank ${s.ranks.length + 1}` : 'Rank 1');
    if (s.ranks.length === 1 && !last.rank) last.rank = 'Rank 1';
    s.ranks.push(n);
    open.clear(); open.add(s.ranks.length - 1);
  });
  const removeRank = i => {
    if (s.ranks.length <= 1) return toast('An ability needs at least one rank');
    edit(() => {
      s.ranks.splice(i, 1);
      relabel(s.ranks);
      if (s.ranks.length === 1 && s.ranks[0].rank === 'Rank 1' && !b?.ranks?.[0]?.rank) s.ranks[0].rank = '';
      open.delete(i);
    });
  };

  // Reorder / duplicate ranks. Open state follows the rank that moved or was copied.
  const afterRankShuffle = keepOpen => {
    relabel(s.ranks);
    syncToTalent(s, linkedTalent(s), 'desc');
    open.clear(); if (keepOpen != null) open.add(keepOpen);
  };
  const moveRank = (from, to) => {
    if (from === to || from < 0 || to < 0 || to >= s.ranks.length) return;
    edit(() => { const [r] = s.ranks.splice(from, 1); s.ranks.splice(to, 0, r); afterRankShuffle(to); });
  };
  const copyRank = (i, below) => {
    if (s.ranks.length === 1 && !s.ranks[0].rank) s.ranks[0].rank = 'Rank 1';
    edit(() => { const at = below ? i + 1 : i; s.ranks.splice(at, 0, clone(s.ranks[i])); afterRankShuffle(at); });
  };
  let dragFrom = null;

  const rankCards = s.ranks.map((r, i) => {
    const summary = h('span', { class: 'rk-sum' }, rankSummaryText(r));
    const isOpen = open.has(i);
    const body = isOpen ? h('div', { class: 'rk-body' },
      h('div', { class: 'row-fields two' },
        h('label', { class: 'field' }, 'Label', inp({ value: r.rank, placeholder: s.ranks.length > 1 ? `Rank ${i + 1}` : '(none)', oninput: e => liveRank(i, 'rank', e.target.value) })),
        h('label', { class: 'field' }, 'Learned at level', inp({ type: 'number', min: 1, max: 60, value: r.level ?? '', oninput: e => liveRank(i, 'level', e.target.value ? +e.target.value : null, summary) })),
      ),
      statsEditor(r, onFocus, lines => liveRank(i, 'lines', lines, summary)),
      h('div', { class: 'rk-text' }, h('span', { class: 'dim' }, 'Text: '), r.desc || '—'),
    ) : null;
    const card = h('div', { class: 'rk' + (isOpen ? ' open' : '') },
      h('div', { class: 'rk-head', draggable: true, title: 'Drag to reorder · click to open',
        onclick: () => { isOpen ? open.delete(i) : open.add(i); renderEditor(); },
        ondragstart: e => { dragFrom = i; e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/rank', String(i)); card.classList.add('rk-dragging'); },
        ondragend: () => card.classList.remove('rk-dragging'),
      },
        h('span', { class: 'rk-grip', 'aria-hidden': 'true' }, '⠿'),
        h('span', { class: 'rk-caret' }, isOpen ? '▾' : '▸'),
        h('b', {}, r.rank || (s.ranks.length > 1 ? `Rank ${i + 1}` : 'Only rank')),
        summary,
        h('span', { class: 'rk-tools' },
          h('button', { class: 'small-btn', title: 'Copy this rank above', onclick: e => { e.stopPropagation(); copyRank(i, false); } }, '⧉↑'),
          h('button', { class: 'small-btn', title: 'Copy this rank below', onclick: e => { e.stopPropagation(); copyRank(i, true); } }, '⧉↓'),
          h('button', { class: 'small-btn rk-del', title: 'Remove this rank', onclick: e => { e.stopPropagation(); removeRank(i); } }, '✕'))),
      body);
    // drop on a rank: the dragged rank takes this rank's place
    card.addEventListener('dragover', e => { if (dragFrom == null) return; e.preventDefault(); card.classList.add(dragFrom < i ? 'rk-drop-below' : 'rk-drop-above'); });
    card.addEventListener('dragleave', () => card.classList.remove('rk-drop-below', 'rk-drop-above'));
    card.addEventListener('drop', e => {
      card.classList.remove('rk-drop-below', 'rk-drop-above');
      if (dragFrom == null) return;
      e.preventDefault(); e.stopPropagation();
      const from = dragFrom; dragFrom = null;
      moveRank(from, i);
    });
    return card;
  });

  ed.replaceChildren(...[
    h('h3', {}, s.oid ? 'Edit ability' : 'New ability', h('button', { class: 'small-btn', onclick: () => select(null) }, 'Close')),
    h('div', { class: 'ed-icon-row' },
      iconField(s.icon, ic => edit(() => { s.icon = ic; syncToTalent(s, linkedTalent(s), 'icon'); })),
      h('label', { class: 'field grow' }, 'Name', inp({ id: 'ed-name', value: s.name, oninput: e => liveSpellField(s, 'name', e.target.value) })),
    ),
    linkNote(linkedTalent(s), 'talent'),
    h('div', { class: 'row-fields two' },
      h('label', { class: 'field' }, 'Spellbook tab', h('select', { onchange: e => edit(() => { s.tab = +e.target.value; }, { editor: false }) },
        ...tabs.map((n, i) => h('option', { value: i, selected: i === s.tab }, n)))),
      h('label', { class: 'field check', style: { alignSelf: 'end' } }, h('input', { type: 'checkbox', checked: !!s.talent, onchange: e => edit(() => { s.talent = e.target.checked; }, { editor: false }) }), 'Learned from a talent'),
    ),
    renderRankText(textCtx('spell', s), onFocus),
    effectsEditor(s, onFocus, () => syncToTalent(s, linkedTalent(s), 'effects')),
    h('div', { class: 'ed-section' },
      h('div', { class: 'ed-section-title' }, `Ranks (${s.ranks.length})`,
        h('span', {},
          h('button', { class: 'small-btn', onclick: () => { s.ranks.forEach((_, i) => open.add(i)); renderEditor(); } }, 'Open all'), ' ',
          h('button', { class: 'small-btn', onclick: addRank, title: 'Add a rank (copies the last one)' }, '+ Add rank'))),
      h('div', { class: 'rk-list' }, ...rankCards)),
    b ? h('div', { class: 'ed-section' },
      h('div', { class: 'ed-section-title' }, 'Original',
        h('button', { class: 'small-btn', id: 'ed-revert-text', disabled: same(s.ranks.map(r => r.desc), fitDescs(b.ranks.map(r => r.desc), s.ranks.length)), title: 'Put back only the original text of every rank; levels, costs and the rest stay as they are', onclick: () => revertSpellText(s.uid) }, '↺ Revert text')),
      h('div', { class: 'orig', html: `<b>${esc(b.name)}</b>${b.talent ? ' · from a talent' : ''} · ${b.ranks.length} rank${b.ranks.length > 1 ? 's' : ''}<br>` +
        b.ranks.map(r => `<span class="dim">${esc(r.rank || '—')}${r.level ? ` · Lv ${esc(r.level)}` : ''}${r.lines.length ? ' · ' + esc(r.lines.join(' · ')) : ''}</span>`).join('<br>') +
        `<br>${esc(topRank(b).desc)}` }),
    ) : null,
    h('div', { class: 'ed-buttons' },
      b ? h('button', { class: 'revert-btn', id: 'ed-revert', disabled: !spellEdited(s), onclick: () => revertSpell(s.uid), title: 'Undo every change to this ability' }, '↺ Revert ability') : null,
      h('button', { onclick: () => spellToTalent(s.uid), title: 'Add it as a talent in the matching tree' }, 'Make it a talent'),
      h('button', { class: 'danger', onclick: () => deleteSpell(s.uid) }, 'Delete ability'),
    ),
  ].filter(Boolean));
}

// ---------------------------------------------------------------- icon picker
let allIconsPromise = null;
function loadAllIcons() {
  if (!allIconsPromise) allIconsPromise = (async () => {
    const set = new Set();
    // every icon in the WotLK (3.3.5a) client: spells, abilities, items, achievements
    try { for (const n of await fetchJson('data/icons-wotlk.json')) set.add(n); } catch (e) { console.warn('icon list', e); }
    // plus everything the WoW Forever class data uses (newer icons too)
    await Promise.all(S.classes.map(async c => {
      const { json } = await getClassJson(c.id);
      if (json) collectIcons(json, set);
    }));
    return set;
  })();
  return allIconsPromise;
}

const ICON_GROUPS = [
  ['class', null], ['spell', 'Spells'], ['ability', 'Abilities'], ['inv', 'Items'],
  ['achievement', 'Achievements'], ['other', 'Other'], ['all', 'Everything'],
];
const prettyTok = t => ({ deathknight: 'Death Knight', misc: 'Misc', bdg: 'BDG' }[t] || t.charAt(0).toUpperCase() + t.slice(1));

function pickIcon(current, onPick) {
  const dlg = $('#iconDialog');
  const grid = $('#iconGrid');
  const chips = $('#iconChips');
  const subChips = $('#iconSubChips');
  const label = $('#iconHover');
  let filter = 'class', sub = '';
  const pool = { class: [...S.classIcons].sort(), all: null };
  label.textContent = '';

  const inGroup = (list, g) => {
    if (g === 'spell' || g === 'ability' || g === 'inv' || g === 'achievement') return list.filter(i => i.startsWith(g + '_'));
    if (g === 'other') return list.filter(i => !/^(spell|ability|inv|achievement)_/.test(i));
    return list;
  };
  const base = () => filter === 'class' ? pool.class : inGroup(pool.all || pool.class, filter);
  const subOf = i => i.split('_')[1] || '';

  const drawChips = () => chips.replaceChildren(...ICON_GROUPS.map(([k, n]) => h('button', {
    type: 'button', class: 'chip' + (filter === k ? ' active' : ''),
    onclick: () => { filter = k; sub = ''; drawChips(); draw(); },
  }, n || S.cls?.name || 'This class')));

  const drawSub = list => {
    if (!['spell', 'ability', 'inv', 'achievement'].includes(filter)) { subChips.replaceChildren(); subChips.hidden = true; return; }
    const counts = new Map();
    for (const i of list) { const t = subOf(i); if (t) counts.set(t, (counts.get(t) || 0) + 1); }
    const top = [...counts].filter(([, n]) => n >= 4).sort((a, b) => b[1] - a[1]).slice(0, 40).sort((a, b) => a[0].localeCompare(b[0]));
    subChips.hidden = !top.length;
    subChips.replaceChildren(
      h('button', { type: 'button', class: 'chip sub' + (!sub ? ' active' : ''), onclick: () => { sub = ''; draw(); } }, 'All'),
      ...top.map(([t, n]) => h('button', { type: 'button', class: 'chip sub' + (sub === t ? ' active' : ''), title: `${n} icons`, onclick: () => { sub = t; draw(); } }, prettyTok(t))));
  };

  // render in batches as you scroll, so thousands of icons stay quick
  let list = [], shown = 0, observer = null;
  const BATCH = 300;
  const more = () => {
    const frag = document.createDocumentFragment();
    for (const ic of list.slice(shown, shown + BATCH)) frag.append(h('button', {
      type: 'button', title: ic, class: ic === current ? 'current' : '',
      onmouseenter: () => (label.textContent = ic),
      onclick: () => { dlg.close(); if (ic !== current) onPick(ic); },
    }, iconImg(ic)));
    shown += BATCH;
    const sentinel = grid.querySelector('.icon-sentinel');
    sentinel ? grid.insertBefore(frag, sentinel) : grid.append(frag);
    if (shown >= list.length) grid.querySelector('.icon-sentinel')?.remove();
  };
  const draw = () => {
    const all = base();
    drawSub(all);
    list = sub ? all.filter(i => subOf(i) === sub) : all;
    $('#iconCount').textContent = `${list.length} icons${filter !== 'class' && !pool.all ? ' · loading…' : ''}`;
    grid.replaceChildren();
    shown = 0;
    observer?.disconnect();
    if (list.length > BATCH) {
      const sentinel = h('div', { class: 'icon-sentinel' });
      grid.append(sentinel);
      observer = new IntersectionObserver(es => { if (es.some(e => e.isIntersecting)) more(); }, { root: grid, rootMargin: '400px' });
      observer.observe(sentinel);
    }
    more();
    grid.scrollTop = 0;
  };
  dlg.addEventListener('close', () => observer?.disconnect(), { once: true });
  drawChips(); draw();
  dlg.showModal();
  loadAllIcons().then(set => {
    for (const i of S.classIcons) set.add(i);
    pool.all = [...set].sort();
    if (dlg.open && filter !== 'class') draw();
  });
}

// ---------------------------------------------------------------- changes panel
// One line per text with each varying number shown as its rank values (85/110/135/160),
// so a change to every rank fits in one diff. Falls back to one diff per changed rank.
function combinedText(descs) {
  if (descs.length < 2) return descs[0] ?? '';
  const p = parseRanks(descs);
  if (!p.ok) return null;
  return p.tpl.replace(/\{([a-z])\}/g, (m, L) => p.vals[L].map(v => fmtTok(v, p.dec[L] || 0)).join('/'));
}
function textDetail(from, to) {
  if (same(from, to)) return null;
  if (from.length < 2 && to.length < 2) return { from: from[0] ?? '', to: to[0] ?? '' };
  const a = combinedText(from), b = combinedText(to);
  if (a != null && b != null) return { from: a, to: b, combined: Math.max(from.length, to.length) };
  // one diff per changed rank, but ranks with exactly the same change are shown once ("Ranks 3–6")
  const ranks = [];
  for (let i = 0; i < Math.max(from.length, to.length); i++) {
    if (same(from[i], to[i])) continue;
    const sig = JSON.stringify(wordDiff(from[i] ?? '', to[i] ?? '').filter(x => x[0] !== '='));
    const last = ranks[ranks.length - 1];
    if (last && last.sig === sig && last.j === i - 1) { last.j = i; continue; }
    ranks.push({ i, j: i, sig, from: from[i] ?? '', to: to[i] ?? '' });
  }
  return { ranks };
}

function describeChanges() {
  const out = [];
  const d = computeDiff();
  const tn = ti => esc(S.base[ti]?.name ?? '?');
  for (const [ti, v] of Object.entries(d.trees || {})) {
    out.push({ kind: 'tree', act: ['Revert', () => revertTree(+ti)], html: `Tree <b>${tn(ti)}</b>${v.name !== S.base[ti].name ? ` renamed to <b>${esc(v.name)}</b>` : ''}${v.icon !== S.base[ti].icon ? ' · new icon' : ''}` });
  }
  const sharedText = new Set(); // abilities whose text change is already shown on their talent
  const sharedFx = new Set();   // ... and whose buffs/debuffs change is
  for (const [oid, ch] of Object.entries(d.t || {})) {
    const b = S.baseIdx.get(oid);
    const cur = findTalent(oid)?.t;
    const bits = [];
    if ('name' in ch) bits.push(`renamed to <b>${esc(ch.name)}</b>`);
    if ('tree' in ch || 'row' in ch || 'col' in ch) bits.push(`moved R${b.row}C${b.col} → R${cur?.row}C${cur?.col}${'tree' in ch ? ` in ${esc(S.trees[ch.tree].name)}` : ''}`);
    if ('max' in ch) bits.push(`ranks ${b.max} → ${ch.max}`);
    if ('icon' in ch) bits.push('new icon');
    if ('req' in ch) bits.push(ch.req ? `now requires ${esc(ch.req)}` : 'requirement removed');
    if ('passive' in ch) bits.push(ch.passive ? 'now passive' : 'now active');
    if ('effects' in ch) { const t = describeEffects(b.effects, cur?.effects); if (t) bits.push(t); const ls = cur && linkedSpell(cur); if (ls?.oid && same(ls.effects, cur.effects)) sharedFx.add(ls.oid); }
    let detail = 'desc' in ch ? textDetail(b.desc, cur?.desc || ch.desc || []) : null;
    let sub = tn(oidTree(oid));
    // Talent that shares its text with a same-named ability: show the ability's ranks here, once
    const sp = cur && linkedSpell(cur);
    const bsp = sp?.oid && S.baseSpellIdx.get(sp.oid);
    if ('desc' in ch && bsp && sp.ranks.length >= cur.max && sp.ranks.length > 1) {
      const td = textDetail(bsp.ranks.map(r => r.desc), sp.ranks.map(r => r.desc));
      if (td) { detail = td; sharedText.add(sp.oid); sub += ' · talent + ability'; }
    }
    if ('desc' in ch) bits.push(sharedText.has(sp?.oid) && detail?.combined ? `text changed (all ${detail.combined} ranks)` : 'text changed');
    out.push({ kind: 'talent', uid: oid, act: ['Revert', () => revertTalent(oid)], icon: cur?.icon, title: b.name, sub, html: bits.join(' · '), detail });
  }
  for (const a of d.add || []) out.push({ what: 'talent', kind: 'new', uid: a.uid, act: ['Delete', () => deleteTalent(a.uid)], icon: a.icon, title: a.name, sub: esc(S.trees[a.tree]?.name), html: `new talent · R${a.row}C${a.col} · ${a.max} rank${a.max > 1 ? 's' : ''}` });
  for (const oid of d.del || []) out.push({ what: 'talent', kind: 'removed', act: ['Restore', () => restoreTalent(oid)], icon: S.baseIdx.get(oid).icon, title: S.baseIdx.get(oid).name, sub: tn(oidTree(oid)), html: 'talent removed' });

  for (const [oid, ch] of Object.entries(d.sp || {})) {
    const b = S.baseSpellIdx.get(oid);
    const cur = findSpell('s:' + oid) || S.spells.find(s => s.oid === oid);
    const bits = [];
    let detail = null;
    if ('name' in ch) bits.push(`renamed to <b>${esc(ch.name)}</b>`);
    if ('icon' in ch) bits.push('new icon');
    if ('tab' in ch) bits.push(`moved to ${esc(S.spellTabs[ch.tab])}`);
    if ('talent' in ch) bits.push(ch.talent ? 'now from a talent' : '<b>now baseline</b>');
    if ('effects' in ch && !sharedFx.has(oid)) { const t = describeEffects(b.effects, cur?.effects); if (t) bits.push(t); }
    if ('ranks' in ch && cur) {
      const A = b.ranks, B = cur.ranks;
      if (A.length !== B.length) bits.push(`ranks ${A.length} → ${B.length}`);
      const per = [];
      const n = Math.min(A.length, B.length);
      for (let i = 0; i < n; i++) {
        const what = [];
        if (!same(A[i].level, B[i].level)) what.push(`level ${A[i].level ?? '–'} → ${B[i].level ?? '–'}`);
        if (!same(A[i].lines, B[i].lines)) what.push('cost/cast');
        if (!same(A[i].desc, B[i].desc) && !sharedText.has(oid)) what.push('text');
        if (!same(A[i].rank, B[i].rank)) what.push('label');
        per.push({ i, label: B[i].rank || 'rank ' + (i + 1), what });
      }
      const changed = per.filter(x => x.what.length);
      const kinds = w => w.map(x => x.startsWith('level') ? 'level' : x).join(', ');
      if (changed.length && changed.length === n && n > 1 && changed.every(x => kinds(x.what) === kinds(changed[0].what))) {
        bits.push(`all ${n} ranks: ${kinds(changed[0].what)}`);   // same kind of change on every rank
        const lv = changed.filter(x => x.what.some(w => w.startsWith('level')));
        if (lv.length) bits.push(`levels ${esc(A.map(r => r.level ?? '–').join('/'))} → ${esc(B.map(r => r.level ?? '–').join('/'))}`);
      } else if (changed.length) bits.push(changed.map(x => `${esc(x.label)}: ${x.what.join(', ')}`).join(' · '));
      detail = sharedText.has(oid) ? null : textDetail(A.map(r => r.desc), B.map(r => r.desc));
    }
    if (!bits.length && (sharedText.has(oid) || sharedFx.has(oid))) continue; // only the shared text changed: the talent entry covers it
    out.push({ kind: 'ability', uid: cur?.uid, act: ['Revert', () => revertSpell(cur?.uid)], icon: cur?.icon, title: b.name, sub: 'ability', html: bits.join(' · ') || 'changed', detail });
  }
  for (const a of d.spadd || []) out.push({ what: 'ability', kind: 'new', uid: a.uid, act: ['Delete', () => deleteSpell(a.uid)], icon: a.icon, title: a.name, sub: 'ability', html: 'new ability' });
  for (const oid of d.spdel || []) out.push({ what: 'ability', kind: 'removed', act: ['Restore', () => restoreSpell(oid)], icon: S.baseSpellIdx.get(oid).icon, title: oid, sub: 'ability', html: 'ability removed' });
  // A new (or removed) talent and a new (or removed) ability with the same name are one spell: show one entry
  for (const kind of ['new', 'removed']) {
    for (const t of out.filter(c => c.kind === kind && c.what === 'talent')) {
      const a = out.find(c => c.kind === kind && c.what === 'ability' && c.title === t.title);
      if (!a) continue;
      out.splice(out.indexOf(a), 1);
      t.sub += ' · talent + ability';
      t.html += kind === 'new' ? ' · also in abilities' : ' · ability removed too';
      const [ta, aa] = [t.act?.[1], a.act?.[1]];
      if (ta && aa) t.act = [t.act[0], () => { aa(); ta(); }];
    }
  }
  return out;
}

// Word-level diff: returns [[type, text]] with type '=', '-' or '+', changes grouped per hunk.
// Numbers (and per-rank groups like 1/2/3%) are equal when every value is numerically equal: 1.0 == 1
const NUM_RE = /^(\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)*)(%?)$/;
function eqTok(x, y) {
  if (x === y) return true;
  const a = NUM_RE.exec(x), b = NUM_RE.exec(y);
  if (!a || !b || a[2] !== b[2]) return false;
  const p = a[1].split('/'), q = b[1].split('/');
  return p.length === q.length && p.every((v, i) => +v === +q[i]);
}
function wordDiff(a, b) {
  const tok = x => String(x ?? '').match(/\s+|\d+(?:\.\d+)?(?:\/\d+(?:\.\d+)?)+%?|\d+(?:\.\d+)?%?|[A-Za-z\u00C0-\u024F'’-]+|[^\s]/g) || [];
  const A = tok(a), B = tok(b);
  const n = A.length, m = B.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    L[i][j] = eqTok(A[i], B[j]) ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let del = '', ins = '';
  const flush = () => { if (del) out.push(['-', del]); if (ins) out.push(['+', ins]); del = ins = ''; };
  const same = t => { flush(); const last = out[out.length - 1]; last && last[0] === '=' ? (last[1] += t) : out.push(['=', t]); };
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (eqTok(A[i], B[j])) { same(B[j]); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) del += A[i++];
    else ins += B[j++];
  }
  while (i < n) del += A[i++];
  while (j < m) ins += B[j++];
  flush();
  return out;
}
function diffNode(from, to) {
  if (!from) return h('div', { class: 'chg-diff' }, h('ins', {}, to || ''));
  if (!to) return h('div', { class: 'chg-diff' }, h('del', {}, from));
  return h('div', { class: 'chg-diff' }, ...wordDiff(from, to).map(([t, x]) =>
    t === '=' ? x : t === '-' ? h('del', {}, x) : h('ins', {}, x)));
}

function renderChanges() {
  const rb = $('#ed-revert');
  if (rb && S.sel) { const t = findTalent(S.sel)?.t, sp = findSpell(S.sel); rb.disabled = t ? !isEdited(t) : sp ? !spellEdited(sp) : true; }
  const rt = $('#ed-revert-text');
  if (rt && S.sel) {
    const t = findTalent(S.sel)?.t, sp = findSpell(S.sel);
    const bt = t?.oid && S.baseIdx.get(t.oid), bs = sp?.oid && S.baseSpellIdx.get(sp.oid);
    rt.disabled = t ? !bt || same(t.desc, fitDescs(bt.desc, t.max)) : sp ? !bs || same(sp.ranks.map(r => r.desc), fitDescs(bs.ranks.map(r => r.desc), sp.ranks.length)) : true;
  }
  const list = S.cls && (S.trees.length || S.spells.length) ? describeChanges() : [];
  $('#changesCount').textContent = list.length;
  const gen = S.raw?.generated ? ` (data from ${esc(S.raw.generated)}${S.hotfixNote ? ' + ' + esc(S.hotfixNote) : ''})` : '';
  $('#changesSource').innerHTML = S.cls ? `Compared with the original WoW Forever data${gen}` : '';
  const ul = $('#changesList');
  if (!list.length) {
    ul.replaceChildren(h('li', { class: 'changes-empty' }, 'No changes yet. Switch to Edit and change a talent or ability; every difference from the original WoW Forever data shows up here.'));
    return;
  }
  const rowOf = c => h('li', {
    class: 'chg chg-' + c.kind + (c.uid && c.uid === S.sel ? ' active' : ''),
    onclick: c.uid ? () => { if (S.mode !== 'edit') setMode('edit'); select(c.uid); } : null,
    title: c.uid ? 'Click to edit' : '',
  },
    c.icon !== undefined ? iconImg(c.icon) : h('span', { class: 'chg-dot' }),
    h('div', { class: 'chg-body' },
      c.title ? h('div', { class: 'chg-title' }, c.title, c.sub ? h('span', { class: 'chg-sub', html: ' · ' + c.sub }) : null) : null,
      h('div', { class: 'chg-what', html: c.html }),
      c.detail ? (c.detail.ranks
        ? h('div', { class: 'chg-ranks' }, ...c.detail.ranks.map(r => h('div', { class: 'chg-rank' }, h('span', { class: 'chg-rank-n' }, r.j > r.i ? `Ranks ${r.i + 1}–${r.j + 1}` : `Rank ${r.i + 1}`), diffNode(r.from, r.to))))
        : h('div', {}, c.detail.combined ? h('div', { class: 'chg-rank-n' }, `All ${c.detail.combined} ranks (values per rank)`) : null, diffNode(c.detail.from, c.detail.to))) : null,
    ),
    c.act ? h('button', {
      class: 'chg-act chg-act-' + c.act[0].toLowerCase(),
      title: { Revert: 'Undo every change to this one', Restore: 'Put it back where it was', Delete: 'Remove this new one' }[c.act[0]],
      onclick: e => { e.stopPropagation(); c.act[1](); },
    }, { Revert: '↺ Revert', Restore: '⤺ Restore', Delete: '✕' }[c.act[0]]) : null,
  );
  const groups = [
    ['added', 'Added', list.filter(c => c.kind === 'new')],
    ['removed', 'Removed', list.filter(c => c.kind === 'removed')],
    ['changed', 'Changed', list.filter(c => c.kind !== 'new' && c.kind !== 'removed')],
  ].filter(g => g[2].length);
  const shut = new Set(store.get('chgShut', []));
  ul.replaceChildren(...groups.flatMap(([key, label, items]) => [
    h('li', { class: 'chg-group chg-group-' + key, onclick: () => {
      shut.has(key) ? shut.delete(key) : shut.add(key);
      store.set('chgShut', [...shut]); renderChanges();
    } }, h('span', { class: 'ab-caret' }, shut.has(key) ? '▸' : '▾'), label, h('span', { class: 'chg-group-n' }, String(items.length))),
    ...(shut.has(key) ? [] : items.map(rowOf)),
  ]));
  const removed = list.filter(c => c.kind === 'removed').length;
  $('#btnRestoreAll').hidden = !removed;
  $('#btnRestoreAll').textContent = `⤺ Restore all removed (${removed})`;
}

// ---------------------------------------------------------------- share / export
// Copy link = this class's live link: created once, then kept up to date with every change.
async function currentShare() {
  const d = computeDiff();
  return { b: encodeBuild(), e: Object.keys(d).length ? await pack(d) : '', hasEdits: Object.keys(d).length > 0 };
}
const shareBase = () => `${location.origin}${location.pathname}`;
async function pushLive(live, cur) {
  return sb('rpc/update_share', { method: 'POST', body: { sid: live.id, token: live.token, b: cur.b, e: cur.e } });
}
async function shareLink() {
  const cur = await currentShare();
  if (pubReady()) {
    const key = 'live:' + S.cls.id;
    try {
      let live = store.get(key);
      if (live && !(await pushLive(live, cur))) live = null;  // gone or not ours any more: make a new one
      if (!live) {
        const token = crypto.randomUUID();
        const id = await sb('rpc/create_live_share', { method: 'POST', body: { c: S.cls.id, b: cur.b, e: cur.e, token } });
        live = { id, token };
        store.set(key, live);
      }
      liveDirty = false;
      return copy(`${shareBase()}#s=${live.id}`, 'Link copied — it always shows your latest version of this class');
    } catch (err) {
      console.warn('live link failed, trying a snapshot link', err);
      return snapshotLink();
    }
  }
  return snapshotLink();
}
// A link to exactly what you have now; it never changes afterwards.
async function snapshotLink() {
  const cur = await currentShare();
  if (pubReady()) {
    try {
      const id = await sb('rpc/create_share', { method: 'POST', body: { c: S.cls.id, b: cur.b, e: cur.e } });
      if (id) return copy(`${shareBase()}#s=${id}`, 'Snapshot link copied — it keeps this exact version');
    } catch (err) { console.warn('short link failed, using a long link', err); }
  }
  const p = new URLSearchParams();
  p.set('c', S.cls.id);
  if (cur.b) p.set('b', cur.b);
  if (cur.e) p.set('e', cur.e);
  await copy(`${shareBase()}#${p}`, cur.hasEdits ? 'Link copied — includes your edits' : 'Link copied');
}
// Keep the live link in sync: a few seconds after the last change, if this class has one.
let liveTimer = null, liveDirty = false, suppressLive = false;
function scheduleLiveSync() {
  if (suppressLive || !S.cls || !pubReady() || !store.get('live:' + S.cls.id)) return;
  liveDirty = true;
  clearTimeout(liveTimer);
  const cls = S.cls.id;
  liveTimer = setTimeout(async () => {
    if (!S.cls || S.cls.id !== cls) return;
    const live = store.get('live:' + cls);
    if (!live) return;
    try { await pushLive(live, await currentShare()); liveDirty = false; }
    catch (err) { console.warn('live link sync failed', err); }
  }, 2500);
}
// leaving the page or tab: send a pending change right away
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'hidden' || !liveDirty || !S.cls) return;
  const live = store.get('live:' + S.cls.id);
  if (!live) return;
  clearTimeout(liveTimer);
  const cur = await currentShare();
  fetch(CFG.supabaseUrl.replace(/\/$/, '') + '/rest/v1/rpc/update_share', {
    method: 'POST', keepalive: true,
    headers: { apikey: CFG.supabaseKey, Authorization: 'Bearer ' + CFG.supabaseKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ sid: live.id, token: live.token, b: cur.b, e: cur.e }),
  }).then(() => { liveDirty = false; }).catch(() => {});
});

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
  const txt = html => { tmp.innerHTML = html; return tmp.textContent; };
  const line = c => {
    let s = `- ${c.title ? c.title + (c.sub ? ` (${txt(c.sub)})` : '') + ': ' : ''}${txt(c.html)}`;
    if (c.detail?.ranks) for (const r of c.detail.ranks) { const n = r.j > r.i ? `ranks ${r.i + 1}-${r.j + 1}` : `rank ${r.i + 1}`; s += `\n    ${n} was: ${r.from}\n    ${n} now: ${r.to}`; }
    else if (c.detail) s += `\n    was: ${c.detail.from}\n    now: ${c.detail.to}`;
    return s;
  };
  const all = describeChanges();
  return [['ADDED', all.filter(c => c.kind === 'new')], ['REMOVED', all.filter(c => c.kind === 'removed')],
    ['CHANGED', all.filter(c => c.kind !== 'new' && c.kind !== 'removed')]]
    .filter(g => g[1].length).map(([n, items]) => `${n}\n${items.map(line).join('\n')}`).join('\n\n');
}

function exportJson() {
  const out = clone(S.raw);
  const trees = S.trees.map((tree, ti) => {
    const src = out?.talents?.trees?.[ti] || {};
    return {
      ...src, name: tree.name, icon: tree.icon,
      talents: sorted(tree).map(t => { const c = clone(t); delete c.uid; delete c.oid; for (const k of Object.keys(c)) if (c[k] == null) delete c[k]; return c; }),
    };
  });
  if (out?.talents?.trees) out.talents.trees = trees; else out.trees = trees;
  out._talentlab_spells = S.spells.map(s => { const c = clone(s); delete c.uid; delete c.oid; return c; });
  out._talentlab_spell_tabs = S.spellTabs;
  out._talentlab = { edited: new Date().toISOString(), note: 'Exported from WoW Forever Talent Lab with edits applied. _talentlab_spells holds the edited abilities (highest rank).' };
  const blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' });
  const a = h('a', { href: URL.createObjectURL(blob), download: `${S.cls.id}.json` });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Downloaded ${S.cls.id}.json`, 3000);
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
  S.jsonCache.delete(id);
  if (!S.classes.some(c => c.id === id)) S.classes.push({ id, name: id[0].toUpperCase() + id.slice(1) });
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
        await selectClass(sv.cls, { build: sv.build, diff: sv.diff || {} });
        toast('Loaded “' + sv.name + '”');
      } }, 'Load'),
      h('button', { class: 'danger', onclick: () => { const all = store.get('saves', []); all.splice(i, 1); store.set('saves', all); draw(); } }, 'Delete'),
    )) : [h('li', {}, h('span', {}, 'Nothing saved yet. Use More → Save theorycraft…'))]));
  };
  draw();
  $('#savesDialog').showModal();
}

// ---------------------------------------------------------------- public builds (Supabase)
const CFG = window.TALENTLAB_CONFIG || {};
const pubReady = () => !!(CFG.supabaseUrl && CFG.supabaseKey);
const TAGS = ['Leveling', 'PvE', 'PvP', 'Other'];
function voterId() {
  let v = store.get('voter');
  if (!v) { v = crypto.randomUUID(); store.set('voter', v); }
  return v;
}
async function sb(path, { method = 'GET', body, prefer } = {}) {
  const r = await fetch(CFG.supabaseUrl.replace(/\/$/, '') + '/rest/v1/' + path, {
    method,
    headers: {
      apikey: CFG.supabaseKey, Authorization: 'Bearer ' + CFG.supabaseKey,
      'Content-Type': 'application/json', ...(prefer ? { Prefer: prefer } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!r.ok) {
    let msg = r.status + ' ' + r.statusText;
    try { const j = await r.json(); msg = j.message || j.hint || msg; } catch {}
    throw new Error(msg);
  }
  return r.status === 204 ? null : r.json();
}
// Builds this browser published: [{ id, token, cls, title, tag, notes, date }]
const myBuilds = () => store.get('mine', []);
function rememberMine(entry) {
  const all = myBuilds().filter(m => m.id !== entry.id);
  all.unshift(entry);
  store.set('mine', all);
}
const isMine = id => myBuilds().some(m => m.id === id) || store.get('published', []).includes(id);

function notSetUp() {
  toast('Public builds are not set up yet — see README → Public builds', 4000);
}

// Load a build + packed edits for a class (used by #pub links and the browser)
async function loadShared(cls, build, packed, level) {
  let diff = {};
  if (packed) {
    try { diff = await unpack(packed); }
    catch { toast('Could not read the edits in this build', 4000); diff = {}; }
  }
  const mine = store.get('edits:' + cls);
  if (mine && JSON.stringify(mine) !== JSON.stringify(diff) &&
      !confirm('Loading this build replaces your current edits for this class. Continue? (Save them first via More → Save theorycraft if you want to keep them.)')) return false;
  await selectClass(cls, { build: build || '', diff });
  if (!Object.keys(diff).length) store.del('edits:' + cls);
  return true;
}

function openPublish() {
  if (!pubReady()) return notSetUp();
  if (!S.cls || !S.trees.length) return;
  const dlg = $('#publishDialog');
  const d = computeDiff();
  const nChanges = describeChanges().length;
  const split = S.trees.map(treeSpent).join('/');
  const pts = $('#pubPoints');
  pts.checked = false;
  pts.disabled = !totalSpent();
  $('#pubPointsLabel').textContent = totalSpent() ? `Also include my talent points (${split}, level ${totalSpent() + FIRST_TALENT_LEVEL - 1})` : 'Also include my talent points (none spent)';
  const drawSummary = () => {
    $('#pubSummary').innerHTML = `<b>${esc(S.cls.name)}</b> · all trees and abilities · ` +
      (nChanges ? `<span class="pub-edits">${nChanges} change${nChanges > 1 ? 's' : ''}</span>` : 'no talent changes') +
      (pts.checked ? ` · points ${esc(split)}` : ' · no points');
  };
  pts.onchange = drawSummary;
  drawSummary();

  // Update one of my builds for this class, or publish a new one
  const mine = myBuilds().filter(m => m.cls === S.cls.id);
  const modeBox = $('#pubMode');
  let target = mine[0] || null; // default: update the latest one
  const fill = m => {
    $('#pubTitle').value = m?.title || '';
    $('#pubNotes').value = m?.notes || '';
    $('#pubTag').value = m?.tag || 'Other';
    $('#pubSubmit').textContent = m ? 'Update build' : 'Publish new build';
  };
  $('#pubTag').replaceChildren(...TAGS.map(t => h('option', { value: t }, t)));
  if (mine.length) {
    const sel = h('select', { onchange: e => { target = mine.find(m => m.id === e.target.value); fill(target); } },
      ...mine.map(m => h('option', { value: m.id }, `${m.title} (${new Date(m.date).toLocaleDateString()})`)));
    const rNew = h('input', { type: 'radio', name: 'pubmode', onchange: () => { target = null; sel.disabled = true; fill(null); } });
    const rUpd = h('input', { type: 'radio', name: 'pubmode', checked: true, onchange: () => { target = mine.find(m => m.id === sel.value); sel.disabled = false; fill(target); } });
    modeBox.replaceChildren(
      h('label', { class: 'pub-opt' }, rUpd, h('span', {}, 'Update my published build (keeps its 👍 and link)'), sel),
      h('label', { class: 'pub-opt' }, rNew, h('span', {}, 'Publish as a new build')),
    );
    modeBox.hidden = false;
  } else {
    modeBox.replaceChildren();
    modeBox.hidden = true;
  }
  fill(target);
  $('#pubAuthor').value = store.get('author', '');
  $('#pubError').textContent = '';

  const btn = $('#pubSubmit');
  btn.disabled = false;
  btn.onclick = async e => {
    e.preventDefault();
    const title = $('#pubTitle').value.trim();
    if (title.length < 3) { $('#pubError').textContent = 'Give it a title (at least 3 characters).'; return; }
    const withPts = pts.checked && totalSpent() > 0;
    if (!nChanges && !withPts) { $('#pubError').textContent = 'Nothing to publish yet: make some talent changes, or tick "include my talent points".'; return; }
    const author = $('#pubAuthor').value.trim().slice(0, 40) || 'Anonymous';
    store.set('author', author === 'Anonymous' ? '' : author);
    const p = {
      class: S.cls.id, title: title.slice(0, 80), author, tag: $('#pubTag').value,
      notes: $('#pubNotes').value.trim().slice(0, 2000),
      build: withPts ? encodeBuild() : '', split: withPts ? split : '', level: withPts ? S.level : 60,
      edits: Object.keys(d).length ? await pack(d) : '', edit_count: nChanges,
    };
    btn.disabled = true;
    try {
      let id, token;
      if (target) {
        if (!confirm(`Overwrite “${target.title}” with what you have now?`)) { btn.disabled = false; return; }
        await sb('rpc/update_build', { method: 'POST', body: { b: target.id, token: target.token, p } });
        id = target.id; token = target.token;
      } else {
        token = crypto.randomUUID();
        id = await sb('rpc/publish_build', { method: 'POST', body: { p, token } });
      }
      rememberMine({ id, token, cls: S.cls.id, title: p.title, tag: p.tag, notes: p.notes, date: Date.now() });
      dlg.close();
      await copy(`${location.origin}${location.pathname}#pub=${id}`, target ? 'Build updated! Link copied' : 'Published! Link copied');
    } catch (err) {
      $('#pubError').textContent = (target ? 'Could not update: ' : 'Could not publish: ') + err.message;
      btn.disabled = false;
    }
  };
  dlg.showModal();
  $('#pubTitle').focus();
}

async function deleteMine(id) {
  const m = myBuilds().find(x => x.id === id);
  if (!m) return;
  if (!confirm(`Delete “${m.title}” from the public builds? This can't be undone.`)) return;
  try {
    const ok = await sb('rpc/delete_build', { method: 'POST', body: { b: id, token: m.token } });
    if (!ok) throw new Error('not found');
    store.set('mine', myBuilds().filter(x => x.id !== id));
    browseState.rows = browseState.rows.filter(r => r.id !== id);
    drawBrowse();
    toast('Build deleted');
  } catch (err) { toast('Could not delete: ' + err.message, 4000); }
}

const browseState = { cls: null, tag: '', sort: 'top', rows: [], done: false };
function openBrowse() {
  if (!pubReady()) return notSetUp();
  browseState.cls = S.cls?.id && S.cls.id !== 'example' ? S.cls.id : '';
  drawBrowseFilters();
  fetchBrowse(true);
  $('#browseDialog').showModal();
}
function drawBrowseFilters() {
  const st = browseState;
  const clsSel = h('select', { onchange: e => { st.cls = e.target.value; fetchBrowse(true); } },
    h('option', { value: '' }, 'All classes'),
    ...S.classes.filter(c => c.id !== 'example').map(c => h('option', { value: c.id, selected: c.id === st.cls }, c.name)));
  const chip = (val, label, key) => h('button', {
    type: 'button', class: 'chip' + (st[key] === val ? ' active' : ''),
    onclick: () => { st[key] = val; drawBrowseFilters(); fetchBrowse(true); },
  }, label);
  $('#browseFilters').replaceChildren(
    clsSel,
    h('div', { class: 'chips' }, chip('', 'All', 'tag'), ...TAGS.map(t => chip(t, t, 'tag'))),
    h('div', { class: 'chips' }, chip('top', '👍 Top', 'sort'), chip('new', 'Newest', 'sort')),
  );
}
async function fetchBrowse(reset) {
  const st = browseState;
  if (reset) { st.rows = []; st.done = false; }
  const list = $('#browseList');
  if (reset) list.replaceChildren(h('li', { class: 'browse-empty' }, 'Loading…'));
  const q = new URLSearchParams({
    select: 'id,created_at,updated_at,class,title,author,tag,notes,build,split,level,edit_count,votes',
    order: st.sort === 'top' ? 'votes.desc,created_at.desc' : 'created_at.desc',
    limit: '40', offset: String(st.rows.length),
  });
  if (st.cls) q.set('class', 'eq.' + st.cls);
  if (st.tag) q.set('tag', 'eq.' + st.tag);
  try {
    const rows = await sb('builds?' + q);
    st.rows.push(...rows);
    st.done = rows.length < 40;
    drawBrowse();
  } catch (err) {
    list.replaceChildren(h('li', { class: 'browse-empty' }, 'Could not load builds: ' + err.message));
  }
}
function drawBrowse() {
  const st = browseState;
  const voted = new Set(store.get('voted', []));
  const list = $('#browseList');
  if (!st.rows.length) { list.replaceChildren(h('li', { class: 'browse-empty' }, 'No builds yet — publish the first one!')); return; }
  list.replaceChildren(...st.rows.map(r => {
    const meta = S.classes.find(c => c.id === r.class) || { name: r.class, icon: 'classicon_' + r.class };
    const voteBtn = h('button', {
      class: 'vote' + (voted.has(r.id) ? ' on' : ''), title: voted.has(r.id) ? 'Remove your thumbs up' : 'Thumbs up',
      onclick: async () => {
        const up = !voted.has(r.id);
        voteBtn.disabled = true;
        try {
          r.votes = await sb('rpc/vote', { method: 'POST', body: { b: r.id, v: voterId(), up } });
          up ? voted.add(r.id) : voted.delete(r.id);
          store.set('voted', [...voted]);
        } catch (err) { toast('Vote failed: ' + err.message, 3500); }
        drawBrowse();
      },
    }, '👍 ', String(r.votes));
    return h('li', { class: 'browse-row' },
      iconImg(meta.icon || 'classicon_' + r.class, { class: 'browse-cls', title: meta.name }),
      h('div', { class: 'browse-body' },
        h('div', { class: 'browse-title' }, r.title, isMine(r.id) ? h('span', { class: 'browse-mine' }, 'yours') : null),
        h('div', { class: 'browse-meta' },
          `${meta.name} · ${r.tag} · by ${r.author} · ${r.updated_at ? 'updated ' + new Date(r.updated_at).toLocaleDateString() : new Date(r.created_at).toLocaleDateString()}`,
          r.edit_count ? h('span', { class: 'browse-edits', title: 'This build changes talents or abilities' }, ` · ✎ ${r.edit_count} change${r.edit_count > 1 ? 's' : ''}`) : null,
          r.build ? h('span', { class: 'browse-pts', title: 'Talent points included' }, ` · ● ${r.split}`) : null),
        r.notes ? h('div', { class: 'browse-notes' }, r.notes) : null,
      ),
      h('div', { class: 'browse-actions' },
        voteBtn,
        ...(r.build
          ? [h('button', { class: 'primary', title: 'Load the talent changes and the points', onclick: () => loadPublished(r.id, true) }, 'Load with points'),
             h('button', { title: 'Load only the talent/ability changes, no points spent', onclick: () => loadPublished(r.id, false) }, 'Changes only')]
          : [h('button', { class: 'primary', onclick: () => loadPublished(r.id, false) }, 'Load')]),
        h('button', { title: 'Copy link', onclick: () => copy(`${location.origin}${location.pathname}#pub=${r.id}`, 'Link copied') }, '🔗'),
        myBuilds().some(m => m.id === r.id) ? h('button', { class: 'danger', title: 'Delete your build', onclick: () => deleteMine(r.id) }, '🗑') : null,
      ),
    );
  }), ...(st.done ? [] : [h('li', { class: 'browse-more' }, h('button', { onclick: () => fetchBrowse(false) }, 'Load more'))]));
}
async function loadPublished(id, withPoints = true) {
  if (!pubReady()) return notSetUp();
  try {
    const rows = await sb('builds?select=*&id=eq.' + encodeURIComponent(id));
    const r = rows?.[0];
    if (!r) return toast('That build no longer exists', 3500);
    if ($('#browseDialog').open) $('#browseDialog').close();
    const pts = withPoints && r.build;
    if (await loadShared(r.class, pts ? r.build : '', r.edits, pts ? r.level : null))
      toast(`Loaded “${r.title}” by ${r.author}${r.build && !pts ? ' (changes only)' : ''}`, 3000);
  } catch (err) { toast('Could not load build: ' + err.message, 4000); }
}

// ---------------------------------------------------------------- misc
function showNotice(html) { const n = $('#notice'); n.innerHTML = html; n.hidden = false; }
function hideNotice() { $('#notice').hidden = true; }
function setMode(m) {
  S.mode = m;
  if (m === 'build') S.sel = null;
  store.set('mode', m);
  hideTooltip();
  renderAll();
}

function wire() {
  $('#modeBuild').onclick = () => setMode('build');
  $('#modeEdit').onclick = () => setMode('edit');
  $('#btnResetBuild').onclick = () => { S.ranks.clear(); saveBuild(); renderTrees(); };
  $('#btnUndo').onclick = undo;
  $('#btnRedo').onclick = redo;
  $('#btnShare').onclick = () => S.cls && S.trees.length && shareLink();
  $('#btnRestoreAll').onclick = restoreAll;
  $('#btnPublish').onclick = openPublish;
  $('#btnBrowse').onclick = openBrowse;
  $('#btnCopyChanges').onclick = () => { const t = changesText(); t ? copy(t, 'Changes copied') : toast('No changes yet'); };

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
      if (!store.get('base:' + S.cls.id)) return toast('Already using the normal data');
      store.del('base:' + S.cls.id); S.jsonCache.delete(S.cls.id); return selectClass(S.cls.id);
    }
    if (!S.trees.length) return;
    ({
      save: saveTheorycraft,
      saves: showSaves,
      snapshot: snapshotLink,
      copyText: () => copy(buildText(), 'Build copied as text'),
      export: exportJson,
      resetEdits: () => {
        if (!confirm(`Discard every edit for ${S.cls.name}? (Ctrl+Z still works afterwards.)`)) return;
        edit(() => { S.trees = applyDiff(S.base, {}); S.spells = applySpellDiff(S.baseSpells, {}); S.sel = null; });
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
    if (e.key === 'Escape') return select(null);
    if (isSpellUid(S.sel)) {
      if (e.key === 'Delete') { e.preventDefault(); deleteSpell(S.sel); }
      return;
    }
    const keys = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (keys[e.key]) { e.preventDefault(); nudge(...keys[e.key]); }
    else if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteTalent(S.sel); }
    else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicateTalent(S.sel); }
  });
  document.addEventListener('focusout', () => { S.pendingSnap = null; });
  addEventListener('resize', () => requestAnimationFrame(drawArrows));
  addEventListener('hashchange', () => bootFromHash());
}

async function bootFromHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.get('s')) {
    try {
      const rows = await sb('shares?select=class,build,edits&id=eq.' + encodeURIComponent(p.get('s')));
      const r = rows?.[0];
      if (r) await loadShared(r.class, r.build, r.edits, null);
      else toast('That link has expired or is wrong', 4000);
    } catch (err) { toast('Could not open the link: ' + err.message, 4000); }
    history.replaceState(null, '', location.pathname + location.search);
    return !!S.cls;
  }
  if (p.get('pub')) {
    await loadPublished(p.get('pub'));
    history.replaceState(null, '', location.pathname + location.search);
    return !!S.cls;
  }
  const c = p.get('c');
  if (!c) return false;
  let diff = null;
  if (p.get('e')) {
    try { diff = await unpack(p.get('e')); }
    catch { toast('Could not read the edits in this link', 4000); }
    const mine = store.get('edits:' + c);
    if (diff && mine && JSON.stringify(mine) !== JSON.stringify(diff) &&
        !confirm('This link contains edits. Load them? (Your current edits for this class are replaced — save them first via More → Save theorycraft if you want to keep them.)')) diff = null;
  } else if (p.has('b')) {
    if (store.get('edits:' + c) && confirm('This link is for the original talents. Ignore your local edits for this class while viewing it?')) diff = {};
  }
  await selectClass(c, { build: p.get('b') || '', diff });
  history.replaceState(null, '', location.pathname + location.search);
  return true;
}

async function boot() {
  wire();
  S.mode = store.get('mode', 'build');
  if (!(await loadClasses())) return;
  if (await bootFromHash()) return;
  const last = store.get('lastClass');
  const first = S.classes.find(c => c.id === last) || S.classes[0];
  if (first) await selectClass(first.id);
}

boot();
})();
