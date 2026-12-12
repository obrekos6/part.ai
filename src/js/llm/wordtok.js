// Простейший словарный токенайзер для v1 (рукописная модель). Слова — целиком, знаки — отдельно.

import { N_SPECIAL } from './bpe.js';

const NO_SPACE_BEFORE = new Set([',', '.', '!', '?', ':', ';', '…', ')', '»']);
const SPLIT = /[A-Za-z0-9Ѐ-ӿ]+|[^\sA-Za-z0-9Ѐ-ӿ]/g;

export class WordTok {
  constructor(tokens) {
    this.tokens = tokens;
    this.vocabSize = N_SPECIAL + tokens.length;
    this.map = new Map(tokens.map((t, i) => [t, N_SPECIAL + i]));
  }

  /** Незнакомые слова просто пропускаются: v1 всё равно не слушает собеседника. */
  encode(text) {
    const ids = [];
    for (const m of text.match(SPLIT) || []) {
      const id = this.map.get(m) ?? this.map.get(m.toLowerCase());
      if (id !== undefined) ids.push(id);
    }
    return ids;
  }

  piece(id) {
    const t = this.tokens[id - N_SPECIAL];
    return t === undefined ? '' : NO_SPACE_BEFORE.has(t) ? t : ' ' + t;
  }

  decode(ids) {
    const s = ids.filter((i) => i >= N_SPECIAL).map((i) => this.piece(i)).join('');
    return s.replace(/^ /, '');
  }

  streamDecoder() {
    let first = true;
    return {
      push: (id) => {
        if (id < N_SPECIAL) return '';
        const p = this.piece(id);
        if (first) { first = false; return p.replace(/^ /, ''); }
        return p;
      },
      flush: () => '',
    };
  }
}
