/* BLAKE3 (hachage 32 octets, sans clé) — implémentation de référence, sans dépendance. Sert à calculer la clé d'un fichier pour Cloudflare Pages.
 * Vérifiée contre une implémentation indépendante (voir tests) sur des tailles de 0 à plusieurs Mo. */
'use strict';
const IV = [0x6A09E667, 0xBB67AE85, 0x3C6EF372, 0xA54FF53A, 0x510E527F, 0x9B05688C, 0x1F83D9AB, 0x5BE0CD19];
const PERM = [2, 6, 3, 10, 7, 0, 4, 13, 1, 11, 12, 5, 9, 14, 15, 8];
const CHUNK_START = 1, CHUNK_END = 2, PARENT = 4, ROOT = 8;
const rotr = (x, n) => ((x >>> n) | (x << (32 - n))) >>> 0;

function compress(cv, block, counter, blockLen, flags) {
  const v = new Uint32Array(16); let m = Uint32Array.from(block);
  for (let i = 0; i < 8; i++) v[i] = cv[i];
  v[8] = IV[0]; v[9] = IV[1]; v[10] = IV[2]; v[11] = IV[3];
  v[12] = counter >>> 0; v[13] = Math.floor(counter / 4294967296) >>> 0; v[14] = blockLen; v[15] = flags;
  const g = (a, b, c, d, x, y) => {
    v[a] = (v[a] + v[b] + x) >>> 0; v[d] = rotr(v[d] ^ v[a], 16);
    v[c] = (v[c] + v[d]) >>> 0; v[b] = rotr(v[b] ^ v[c], 12);
    v[a] = (v[a] + v[b] + y) >>> 0; v[d] = rotr(v[d] ^ v[a], 8);
    v[c] = (v[c] + v[d]) >>> 0; v[b] = rotr(v[b] ^ v[c], 7);
  };
  for (let r = 0; r < 7; r++) {
    g(0, 4, 8, 12, m[0], m[1]); g(1, 5, 9, 13, m[2], m[3]); g(2, 6, 10, 14, m[4], m[5]); g(3, 7, 11, 15, m[6], m[7]);
    g(0, 5, 10, 15, m[8], m[9]); g(1, 6, 11, 12, m[10], m[11]); g(2, 7, 8, 13, m[12], m[13]); g(3, 4, 9, 14, m[14], m[15]);
    if (r < 6) { const p = new Uint32Array(16); for (let i = 0; i < 16; i++) p[i] = m[PERM[i]]; m = p; }
  }
  const out = new Uint32Array(8);
  for (let i = 0; i < 8; i++) out[i] = (v[i] ^ v[i + 8]) >>> 0;
  return out;
}
function words(buf, off, len) {            // bloc de 64 octets (complété par des zéros) → 16 mots little-endian
  const w = new Uint32Array(16);
  for (let i = 0; i < len; i++) w[i >> 2] |= buf[off + i] << (8 * (i & 3));
  return w;
}
function chunkCv(buf, index, isRoot) {
  let cv = Uint32Array.from(IV);
  const start = index * 1024, len = Math.min(1024, buf.length - start), nb = Math.max(1, Math.ceil(len / 64));
  for (let b = 0; b < nb; b++) {
    const bl = Math.min(64, len - b * 64), last = b === nb - 1;
    let f = (b === 0 ? CHUNK_START : 0) | (last ? CHUNK_END : 0) | (last && isRoot ? ROOT : 0);
    cv = compress(cv, words(buf, start + b * 64, bl), index, bl, f);
  }
  return cv;
}
function subtree(buf, lo, hi, isRoot) {      // chunks [lo, hi)
  if (hi - lo === 1) return chunkCv(buf, lo, isRoot);
  let left = 1; while (left * 2 < hi - lo) left *= 2;
  const l = subtree(buf, lo, lo + left, false), r = subtree(buf, lo + left, hi, false);
  const blk = new Uint32Array(16); blk.set(l, 0); blk.set(r, 8);
  return compress(IV, blk, 0, 64, PARENT | (isRoot ? ROOT : 0));
}
function blake3(input) {                     // input : Buffer/Uint8Array → Buffer (32 octets)
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  const cv = subtree(buf, 0, Math.max(1, Math.ceil(buf.length / 1024)), true), out = Buffer.alloc(32);
  for (let i = 0; i < 8; i++) out.writeUInt32LE(cv[i], i * 4);
  return out;
}
module.exports = { blake3 };
