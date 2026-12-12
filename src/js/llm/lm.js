// Высокоуровневая обёртка: история диалога -> токены -> потоковая генерация.
// Работает одинаково в браузере (Web Worker) и в Node (тесты).

import { BPE, SPECIAL } from './bpe.js';
import { Engine } from './engine.js';
import { parsePMB } from './pmb.js';
import { makeRng, sampleToken } from './sampler.js';
import { WordTok } from './wordtok.js';

const FENCE = '```';

// Отдать управление циклу событий без 4-мс «зажима» setTimeout — чтобы кнопка «стоп» успевала сработать.
let _mc = null;
let _resolve = null;
function yieldNow() {
  if (!_mc) {
    _mc = new MessageChannel();
    _mc.port1.onmessage = () => {
      const r = _resolve;
      _resolve = null;
      if (_mc.port1.unref) _mc.port1.unref(); // в Node: не держим процесс, пока никто не ждёт
      if (r) r();
    };
  }
  if (_mc.port1.ref) _mc.port1.ref(); // в Node: пока ждём сообщение, цикл событий должен жить
  return new Promise((r) => { _resolve = r; _mc.port2.postMessage(0); });
}

export const DEFAULTS = {
  temperature: 0.8,
  topK: 50,
  topP: 0.95,
  repeatPenalty: 1.08,
  codeTemperature: 0.3,
  maxNew: 230,
  maxThink: 90,
  seed: undefined,
};

export class LocalLM {
  constructor(engine) {
    this.engine = engine;
    this.header = engine.header;
    this.meta = engine.header.meta || {};
    const tk = engine.header.tokenizer;
    this.bpe = tk.type === 'words' ? new WordTok(tk.tokens) : new BPE(tk.merges);
    this.think = !!this.meta.think;
    const V = engine.V;
    const base = new Uint8Array(V);
    for (const id of [SPECIAL.pad, SPECIAL.bos, SPECIAL.bot, SPECIAL.sys]) base[id] = 1;
    for (let i = 8; i < 16; i++) base[i] = 1;
    this.banThink = base.slice();
    this.banThink[SPECIAL.eos] = 1; this.banThink[SPECIAL.usr] = 1; this.banThink[SPECIAL.think] = 1;
    this.banAnswer = base.slice();
    this.banAnswer[SPECIAL.think] = 1; this.banAnswer[SPECIAL.endthink] = 1;
  }

  static fromBuffer(buf) {
    return new LocalLM(new Engine(parsePMB(buf)));
  }

  info() {
    const e = this.engine;
    return {
      name: this.meta.name || 'part-mini',
      params: e.paramCount,
      layers: e.L, dim: e.d, heads: e.H, ff: e.ff, ctx: e.ctx, vocab: e.V,
      think: this.think,
      ...this.meta,
    };
  }

  /** Собирает токены промпта из истории; самые старые реплики отбрасываются, если не влезают в контекст. */
  buildPrompt(messages, maxNew = DEFAULTS.maxNew) {
    const ctx = this.engine.ctx;
    const budget = ctx - maxNew - 4 - (this.think ? 1 : 0);
    const enc = messages
      .filter((m) => m && typeof m.content === 'string')
      .map((m) => ({ role: m.role === 'assistant' ? 'assistant' : 'user', ids: this.bpe.encode(m.content.trim()) }));
    if (!enc.length) enc.push({ role: 'user', ids: [] });

    const last = enc[enc.length - 1];
    const maxLast = Math.max(16, Math.min(160, budget - 4));
    if (last.ids.length > maxLast) last.ids = last.ids.slice(0, maxLast);

    let used = 2; // BOS + BOT
    const chosen = [];
    for (let i = enc.length - 1; i >= 0; i--) {
      const m = enc[i];
      const cost = 1 + m.ids.length + (m.role === 'assistant' ? 1 : 0);
      if (used + cost > budget && chosen.length) break;
      chosen.unshift(m);
      used += cost;
    }
    while (chosen.length > 1 && chosen[0].role === 'assistant') chosen.shift();

    const ids = [SPECIAL.bos];
    for (const m of chosen) {
      if (m.role === 'user') { ids.push(SPECIAL.usr); for (const t of m.ids) ids.push(t); }
      else { ids.push(SPECIAL.bot); for (const t of m.ids) ids.push(t); ids.push(SPECIAL.eos); }
    }
    ids.push(SPECIAL.bot);
    if (this.think) ids.push(SPECIAL.think);
    return ids;
  }

