// Byte-level BPE — зеркало model/pm/bpe.py. Любое изменение здесь = изменение там (иначе id разъедутся).
// Раскладка словаря: 0..15 служебные, 16..271 байты, 272.. слияния.

export const SPECIAL = { pad: 0, bos: 1, eos: 2, usr: 3, bot: 4, think: 5, endthink: 6, sys: 7 };
export const N_SPECIAL = 16;
export const BYTE_BASE = 16;
export const MERGE_BASE = 272;

// Классы символов — явные диапазоны (как в Python), без \p{L}.
const PRE = new RegExp(' ?[A-Za-z' + String.fromCharCode(0x410) + '-' + String.fromCharCode(0x44f) + String.fromCharCode(0x401) + String.fromCharCode(0x451) + ']+| ?[0-9]+| ?[^A-Za-z' + String.fromCharCode(0x410) + '-' + String.fromCharCode(0x44f) + String.fromCharCode(0x401) + String.fromCharCode(0x451) + ' 0-9\\n]+|\\n+| ', 'gu');

export function normalize(text) {
  text = text.normalize('NFC').replace(/\r\n?/g, '\n');
  let out = '';
  for (const ch of text) {
    const c = ch.codePointAt(0);
    if (ch === '\n' || c === 0x2028 || c === 0x2029) out += '\n';
    else if (ch === '\t' || c === 0xa0 || c === 0x202f || c === 0x205f || c === 0x3000 || (c >= 0x2000 && c <= 0x200a)) out += ' ';
    else if (c < 32 || c === 0x7f || (c >= 0x200b && c <= 0x200d) || c === 0x2060 || c === 0xfeff) continue;
    else out += ch;
  }
  return out;
}

export function pretokenize(text) {
  return text.match(PRE) || [];
}

const utf8 = new TextEncoder();

export class BPE {
  constructor(merges) {
    this.merges = merges;
    this.rank = new Map();
    merges.forEach(([a, b], i) => this.rank.set(a * 65536 + b, i));
    this.cache = new Map();
    this.vocabSize = MERGE_BASE + merges.length;
    // байты каждого токена (для декодирования)
    this.tokBytes = new Array(this.vocabSize);
    for (let i = 0; i < N_SPECIAL; i++) this.tokBytes[i] = new Uint8Array(0);
    for (let b = 0; b < 256; b++) this.tokBytes[BYTE_BASE + b] = new Uint8Array([b]);
    merges.forEach(([a, b], i) => {
      const x = this.tokBytes[a], y = this.tokBytes[b];
      const z = new Uint8Array(x.length + y.length);
      z.set(x, 0);
      z.set(y, x.length);
      this.tokBytes[MERGE_BASE + i] = z;
    });
  }

  encodeChunk(chunk) {
    const hit = this.cache.get(chunk);
    if (hit) return hit;
    let ids = Array.from(utf8.encode(chunk), (b) => BYTE_BASE + b);
    while (ids.length > 1) {
      let bestRank = -1, bestA = 0, bestB = 0;
      for (let k = 0; k < ids.length - 1; k++) {
        const r = this.rank.get(ids[k] * 65536 + ids[k + 1]);
        if (r !== undefined && (bestRank < 0 || r < bestRank)) {
          bestRank = r; bestA = ids[k]; bestB = ids[k + 1];
        }
      }
      if (bestRank < 0) break;
      const newId = MERGE_BASE + bestRank;
      const out = [];
      for (let k = 0; k < ids.length;) {
        if (k < ids.length - 1 && ids[k] === bestA && ids[k + 1] === bestB) { out.push(newId); k += 2; }
        else { out.push(ids[k]); k += 1; }
      }
      ids = out;
    }
    if (this.cache.size < 50000) this.cache.set(chunk, ids);
    return ids;
  }

  encode(text) {
    const ids = [];
    for (const chunk of pretokenize(normalize(text))) {
      for (const id of this.encodeChunk(chunk)) ids.push(id);
    }
    return ids;
  }

  decode(ids) {
    const d = new TextDecoder('utf-8');
    let s = '';
    for (const id of ids) if (id >= N_SPECIAL) s += d.decode(this.tokBytes[id], { stream: true });
    return s + d.decode();
  }

  /** Потоковый декодер: аккуратно склеивает «половинки» UTF-8 символов между токенами. */
  streamDecoder() {
    const d = new TextDecoder('utf-8');
    const tb = this.tokBytes;
    return {
      push(id) { return id >= N_SPECIAL ? d.decode(tb[id], { stream: true }) : ''; },
      flush() { return d.decode(); },
    };
  }
}
