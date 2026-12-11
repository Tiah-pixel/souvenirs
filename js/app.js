// Ma boîte à souvenirs — application principale
import * as db from './db.js';
import { makeThumbnail, readExifDate, toISODate } from './images.js';
import * as backup from './backup.js';
import {
  esc, $, $$, icon, toast, openSheet, closeTopSheet, sheetHead, confirmDialog, alertDialog,
  progressSheet, formatBytes, parseISODate, fmtDate, plural, capitalize,
} from './ui.js';

export const APP_VERSION = '1.0.0';

const COLORS = ['rose', 'lavender', 'mauve', 'peach', 'cream', 'butter', 'sage', 'sky'];
const COLOR_HEX = { rose: '#f6dde2', lavender: '#e6def5', mauve: '#efd3e6', peach: '#fbe3d3', cream: '#f6ecdf', butter: '#fbf0c9', sage: '#e3ecdf', sky: '#dde9f6' };
const EMOJIS = ['🌸', '💕', '💌', '✈️', '☕', '🎂', '⭐', '🎀', '🌷', '🍓', '🌙', '📷', '🧸', '🌿', '🐚', '🎨', '📚', '🎵', '🍰', '🌈', '🦋', '🏡', '🐾', '💐', '🎄', '🏖️', '🍂', '❄️', '👶', '👭', '💍', '🥂'];
const DEFAULT_CATEGORIES = [
  ['My little moments', '🌸', 'rose'],
  ['My people', '💕', 'lavender'],
  ['Love memories', '💌', 'mauve'],
  ['Travel diary', '✈️', 'sky'],
  ['Everyday life', '☕', 'cream'],
  ['Special occasions', '🎂', 'peach'],
  ['My favorites', '⭐', 'butter'],
  ['Little things I love', '🎀', 'sage'],
];
const PATTERNS = [['dots', 'Pois'], ['gingham', 'Vichy'], ['stripes', 'Rayures'], ['stars', 'Étoiles'], ['hearts', 'Cœurs'], ['plain', 'Uni']];
const DEFAULT_BANNER = { title: 'Ma boîte à souvenirs', subtitle: 'petits bonheurs & jolis moments', color: 'rose', pattern: 'dots', imageId: null };
const VIEW_MODES = [['grid', 'Grille', 'grid'], ['collage', 'Collage', 'collage'], ['polaroid', 'Polaroid', 'polaroid']];
const BACKUP_REMINDER_DAYS = 7;

const state = {
  photos: [],
  categories: [],
  collections: [],
  settings: {},
  select: null,        // {ids:Set, context:{type,id}}
  listIds: [],         // ordre des photos affichées (pour la visionneuse)
  installDismissed: false,
};

const view = () => document.getElementById('view');
const isStandalone = () => window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/* =========================================================
   Chargement des données
   ========================================================= */
async function loadAll() {
  const [photos, categories, collections, settings] = await Promise.all([
    db.getAll(db.STORES.photos), db.getAll(db.STORES.categories),
    db.getAll(db.STORES.collections), db.getAll(db.STORES.settings),
  ]);
  state.photos = photos;
  state.categories = categories.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  state.collections = collections.sort((a, b) => b.createdAt - a.createdAt);
  state.settings = Object.fromEntries(settings.map(s => [s.key, s.value]));
}

async function seedIfNeeded() {
  if (state.settings.initialized) return;
  const now = Date.now();
  const entries = DEFAULT_CATEGORIES.map(([name, emoji, color], i) => ({
    store: db.STORES.categories,
    value: { id: db.uid('c'), name, emoji, color, cover: null, order: i, createdAt: now + i },
  }));
  entries.push({ store: db.STORES.settings, value: { key: 'initialized', value: true } });
  entries.push({ store: db.STORES.settings, value: { key: 'banner', value: { ...DEFAULT_BANNER } } });
  entries.push({ store: db.STORES.settings, value: { key: 'viewMode', value: 'polaroid' } });
  await db.putMany(entries);
  await loadAll();
}

async function setSetting(key, value) {
  await db.setSetting(key, value);
  state.settings[key] = value;
}

const banner = () => ({ ...DEFAULT_BANNER, ...(state.settings.banner || {}) });
const viewMode = () => state.settings.viewMode || 'polaroid';
const sortAsc = () => state.settings.sortOrder === 'asc';
const catById = id => state.categories.find(c => c.id === id);
const colById = id => state.collections.find(c => c.id === id);
const photoById = id => state.photos.find(p => p.id === id);

function sortPhotos(list, asc = sortAsc()) {
  const s = [...list].sort((a, b) => (a.date === b.date ? a.createdAt - b.createdAt : (a.date < b.date ? -1 : 1)));
  return asc ? s : s.reverse();
}
function photosOfCategory(id) {
  if (id === 'none') return state.photos.filter(p => !p.categoryId || !catById(p.categoryId));
  return state.photos.filter(p => p.categoryId === id);
}
function photosOfCollection(col) {
  const ids = new Set(col.photoIds || []);
  return state.photos.filter(p => ids.has(p.id));
}
function photoTitle(p) { return p.title || fmtDate(p.date) || 'Souvenir'; }

/* =========================================================
   Images : URL locales et chargement différé
   ========================================================= */
const urlCache = new Map();
async function blobUrl(store, id) {
  const key = store + ':' + id;
  if (urlCache.has(key)) return urlCache.get(key);
  const row = await db.get(store, id);
  if (!row) return null;
  const url = URL.createObjectURL(new Blob([row.data], { type: row.type || 'image/jpeg' }));
  urlCache.set(key, url);
  return url;
}
function forgetUrl(store, id) {
  const key = store + ':' + id;
  const u = urlCache.get(key);
  if (u) { URL.revokeObjectURL(u); urlCache.delete(key); }
}
function trimUrlCache() {
  if (urlCache.size < 500) return;
  for (const u of urlCache.values()) URL.revokeObjectURL(u);
  urlCache.clear();
}

const io = 'IntersectionObserver' in window
  ? new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) { io.unobserve(e.target); loadImg(e.target); }
  }, { rootMargin: '400px 0px' })
  : null;

async function loadImg(img) {
  const url = await blobUrl(img.dataset.store, img.dataset.id);
  if (!url) return;
  img.onload = () => img.classList.add('ready');
  img.src = url;
}
function hydrate(root) {
  root.querySelectorAll('img[data-id]:not([data-h])').forEach(img => {
    img.dataset.h = '1';
    if (io) io.observe(img); else loadImg(img);
  });
  root.querySelectorAll('[data-bg-id]:not([data-h])').forEach(async el => {
    el.dataset.h = '1';
    const url = await blobUrl(el.dataset.bgStore, el.dataset.bgId);
    if (url) el.style.backgroundImage = `url("${url}")`;
  });
}
const thumbImg = (id, extra = '') => `<img data-store="thumbs" data-id="${esc(id)}" alt="" ${extra}>`;

/** Référence de l'image de couverture d'une catégorie ou collection. */
function coverRef(item, photos) {
  const c = item.cover;
  if (c && c.kind === 'asset') return { store: 'assets', id: c.id };
  if (c && c.kind === 'photo' && photoById(c.id)) return { store: 'thumbs', id: c.id };
  const latest = sortPhotos(photos, false)[0];
  return latest ? { store: 'thumbs', id: latest.id } : null;
}
const refImg = ref => ref ? `<img data-store="${ref.store}" data-id="${esc(ref.id)}" alt="">` : '';

/* =========================================================
   Routeur
   ========================================================= */
function parseRoute() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, query] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  return { name: parts[0] || 'home', id: parts[1] ? decodeURIComponent(parts[1]) : null, params: new URLSearchParams(query || '') };
}

let lastRouteKey = '';
function render({ keepScroll = false } = {}) {
  const route = parseRoute();
  const routeKey = location.hash;
  const scroll = window.scrollY;
  if (routeKey !== lastRouteKey) { exitSelect(false); trimUrlCache(); }
  const pages = { home: renderHome, categories: renderCategories, collections: renderCollections, category: renderCategory, collection: renderCollection, timeline: renderTimeline, settings: renderSettings };
  const fn = pages[route.name] || renderHome;
  const html = fn(route);
  const v = view();
  v.innerHTML = html;
  hydrate(v);
  const tab = { home: 'home', categories: 'categories', collections: 'categories', category: 'categories', collection: 'categories', timeline: 'timeline', settings: 'settings' }[route.name] || 'home';
  $$('#tabbar a').forEach(a => a.classList.toggle('active', a.dataset.tab === tab));
  if (route.name === 'settings') fillStorageCard();
  if (route.name === 'home') fillHomeAlerts();
  if (keepScroll || routeKey === lastRouteKey) window.scrollTo(0, scroll); else window.scrollTo(0, 0);
  lastRouteKey = routeKey;
  if (state.select) applySelectionClasses();
}
const refresh = () => render({ keepScroll: true });

/* =========================================================
   Rendu des listes de photos
   ========================================================= */
function viewModeBar(extraButtons = '') {
  const mode = viewMode();
  return `<div class="toolbar">
    <div class="seg" role="group" aria-label="Affichage">
      ${VIEW_MODES.map(([m, label, ic]) => `<button data-view="${m}" class="${m === mode ? 'on' : ''}" aria-pressed="${m === mode}">${icon(ic)}<span>${label}</span></button>`).join('')}
    </div>
    ${extraButtons}
    <button class="icon-btn ${state.select ? 'active' : ''}" data-act="select" aria-label="Sélectionner">${icon('select')}</button>
  </div>`;
}

function photoItem(p, mode) {
  const sel = '<span class="sel-mark"></span>';
  if (mode === 'grid') return `<div class="ph selectable" data-pid="${esc(p.id)}">${thumbImg(p.id)}${sel}</div>`;
  if (mode === 'collage') {
    const ratio = p.width && p.height ? `style="aspect-ratio:${p.width}/${p.height}"` : '';
    return `<div class="ph selectable" data-pid="${esc(p.id)}">${thumbImg(p.id, ratio)}${p.title ? `<div class="cap">${esc(p.title)}</div>` : ''}${sel}</div>`;
  }
  return `<div class="polaroid selectable" data-pid="${esc(p.id)}"><span class="tape"></span><div class="pimg">${thumbImg(p.id)}</div><div class="pcap">${esc(p.title || '')}<span class="pdate">${esc(fmtDate(p.date))}</span></div>${sel}</div>`;
}

function photoBlock(list, mode) {
  const cls = { grid: 'ph-grid', collage: 'ph-collage', polaroid: 'ph-polaroid' }[mode];
  return `<div class="${cls}">${list.map(p => photoItem(p, mode)).join('')}</div>`;
}