  /**
   * Асинхронный генератор: выдаёт {type:'think'|'text', text}, в конце {type:'done', stats}.
   * Остановка: передайте opts.signal (AbortSignal-подобный объект с полем aborted).
   */
  async *chat(messages, userOpts = {}) {
    const o = { ...DEFAULTS, ...userOpts };
    const eng = this.engine;
    const prompt = this.buildPrompt(messages, o.maxNew);
    const rng = makeRng(o.seed !== undefined ? o.seed : (Math.random() * 4294967296) >>> 0);
    const t0 = performance.now();
    let logits = eng.prefill(prompt);
    const tPrefill = performance.now();

    const dec = this.bpe.streamDecoder();
    const recent = [];
    let state = this.think ? 'think' : 'answer';
    let thinkN = 0, answerN = 0, total = 0;
    let answerText = '';
    const hardLimit = o.maxNew + (this.think ? o.maxThink : 0);

    while (total < hardLimit && eng.cached.length < eng.ctx - 1) {
      if (o.signal && o.signal.aborted) break;
      let id;
      if (state === 'think' && thinkN >= o.maxThink) {
        id = SPECIAL.endthink;
      } else {
        const ban = state === 'think' ? this.banThink : this.banAnswer;
        const minEos = state === 'answer' && answerN < 3;
        if (minEos) ban[SPECIAL.eos] = 1;
        let temp = o.temperature, topP = o.topP;
        if (state === 'answer') {
          const fences = answerText.split(FENCE).length - 1;
          if (fences % 2 === 1) { temp = Math.min(temp, o.codeTemperature); topP = Math.min(topP, 0.9); }
        }
        id = sampleToken(logits, { temperature: temp, topK: o.topK, topP, repeatPenalty: o.repeatPenalty },
          recent.slice(-48), ban, rng);
        if (minEos) ban[SPECIAL.eos] = 0;
      }
      if (id === SPECIAL.eos || id === SPECIAL.usr) break;
      total++;
      if (id === SPECIAL.endthink) {
        const tail = dec.flush();
        if (tail) yield { type: 'think', text: tail };
        state = 'answer';
        logits = eng.step(id);
        continue;
      }
      recent.push(id);
      const piece = dec.push(id);
      if (state === 'think') thinkN++; else { answerN++; answerText += piece; }
      if (piece) yield { type: state === 'think' ? 'think' : 'text', text: piece };
      logits = eng.step(id);
      if ((total & 3) === 0) await yieldNow();
    }
    const tail = dec.flush();
    if (tail) yield { type: state === 'think' ? 'think' : 'text', text: tail };

    const t1 = performance.now();
    const genMs = Math.max(1, t1 - tPrefill);
    yield {
      type: 'done',
      stats: {
        promptTokens: prompt.length,
        genTokens: total,
        prefillMs: Math.round(tPrefill - t0),
        genMs: Math.round(genMs),
        tokensPerSec: +(total / (genMs / 1000)).toFixed(1),
      },
    };
  }

  /** Удобно для тестов и оценки: весь ответ строкой. */
  async complete(messages, opts = {}) {
    let think = '', text = '', stats = null;
    for await (const ev of this.chat(messages, opts)) {
      if (ev.type === 'think') think += ev.text;
      else if (ev.type === 'text') text += ev.text;
      else if (ev.type === 'done') stats = ev.stats;
    }
    return { think, text, stats };
  }
}
