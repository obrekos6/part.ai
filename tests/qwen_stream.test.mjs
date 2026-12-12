import test from 'node:test';
import assert from 'node:assert/strict';
import { generateQwen, _setEngineForTest } from '../src/js/qwen.js';

const fake = (parts) => ({
  chat: { completions: { create: async () => (async function* () {
    for (const p of parts) yield { choices: [{ delta: { content: p } }] };
    yield { choices: [], usage: { extra: { decode_tokens_per_s: 42 } } };
  })() } },
  interruptGenerate() {},
});

async function run(parts) {
  _setEngineForTest(fake(parts));
  const ev = [];
  const r = await generateQwen([{ role: 'user', content: 'привет' }], {}, (e) => ev.push(e));
  return { ev, r, text: ev.filter((e) => e.type === 'text').map((e) => e.text).join(''), think: ev.filter((e) => e.type === 'think').map((e) => e.text).join('') };
}

test('обычный текст проходит без изменений', async () => {
  const { text, think, r } = await run(['При', 'вет! ', 'Как ', 'дела?']);
  assert.equal(text, 'Привет! Как дела?');
  assert.equal(think, '');
  assert.equal(r.stats.tokensPerSec, 42);
});

test('<think> разделяется, даже если тег разрезан между кусками', async () => {
  const { text, think } = await run(['<th', 'ink>Надо ', 'подумать</thi', 'nk>Ответ: 4']);
  assert.equal(think, 'Надо подумать');
  assert.equal(text, 'Ответ: 4');
});

test('знак «<» в обычном тексте не теряется', async () => {
  const { text } = await run(['если a ', '< b, то ', '<b>жирный</b>']);
  assert.equal(text, 'если a < b, то <b>жирный</b>');
});