/** Liste de photos regroupées par mois. Met à jour l'ordre utilisé par la visionneuse. */
function photoList(photos, { group = true } = {}) {
  const mode = viewMode();
  const sorted = sortPhotos(photos);
  state.listIds = sorted.map(p => p.id);
  if (!group) return photoBlock(sorted, mode);
  const groups = [];
  for (const p of sorted) {
    const key = (p.date || '').slice(0, 7);
    if (!groups.length || groups[groups.length - 1].key !== key) groups.push({ key, items: [] });
    groups[groups.length - 1].items.push(p);
  }
  return groups.map(g => {
    const d = parseISODate(g.key + '-01');
    const label = d ? d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }) : 'Sans date';
    return `<div class="month-head"><h3>${esc(label)}</h3><span>${plural(g.items.length, 'photo', 'photos')}</span></div>${photoBlock(g.items, mode)}`;
  }).join('');
}

function emptyState({ title, text, button = '', emoji = '🌸' }) {
  return `<div class="empty">
    <div class="e-art">
      <div class="polaroid"><div class="pimg" style="background:var(--lav-2)">${emoji}</div></div>
      <div class="polaroid"><div class="pimg">${icon('heart')}</div></div>
    </div>
    <h3>${esc(title)}</h3><p>${esc(text)}</p>${button}</div>`;
}

/* =========================================================
   Page : Accueil
   ========================================================= */
function bannerHTML(b, { editable = true } = {}) {
  const deco = [];
  const positions = [[8, 14, 14], [78, 10, 18], [88, 52, 12], [64, 30, 10], [30, 8, 10], [48, 60, 9], [18, 46, 12]];
  const ic = b.pattern === 'hearts' ? 'heart' : (b.pattern === 'stars' ? 'star' : 'sparkle');
  const n = (b.pattern === 'hearts' || b.pattern === 'stars') ? positions.length : 3;
  for (let i = 0; i < n; i++) {
    const [x, y, s] = positions[i];
    deco.push(`<svg class="b-deco" style="left:${x}%;top:${y}%;width:${s}px;height:${s}px;opacity:${b.imageId ? .75 : .9}"><use href="#i-${ic}"/></svg>`);
  }
  return `<section class="banner c-${esc(b.color)} p-${esc(b.pattern)} ${b.imageId ? 'has-img' : ''}">
    ${b.imageId ? `<div class="b-img" data-bg-store="assets" data-bg-id="${esc(b.imageId)}"></div>` : ''}
    <svg class="b-bow"><use href="#i-bow"/></svg>
    ${deco.join('')}
    ${editable ? `<button class="icon-btn b-edit" data-act="edit-banner" aria-label="Personnaliser le bandeau">${icon('edit')}</button>` : ''}
    <h1 class="b-title">${esc(b.title)}</h1>
    ${b.subtitle ? `<div class="b-sub">${esc(b.subtitle)}</div>` : ''}
  </section>`;
}

function catMini(c) {
  const photos = photosOfCategory(c.id);
  const ref = coverRef(c, photos);
  return `<a class="cat-mini" href="#/category/${encodeURIComponent(c.id)}">
    <div class="cm-cover c-${esc(c.color)}">${esc(c.emoji || '🌸')}${refImg(ref)}</div>
    <div class="cm-name">${esc(c.name)}</div></a>`;
}

function colCard(col) {
  const photos = sortPhotos(photosOfCollection(col), false);
  const ref = coverRef(col, photos);
  const others = photos.filter(p => !ref || p.id !== ref.id).slice(0, 2);
  const layers = [
    others[1] ? `<div>${thumbImg(others[1].id)}</div>` : `<div class="c-${esc(col.color)}"></div>`,
    others[0] ? `<div>${thumbImg(others[0].id)}</div>` : `<div class="c-${esc(col.color)}"></div>`,
    `<div class="c-${esc(col.color)}">${ref ? refImg(ref) : esc(col.emoji || '📷')}</div>`,
  ];
  return `<a class="col-card" href="#/collection/${encodeURIComponent(col.id)}">
    <div class="col-stack">${layers.join('')}</div>
    <div style="min-width:0"><div class="cl-name">${esc(col.emoji ? col.emoji + ' ' : '')}${esc(col.name)}</div>
    <div class="cl-count">${plural(photos.length, 'souvenir', 'souvenirs')}</div></div>
    ${icon('chev', 'cl-chev')}</a>`;
}

function renderHome() {
  const today = new Date();
  const dateStr = capitalize(today.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }));
  const recent = [...state.photos].sort((a, b) => b.createdAt - a.createdAt).slice(0, 10);
  const md = toISODate(today).slice(5);
  const onThisDay = state.photos.filter(p => p.date && p.date.slice(5) === md && +p.date.slice(0, 4) < today.getFullYear());
  state.listIds = recent.map(p => p.id);

  let html = `<div class="date-line">${esc(dateStr)}</div>${bannerHTML(banner())}<div id="home-alerts"></div>`;

  html += `<div class="section-title"><h2>${icon('sparkle')}Mes catégories</h2><a href="#/categories">Tout voir</a></div>
    <div class="cat-scroll">${state.categories.map(catMini).join('')}
      <button class="cat-mini" data-act="new-category" style="border:0;background:none;padding:0">
        <div class="cm-cover" style="background:rgba(255,255,255,.6);border:2px dashed var(--rose-2);color:var(--rose-ink)">${icon('plus')}</div>
        <div class="cm-name">Nouvelle</div></button>
    </div>`;

  html += `<div class="section-title"><h2>${icon('sparkle')}Derniers souvenirs</h2>${recent.length ? '<a href="#/timeline">Chronologie</a>' : ''}</div>`;
  if (recent.length) {
    html += `<div class="strip" data-list="recent">${recent.map(p => `<div class="polaroid" data-pid="${esc(p.id)}"><span class="tape"></span><div class="pimg">${thumbImg(p.id)}</div><div class="pcap">${esc(p.title || '')}<span class="pdate">${esc(fmtDate(p.date))}</span></div></div>`).join('')}</div>`;
  } else {
    html += emptyState({
      title: 'Ta boîte est encore vide',
      text: 'Ajoute tes premières photos depuis ta galerie : elles resteront rangées ici, sur ton iPhone.',
      button: `<button class="btn primary" data-act="import">${icon('plus')}Ajouter mes premières photos</button>`,
    });
  }

  if (onThisDay.length) {
    const p = onThisDay[0];
    const years = today.getFullYear() - +p.date.slice(0, 4);
    html += `<div class="section-title"><h2>${icon('sparkle')}Ce jour-là</h2></div>
      <div class="card onthisday" data-otd="${esc(p.id)}">
        <div class="polaroid" data-pid="${esc(p.id)}" data-single="1"><span class="tape"></span><div class="pimg">${thumbImg(p.id)}</div><div class="pcap">${esc(p.title || '')}</div></div>
        <div class="otd-text"><b>Il y a ${years} an${years > 1 ? 's' : ''}…</b>${esc(fmtDate(p.date))}${onThisDay.length > 1 ? `<br>et ${plural(onThisDay.length - 1, 'autre souvenir', 'autres souvenirs')} ce jour-là` : ''}</div>
      </div>`;
  }

  html += `<div class="section-title"><h2>${icon('sparkle')}Mes collections</h2><a href="#/collections">Tout voir</a></div>`;
  if (state.collections.length) {
    html += `<div class="col-list">${state.collections.slice(0, 3).map(colCard).join('')}</div>`;
  } else {
    html += `<div class="card"><p style="margin-top:0">Les collections regroupent des photos de plusieurs catégories : « Été 2026 », « Mes plus belles photos », « Anniversaire de Léa »…</p>
      <button class="btn lav block" data-act="new-collection">${icon('plus')}Créer ma première collection</button></div>`;
  }

  html += `<div class="section-title"><h2>${icon('sparkle')}En quelques chiffres</h2></div>
    <div class="stats">
      <div class="stat"><b>${state.photos.length.toLocaleString('fr-FR')}</b><span>souvenirs</span></div>
      <div class="stat"><b>${state.categories.length}</b><span>catégories</span></div>
      <div class="stat"><b>${state.collections.length}</b><span>collections</span></div>
    </div>
    <div class="ribbon-divider">${icon('bow')}</div>
    <p class="footer-note">${icon('heart')} Tes souvenirs restent sur cet appareil, rien n'est envoyé sur internet.</p>`;
  return html;
}

async function fillHomeAlerts() {
  const box = document.getElementById('home-alerts');
  if (!box) return;
  const alerts = [];
  if (!isStandalone() && !state.installDismissed) {
    if (state.photos.length && isIOS()) {
      alerts.push(`<div class="alert danger">${icon('info')}<div class="alert-body"><b>Tu utilises l'application dans Safari</b>Les photos ajoutées ici sont séparées de l'application installée, et Safari peut les effacer après 7 jours sans visite. Installe l'app sur l'écran d'accueil et fais une sauvegarde.<div class="alert-actions"><button data-act="install-help">Comment installer ?</button><button data-act="backup">Sauvegarder</button></div></div></div>`);
    } else {
      alerts.push(`<div class="alert info">${icon('info')}<div class="alert-body"><b>Installe l'app sur ton écran d'accueil</b>C'est là que tes souvenirs sont le mieux protégés. Ajoute tes photos depuis l'icône installée.<div class="alert-actions"><button data-act="install-help">Comment faire ?</button><button data-act="dismiss-install">Plus tard</button></div></div></div>`);
    }
  }
  const last = state.settings.lastBackupAt || 0;
  const unsaved = state.photos.filter(p => p.createdAt > last).length;
  const days = last ? (Date.now() - last) / 86400000 : Infinity;
  if (unsaved > 0 && (days > BACKUP_REMINDER_DAYS || unsaved >= 25)) {
    alerts.push(`<div class="alert">${icon('shield')}<div class="alert-body"><b>${plural(unsaved, 'souvenir pas encore sauvegardé', 'souvenirs pas encore sauvegardés')}</b>${last ? `Dernière sauvegarde : ${new Date(last).toLocaleDateString('fr-FR')}.` : "Tu n'as encore jamais fait de sauvegarde."} Une sauvegarde te protège si l'iPhone est perdu ou si l'app est supprimée.<div class="alert-actions"><button data-act="backup">Sauvegarder maintenant</button></div></div></div>`);
  }
  const info = await backup.storageInfo();
  if (info.usage && info.quota && info.usage / info.quota > 0.85) {
    alerts.push(`<div class="alert danger">${icon('info')}<div class="alert-body"><b>L'espace de stockage est presque plein</b>${formatBytes(info.usage)} utilisés sur ${formatBytes(info.quota)}. Fais une sauvegarde, puis libère de la place sur ton iPhone.</div></div>`);
  }
  box.innerHTML = alerts.join('');
}

/* =========================================================
   Pages : Catégories et collections
   ========================================================= */
function segCatCol(active) {
  return `<div class="seg"><a href="#/categories" class="${active === 'cat' ? 'on' : ''}">${icon('cats')}Catégories</a><a href="#/collections" class="${active === 'col' ? 'on' : ''}">${icon('bookmark')}Collections</a></div>`;
}

function catCard(c, count, ref) {
  return `<a class="cat-card ${ref ? 'has-cover' : ''}" href="#/category/${encodeURIComponent(c.id)}">
    <div class="cc-cover c-${esc(c.color || 'cream')}">${ref ? refImg(ref) : esc(c.emoji || '🌸')}</div>
    ${ref ? `<div class="cc-emoji">${esc(c.emoji || '🌸')}</div>` : ''}
    <div class="cc-body"><div class="cc-name">${esc(c.name)}</div><div class="cc-count">${plural(count, 'souvenir', 'souvenirs')}</div></div></a>`;
}

