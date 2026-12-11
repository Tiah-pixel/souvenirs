// Sauvegarde complète (export .zip) et restauration.
import * as db from './db.js';
import { ZipWriter, readZipIndex, readZipEntry, readZipText } from './zip.js';
import { extFor, typeForExt, makeThumbnail } from './images.js';

export const BACKUP_FORMAT = 'ma-boite-a-souvenirs';
export const BACKUP_FORMAT_VERSION = 1;
// Taille maximale d'une partie : au-delà, la sauvegarde est découpée en plusieurs fichiers
// pour ne pas saturer la mémoire de Safari sur iPhone.
export const PART_LIMIT = 200 * 1024 * 1024;
const SETTINGS_EXCLUDED = new Set(['lastBackupAt', 'lastBackupPhotoCount']);

/** Prépare le découpage de la sauvegarde. */
export async function planBackup(partLimit = PART_LIMIT) {
  const [photos, categories, collections, assets, settings] = await Promise.all([
    db.getAll(db.STORES.photos), db.getAll(db.STORES.categories), db.getAll(db.STORES.collections),
    db.getAll(db.STORES.assets), db.getAll(db.STORES.settings),
  ]);
  photos.sort((a, b) => a.createdAt - b.createdAt);
  const parts = [[]];
  let current = 0;
  for (const p of photos) {
    const weight = (p.size || 0) + (p.thumbSize || 80000) + 200;
    if (current > 0 && current + weight > partLimit) { parts.push([]); current = 0; }
    parts[parts.length - 1].push(p.id);
    current += weight;
  }
  const assetMeta = assets.map(a => ({ id: a.id, type: a.type }));
  const data = {
    photos,
    categories,
    collections,
    assets: assetMeta,
    settings: settings.filter(s => !SETTINGS_EXCLUDED.has(s.key)),
  };
  const totalBytes = photos.reduce((s, p) => s + (p.size || 0) + (p.thumbSize || 0), 0);
  return {
    backupId: db.uid('b'),
    createdAt: new Date().toISOString(),
    parts,
    data,
    photoCount: photos.length,
    totalBytes,
  };
}

/** Construit la partie n° index (0, 1, …) et renvoie {blob, fileName}. */
export async function buildPart(plan, index, onProgress = () => {}) {
  const ids = plan.parts[index];
  const total = plan.parts.length;
  const zip = new ZipWriter();
  const header = {
    format: BACKUP_FORMAT,
    formatVersion: BACKUP_FORMAT_VERSION,
    backupId: plan.backupId,
    createdAt: plan.createdAt,
    part: index + 1,
    totalParts: total,
    photoIdsInPart: ids,
    data: plan.data,
  };
  zip.add('backup.json', JSON.stringify(header));
  zip.add('LISEZMOI.txt',
    'Sauvegarde de « Ma boîte à souvenirs ».\n' +
    `Partie ${index + 1} sur ${total} — créée le ${new Date(plan.createdAt).toLocaleString('fr-FR')}.\n\n` +
    "Pour restaurer : ouvre l'application > Réglages > Restaurer une sauvegarde, puis sélectionne TOUTES les parties.\n" +
    'Les photos originales sont aussi lisibles directement dans le dossier « originals ».\n');

  if (index === 0) {
    for (const a of plan.data.assets) {
      const row = await db.get(db.STORES.assets, a.id);
      if (row) zip.add(`assets/${a.id}.${extFor(row.type)}`, row.data);
    }
  }
  const byId = new Map(plan.data.photos.map(p => [p.id, p]));
  let done = 0;
  for (const id of ids) {
    const meta = byId.get(id);
    const [orig, thumb] = await Promise.all([db.get(db.STORES.originals, id), db.get(db.STORES.thumbs, id)]);
    if (orig) zip.add(`originals/${id}.${extFor(orig.type || meta.type, meta.name)}`, orig.data);
    if (thumb) zip.add(`thumbs/${id}.jpg`, thumb.data);
    done++;
    if (done % 5 === 0 || done === ids.length) {
      onProgress(done, ids.length);
      await new Promise(r => setTimeout(r, 0));
    }
  }
  const stamp = plan.createdAt.slice(0, 10);
  const suffix = total > 1 ? `-partie-${index + 1}-sur-${total}` : '';
  return { blob: zip.finish(), fileName: `souvenirs-sauvegarde-${stamp}${suffix}.zip` };
}

/** Analyse les fichiers choisis pour la restauration. */
export async function inspectBackupFiles(files) {
  const found = [];
  for (const file of files) {
    let entries;
    try { entries = await readZipIndex(file); }
    catch (e) { throw new Error(`« ${file.name} » : ${e.message}`); }
    const headerEntry = entries.get('backup.json');
    if (!headerEntry) throw new Error(`« ${file.name} » n'est pas une sauvegarde de cette application.`);
    const header = JSON.parse(await readZipText(file, headerEntry));
    if (header.format !== BACKUP_FORMAT) throw new Error(`« ${file.name} » n'est pas une sauvegarde de cette application.`);
    if (header.formatVersion > BACKUP_FORMAT_VERSION) throw new Error(`« ${file.name} » vient d'une version plus récente de l'application. Mets l'application à jour.`);
    found.push({ file, entries, header });
  }
  if (!found.length) throw new Error('Aucun fichier sélectionné.');
  const ids = new Set(found.map(f => f.header.backupId));
  if (ids.size > 1) throw new Error('Tu as sélectionné des parties de sauvegardes différentes. Choisis uniquement les parties d\'une même sauvegarde.');
  found.sort((a, b) => a.header.part - b.header.part);
  const totalParts = found[0].header.totalParts;
  const present = new Set(found.map(f => f.header.part));
  const missing = [];
  for (let i = 1; i <= totalParts; i++) if (!present.has(i)) missing.push(i);
  const data = found[0].header.data;
  const restorableIds = new Set(found.flatMap(f => f.header.photoIdsInPart));
  return {
    backupId: found[0].header.backupId,
    createdAt: found[0].header.createdAt,
    totalParts,
    missing,
    parts: found,
    data,
    photoCount: restorableIds.size,
    totalPhotoCount: data.photos.length,
    hasPart1: present.has(1),
  };
}

