// Traitement des images : miniatures, dimensions, date de prise de vue (EXIF).

const THUMB_MAX = 640;

function loadImage(blob) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(blob);
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve({ img, url });
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("Image illisible")); };
    img.src = url;
  });
}

function canvasToBlob(canvas, type, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(b => (b ? resolve(b) : reject(new Error('Conversion impossible'))), type, quality);
  });
}

/** Renvoie {thumb: Blob, width, height} — la miniature est un JPEG d'au plus 640 px. */
export async function makeThumbnail(blob, max = THUMB_MAX) {
  const { img, url } = await loadImage(blob);
  try {
    const w = img.naturalWidth, h = img.naturalHeight;
    const scale = Math.min(1, max / Math.max(w, h));
    const tw = Math.max(1, Math.round(w * scale));
    const th = Math.max(1, Math.round(h * scale));
    const canvas = document.createElement('canvas');
    canvas.width = tw; canvas.height = th;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, tw, th);
    ctx.drawImage(img, 0, 0, tw, th);
    const thumb = await canvasToBlob(canvas, 'image/jpeg', 0.82);
    canvas.width = canvas.height = 0; // libère la mémoire (important sur iOS)
    return { thumb, width: w, height: h };
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Lit la date de prise de vue EXIF (JPEG). Renvoie 'AAAA-MM-JJ' ou null. */
export async function readExifDate(blob) {
  try {
    const head = new DataView(await blob.slice(0, 256 * 1024).arrayBuffer());
    if (head.byteLength < 4 || head.getUint16(0) !== 0xFFD8) return null;
    let off = 2;
    while (off + 4 < head.byteLength) {
      const marker = head.getUint16(off);
      const len = head.getUint16(off + 2);
      if (marker === 0xFFE1 && head.getUint32(off + 4) === 0x45786966) { // "Exif"
        return parseTiffDate(head, off + 10);
      }
      if ((marker & 0xFF00) !== 0xFF00 || marker === 0xFFDA) break;
      off += 2 + len;
    }
  } catch (_) { /* pas d'EXIF lisible */ }
  return null;
}

function parseTiffDate(v, tiff) {
  const little = v.getUint16(tiff) === 0x4949;
  const u16 = o => v.getUint16(tiff + o, little);
  const u32 = o => v.getUint32(tiff + o, little);
  const readAscii = (o, n) => {
    let s = '';
    for (let i = 0; i < n && tiff + o + i < v.byteLength; i++) {
      const c = v.getUint8(tiff + o + i);
      if (!c) break;
      s += String.fromCharCode(c);
    }
    return s;
  };
  const scan = (ifdOff, wanted) => {
    const found = {};
    if (tiff + ifdOff + 2 > v.byteLength) return found;
    const n = u16(ifdOff);
    for (let i = 0; i < n; i++) {
      const e = ifdOff + 2 + i * 12;
      if (tiff + e + 12 > v.byteLength) break;
      const tag = u16(e);
      if (wanted.includes(tag)) {
        const cnt = u32(e + 4);
        found[tag] = (tag === 0x8769) ? u32(e + 8) : readAscii(cnt > 4 ? u32(e + 8) : e + 8, cnt);
      }
    }
    return found;
  };
  const ifd0 = scan(u32(4), [0x0132, 0x8769]);
  let raw = null;
  if (ifd0[0x8769]) {
    const exif = scan(ifd0[0x8769], [0x9003, 0x9004]);
    raw = exif[0x9003] || exif[0x9004] || null;
  }
  raw = raw || ifd0[0x0132] || null;
  const m = raw && raw.match(/^(\d{4}):(\d{2}):(\d{2})/);
  if (!m || m[1] === '0000') return null;
  return `${m[1]}-${m[2]}-${m[3]}`;
}

export function toISODate(d) {
  const z = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`;
}

/** Extension de fichier à partir du type MIME. */
export function extFor(type, name = '') {
  const map = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/heic': 'heic', 'image/heif': 'heif', 'image/webp': 'webp', 'image/gif': 'gif' };
  if (map[type]) return map[type];
  const m = name.match(/\.([a-z0-9]{2,5})$/i);
  return m ? m[1].toLowerCase() : 'bin';
}

export function typeForExt(ext) {
  const map = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', heic: 'image/heic', heif: 'image/heif', webp: 'image/webp', gif: 'image/gif' };
  return map[(ext || '').toLowerCase()] || 'application/octet-stream';
}