function renderCategories() {
  const orphans = photosOfCategory('none');
  let html = `<div class="topbar"><h1>Mes catégories<span class="sub">${plural(state.categories.length, 'catégorie', 'catégories')}</span></h1>
    <button class="icon-btn" data-act="reorder-cats" aria-label="Réorganiser">${icon('move')}</button></div>
    ${segCatCol('cat')}<div class="cat-grid">`;
  for (const c of state.categories) {
    const photos = photosOfCategory(c.id);
    html += catCard(c, photos.length, coverRef(c, photos));
  }
  if (orphans.length) {
    html += catCard({ id: 'none', name: 'Sans catégorie', emoji: '🗂️', color: 'cream' }, orphans.length, coverRef({}, orphans));
  }
  html += `<button class="cat-card add" data-act="new-category">${icon('plus')}Nouvelle catégorie</button></div>`;
  return html;
}

function renderCollections() {
  let html = `<div class="topbar"><h1>Mes collections<span class="sub">${plural(state.collections.length, 'collection', 'collections')}</span></h1></div>${segCatCol('col')}`;
  if (!state.collections.length) {
    html += emptyState({
      title: 'Aucune collection pour le moment',
      text: 'Une collection rassemble des photos de différentes catégories, sans les déplacer. Une même photo peut être dans plusieurs collections.',
      button: `<button class="btn primary" data-act="new-collection">${icon('plus')}Créer une collection</button>`,
      emoji: '📷',
    });
  } else {
    html += `<div class="col-list">${state.collections.map(colCard).join('')}</div>
      <div class="btn-row"><button class="btn lav" data-act="new-collection">${icon('plus')}Nouvelle collection</button></div>`;
  }
  return html;
}

function renderCategory(route) {
  const id = route.id;
  const c = id === 'none' ? { id: 'none', name: 'Sans catégorie', emoji: '🗂️', color: 'cream' } : catById(id);
  if (!c) return `<div class="topbar"><a class="icon-btn" href="#/categories">${icon('back')}</a><h1>Catégorie introuvable</h1></div>`;
  const photos = photosOfCategory(c.id);
  let html = `<div class="topbar"><a class="icon-btn" href="#/categories" aria-label="Retour">${icon('back')}</a>
    <h1>${esc(c.emoji || '')} ${esc(c.name)}<span class="sub">${plural(photos.length, 'souvenir', 'souvenirs')}</span></h1>
    ${c.id !== 'none' ? `<button class="icon-btn" data-act="edit-category" data-id="${esc(c.id)}" aria-label="Personnaliser">${icon('edit')}</button>` : ''}</div>`;
  if (!photos.length) {
    return html + emptyState({
      title: 'Aucune photo ici pour le moment',
      text: 'Ajoute des photos depuis ta galerie, ou déplace-y des photos existantes.',
      button: `<button class="btn primary" data-act="import" data-cat="${esc(c.id)}">${icon('plus')}Ajouter des photos</button>`,
      emoji: c.emoji || '🌸',
    });
  }
  return html + viewModeBar() + photoList(photos);
}

function renderCollection(route) {
  const col = colById(route.id);
  if (!col) return `<div class="topbar"><a class="icon-btn" href="#/collections">${icon('back')}</a><h1>Collection introuvable</h1></div>`;
  const photos = photosOfCollection(col);
  let html = `<div class="topbar"><a class="icon-btn" href="#/collections" aria-label="Retour">${icon('back')}</a>
    <h1>${esc(col.emoji || '')} ${esc(col.name)}<span class="sub">${plural(photos.length, 'souvenir', 'souvenirs')}</span></h1>
    <button class="icon-btn" data-act="edit-collection" data-id="${esc(col.id)}" aria-label="Personnaliser">${icon('edit')}</button></div>
    <div class="btn-row" style="margin:0 0 14px"><button class="btn ghost" data-act="collection-add" data-id="${esc(col.id)}">${icon('plus')}Ajouter des photos à la collection</button></div>`;
  if (!photos.length) {
    return html + emptyState({ title: 'Collection vide', text: 'Choisis des photos parmi tous tes souvenirs. Elles restent aussi dans leur catégorie.', emoji: col.emoji || '📷' });
  }
  return html + viewModeBar() + photoList(photos);
}

function renderTimeline(route) {
  const years = [...new Set(state.photos.map(p => (p.date || '').slice(0, 4)).filter(Boolean))].sort().reverse();
  const year = route.params.get('year');
  const photos = year ? state.photos.filter(p => (p.date || '').startsWith(year)) : state.photos;
  let html = `<div class="topbar"><h1>Chronologie<span class="sub">${plural(photos.length, 'souvenir', 'souvenirs')}${year ? ' en ' + esc(year) : ''}</span></h1></div>`;
  if (!state.photos.length) {
    return html + emptyState({ title: 'Ta chronologie se remplira ici', text: 'Tes photos seront rangées automatiquement par mois et par année.', button: `<button class="btn primary" data-act="import">${icon('plus')}Ajouter des photos</button>` });
  }
  html += `<div class="year-chips"><a class="chip ${!year ? 'on' : ''}" href="#/timeline">Toutes</a>${years.map(y => `<a class="chip ${y === year ? 'on' : ''}" href="#/timeline?year=${y}">${y}</a>`).join('')}</div>`;
  return html + viewModeBar() + photoList(photos);
}

/* =========================================================
   Page : Réglages (stockage, sauvegarde, restauration)
   ========================================================= */
