// Движок инференса part-mini: тот же трансформер, что в model/pm/net.py, только на чистом JS.
// Веса остаются int8 (по одному множителю на строку), считаем «на лету». Есть KV-кэш и повторное
// использование общего префикса промпта между репликами диалога.

import { parsePMB } from './pmb.js';

function matvec(out, W, x) {
  const rows = W.rows, cols = W.cols;
  if (W.q) {
    const q = W.q, s = W.s;
    for (let r = 0, o = 0; r < rows; r++, o += cols) {
      let a0 = 0, a1 = 0, a2 = 0, a3 = 0, c = 0;
      for (; c + 3 < cols; c += 4) {
        a0 += q[o + c] * x[c];
        a1 += q[o + c + 1] * x[c + 1];
        a2 += q[o + c + 2] * x[c + 2];
        a3 += q[o + c + 3] * x[c + 3];
      }
      for (; c < cols; c++) a0 += q[o + c] * x[c];
      out[r] = (a0 + a1 + a2 + a3) * s[r];
    }
  } else {
    const f = W.f;
    for (let r = 0, o = 0; r < rows; r++, o += cols) {
      let a = 0;
      for (let c = 0; c < cols; c++) a += f[o + c] * x[c];
      out[r] = a;
    }
  }
}

function rmsnorm(out, x, w, n, eps) {
  let ss = 0;
  for (let i = 0; i < n; i++) ss += x[i] * x[i];
  const k = 1 / Math.sqrt(ss / n + eps);
  for (let i = 0; i < n; i++) out[i] = x[i] * k * w[i];
}

export class Engine {
  constructor(parsed) {
    const { header, tensors } = parsed;
    const a = header.arch;
    this.header = header;
    this.arch = a;
    const d = a.dim, H = a.heads, hd = d / H, ff = a.ff, V = a.vocab, ctx = a.ctx;
    Object.assign(this, { d, H, hd, ff, V, ctx, L: a.layers, eps: a.eps });
    this.tokEmb = tensors.tok_emb;
    this.head = a.tie ? tensors.tok_emb : tensors.lm_head;
    this.finalNorm = a.final_norm ? tensors.final_norm.f : null;
    this.layers = [];
    for (let l = 0; l < a.layers; l++) {
      const p = `layers.${l}.`;
      this.layers.push({
        attnNorm: tensors[p + 'attn_norm'].f,
        wq: tensors[p + 'wq'], wk: tensors[p + 'wk'], wv: tensors[p + 'wv'], wo: tensors[p + 'wo'],
        ffnNorm: tensors[p + 'ffn_norm'].f,
        wGate: tensors[p + 'w_gate'], wUp: tensors[p + 'w_up'], wDown: tensors[p + 'w_down'],
        kc: new Float32Array(ctx * d),
        vc: new Float32Array(ctx * d),
      });
    }
    const half = hd >> 1;
    this.cos = new Float32Array(ctx * half);
    this.sin = new Float32Array(ctx * half);
    for (let p = 0; p < ctx; p++) {
      for (let i = 0; i < half; i++) {
        const ang = p * Math.pow(a.rope_theta, -i / half);
        this.cos[p * half + i] = Math.cos(ang);
        this.sin[p * half + i] = Math.sin(ang);
      }
    }
    this.x = new Float32Array(d);
    this.xb = new Float32Array(d);
    this.xo = new Float32Array(d);
    this.q = new Float32Array(d);
    this.k = new Float32Array(d);
    this.v = new Float32Array(d);
    this.g = new Float32Array(ff);
    this.u = new Float32Array(ff);
    this.att = new Float32Array(ctx);
    this.logits = new Float32Array(V);
    this.cached = [];
  }

  get paramCount() {
    let n = 0;
    for (const t of this.header.tensors) n += t.shape.reduce((p, c) => p * c, 1);
    return n;
  }

