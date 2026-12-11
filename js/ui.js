// Petits outils d'interface : échappement, notifications, feuilles modales, formats.

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function icon(name, cls = '') {
  return `<svg class="${cls}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}

export function toast(message, { action, onAction, duration = 3200 } = {}) {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = 'toast';
  const span = document.createElement('span');
  span.textContent = message;
  el.appendChild(span);
  if (action) {
    const b = document.createElement('button');
    b.textContent = action;
    b.onclick = () => { el.remove(); onAction && onAction(); };
    el.appendChild(b);
  }
  box.appendChild(el);
  setTimeout(() => el.remove(), action ? Math.max(duration, 6000) : duration);
}

const sheetStack = [];

/**
 * Ouvre une feuille modale. Renvoie {el, close}.
 * opts : {dismissable=true, dialog=false, onClose}
 */
export function openSheet(innerHTML, opts = {}) {
  const { dismissable = true, dialog = false, onClose } = opts;
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  const sheet = document.createElement('div');
  sheet.className = 'sheet' + (dialog ? ' dialog' : '');
  sheet.setAttribute('role', 'dialog');
  sheet.setAttribute('aria-modal', 'true');
  sheet.innerHTML = (dialog ? '' : '<div class="grab"></div>') + innerHTML;
  overlay.appendChild(sheet);
  document.getElementById('layer').appendChild(overlay);
  document.body.style.overflow = 'hidden';
  let closed = false;
  const close = (result) => {
    if (closed) return;
    closed = true;
    overlay.remove();
    const i = sheetStack.indexOf(api);
    if (i >= 0) sheetStack.splice(i, 1);
    if (!sheetStack.length && !document.querySelector('.lightbox')) document.body.style.overflow = '';
    onClose && onClose(result);
  };
  const api = { el: sheet, close, get dismissable() { return dismissable; } };
  sheetStack.push(api);
  if (dismissable) {
    overlay.addEventListener('click', e => { if (e.target === overlay) close(); });
  }
  sheet.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => close()));
  return api;
}

export function closeTopSheet() {
  const top = sheetStack[sheetStack.length - 1];
  if (top && top.dismissable) { top.close(); return true; }
  return false;
}

export function sheetHead(title) {
  return `<div class="sheet-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Fermer">${icon('close')}</button></div>`;
}

export function confirmDialog({ title, message, confirmText = 'Confirmer', cancelText = 'Annuler', danger = false }) {
  return new Promise(resolve => {
    const s = openSheet(`
      <h2 style="font-family:var(--serif);margin:0 0 8px;font-size:22px">${esc(title)}</h2>
      <p style="margin:0 0 16px;color:var(--ink-soft);font-size:15px;white-space:pre-line">${esc(message)}</p>
      <div class="btn-row">
        <button class="btn ghost" data-act="no">${esc(cancelText)}</button>
        <button class="btn ${danger ? 'danger' : 'primary'}" data-act="yes">${esc(confirmText)}</button>
      </div>`, { dialog: true, onClose: r => resolve(r === true) });
    s.el.querySelector('[data-act="no"]').onclick = () => s.close(false);
    s.el.querySelector('[data-act="yes"]').onclick = () => s.close(true);
  });
}

export function alertDialog({ title, message, okText = "D'accord" }) {
  return new Promise(resolve => {
    const s = openSheet(`
      <h2 style="font-family:var(--serif);margin:0 0 8px;font-size:22px">${esc(title)}</h2>
      <p style="margin:0 0 16px;color:var(--ink-soft);font-size:15px;white-space:pre-line">${esc(message)}</p>
      <button class="btn primary block" data-act="ok">${esc(okText)}</button>`, { dialog: true, onClose: () => resolve() });
    s.el.querySelector('[data-act="ok"]').onclick = () => s.close();
  });
}

/** Feuille de progression non fermable. Renvoie {update(done,total,label), close}. */
export function progressSheet(title) {
  const s = openSheet(`
    <h2 style="font-family:var(--serif);margin:0 0 4px;font-size:22px">${esc(title)}</h2>
    <div class="progress"><div></div></div>
    <div class="progress-label">Préparation…</div>
    <p class="small muted" style="text-align:center;margin:10px 0 0">Garde l'application ouverte pendant l'opération.</p>`,
    { dismissable: false, dialog: true });
  const bar = s.el.querySelector('.progress > div');
  const label = s.el.querySelector('.progress-label');
  return {
    update(done, total, text) {
      const pct = total ? Math.round((done / total) * 100) : 0;
      bar.style.width = pct + '%';
      label.textContent = text || `${done} / ${total}`;
    },
    close: () => s.close(),
  };
}

export function formatBytes(n) {
  if (n == null || isNaN(n)) return '—';
  if (n < 1024) return `${n} o`;
  const units = ['Ko', 'Mo', 'Go', 'To'];
  let v = n / 1024, i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toLocaleString('fr-FR', { maximumFractionDigits: v < 10 ? 1 : 0 })} ${units[i]}`;
}

export function parseISODate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null;
}

export function fmtDate(s, opts = { day: 'numeric', month: 'long', year: 'numeric' }) {
  const d = parseISODate(s);
  return d ? d.toLocaleDateString('fr-FR', opts) : '';
}

export function plural(n, one, many) {
  return `${n.toLocaleString('fr-FR')} ${n > 1 ? many : one}`;
}

export function capitalize(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; }