function renderSettings() {
  const last = state.settings.lastBackupAt;
  const standalone = isStandalone();
  const mode = viewMode();
  return `<div class="topbar"><h1>Réglages<span class="sub">Stockage, sauvegarde et affichage</span></h1></div>

  <div class="card" id="storage-card"><h3>${icon('shield')}Mon stockage</h3><p>Calcul en cours…</p></div>

  <div class="card"><h3>${icon('download')}Sauvegarde complète</h3>
    <p>Crée un fichier .zip contenant <b>toutes</b> tes photos originales, catégories, collections, titres, dates, légendes et réglages.</p>
    <p class="small">${last ? `Dernière sauvegarde : <b>${new Date(last).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' })}</b> (${plural(state.settings.lastBackupPhotoCount || 0, 'photo', 'photos')}).` : '<b>Aucune sauvegarde pour le moment.</b>'}</p>
    <button class="btn primary block" data-act="backup">${icon('download')}Créer une sauvegarde</button>
    <p class="small muted">Conseil : enregistre-la dans « Fichiers › Sur mon iPhone », puis copie-la sur un ordinateur ou une clé USB. Une copie hors de l'iPhone te protège en cas de perte.</p>
  </div>

  <div class="card"><h3>${icon('upload')}Restaurer une sauvegarde</h3>
    <p>Sur un nouvel iPhone ou après une réinstallation : choisis le ou les fichiers .zip de ta sauvegarde (toutes les parties si elle en a plusieurs).</p>
    <label class="btn lav block">${icon('upload')}Choisir le fichier de sauvegarde<input type="file" id="restore-input" accept=".zip,application/zip,application/x-zip-compressed" multiple hidden></label>
  </div>

  <div class="card"><h3>${icon('polaroid')}Affichage</h3>
    <p class="small" style="margin-bottom:6px">Présentation des photos</p>
    <div class="seg">${VIEW_MODES.map(([m, label, ic]) => `<button data-view="${m}" class="${m === mode ? 'on' : ''}">${icon(ic)}${label}</button>`).join('')}</div>
    <p class="small" style="margin-bottom:6px">Ordre des photos</p>
    <div class="seg"><button data-order="desc" class="${!sortAsc() ? 'on' : ''}">Récentes d'abord</button><button data-order="asc" class="${sortAsc() ? 'on' : ''}">Anciennes d'abord</button></div>
    <button class="btn ghost block" data-act="reorder-cats">${icon('move')}Réorganiser mes catégories</button>
    <div style="height:10px"></div>
    <button class="btn ghost block" data-act="edit-banner">${icon('edit')}Personnaliser le bandeau d'accueil</button>
  </div>

  <div class="card"><h3>${icon('home')}Écran d'accueil de l'iPhone</h3>
    ${standalone
      ? `<p><span class="status ok">Application installée</span></p><p class="small">Ajoute toujours tes photos depuis cette icône : c'est son espace de stockage qui contient tes souvenirs.</p><p class="small"><b>Attention :</b> supprimer l'icône de l'écran d'accueil efface les photos qu'elle contient. Fais d'abord une sauvegarde.</p>`
      : `<p><span class="status warn">Ouverte dans le navigateur</span></p>${installStepsHTML()}`}
  </div>

  <div class="card"><h3>${icon('heart')}À propos</h3>
    <p class="small">Ma boîte à souvenirs — version ${APP_VERSION}.<br>Tes photos sont enregistrées uniquement dans le stockage local de cet appareil (IndexedDB). Aucune photo n'est envoyée sur un serveur, et l'application fonctionne sans connexion.</p>
  </div>`;
}

function installStepsHTML() {
  return `<ol class="steps">
    <li>Ouvre cette page dans <b>Safari</b>.</li>
    <li>Touche le bouton <b>Partager</b> ${icon('share')} (en bas de l'écran, ou dans le menu « ··· »).</li>
    <li>Choisis <b>« Sur l'écran d'accueil »</b>, puis <b>Ajouter</b>.</li>
    <li>Ouvre ensuite l'application <b>depuis la nouvelle icône</b> et ajoute tes photos à partir de là.</li>
  </ol>`;
}

async function fillStorageCard() {
  const card = document.getElementById('storage-card');
  if (!card) return;
  const info = await backup.storageInfo();
  const ratio = info.usage && info.quota ? info.usage / info.quota : null;
  const pct = ratio != null ? Math.max(0.5, Math.min(100, ratio * 100)) : 0;
  const persisted = info.persisted === true ? '<span class="status ok">Activée</span>'
    : info.persisted === false ? '<span class="status warn">Non accordée</span>' : '<span class="status">Inconnue</span>';
  let html = `<h3>${icon('shield')}Mon stockage</h3>`;
  if (ratio != null) {
    html += `<div class="gauge ${ratio > 0.85 ? 'warn' : ''}"><div style="width:${pct}%"></div></div>
      <p class="small" style="margin:0">${formatBytes(info.usage)} utilisés sur ${formatBytes(info.quota)} disponibles pour l'application (${(ratio * 100).toLocaleString('fr-FR', { maximumFractionDigits: 1 })} %)</p>`;
  }
  html += `<dl class="kv">
      <dt>Souvenirs</dt><dd>${info.photoCount.toLocaleString('fr-FR')}</dd>
      <dt>Poids de tes photos</dt><dd>${formatBytes(info.appBytes)}</dd>
      <dt>Catégories · collections</dt><dd>${state.categories.length} · ${state.collections.length}</dd>
      <dt>Protection contre l'effacement automatique</dt><dd>${persisted}</dd>
    </dl>`;
  if (ratio == null) html += `<p class="small muted">Ce navigateur n'indique pas l'espace total disponible.</p>`;
  if (ratio != null && ratio > 0.85) html += `<div class="alert danger">${icon('info')}<div class="alert-body"><b>Stockage presque plein</b>Sauvegarde tes souvenirs puis libère de l'espace sur l'iPhone (Réglages › Général › Stockage iPhone).</div></div>`;
  if (info.persisted === false) {
    html += `<div class="alert info">${icon('info')}<div class="alert-body">iOS n'a pas encore accordé la protection : si l'iPhone manque d'espace, il pourrait effacer les données de l'app. Elle est plus souvent accordée à l'app installée sur l'écran d'accueil. Tes sauvegardes restent ta vraie garantie.<div class="alert-actions"><button data-act="persist">Demander la protection</button></div></div></div>`;
  }
  card.innerHTML = html;
}

/* =========================================================
   Sélection multiple
   ========================================================= */
function startSelect() {
  const route = parseRoute();
  state.select = { ids: new Set(), context: { type: route.name, id: route.id } };
  view().classList.add('selecting');
  $('#tabbar').hidden = true;
  updateSelectBar();
  $$('[data-act="select"]').forEach(b => b.classList.add('active'));
}
function exitSelect(rerender = true) {
  if (!state.select) return;
  state.select = null;
  view().classList.remove('selecting');
  $('#tabbar').hidden = false;
  $('#selectbar').hidden = true;
  $$('.selected').forEach(el => el.classList.remove('selected'));
  $$('[data-act="select"]').forEach(b => b.classList.remove('active'));
  if (rerender) refresh();
}
function applySelectionClasses() {
  view().classList.add('selecting');
  $$('[data-pid]', view()).forEach(el => el.classList.toggle('selected', state.select.ids.has(el.dataset.pid)));
  $$('[data-act="select"]').forEach(b => b.classList.add('active'));
  updateSelectBar();
}
function toggleSelected(pid, el) {
  const s = state.select.ids;
  if (s.has(pid)) s.delete(pid); else s.add(pid);
  $$(`[data-pid="${CSS.escape(pid)}"]`, view()).forEach(e => e.classList.toggle('selected', s.has(pid)));
  updateSelectBar();
}
function updateSelectBar() {
  const bar = $('#selectbar');
  const n = state.select.ids.size;
  const inCollection = state.select.context.type === 'collection';
  bar.innerHTML = `<span class="count">${n ? plural(n, 'photo', 'photos') : 'Choisis des photos'}</span>
    <div class="actions">
      <button data-sel="all">${icon('select')}Tout</button>
      <button data-sel="move" ${n ? '' : 'disabled'}>${icon('move')}Déplacer</button>
      <button data-sel="collect" ${n ? '' : 'disabled'}>${icon('bookmark')}Collection</button>
      ${inCollection ? `<button data-sel="uncollect" ${n ? '' : 'disabled'}>${icon('close')}Retirer</button>` : ''}
      <button data-sel="delete" class="danger" ${n ? '' : 'disabled'}>${icon('trash')}Suppr.</button>
      <button data-sel="done">${icon('close')}Fin</button>
    </div>`;
  bar.hidden = false;
}

async function onSelectBar(action) {
  const ids = [...state.select.ids];
  if (action === 'done') return exitSelect();
  if (action === 'all') {
    const all = state.listIds.every(id => state.select.ids.has(id));
    state.select.ids = all ? new Set() : new Set(state.listIds);
    return applySelectionClasses();
  }
  if (!ids.length) return;
  if (action === 'move') {
    const catId = await pickCategory({ title: `Déplacer ${plural(ids.length, 'photo', 'photos')} vers…` });
    if (catId === undefined) return;
    if (await guarded(() => movePhotos(ids, catId).then(() => true)) !== true) return;
    toast(`${plural(ids.length, 'photo déplacée', 'photos déplacées')} ✨`);
    exitSelect();
  } else if (action === 'collect') {
    const colId = await pickCollection({ title: `Ajouter ${plural(ids.length, 'photo', 'photos')} à…` });
    if (!colId) return;
    if (await guarded(() => addToCollection(colId, ids).then(() => true)) !== true) return;
    toast(`Ajoutées à « ${colById(colId).name} »`);
    exitSelect();
  } else if (action === 'uncollect') {
    const col = colById(state.select.context.id);
    if (await guarded(() => saveCollection({ ...col, photoIds: (col.photoIds || []).filter(id => !state.select.ids.has(id)) }).then(() => true)) !== true) return;
    toast('Retirées de la collection (les photos sont conservées)');
    exitSelect();
  } else if (action === 'delete') {
    const ok = await confirmDialog({ title: `Supprimer ${plural(ids.length, 'photo', 'photos')} ?`, message: 'Elles seront définitivement effacées de l\'application. Cette action est irréversible.', confirmText: 'Supprimer', danger: true });
    if (!ok) return;
    if (await guarded(() => deletePhotos(ids).then(() => true)) !== true) return;
    toast(`${plural(ids.length, 'photo supprimée', 'photos supprimées')}`);
    exitSelect();
  }
}

/* =========================================================
   Opérations sur les données
   ========================================================= */
async function guarded(fn) {
  try { return await fn(); }
  catch (e) {
    console.error(e);
    if (db.isQuotaError(e)) await quotaAlert();
    else await alertDialog({ title: 'Oups, un problème est survenu', message: e.message || String(e) });
    return undefined;
  }
}

function quotaAlert(extra = '') {
  return alertDialog({
    title: 'Espace de stockage plein',
    message: `L'iPhone n'a plus assez de place pour enregistrer de nouvelles photos dans l'application.${extra ? '\n\n' + extra : ''}\n\nFais une sauvegarde, puis libère de l'espace dans Réglages › Général › Stockage iPhone.`,
  });
}

async function updatePhotos(updated) {
  await db.putMany(updated.map(p => ({ store: db.STORES.photos, value: p })));
  const map = new Map(updated.map(p => [p.id, p]));
  state.photos = state.photos.map(p => map.get(p.id) || p);
}

async function movePhotos(ids, catId) {
  const set = new Set(ids);
  const now = Date.now();
  await updatePhotos(state.photos.filter(p => set.has(p.id)).map(p => ({ ...p, categoryId: catId, updatedAt: now })));
}

async function deletePhotos(ids) {
  const set = new Set(ids);
  const entries = [];
  for (const id of ids) for (const s of [db.STORES.photos, db.STORES.originals, db.STORES.thumbs]) entries.push({ store: s, key: id });
  await db.deleteMany(entries);
  for (const id of ids) forgetUrl('thumbs', id);
  state.photos = state.photos.filter(p => !set.has(p.id));
  // Nettoyage des collections et couvertures
  const colUpdates = state.collections.filter(c => (c.photoIds || []).some(id => set.has(id)) || (c.cover && set.has(c.cover.id)))
    .map(c => ({ ...c, photoIds: (c.photoIds || []).filter(id => !set.has(id)), cover: c.cover && set.has(c.cover.id) ? null : c.cover }));
  const catUpdates = state.categories.filter(c => c.cover && c.cover.kind === 'photo' && set.has(c.cover.id)).map(c => ({ ...c, cover: null }));
  const updates = [...colUpdates.map(v => ({ store: db.STORES.collections, value: v })), ...catUpdates.map(v => ({ store: db.STORES.categories, value: v }))];
  if (updates.length) await db.putMany(updates);
  for (const c of colUpdates) state.collections = state.collections.map(x => x.id === c.id ? c : x);
  for (const c of catUpdates) state.categories = state.categories.map(x => x.id === c.id ? c : x);
}

async function saveCategory(cat) {
  await db.put(db.STORES.categories, cat);
  const i = state.categories.findIndex(c => c.id === cat.id);
  if (i >= 0) state.categories[i] = cat; else state.categories.push(cat);
  state.categories.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

async function saveCollection(col) {
  await db.put(db.STORES.collections, col);
  const i = state.collections.findIndex(c => c.id === col.id);
  if (i >= 0) state.collections[i] = col; else state.collections.unshift(col);
}

async function addToCollection(colId, ids) {
  const col = colById(colId);
  await saveCollection({ ...col, photoIds: [...new Set([...(col.photoIds || []), ...ids])] });
}

/** Stocke une image importée (couverture, bandeau) redimensionnée en JPEG. Renvoie son id. */
async function storeAsset(file, max = 1400) {
  const { thumb } = await makeThumbnail(file, max);
  const id = db.uid('a');
  await db.put(db.STORES.assets, { id, type: 'image/jpeg', data: await thumb.arrayBuffer() });
  return id;
}
async function deleteAsset(id) {
  if (!id) return;
  await db.del(db.STORES.assets, id);
  forgetUrl('assets', id);
}

/* =========================================================
   Import des photos
   ========================================================= */
function currentCategoryContext() {
  const r = parseRoute();
  if (r.name === 'category' && r.id && r.id !== 'none' && catById(r.id)) return r.id;
  return null;
}
function currentCollectionContext() {
  const r = parseRoute();
  return r.name === 'collection' && colById(r.id) ? r.id : null;
}

function categoryChoices(selectedId, { includeNone = false, exclude = null } = {}) {
  const items = state.categories.filter(c => c.id !== exclude).map(c => {
    const ref = coverRef(c, photosOfCategory(c.id));
    return `<button type="button" class="choice ${c.id === selectedId ? 'on' : ''}" data-choice="${esc(c.id)}">
      <span class="ch-ico c-${esc(c.color)}">${ref ? refImg(ref) : esc(c.emoji || '🌸')}</span>
      <span class="ch-text"><b>${esc(c.emoji || '')} ${esc(c.name)}</b><small>${plural(photosOfCategory(c.id).length, 'souvenir', 'souvenirs')}</small></span><span class="tick"></span></button>`;
  });
  if (includeNone) items.push(`<button type="button" class="choice ${!selectedId ? 'on' : ''}" data-choice=""><span class="ch-ico c-cream">🗂️</span><span class="ch-text"><b>Sans catégorie</b><small>À ranger plus tard</small></span><span class="tick"></span></button>`);
  return `<div class="choice-list">${items.join('')}</div>`;
}
function bindChoices(root, onPick) {
  root.querySelectorAll('[data-choice]').forEach(b => b.addEventListener('click', () => {
    root.querySelectorAll('[data-choice]').forEach(x => x.classList.toggle('on', x === b));
    onPick(b.dataset.choice || null);
  }));
}

function openImportSheet(presetCat) {
  let catId = presetCat !== undefined ? presetCat : (currentCategoryContext() || state.settings.lastImportCategory || state.categories[0]?.id || null);
  if (catId && !catById(catId)) catId = state.categories[0]?.id || null;
  const colId = currentCollectionContext();
  const s = openSheet(`${sheetHead('Ajouter des souvenirs')}
    <p class="small muted" style="margin-top:-4px">Dans quelle catégorie ranger les photos ?</p>
    ${categoryChoices(catId, { includeNone: true })}
    ${colId ? `<p class="small" style="margin:12px 2px 0">Elles seront aussi ajoutées à la collection « ${esc(colById(colId).name)} ».</p>` : ''}
    <div style="height:14px"></div>
    <label class="btn primary block">${icon('plus')}Choisir dans ma galerie<input type="file" accept="image/*" multiple hidden id="import-input"></label>
    <p class="small muted" style="text-align:center;margin-bottom:0">Tu peux sélectionner plusieurs photos d'un coup. La date de prise de vue est reprise quand elle est disponible.</p>`);
  hydrate(s.el);
  bindChoices(s.el, v => { catId = v; });
  s.el.querySelector('#import-input').addEventListener('change', e => {
    const files = [...e.target.files];
    s.close();
    if (files.length) runImport(files, catId, colId);
  });
}

async function runImport(files, categoryId, collectionId = null) {
  if (categoryId) setSetting('lastImportCategory', categoryId);
  const prog = progressSheet('Import de tes souvenirs');
  const added = [];
  const failed = [];
  let quota = false;
  const base = Date.now();
  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    prog.update(i, files.length, `Photo ${i + 1} sur ${files.length}`);
    try {
      const buf = await file.arrayBuffer();
      const type = file.type || 'image/jpeg';
      const blob = new Blob([buf], { type });
      let t;
      try { t = await makeThumbnail(blob); }
      catch (_) { throw new Error("ce format d'image n'est pas lisible par ce navigateur"); }
      const thumbBuf = await t.thumb.arrayBuffer();
      const exifDate = await readExifDate(blob);
      const id = db.uid('p');
      const meta = {
        id, categoryId: categoryId || null, title: '', caption: '',
        date: exifDate || toISODate(new Date(file.lastModified || Date.now())),
        createdAt: base + i, updatedAt: base + i,
        width: t.width, height: t.height, type, size: buf.byteLength, thumbSize: thumbBuf.byteLength, name: file.name || '',
      };
      await db.putMany([
        { store: db.STORES.photos, value: meta },
        { store: db.STORES.originals, value: { id, type, data: buf } },
        { store: db.STORES.thumbs, value: { id, type: 'image/jpeg', data: thumbBuf } },
      ]);
      state.photos.push(meta);
      added.push(id);
    } catch (e) {
      console.error(e);
      if (db.isQuotaError(e)) { quota = true; break; }
      failed.push(`${file.name || 'Photo ' + (i + 1)} : ${e.message}`);
    }
  }
  prog.update(files.length, files.length, 'Terminé !');
  if (collectionId && added.length) await addToCollection(collectionId, added);
  prog.close();

  if (!state.settings.persistAsked) {
    await setSetting('persistAsked', true);
    await backup.requestPersistence();
  }
  if (quota) await quotaAlert(`${plural(added.length, 'photo a été ajoutée', 'photos ont été ajoutées')} avant que l'espace soit plein.`);
  if (failed.length) await alertDialog({ title: `${plural(failed.length, 'photo n\'a pas pu', 'photos n\'ont pas pu')} être ajoutée${failed.length > 1 ? 's' : ''}`, message: failed.slice(0, 8).join('\n') + (failed.length > 8 ? `\n… et ${failed.length - 8} autres` : '') });

  if (added.length) {
    const target = collectionId ? `#/collection/${encodeURIComponent(collectionId)}` : `#/category/${encodeURIComponent(categoryId || 'none')}`;
    if (location.hash !== target) location.hash = target; else refresh();
    toast(`${plural(added.length, 'souvenir ajouté', 'souvenirs ajoutés')} 🎀`, {
      action: 'Ajouter un titre', onAction: () => openPhotoEditor(added[0]),
    });
  }
}

/* =========================================================
   Visionneuse
   ========================================================= */
let lb = null;
function openLightbox(ids, index) {
  closeLightbox();
  const el = document.createElement('div');
  el.className = 'lightbox';
  el.innerHTML = `
    <div class="lb-top"><button class="lb-btn" data-lb="close" aria-label="Fermer">${icon('close')}</button><span class="lb-count"></span><button class="lb-btn" data-lb="share" aria-label="Partager">${icon('share')}</button></div>
    <div class="lb-stage"><img alt=""><button class="lb-btn lb-nav lb-prev" data-lb="prev" aria-label="Précédente">${icon('left')}</button><button class="lb-btn lb-nav lb-next" data-lb="next" aria-label="Suivante">${icon('right')}</button></div>
    <div class="lb-info"><div class="lb-title"></div><div class="lb-meta"></div><div class="lb-cap"></div></div>
    <div class="lb-bottom">
      <button data-lb="edit">${icon('edit')}Modifier</button>
      <button data-lb="move">${icon('move')}Déplacer</button>
      <button data-lb="collect">${icon('bookmark')}Collection</button>
      <button data-lb="delete" class="danger">${icon('trash')}Supprimer</button>
    </div>`;
  document.body.appendChild(el);
  document.body.style.overflow = 'hidden';
  lb = { el, ids: [...ids], index, origUrl: null };
  el.addEventListener('click', onLightboxClick);
  let sx = null, sy = null;
  const stage = el.querySelector('.lb-stage');
  stage.addEventListener('touchstart', e => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  stage.addEventListener('touchend', e => {
    if (sx == null) return;
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    sx = null;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) lbGo(dx < 0 ? 1 : -1);
    else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) closeLightbox();
  });
  showLightboxPhoto();
}