  /** Один шаг трансформера для токена `tok` на позиции `pos`; если wantLogits — заполняет this.logits. */
  forward(tok, pos, wantLogits) {
    const { d, H, hd, ff, ctx, eps } = this;
    const { x, xb, xo, q, k, v, g, u, att } = this;
    if (pos >= ctx) throw new Error('Контекст переполнен');
    const E = this.tokEmb;
    if (E.q) { const o = tok * d, s = E.s[tok]; for (let i = 0; i < d; i++) x[i] = E.q[o + i] * s; }
    else { const o = tok * d; for (let i = 0; i < d; i++) x[i] = E.f[o + i]; }
    const half = hd >> 1, scale = 1 / Math.sqrt(hd), cb = pos * half;
    for (let l = 0; l < this.L; l++) {
      const ly = this.layers[l];
      rmsnorm(xb, x, ly.attnNorm, d, eps);
      matvec(q, ly.wq, xb); matvec(k, ly.wk, xb); matvec(v, ly.wv, xb);
      for (let h = 0; h < H; h++) {
        const b = h * hd;
        for (let i = 0; i < half; i++) {
          const c = this.cos[cb + i], s = this.sin[cb + i];
          const q1 = q[b + i], q2 = q[b + i + half];
          q[b + i] = q1 * c - q2 * s; q[b + i + half] = q1 * s + q2 * c;
          const k1 = k[b + i], k2 = k[b + i + half];
          k[b + i] = k1 * c - k2 * s; k[b + i + half] = k1 * s + k2 * c;
        }
      }
      ly.kc.set(k, pos * d);
      ly.vc.set(v, pos * d);
      const kc = ly.kc, vc = ly.vc;
      for (let h = 0; h < H; h++) {
        const b = h * hd;
        let max = -Infinity;
        for (let t = 0; t <= pos; t++) {
          const o = t * d + b;
          let sc = 0;
          for (let i = 0; i < hd; i++) sc += q[b + i] * kc[o + i];
          sc *= scale;
          att[t] = sc;
          if (sc > max) max = sc;
        }
        let sum = 0;
        for (let t = 0; t <= pos; t++) { const e = Math.exp(att[t] - max); att[t] = e; sum += e; }
        const inv = 1 / sum;
        for (let i = 0; i < hd; i++) xo[b + i] = 0;
        for (let t = 0; t <= pos; t++) {
          const w = att[t] * inv, o = t * d + b;
          for (let i = 0; i < hd; i++) xo[b + i] += w * vc[o + i];
        }
      }
      matvec(xb, ly.wo, xo);
      for (let i = 0; i < d; i++) x[i] += xb[i];
      rmsnorm(xb, x, ly.ffnNorm, d, eps);
      matvec(g, ly.wGate, xb); matvec(u, ly.wUp, xb);
      for (let i = 0; i < ff; i++) g[i] = (g[i] / (1 + Math.exp(-g[i]))) * u[i];
      matvec(xb, ly.wDown, g);
      for (let i = 0; i < d; i++) x[i] += xb[i];
    }
    if (!wantLogits) return null;
    if (this.finalNorm) rmsnorm(xb, x, this.finalNorm, d, eps);
    else xb.set(x);
    matvec(this.logits, this.head, xb);
    return this.logits;
  }

  /** Прогоняет промпт, переиспользуя общий префикс с прошлым запросом. Возвращает логиты следующего токена. */
  prefill(ids) {
    let n = 0;
    const m = Math.min(this.cached.length, ids.length - 1);
    while (n < m && this.cached[n] === ids[n]) n++;
    this.cached.length = n;
    for (let i = n; i < ids.length; i++) {
      this.forward(ids[i], i, i === ids.length - 1);
      this.cached.push(ids[i]);
    }
    return this.logits;
  }

  /** Скармливает один сгенерированный токен и возвращает логиты следующего. */
  step(id) {
    const pos = this.cached.length;
    this.forward(id, pos, true);
    this.cached.push(id);
    return this.logits;
  }

  reset() { this.cached.length = 0; }
}

export function loadEngine(buf) {
  return new Engine(parsePMB(buf));
}