/** Restaure. mode : 'merge' (ajoute ce qui manque) ou 'replace' (efface tout avant). */
export async function restoreBackup(info, mode, onProgress = () => {}) {
  const { data } = info;
  if (mode === 'replace') await db.clearAll();

  const existingPhotos = new Set((await db.getAll(db.STORES.photos)).map(p => p.id));
  const existingCats = new Map((await db.getAll(db.STORES.categories)).map(c => [c.id, c]));
  const existingCols = new Map((await db.getAll(db.STORES.collections)).map(c => [c.id, c]));

  // Catégories et collections
  const entries = [];
  // En mode « ajouter », une catégorie de même nom déjà présente est réutilisée (pas de doublon).
  const catIdMap = new Map();
  const localByName = new Map([...existingCats.values()].map(c => [c.name.trim().toLowerCase(), c.id]));
  let nextOrder = existingCats.size;
  for (const c of data.categories) {
    if (existingCats.has(c.id)) continue;
    const same = localByName.get(String(c.name || '').trim().toLowerCase());
    if (same) { catIdMap.set(c.id, same); continue; }
    entries.push({ store: db.STORES.categories, value: mode === 'merge' ? { ...c, order: nextOrder++ } : c });
  }
  for (const c of data.collections) {
    const local = existingCols.get(c.id);
    if (!local) entries.push({ store: db.STORES.collections, value: c });
    else entries.push({ store: db.STORES.collections, value: { ...local, photoIds: [...new Set([...(local.photoIds || []), ...(c.photoIds || [])])] } });
  }
  if (mode === 'replace') for (const s of data.settings) entries.push({ store: db.STORES.settings, value: s });
  if (entries.length) await db.putMany(entries);

  // Images de couverture / bandeau (partie 1)
  const part1 = info.parts.find(p => p.header.part === 1);
  if (part1) {
    for (const a of data.assets) {
      const entry = part1.entries.get(`assets/${a.id}.${extFor(a.type)}`);
      if (!entry) continue;
      if (mode === 'merge' && await db.get(db.STORES.assets, a.id)) continue;
      const bytes = await readZipEntry(part1.file, entry);
      await db.put(db.STORES.assets, { id: a.id, type: a.type, data: bytes.buffer });
    }
  }

  // Photos
  const metaById = new Map(data.photos.map(p => [p.id, p]));
  let done = 0, added = 0, skipped = 0;
  const errors = [];
  const total = info.photoCount;
  for (const part of info.parts) {
    const originalsByStem = new Map();
    for (const name of part.entries.keys()) {
      const m = name.match(/^originals\/([^/.]+)\.([a-z0-9]+)$/i);
      if (m) originalsByStem.set(m[1], { name, ext: m[2] });
    }
    for (const id of part.header.photoIdsInPart) {
      done++;
      const meta = metaById.get(id);
      if (!meta) continue;
      if (existingPhotos.has(id)) { skipped++; continue; }
      try {
        const o = originalsByStem.get(id);
        if (!o) throw new Error('fichier original absent');
        const origBytes = await readZipEntry(part.file, part.entries.get(o.name));
        const type = meta.type || typeForExt(o.ext);
        let thumbBuf;
        const tEntry = part.entries.get(`thumbs/${id}.jpg`);
        if (tEntry) thumbBuf = (await readZipEntry(part.file, tEntry)).buffer;
        else thumbBuf = await (await makeThumbnail(new Blob([origBytes], { type }))).thumb.arrayBuffer();
        await db.putMany([
          { store: db.STORES.photos, value: { ...meta, categoryId: catIdMap.get(meta.categoryId) || meta.categoryId, thumbSize: thumbBuf.byteLength } },
          { store: db.STORES.originals, value: { id, type, data: origBytes.buffer } },
          { store: db.STORES.thumbs, value: { id, type: 'image/jpeg', data: thumbBuf } },
        ]);
        added++;
      } catch (e) {
        if (db.isQuotaError(e)) throw Object.assign(new Error('Espace de stockage plein pendant la restauration.'), { name: 'QuotaExceededError', added });
        errors.push(`${meta.title || meta.name || id} : ${e.message}`);
      }
      if (done % 3 === 0 || done === total) {
        onProgress(done, total);
        await new Promise(r => setTimeout(r, 0));
      }
    }
  }
  return { added, skipped, errors };
}

/** Informations sur l'espace de stockage. */
export async function storageInfo() {
  const photos = await db.getAll(db.STORES.photos);
  const appBytes = photos.reduce((s, p) => s + (p.size || 0) + (p.thumbSize || 0), 0);
  let usage = null, quota = null, persisted = null;
  try {
    if (navigator.storage && navigator.storage.estimate) {
      const est = await navigator.storage.estimate();
      usage = est.usage ?? null; quota = est.quota ?? null;
    }
  } catch (_) {}
  try {
    if (navigator.storage && navigator.storage.persisted) persisted = await navigator.storage.persisted();
  } catch (_) {}
  return { photoCount: photos.length, appBytes, usage, quota, persisted };
}

export async function requestPersistence() {
  try {
    if (navigator.storage && navigator.storage.persist) return await navigator.storage.persist();
  } catch (_) {}
  return null;
}