async function showLightboxPhoto() {
  if (!lb) return;
  lb.ids = lb.ids.filter(id => photoById(id));
  if (!lb.ids.length) return closeLightbox();
  lb.index = Math.max(0, Math.min(lb.index, lb.ids.length - 1));
  const p = photoById(lb.ids[lb.index]);
  const el = lb.el;
  const cat = catById(p.categoryId);
  el.querySelector('.lb-count').textContent = `${lb.index + 1} / ${lb.ids.length}`;
  el.querySelector('.lb-title').textContent = photoTitle(p);
  el.querySelector('.lb-meta').textContent = [fmtDate(p.date), cat ? `${cat.emoji || ''} ${cat.name}` : 'Sans catégorie'].filter(Boolean).join(' · ');
  el.querySelector('.lb-cap').textContent = p.caption || '';
  el.querySelector('.lb-prev').hidden = lb.index === 0;
  el.querySelector('.lb-next').hidden = lb.index === lb.ids.length - 1;
  const img = el.querySelector('.lb-stage img');
  const thumb = await blobUrl('thumbs', p.id);
  if (!lb || lb.ids[lb.index] !== p.id) return;
  img.src = thumb || '';
  if (lb.origUrl) { URL.revokeObjectURL(lb.origUrl); lb.origUrl = null; }
  const row = await db.get(db.STORES.originals, p.id);
  if (!lb || lb.ids[lb.index] !== p.id || !row) return;
  const url = URL.createObjectURL(new Blob([row.data], { type: row.type }));
  lb.origUrl = url;
  const probe = new Image();
  probe.onload = () => { if (lb && lb.origUrl === url) img.src = url; };
  probe.src = url; // si le format n'est pas lisible, la miniature reste affichée
}

function lbGo(step) {
  if (!lb) return;
  const n = lb.index + step;
  if (n < 0 || n >= lb.ids.length) return;
  lb.index = n;
  showLightboxPhoto();
}

function closeLightbox() {
  if (!lb) return;
  if (lb.origUrl) URL.revokeObjectURL(lb.origUrl);
  lb.el.remove();
  lb = null;
  if (!document.querySelector('.overlay')) document.body.style.overflow = '';
}

async function onLightboxClick(e) {
  const b = e.target.closest('[data-lb]');
  if (!b || !lb) return;
  const id = lb.ids[lb.index];
  const act = b.dataset.lb;
  if (act === 'close') closeLightbox();
  else if (act === 'prev') lbGo(-1);
  else if (act === 'next') lbGo(1);
  else if (act === 'edit') openPhotoEditor(id, () => { showLightboxPhoto(); refresh(); });
  else if (act === 'move') {
    const catId = await pickCategory({ title: 'Déplacer vers…', selected: photoById(id).categoryId });
    if (catId === undefined) return;
    await guarded(() => movePhotos([id], catId));
    toast('Photo déplacée ✨'); showLightboxPhoto(); refresh();
  } else if (act === 'collect') {
    const colId = await pickCollection({ title: 'Ajouter à la collection…' });
    if (!colId) return;
    await guarded(() => addToCollection(colId, [id]));
    toast(`Ajoutée à « ${colById(colId).name} »`); refresh();
  } else if (act === 'delete') {
    const ok = await confirmDialog({ title: 'Supprimer cette photo ?', message: 'Elle sera définitivement effacée de l\'application.', confirmText: 'Supprimer', danger: true });
    if (!ok) return;
    await guarded(() => deletePhotos([id]));
    toast('Photo supprimée'); showLightboxPhoto(); refresh();
  } else if (act === 'share') {
    await sharePhoto(id);
  }
}

async function sharePhoto(id) {
  const p = photoById(id);
  const row = await db.get(db.STORES.originals, id);
  if (!row) return;
  const name = p.name || `souvenir.${(row.type.split('/')[1] || 'jpg').replace('jpeg', 'jpg')}`;
  const file = new File([row.data], name, { type: row.type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: photoTitle(p) }); } catch (_) { /* annulé */ }
  } else {
    downloadBlob(file, name);
  }
}

/* =========================================================
   Feuilles d'édition
   ========================================================= */
function openPhotoEditor(id, after) {
  const p = photoById(id);
  if (!p) return;
  const inCols = new Set(state.collections.filter(c => (c.photoIds || []).includes(id)).map(c => c.id));
  const s = openSheet(`${sheetHead('Modifier le souvenir')}
    <div class="cover-preview" style="height:170px">${thumbImg(p.id)}</div>
    <label class="field"><span>Titre</span><input type="text" id="pe-title" maxlength="80" value="${esc(p.title)}" placeholder="Ex. Pique-nique au parc"></label>
    <label class="field"><span>Date</span><input type="date" id="pe-date" value="${esc(p.date)}"></label>
    <label class="field"><span>Petite légende</span><textarea id="pe-cap" maxlength="400" placeholder="Un mot doux, un détail à ne pas oublier…">${esc(p.caption)}</textarea></label>
    <label class="field"><span>Catégorie</span><select id="pe-cat">
      ${state.categories.map(c => `<option value="${esc(c.id)}" ${c.id === p.categoryId ? 'selected' : ''}>${esc((c.emoji || '') + ' ' + c.name)}</option>`).join('')}
      <option value="" ${!catById(p.categoryId) ? 'selected' : ''}>🗂️ Sans catégorie</option></select></label>
    ${state.collections.length ? `<div class="field"><span>Collections</span><div style="display:flex;flex-wrap:wrap;gap:8px">${state.collections.map(c => `<button type="button" class="chip ${inCols.has(c.id) ? 'on' : ''}" data-col="${esc(c.id)}">${esc((c.emoji || '') + ' ' + c.name)}</button>`).join('')}</div></div>` : ''}
    <div class="btn-row"><button class="btn danger" id="pe-del">${icon('trash')}Supprimer</button><button class="btn primary" id="pe-save">Enregistrer</button></div>`);
  hydrate(s.el);
  s.el.querySelectorAll('[data-col]').forEach(b => b.addEventListener('click', () => b.classList.toggle('on')));
  s.el.querySelector('#pe-save').addEventListener('click', async () => {
    const date = s.el.querySelector('#pe-date').value || p.date;
    const updated = {
      ...p,
      title: s.el.querySelector('#pe-title').value.trim(),
      caption: s.el.querySelector('#pe-cap').value.trim(),
      date,
      categoryId: s.el.querySelector('#pe-cat').value || null,
      updatedAt: Date.now(),
    };
    const ok = await guarded(async () => {
      await updatePhotos([updated]);
      for (const c of state.collections) {
        const want = !!s.el.querySelector(`[data-col="${CSS.escape(c.id)}"].on`);
        const has = (c.photoIds || []).includes(id);
        if (want && !has) await saveCollection({ ...c, photoIds: [...(c.photoIds || []), id] });
        if (!want && has) await saveCollection({ ...c, photoIds: c.photoIds.filter(x => x !== id) });
      }
      return true;
    });
    if (!ok) return;
    s.close();
    toast('Souvenir enregistré 💕');
    after ? after() : refresh();
  });
  s.el.querySelector('#pe-del').addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'Supprimer cette photo ?', message: 'Elle sera définitivement effacée de l\'application.', confirmText: 'Supprimer', danger: true });
    if (!ok) return;
    await guarded(() => deletePhotos([id]));
    s.close();
    toast('Photo supprimée');
    after ? after() : refresh();
  });
}

