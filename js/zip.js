// Lecture / écriture de fichiers .zip, sans bibliothèque externe.
// Écriture : méthode « stockée » (sans compression : les photos sont déjà compressées).
// Lecture : méthodes « stockée » et « deflate » (si le zip a été recompressé, par ex. par l'app Fichiers).

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}

function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

const enc = new TextEncoder();
const dec = new TextDecoder();

export class ZipWriter {
  constructor() {
    this.parts = [];      // morceaux du fichier (Uint8Array / ArrayBuffer)
    this.central = [];
    this.offset = 0;
    this.count = 0;
    this.dt = dosDateTime();
  }

  get size() { return this.offset; }

  /** data : Uint8Array | ArrayBuffer | string */
  add(name, data) {
    if (typeof data === 'string') data = enc.encode(data);
    const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
    const nameBytes = enc.encode(name);
    const crc = crc32(bytes);
    const size = bytes.length;

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);          // version nécessaire
    local.setUint16(6, 0x0800, true);      // noms en UTF-8
    local.setUint16(8, 0, true);           // méthode : stockée
    local.setUint16(10, this.dt.time, true);
    local.setUint16(12, this.dt.date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);

    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true);
    cen.setUint16(12, this.dt.time, true);
    cen.setUint16(14, this.dt.date, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, size, true);
    cen.setUint32(24, size, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, this.offset, true);  // position de l'en-tête local

    this.parts.push(local.buffer, nameBytes, bytes);
    this.central.push(cen.buffer, nameBytes);
    this.offset += 30 + nameBytes.length + size;
    this.count++;
  }

  /** Termine l'archive et renvoie un Blob. */
  finish() {
    let cenSize = 0;
    for (const p of this.central) cenSize += p.byteLength;
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, this.count, true);
    end.setUint16(10, this.count, true);
    end.setUint32(12, cenSize, true);
    end.setUint32(16, this.offset, true);
    const blob = new Blob([...this.parts, ...this.central, end.buffer], { type: 'application/zip' });
    this.parts = []; this.central = [];
    return blob;
  }
}

/** Lit le sommaire d'un zip (File/Blob) sans le charger entièrement en mémoire. */
export async function readZipIndex(blob) {
  const tailLen = Math.min(blob.size, 65557);
  const tail = new DataView(await blob.slice(blob.size - tailLen).arrayBuffer());
  let eocd = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Ce fichier n'est pas une archive .zip valide.");
  const total = tail.getUint16(eocd + 10, true);
  const cenSize = tail.getUint32(eocd + 12, true);
  const cenOff = tail.getUint32(eocd + 16, true);
  if (cenOff === 0xFFFFFFFF) throw new Error('Archive ZIP64 non prise en charge.');
  const cen = new DataView(await blob.slice(cenOff, cenOff + cenSize).arrayBuffer());
  const entries = new Map();
  let p = 0;
  for (let i = 0; i < total; i++) {
    if (cen.getUint32(p, true) !== 0x02014b50) throw new Error('Sommaire du zip endommagé.');
    const flags = cen.getUint16(p + 8, true);
    const method = cen.getUint16(p + 10, true);
    const crc = cen.getUint32(p + 16, true);
    const csize = cen.getUint32(p + 20, true);
    const usize = cen.getUint32(p + 24, true);
    const nlen = cen.getUint16(p + 28, true);
    const xlen = cen.getUint16(p + 30, true);
    const clen = cen.getUint16(p + 32, true);
    const localOff = cen.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(cen.buffer, cen.byteOffset + p + 46, nlen));
    entries.set(name, { name, flags, method, crc, csize, usize, localOff });
    p += 46 + nlen + xlen + clen;
  }
  return entries;
}

/** Extrait un fichier du zip et vérifie son intégrité (CRC). Renvoie un Uint8Array. */
export async function readZipEntry(blob, entry) {
  const head = new DataView(await blob.slice(entry.localOff, entry.localOff + 30).arrayBuffer());
  if (head.getUint32(0, true) !== 0x04034b50) throw new Error(`Fichier endommagé : ${entry.name}`);
  const start = entry.localOff + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const raw = blob.slice(start, start + entry.csize);
  let bytes;
  if (entry.method === 0) {
    bytes = new Uint8Array(await raw.arrayBuffer());
  } else if (entry.method === 8) {
    if (typeof DecompressionStream === 'undefined') throw new Error('Ce zip est compressé et ce navigateur ne sait pas le décompresser.');
    const stream = raw.stream().pipeThrough(new DecompressionStream('deflate-raw'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  } else {
    throw new Error(`Méthode de compression non prise en charge (${entry.method}).`);
  }
  if (crc32(bytes) !== entry.crc) throw new Error(`Fichier corrompu dans la sauvegarde : ${entry.name}`);
  return bytes;
}

export async function readZipText(blob, entry) {
  return dec.decode(await readZipEntry(blob, entry));
}
