// Проверяем, что JS-версия токенайзера и движка делает то же, что PyTorch.
// Запуск: node --test tests/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { BPE } from '../src/js/llm/bpe.js';
import { LocalLM } from '../src/js/llm/lm.js';
import { Engine } from '../src/js/llm/engine.js';
import { parsePMB } from '../src/js/llm/pmb.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const fx = JSON.parse(readFileSync(path.join(dir, 'parity.json'), 'utf8'));
const raw = readFileSync(path.join(dir, fx.pmb));
const buf = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength);

test('токенайзер: JS == Python на всех тестовых строках', () => {
  const parsed = parsePMB(buf);
  const bpe = new BPE(parsed.header.tokenizer.merges);
  for (const { text, ids } of fx.tokenizer) {
    assert.deepEqual(bpe.encode(text), ids, `строка: ${JSON.stringify(text)}`);
  }
});

test('токенайзер: encode -> decode возвращает нормализованный текст', () => {
  const bpe = new BPE(parsePMB(buf).header.tokenizer.merges);
  const s = 'Привет, мир! 123 😀\nвторая строка';
  assert.equal(bpe.decode(bpe.encode(s)), s);
  // потоковый декодер не ломает эмодзи, разрезанные между токенами
  const sd = bpe.streamDecoder();
  let out = '';
  for (const id of bpe.encode(s)) out += sd.push(id);
  out += sd.flush();
  assert.equal(out, s);
});

function maxAbs(a, b) {
  let m = 0;
  for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i] - b[i]));
  return m;
}

test('движок: логиты JS совпадают с PyTorch (после одинакового int8-квантования)', () => {
  const eng = new Engine(parsePMB(buf));
  for (const s of fx.sequences) {
    eng.reset();
    let mid = null;
    for (let i = 0; i < s.ids.length; i++) {
      const want = i === s.mid || i === s.ids.length - 1;
      const lg = eng.forward(s.ids[i], i, want);
      if (i === s.mid) mid = Float32Array.from(lg);
      if (i === s.ids.length - 1) {
        assert.ok(maxAbs(lg, s.logits_last) < 2e-3, `last: ${maxAbs(lg, s.logits_last)}`);
      }
    }
    assert.ok(maxAbs(mid, s.logits_mid) < 2e-3, `mid: ${maxAbs(mid, s.logits_mid)}`);
  }
});

test('движок: повторное использование префикса даёт те же логиты', () => {
  const eng = new Engine(parsePMB(buf));
  const ids = fx.sequences[1].ids;
  const a = Float32Array.from(eng.prefill(ids));
  const b = Float32Array.from(eng.prefill(ids.slice(0, 20).concat(ids.slice(20))));
  assert.ok(maxAbs(a, b) < 1e-6);
  const c = Float32Array.from(eng.prefill(ids.slice(0, 30)));
  eng.reset();
  const d = Float32Array.from(eng.prefill(ids.slice(0, 30)));
  assert.ok(maxAbs(c, d) < 1e-6);
});

test('генерация: детерминирована при одинаковом seed и не падает', async () => {
  const lm = LocalLM.fromBuffer(buf);
  const msgs = [{ role: 'user', content: 'Привет!' }];
  const a = await lm.complete(msgs, { seed: 42, maxNew: 30, maxThink: 10 });
  const b = await lm.complete(msgs, { seed: 42, maxNew: 30, maxThink: 10 });
  assert.equal(a.text, b.text);
  assert.equal(a.think, b.think);
  assert.ok(a.stats.genTokens > 0);
  const c = await lm.complete(msgs, { seed: 43, maxNew: 30, maxThink: 10 });
  assert.notEqual(a.text + a.think, c.text + c.think);
});

test('промпт: старые реплики отбрасываются, если не лезут в контекст', () => {
  const lm = LocalLM.fromBuffer(buf);
  const long = 'очень длинная реплика '.repeat(40);
  const msgs = [
    { role: 'user', content: long },
    { role: 'assistant', content: long },
    { role: 'user', content: 'ну и?' },
  ];
  const ids = lm.buildPrompt(msgs, 30);
  assert.ok(ids.length <= lm.engine.ctx - 30);
  assert.equal(ids[0], 1); // BOS
});