function swatchesHTML(selected) {
  return `<div class="swatches">${COLORS.map(c => `<button type="button" class="swatch ${c === selected ? 'on' : ''}" data-color="${c}" style="background:${COLOR_HEX[c]}" aria-label="${c}"></button>`).join('')}</div>`;
}
function emojisHTML(selected) {
  return `<div class="emojis">${EMOJIS.map(e => `<button type="button" class="${e === selected ? 'on' : ''}" data-emoji="${e}">${e}</button>`).join('')}</div>`;
}
function bindPick(root, attr, onPick) {
  root.querySelectorAll(`[data-${attr}]`).forEach(b => b.addEventListener('click', () => {
    root.querySelectorAll(`[data-${attr}]`).forEach(x => x.classList.toggle('on', x === b));
    onPick(b.dataset[attr]);
  }));
}

/** Éditeur commun pour catégories et collections. kind : 'category' | 'collection' */
function openGroupEditor(kind, item) {
  const isCat = kind === 'category';
  const isNew = !item;
  const draft = item ? { ...item } : { id: db.uid(isCat ? 'c' : 'k'), name: '', emoji: isCat ? '🌸' : '📷', color: isCat ? 'rose' : 'lavender', cover: null, createdAt: Date.now(), ...(isCat ? { order: state.categories.length } : { photoIds: [] }) };
  let pendingFile = null;   // image de couverture importée, enregistrée à la validation
  const photos = () => isCat ? photosOfCategory(draft.id) : photosOfCollection(draft);
  const label = isCat ? 'catégorie' : 'collection';

  const s = openSheet(`${sheetHead(isNew ? `Nouvelle ${label}` : `Personnaliser la ${label}`)}
    <label class="field"><span>Nom</span><input type="text" id="ge-name" maxlength="50" value="${esc(draft.name)}" placeholder="${isCat ? 'Ex. Mes chats' : 'Ex. Été 2026'}"></label>
    <div class="field"><span>Petit symbole</span>${emojisHTML(draft.emoji)}</div>
    <div class="field"><span>Couleur</span>${swatchesHTML(draft.color)}</div>
    <div class="field"><span>Image de couverture</span>
      <div class="cover-preview" id="ge-cover"></div>
      <div class="btn-row" style="margin-top:0">
        <button type="button" class="btn ghost" id="ge-pick">${icon('polaroid')}Choisir une photo</button>
        <label class="btn ghost">${icon('upload')}Importer<input type="file" accept="image/*" hidden id="ge-file"></label>
      </div>
      <button type="button" class="btn ghost block" id="ge-nocover" style="margin-top:10px">Couverture automatique (dernière photo)</button>
    </div>
    <div class="btn-row">${isNew ? '' : `<button class="btn danger" id="ge-del">${icon('trash')}Supprimer</button>`}<button class="btn primary" id="ge-save">${isNew ? 'Créer' : 'Enregistrer'}</button></div>`);

  const coverBox = s.el.querySelector('#ge-cover');
  let previewUrl = null;
  const paintCover = () => {
    coverBox.className = `cover-preview c-${draft.color}`;
    if (pendingFile) {
      if (!previewUrl) previewUrl = URL.createObjectURL(pendingFile);
      coverBox.innerHTML = `<img src="${previewUrl}" alt="">`;
    } else {
      const ref = coverRef(draft, photos());
      coverBox.innerHTML = esc(draft.emoji) + (ref ? refImg(ref) : '');
      hydrate(coverBox);
      coverBox.querySelectorAll('img').forEach(i => i.classList.add('ready'));
    }
  };
  paintCover();
  bindPick(s.el, 'emoji', v => { draft.emoji = v; paintCover(); });
  bindPick(s.el, 'color', v => { draft.color = v; paintCover(); });
  s.el.querySelector('#ge-pick').addEventListener('click', async () => {
    const pool = photos().length ? photos() : state.photos;
    if (!pool.length) return toast("Aucune photo pour l'instant : importe une image à la place.");
    const res = await openPhotoPicker({ title: 'Choisir la couverture', photos: pool, single: true });
    if (res && res[0]) { pendingFile = null; draft.cover = { kind: 'photo', id: res[0] }; paintCover(); }
  });
  s.el.querySelector('#ge-file').addEventListener('change', e => {
    const f = e.target.files[0];
    if (f) { pendingFile = f; if (previewUrl) URL.revokeObjectURL(previewUrl); previewUrl = null; paintCover(); }
  });
  s.el.querySelector('#ge-nocover').addEventListener('click', () => { pendingFile = null; draft.cover = null; paintCover(); });

  s.el.querySelector('#ge-save').addEventListener('click', async () => {
    const name = s.el.querySelector('#ge-name').value.trim();
    if (!name) { s.el.querySelector('#ge-name').focus(); return toast('Donne-lui un petit nom 🙂'); }
    draft.name = name;
    const ok = await guarded(async () => {
      const oldAsset = item && item.cover && item.cover.kind === 'asset' ? item.cover.id : null;
      if (pendingFile) draft.cover = { kind: 'asset', id: await storeAsset(pendingFile) };
      if (isCat) await saveCategory(draft); else await saveCollection(draft);
      if (oldAsset && (!draft.cover || draft.cover.id !== oldAsset)) await deleteAsset(oldAsset);
      return true;
    });
    if (!ok) return;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    s.close();
    toast(isNew ? `${isCat ? 'Catégorie créée' : 'Collection créée'} ✨` : 'Modifications enregistrées');
    if (isNew) location.hash = `#/${kind}/${encodeURIComponent(draft.id)}`; else refresh();
  });

  const del = s.el.querySelector('#ge-del');
  if (del) del.addEventListener('click', async () => {
    s.close();
    if (isCat) await deleteCategoryFlow(item); else await deleteCollectionFlow(item);
  });
}

async function deleteCollectionFlow(col) {
  const ok = await confirmDialog({ title: `Supprimer « ${col.name} » ?`, message: 'La collection sera supprimée, mais les photos restent dans leurs catégories.', confirmText: 'Supprimer', danger: true });
  if (!ok) return;
  await guarded(async () => {
    await db.del(db.STORES.collections, col.id);
    if (col.cover && col.cover.kind === 'asset') await deleteAsset(col.cover.id);
    state.collections = state.collections.filter(c => c.id !== col.id);
  });
  toast('Collection supprimée');
  location.hash = '#/collections';
}

async function deleteCategoryFlow(cat) {
  const photos = photosOfCategory(cat.id);
  let photoAction = 'none';
  if (photos.length) {
    photoAction = await new Promise(resolve => {
      const s = openSheet(`${sheetHead(`Supprimer « ${cat.name} »`)}
        <p style="color:var(--ink-soft)">Cette catégorie contient ${plural(photos.length, 'photo', 'photos')}. Que veux-tu en faire ?</p>
        <div class="choice-list">
          <button class="choice" data-a="move"><span class="ch-ico c-lavender">${icon('move')}</span><span class="ch-text"><b>Les déplacer</b><small>vers une autre catégorie</small></span></button>
          <button class="choice" data-a="keep"><span class="ch-ico c-cream">🗂️</span><span class="ch-text"><b>Les garder sans catégorie</b><small>tu pourras les ranger plus tard</small></span></button>
          <button class="choice" data-a="delete"><span class="ch-ico" style="background:#fbe4e8;color:var(--danger)">${icon('trash')}</span><span class="ch-text"><b style="color:var(--danger)">Les supprimer aussi</b><small>définitivement</small></span></button>
        </div>`, { onClose: r => resolve(r || null) });
      s.el.querySelectorAll('[data-a]').forEach(b => b.addEventListener('click', () => s.close(b.dataset.a)));
    });
    if (!photoAction) return;
  }
  let target = null;
  if (photoAction === 'move') {
    target = await pickCategory({ title: 'Déplacer les photos vers…', exclude: cat.id });
    if (target === undefined) return;
  }
  const ok = await confirmDialog({
    title: `Supprimer « ${cat.name} » ?`,
    message: photoAction === 'delete' ? `La catégorie et ses ${plural(photos.length, 'photo', 'photos')} seront définitivement effacées.` : 'La catégorie sera supprimée. Tes photos sont conservées.',
    confirmText: 'Supprimer', danger: true,
  });
  if (!ok) return;
  await guarded(async () => {
    const ids = photos.map(p => p.id);
    if (photoAction === 'delete') await deletePhotos(ids);
    else if (photos.length) await movePhotos(ids, photoAction === 'move' ? target : null);
    await db.del(db.STORES.categories, cat.id);
    if (cat.cover && cat.cover.kind === 'asset') await deleteAsset(cat.cover.id);
    state.categories = state.categories.filter(c => c.id !== cat.id);
  });
  toast('Catégorie supprimée');
  location.hash = '#/categories';
}

/** Choisir une catégorie. Renvoie l'id, null (sans catégorie) ou undefined (annulé). */
function pickCategory({ title, selected = null, exclude = null }) {
  return new Promise(resolve => {
    let value;
    const s = openSheet(`${sheetHead(title)}${categoryChoices(selected, { includeNone: true, exclude })}
      <div class="btn-row"><button class="btn primary" id="pc-ok" disabled>Valider</button></div>`, { onClose: r => resolve(r) });
    hydrate(s.el);
    const okBtn = s.el.querySelector('#pc-ok');
    bindChoices(s.el, v => { value = v; okBtn.disabled = false; });
    okBtn.addEventListener('click', () => s.close(value === undefined ? undefined : value));
  });
}

