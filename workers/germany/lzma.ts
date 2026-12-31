/** Rozpakowanie formatu .lzma (LZMA1 z nagłówkiem 13 bajtów), według publicznej specyfikacji. Tak spakowane są pliki oferty Placard i Solverde. */
export function unlzma(src: Uint8Array): Uint8Array {
  if (src.length < 18 || src[0]! >= 225) throw new Error("lzma: zły nagłówek");
  const props = src[0]!, lc = props % 9, lp = Math.floor(props / 9) % 5, pb = Math.floor(props / 45), view = new DataView(src.buffer, src.byteOffset, src.byteLength), size = view.getUint32(5, true) + view.getUint32(9, true) * 2 ** 32;
  if (!(size > 0 && size <= 64e6)) throw new Error("lzma: rozmiar " + size); // nieznany rozmiar albo plik większy niż mieści Worker
  const out = new Uint8Array(size), P = 1024, probs = (n: number) => new Uint16Array(n).fill(P);
  let at = 18, range = 0xffffffff, code = view.getUint32(14, false), pos = 0;
  const bit = (p: Uint16Array, i: number): 0 | 1 => {
    const v = p[i]!, bound = (range >>> 11) * v; let b: 0 | 1;
    if ((code >>> 0) < bound) { range = bound; p[i] = v + ((2048 - v) >>> 5); b = 0; } else { range = (range - bound) >>> 0; code = (code - bound) >>> 0; p[i] = v - (v >>> 5); b = 1; }
    if (range < 0x1000000) { range = (range << 8) >>> 0; code = ((code << 8) | (src[at++] ?? 0)) >>> 0; } return b;
  };
  const tree = (p: Uint16Array, base: number, bits: number) => { let m = 1; for (let i = 0; i < bits; i++) m = (m << 1) | bit(p, base + m); return m - (1 << bits); };
  const reverse = (p: Uint16Array, base: number, bits: number) => { let m = 1, s = 0; for (let i = 0; i < bits; i++) { const b = bit(p, base + m); m = (m << 1) | b; s |= b << i; } return s; };
  const direct = (bits: number) => { let r = 0; while (bits--) { range >>>= 1; const t = code >= range ? 1 : 0; if (t) code = (code - range) >>> 0; if (range < 0x1000000) { range = (range << 8) >>> 0; code = ((code << 8) | (src[at++] ?? 0)) >>> 0; } r = r * 2 + t; } return r; };
  const literal = probs(0x300 << (lc + lp)), isMatch = probs(192), isRep = probs(12), isRep0 = probs(12), isRep1 = probs(12), isRep2 = probs(12), isRepLong = probs(192), slot = probs(256), special = probs(128), align = probs(16);
  const len = () => ({ choice: probs(2), low: probs(128), mid: probs(128), high: probs(256) }), lenMatch = len(), lenRep = len();
  const length = (l: ReturnType<typeof len>, ps: number) => (!bit(l.choice, 0) ? tree(l.low, ps << 3, 3) : !bit(l.choice, 1) ? 8 + tree(l.mid, ps << 3, 3) : 16 + tree(l.high, 0, 8));
  let state = 0, r0 = 0, r1 = 0, r2 = 0, r3 = 0; const pm = (1 << pb) - 1, lm = (1 << lp) - 1;
  while (pos < size) {
    const ps = pos & pm; let n: number;
    if (!bit(isMatch, (state << 4) + ps)) {
      const prev = pos ? out[pos - 1]! : 0, base = 0x300 * (((pos & lm) << lc) + (prev >> (8 - lc))); let sym = 1;
      if (state >= 7) { let mb = out[pos - r0 - 1]!; do { const m = (mb >> 7) & 1; mb <<= 1; const b = bit(literal, base + ((1 + m) << 8) + sym); sym = (sym << 1) | b; if (m !== b) break; } while (sym < 0x100); }
      while (sym < 0x100) sym = (sym << 1) | bit(literal, base + sym);
      out[pos++] = sym; state = state < 4 ? 0 : state < 10 ? state - 3 : state - 6; continue;
    }
    if (bit(isRep, state)) {
      if (!bit(isRep0, state)) { if (!bit(isRepLong, (state << 4) + ps)) { state = state < 7 ? 9 : 11; out[pos] = out[pos - r0 - 1]!; pos++; continue; } }
      else { let d: number; if (!bit(isRep1, state)) d = r1; else { if (!bit(isRep2, state)) d = r2; else { d = r3; r3 = r2; } r2 = r1; } r1 = r0; r0 = d; }
      n = length(lenRep, ps); state = state < 7 ? 8 : 11;
    } else {
      r3 = r2; r2 = r1; r1 = r0; n = length(lenMatch, ps); state = state < 7 ? 7 : 10; const s = tree(slot, Math.min(n, 3) << 6, 6);
      if (s < 4) r0 = s; else { const k = (s >> 1) - 1, d = (2 | (s & 1)) * 2 ** k; r0 = s < 14 ? d + reverse(special, d - s, k) : d + direct(k - 4) * 16 + reverse(align, 0, 4); }
      if (r0 === 0xffffffff) break;
    }
    if (r0 >= pos) throw new Error("lzma: uszkodzone dane"); n += 2; const from = pos - r0 - 1, end = Math.min(size, pos + n); for (let i = from; pos < end; ) out[pos++] = out[i++]!;
  }
  if (pos !== size) throw new Error("lzma: ucięte dane"); return out;
}
