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

import { _fitForTest } from '../src/js/qwen.js';

test('длинный код в старых ответах сжимается, весь разговор помещается', () => {
  const code = '```html\n' + '<div>строка</div>\n'.repeat(120) + '```';
  const msgs = [
    { role: 'user', content: 'привет' }, { role: 'assistant', content: 'Привет.' },
    { role: 'user', content: 'сделай змейку' }, { role: 'assistant', content: 'Вот код:\n' + code },
    { role: 'user', content: 'не работает' }, { role: 'assistant', content: 'Исправил:\n' + code },
    { role: 'user', content: '2-2?' },
  ];
  const out = _fitForTest(msgs, 5200);
  assert.equal(out.length, msgs.length, 'ни одно сообщение не потеряно');
  assert.ok(out[3].content.includes('[код опущен'), 'старый код сжат');
  assert.ok(out[5].content.length > 2000, 'последний ответ — целиком');
});

test('последний код остаётся целиком, даже если после него был другой разговор', () => {
  const code = '```js\n' + 'let a = 1;\n'.repeat(60) + '```';
  const msgs = [
    { role: 'user', content: 'змейка' }, { role: 'assistant', content: code },
    { role: 'user', content: 'сколько тебе лет' }, { role: 'assistant', content: 'Возраста нет.' },
    { role: 'user', content: 'перепиши змейку' },
  ];
  const out = _fitForTest(msgs, 5200);
  assert.ok(out[1].content.includes('let a = 1;'), 'код не заменён пометкой');
});

test('если код просили, а модель его не дала, запрашивается продолжение', async () => {
  let calls = 0;
  _setEngineForTest({
    chat: { completions: { create: async () => {
      calls += 1;
      const parts = calls === 1 ? ['Давайте перепишем.'] : ['```js\nlet x;\n```'];
      return (async function* () { for (const p of parts) yield { choices: [{ delta: { content: p } }] }; })();
    } } },
    interruptGenerate() {},
  });
  const ev = [];
  await generateQwen([{ role: 'user', content: 'перепиши змейку' }], {}, (e) => ev.push(e));
  assert.equal(calls, 2);
  assert.ok(ev.map((e) => e.text).join('').includes('```js'));
});