/** Choisir une collection (ou en créer une). Renvoie l'id ou null. */
function pickCollection({ title }) {
  return new Promise(resolve => {
    const s = openSheet(`${sheetHead(title)}
      <div class="choice-list">${state.collections.map(c => {
        const ref = coverRef(c, photosOfCollection(c));
        return `<button class="choice" data-choice="${esc(c.id)}"><span class="ch-ico c-${esc(c.color)}">${ref ? refImg(ref) : esc(c.emoji || '📷')}</span><span class="ch-text"><b>${esc((c.emoji || '') + ' ' + c.name)}</b><small>${plural((c.photoIds || []).length, 'souvenir', 'souvenirs')}</small></span></button>`;
      }).join('')}</div>
      <div style="height:12px"></div>
      <label class="field"><span>Ou créer une nouvelle collection</span><input type="text" id="pk-new" maxlength="50" placeholder="Nom de la collection"></label>
      <button class="btn lav block" id="pk-create">${icon('plus')}Créer et ajouter</button>`, { onClose: r => resolve(r || null) });
    hydrate(s.el);
    s.el.querySelectorAll('[data-choice]').forEach(b => b.addEventListener('click', () => s.close(b.dataset.choice)));
    s.el.querySelector('#pk-create').addEventListener('click', async () => {
      const name = s.el.querySelector('#pk-new').value.trim();
      if (!name) return s.el.querySelector('#pk-new').focus();
      const col = { id: db.uid('k'), name, emoji: '📷', color: COLORS[state.collections.length % COLORS.length], cover: null, photoIds: [], createdAt: Date.now() };
      const ok = await guarded(async () => { await saveCollection(col); return true; });
      if (ok) s.close(col.id);
    });
  });
}

/** Sélecteur de photos. Renvoie un tableau d'ids ou null. */
function openPhotoPicker({ title, photos, preselected = [], single = false, confirmText = 'Valider' }) {
  return new Promise(resolve => {
    const chosen = new Set(preselected);
    const sorted = sortPhotos(photos, false);
    const s = openSheet(`${sheetHead(title)}
      <div class="picker-grid">${sorted.map(p => `<button type="button" class="ph ${chosen.has(p.id) ? 'selected' : ''}" data-pick="${esc(p.id)}">${thumbImg(p.id)}${single ? '' : '<span class="sel-mark"></span>'}</button>`).join('')}</div>
      ${single ? '' : `<button class="btn primary block" id="pp-ok">${esc(confirmText)}</button>`}`, { onClose: r => resolve(r || null) });
    hydrate(s.el);
    s.el.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
      const id = b.dataset.pick;
      if (single) return s.close([id]);
      if (chosen.has(id)) chosen.delete(id); else chosen.add(id);
      b.classList.toggle('selected', chosen.has(id));
    }));
    const ok = s.el.querySelector('#pp-ok');
    if (ok) ok.addEventListener('click', () => s.close([...chosen]));
  });
}

async function collectionAddFlow(colId) {
  const col = colById(colId);
  if (!state.photos.length) return toast("Tu n'as pas encore de photos : utilise le bouton + pour en ajouter.");
  const res = await openPhotoPicker({ title: `Ajouter à « ${col.name} »`, photos: state.photos, preselected: col.photoIds || [], confirmText: 'Enregistrer la sélection' });
  if (!res) return;
  await guarded(() => saveCollection({ ...col, photoIds: res }));
  toast('Collection mise à jour ✨');
  refresh();
}

function openBannerEditor() {
  const b = banner();
  const draft = { ...b };
  let pendingFile = null;
  let removeImage = false;
  const s = openSheet(`${sheetHead('Mon bandeau')}
    <div id="be-preview"></div>
    <div style="height:14px"></div>
    <label class="field"><span>Titre</span><input type="text" id="be-title" maxlength="40" value="${esc(draft.title)}"></label>
    <label class="field"><span>Sous-titre</span><input type="text" id="be-sub" maxlength="60" value="${esc(draft.subtitle)}"></label>
    <div class="field"><span>Couleur</span>${swatchesHTML(draft.color)}</div>
    <div class="field"><span>Motif</span><div class="patterns">${PATTERNS.map(([p, l]) => `<button type="button" class="c-${esc(draft.color)} p-${p} ${p === draft.pattern ? 'on' : ''}" data-pattern="${p}">${l}</button>`).join('')}</div></div>
    <div class="field"><span>Photo de fond (facultatif)</span>
      <div class="btn-row" style="margin-top:0"><label class="btn ghost">${icon('upload')}Choisir une photo<input type="file" accept="image/*" hidden id="be-file"></label><button type="button" class="btn ghost" id="be-noimg">Sans photo</button></div></div>
    <button class="btn primary block" id="be-save">Enregistrer</button>`);
  const prev = s.el.querySelector('#be-preview');
  let pUrl = null;
  const paint = () => {
    draft.title = s.el.querySelector('#be-title').value;
    draft.subtitle = s.el.querySelector('#be-sub').value;
    const showImg = pendingFile || (!removeImage && draft.imageId);
    prev.innerHTML = bannerHTML({ ...draft, imageId: showImg ? (draft.imageId || 'preview') : null }, { editable: false });
    if (pendingFile) {
      if (!pUrl) pUrl = URL.createObjectURL(pendingFile);
      const bi = prev.querySelector('.b-img');
      bi.removeAttribute('data-bg-id');
      bi.style.backgroundImage = `url("${pUrl}")`;
    } else hydrate(prev);
    s.el.querySelectorAll('[data-pattern]').forEach(x => { x.className = `c-${draft.color} p-${x.dataset.pattern} ${x.dataset.pattern === draft.pattern ? 'on' : ''}`; });
  };
  paint();
  s.el.querySelector('#be-title').addEventListener('input', paint);
  s.el.querySelector('#be-sub').addEventListener('input', paint);
  bindPick(s.el, 'color', v => { draft.color = v; paint(); });
  bindPick(s.el, 'pattern', v => { draft.pattern = v; paint(); });
  s.el.querySelector('#be-file').addEventListener('change', e => {
    const f = e.target.files[0];
    if (f) { pendingFile = f; removeImage = false; if (pUrl) URL.revokeObjectURL(pUrl); pUrl = null; paint(); }
  });
  s.el.querySelector('#be-noimg').addEventListener('click', () => { pendingFile = null; removeImage = true; paint(); });
  s.el.querySelector('#be-save').addEventListener('click', async () => {
    const ok = await guarded(async () => {
      const old = b.imageId;
      const next = { ...draft, title: draft.title.trim() || DEFAULT_BANNER.title, subtitle: draft.subtitle.trim() };
      if (pendingFile) next.imageId = await storeAsset(pendingFile, 1600);
      else if (removeImage) next.imageId = null;
      await setSetting('banner', next);
      if (old && old !== next.imageId) await deleteAsset(old);
      return true;
    });
    if (!ok) return;
    if (pUrl) URL.revokeObjectURL(pUrl);
    s.close();
    toast('Bandeau mis à jour 🎀');
    refresh();
  });
}

function openReorderCategories() {
  const order = state.categories.map(c => c.id);
  const s = openSheet(`${sheetHead('Ordre des catégories')}<div class="choice-list" id="ro-list"></div>
    <div class="btn-row"><button class="btn primary" id="ro-save">Enregistrer</button></div>`);
  const list = s.el.querySelector('#ro-list');
  const paint = () => {
    list.innerHTML = order.map((id, i) => {
      const c = catById(id);
      return `<div class="choice"><span class="ch-ico c-${esc(c.color)}">${esc(c.emoji || '🌸')}</span><span class="ch-text"><b>${esc(c.name)}</b></span>
        <button class="icon-btn" data-up="${i}" ${i === 0 ? 'disabled style="opacity:.3"' : ''} aria-label="Monter" style="transform:rotate(90deg)">${icon('left')}</button>
        <button class="icon-btn" data-down="${i}" ${i === order.length - 1 ? 'disabled style="opacity:.3"' : ''} aria-label="Descendre" style="transform:rotate(90deg)">${icon('right')}</button></div>`;
    }).join('');
  };
  paint();
  list.addEventListener('click', e => {
    const up = e.target.closest('[data-up]'), down = e.target.closest('[data-down]');
    if (up) { const i = +up.dataset.up; [order[i - 1], order[i]] = [order[i], order[i - 1]]; paint(); }
    if (down) { const i = +down.dataset.down; [order[i + 1], order[i]] = [order[i], order[i + 1]]; paint(); }
  });
  s.el.querySelector('#ro-save').addEventListener('click', async () => {
    const updated = order.map((id, i) => ({ ...catById(id), order: i }));
    const ok = await guarded(async () => { await db.putMany(updated.map(v => ({ store: db.STORES.categories, value: v }))); return true; });
    if (!ok) return;
    state.categories = updated;
    s.close();
    toast('Nouvel ordre enregistré');
    refresh();
  });
}

function openInstallHelp() {
  openSheet(`${sheetHead("Installer sur l'écran d'accueil")}${installStepsHTML()}
    <div class="alert info" style="margin-top:16px">${icon('info')}<div class="alert-body"><b>Important</b>L'app installée a son propre espace de stockage, séparé de Safari. Si tu as déjà ajouté des photos dans Safari, fais une sauvegarde ici puis restaure-la dans l'app installée.</div></div>
    <button class="btn primary block" data-close>J'ai compris</button>`);
}

/* =========================================================
   Sauvegarde et restauration (interface)
   ========================================================= */
function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

/** Enregistre via la feuille de partage d'iOS (« Enregistrer dans Fichiers ») ou un téléchargement. */
async function saveBlob(blob, name, preferDownload = false) {
  const file = new File([blob], name, { type: 'application/zip' });
  if (!preferDownload && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return 'shared'; }
    catch (e) { if (e.name === 'AbortError') return 'cancelled'; }
  }
  downloadBlob(file, name);
  return 'downloaded';
}

async function openBackupSheet() {
  const plan = await guarded(() => backup.planBackup());
  if (!plan) return;
  const total = plan.parts.length;
  const status = plan.parts.map(() => 'idle');
  let built = null; // {index, blob, fileName}
  const s = openSheet(`${sheetHead('Sauvegarde complète')}
    <p style="margin-top:0;color:var(--ink-soft)">${plural(plan.photoCount, 'souvenir', 'souvenirs')} · ${formatBytes(plan.totalBytes)} · ${state.categories.length} catégories · ${state.collections.length} collections</p>
    ${total > 1 ? `<div class="alert info">${icon('info')}<div class="alert-body">Ta sauvegarde est découpée en <b>${total} fichiers</b> pour ne pas saturer la mémoire de l'iPhone. Enregistre-les <b>tous</b> dans le même dossier.</div></div>` : ''}
    <div class="part-list" id="bk-parts"></div>
    <p class="small muted">Touche <b>Préparer</b>, puis <b>Enregistrer</b> et choisis « Enregistrer dans Fichiers ». Garde ensuite une copie sur un ordinateur ou une clé USB.</p>`);
  const list = s.el.querySelector('#bk-parts');
  const paint = () => {
    list.innerHTML = plan.parts.map((ids, i) => {
      const st = status[i];
      const titleTxt = total > 1 ? `Partie ${i + 1} sur ${total}` : 'Fichier de sauvegarde';
      let right = '';
      if (st === 'idle') right = `<button class="btn lav" data-prep="${i}">Préparer</button>`;
      else if (st === 'building') right = `<span class="small muted" id="bk-prog-${i}">Préparation…</span>`;
      else if (st === 'ready') right = `<div style="display:grid;gap:6px"><button class="btn primary" data-save="${i}">${icon('share')}Enregistrer</button><button class="btn ghost" data-dl="${i}" style="min-height:32px;padding:4px 10px;font-size:12.5px">Télécharger</button></div>`;
      else if (st === 'saved') right = `<span class="status ok">Enregistrée</span><button class="btn ghost" data-prep="${i}" style="min-height:32px;padding:4px 10px;font-size:12.5px">Refaire</button>`;
      return `<div class="part ${st === 'saved' ? 'done' : ''}"><div class="pt-text"><b>${titleTxt}</b>${plural(ids.length, 'photo', 'photos')}</div>${right}</div>`;
    }).join('');
  };
  paint();
  list.addEventListener('click', async e => {
    const prep = e.target.closest('[data-prep]'), save = e.target.closest('[data-save]'), dl = e.target.closest('[data-dl]');
    if (prep) {
      const i = +prep.dataset.prep;
      if (status.includes('building')) return;
      if (built && built.index !== i && status[built.index] === 'ready') status[built.index] = 'idle';
      built = null;
      status[i] = 'building'; paint();
      try {
        const res = await backup.buildPart(plan, i, (d, t) => { const el = document.getElementById(`bk-prog-${i}`); if (el) el.textContent = `${Math.round(d / t * 100)} %`; });
        built = { index: i, ...res };
        status[i] = 'ready';
      } catch (err) {
        console.error(err);
        status[i] = 'idle';
        alertDialog({ title: 'La sauvegarde a échoué', message: err.message || String(err) });
      }
      paint();
    } else if (save || dl) {
      const i = +(save || dl).dataset[save ? 'save' : 'dl'];
      if (!built || built.index !== i) return;
      const r = await saveBlob(built.blob, built.fileName, !!dl);
      if (r === 'cancelled') return;
      status[i] = 'saved';
      built = null;
      paint();
      if (status.every(x => x === 'saved')) {
        await setSetting('lastBackupAt', Date.now());
        await setSetting('lastBackupPhotoCount', plan.photoCount);
        toast('Sauvegarde terminée 🛡️');
        refresh();
      }
    }
  });
}

async function onRestoreFiles(files) {
  if (!files.length) return;
  const prog = progressSheet('Lecture de la sauvegarde');
  prog.update(0, 1, 'Vérification des fichiers…');
  let info;
  try { info = await backup.inspectBackupFiles(files); }
  catch (e) { prog.close(); return alertDialog({ title: 'Sauvegarde illisible', message: e.message }); }
  prog.close();

  const created = new Date(info.createdAt).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
  // Sur un appareil sans photo (nouvel iPhone), on remplace : la sauvegarde est restituée à l'identique.
  let mode = state.photos.length ? 'merge' : 'replace';
  const s = openSheet(`${sheetHead('Restaurer la sauvegarde')}
    <dl class="kv" style="margin-top:0"><dt>Créée le</dt><dd>${esc(created)}</dd>
      <dt>Photos à restaurer</dt><dd>${info.photoCount.toLocaleString('fr-FR')}${info.missing.length ? ` sur ${info.totalPhotoCount.toLocaleString('fr-FR')}` : ''}</dd>
      <dt>Catégories · collections</dt><dd>${info.data.categories.length} · ${info.data.collections.length}</dd>
      <dt>Fichiers</dt><dd>${info.parts.length} sur ${info.totalParts}</dd></dl>
    ${info.missing.length ? `<div class="alert danger">${icon('info')}<div class="alert-body"><b>Il manque ${plural(info.missing.length, 'partie', 'parties')} : ${info.missing.join(', ')}</b>Tu peux restaurer maintenant ce qui est présent, puis relancer la restauration avec les parties manquantes (en mode « Ajouter »).</div></div>` : ''}
    <div class="field" style="margin-top:14px"><span>Mode de restauration</span>
      <div class="choice-list">
        <button class="choice ${mode === 'merge' ? 'on' : ''}" data-mode="merge"><span class="ch-ico c-lavender">${icon('plus')}</span><span class="ch-text"><b>Ajouter à mes souvenirs</b><small>garde tout ce qui est déjà dans l'app</small></span><span class="tick"></span></button>
        <button class="choice ${mode === 'replace' ? 'on' : ''}" data-mode="replace"><span class="ch-ico" style="background:#fbe4e8;color:var(--danger)">${icon('trash')}</span><span class="ch-text"><b>Tout remplacer</b><small>efface l'app puis restaure la sauvegarde</small></span><span class="tick"></span></button>
      </div></div>
    <button class="btn primary block" id="rs-go">${icon('upload')}Restaurer</button>`);
  bindPick(s.el, 'mode', v => { mode = v; });
  s.el.querySelector('#rs-go').addEventListener('click', async () => {
    if (mode === 'replace' && (state.photos.length || state.collections.length)) {
      const ok = await confirmDialog({ title: 'Tout remplacer ?', message: `Toutes les photos actuellement dans l'application (${state.photos.length}) seront effacées et remplacées par la sauvegarde.`, confirmText: 'Effacer et restaurer', danger: true });
      if (!ok) return;
    }
    s.close();
    const p2 = progressSheet('Restauration en cours');
    let result;
    try {
      result = await backup.restoreBackup(info, mode, (d, t) => p2.update(d, t, `Photo ${d} sur ${t}`));
    } catch (e) {
      p2.close();
      await loadAll();
      render();
      if (db.isQuotaError(e)) return quotaAlert(`${plural(e.added || 0, 'photo a été restaurée', 'photos ont été restaurées')} avant que l'espace soit plein.`);
      return alertDialog({ title: 'La restauration a échoué', message: e.message || String(e) });
    }
    p2.close();
    await loadAll();
    if (mode === 'replace' && !info.missing.length) {
      await setSetting('lastBackupAt', new Date(info.createdAt).getTime());
      await setSetting('lastBackupPhotoCount', result.added);
    }
    await backup.requestPersistence();
    render();
    await alertDialog({
      title: 'Restauration terminée 🎀',
      message: `${plural(result.added, 'photo restaurée', 'photos restaurées')}.` +
        (result.skipped ? `\n${plural(result.skipped, 'photo était', 'photos étaient')} déjà présente${result.skipped > 1 ? 's' : ''}.` : '') +
        (result.errors.length ? `\n\n${plural(result.errors.length, 'photo n\'a pas pu', 'photos n\'ont pas pu')} être restaurée${result.errors.length > 1 ? 's' : ''} :\n${result.errors.slice(0, 6).join('\n')}` : ''),
    });
  });
}

/* =========================================================
   Événements
   ========================================================= */
function bindEvents() {
  window.addEventListener('hashchange', () => { closeLightbox(); render(); });
  document.getElementById('tab-add').addEventListener('click', () => openImportSheet());
  document.getElementById('selectbar').addEventListener('click', e => {
    const b = e.target.closest('[data-sel]');
    if (b && !b.disabled) onSelectBar(b.dataset.sel);
  });

  view().addEventListener('click', async e => {
    const ph = e.target.closest('[data-pid]');
    if (ph) {
      e.preventDefault();
      const pid = ph.dataset.pid;
      if (state.select && !ph.dataset.single) return toggleSelected(pid, ph);
      const ids = ph.dataset.single ? [pid] : state.listIds;
      return openLightbox(ids, Math.max(0, ids.indexOf(pid)));
    }
    const vm = e.target.closest('[data-view]');
    if (vm) { await setSetting('viewMode', vm.dataset.view); return refresh(); }
    const ord = e.target.closest('[data-order]');
    if (ord) { await setSetting('sortOrder', ord.dataset.order); return refresh(); }
    const a = e.target.closest('[data-act]');
    if (!a) return;
    const act = a.dataset.act;
    switch (act) {
      case 'import': return openImportSheet(a.dataset.cat);
      case 'select': return state.select ? exitSelect() : startSelect();
      case 'edit-banner': return openBannerEditor();
      case 'new-category': return openGroupEditor('category', null);
      case 'edit-category': return openGroupEditor('category', catById(a.dataset.id));
      case 'new-collection': return openGroupEditor('collection', null);
      case 'edit-collection': return openGroupEditor('collection', colById(a.dataset.id));
      case 'collection-add': return collectionAddFlow(a.dataset.id);
      case 'reorder-cats': return openReorderCategories();
      case 'backup': return openBackupSheet();
      case 'install-help': return openInstallHelp();
      case 'dismiss-install': state.installDismissed = true; return fillHomeAlerts();
      case 'persist': {
        const r = await backup.requestPersistence();
        toast(r ? 'Protection activée 🛡️' : "iOS n'a pas accordé la protection pour le moment.");
        return fillStorageCard();
      }
    }
  });

  view().addEventListener('change', e => {
    if (e.target.id === 'restore-input') {
      const files = [...e.target.files];
      e.target.value = '';
      onRestoreFiles(files);
    }
  });

  document.addEventListener('keydown', e => {
    if (lb) {
      if (e.key === 'ArrowLeft') lbGo(-1);
      if (e.key === 'ArrowRight') lbGo(1);
      if (e.key === 'Escape' && !document.querySelector('.overlay')) closeLightbox();
    }
    if (e.key === 'Escape') closeTopSheet();
  });

  // Mise à jour de l'affichage quand l'app revient au premier plan (changement de jour, etc.)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && parseRoute().name === 'home' && !document.querySelector('.overlay') && !lb) refresh();
  });
}

function registerServiceWorker() {
  if (!('serviceWorker' in navigator) || location.protocol === 'file:') return;
  let userAskedUpdate = false;
  navigator.serviceWorker.register('sw.js').then(reg => {
    const offer = worker => toast('Une nouvelle version est disponible', {
      action: 'Mettre à jour', onAction: () => { userAskedUpdate = true; worker.postMessage('skipWaiting'); },
    });
    if (reg.waiting && navigator.serviceWorker.controller) offer(reg.waiting);
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      nw && nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) offer(nw);
      });
    });
  }).catch(err => console.warn('Service worker non enregistré', err));
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (userAskedUpdate) location.reload(); });
}

async function init() {
  try {
    await db.openDB();
    await loadAll();
    await seedIfNeeded();
  } catch (e) {
    console.error(e);
    view().innerHTML = `<div class="empty"><h3>Impossible d'ouvrir le stockage</h3><p>${esc(e.message || String(e))}</p>
      <p class="small">Si tu es en navigation privée, ouvre l'application dans un onglet normal ou depuis l'écran d'accueil.</p></div>`;
    return;
  }
  bindEvents();
  render();
  registerServiceWorker();
}

init();

// Accès pour les tests automatisés (sans effet pour l'utilisatrice)
window.__souvenirs = { state, loadAll, render };
