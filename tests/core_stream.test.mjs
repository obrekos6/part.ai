import test from 'node:test';
import assert from 'node:assert/strict';
import { generateLocal, _setEngineForTest } from '../src/js/core.js';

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
  const r = await generateLocal([{ role: 'user', content: 'привет' }], {}, (e) => ev.push(e));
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

import { _fitForTest } from '../src/js/core.js';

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
  await generateLocal([{ role: 'user', content: 'перепиши змейку' }], {}, (e) => ev.push(e));
  assert.equal(calls, 2);
  assert.ok(ev.map((e) => e.text).join('').includes('```js'));
});

const scripted = (...replies) => {
  const state = { calls: 0 };
  _setEngineForTest({
    chat: { completions: { create: async () => {
      const parts = replies[state.calls++] || [];
      return (async function* () { for (const p of parts) yield { choices: [{ delta: { content: p } }] }; })();
    } } },
    interruptGenerate() {},
  });
  return state;
};

test('рассказ «я тебя сделал» не считается просьбой написать код', async () => {
  const state = scripted(['Интересно!']);
  await generateLocal([{ role: 'user', content: 'я сделал тебя клодом, это такая программа для кода' }], {}, () => {});
  assert.equal(state.calls, 1);
});

test('теги think не попадают в ответ и при повторном запросе кода', async () => {
  scripted(['Сейчас.'], ['<think>\n\n</think>\n\n', '```js\nlet x;\n```']);
  const ev = [];
  await generateLocal([{ role: 'user', content: 'напиши игру' }], {}, (e) => ev.push(e));
  const text = ev.filter((e) => e.type === 'text').map((e) => e.text).join('');
  assert.ok(!text.includes('think') && text.includes('```js'));
  assert.equal(ev.filter((e) => e.type === 'think').length, 0);
});

test('потерю модели узнаём и по строке, и по объекту ошибки', async () => {
  const { isModelLost } = await import('../src/js/core.js');
  assert.ok(isModelLost("AbortError: Failed to execute 'mapAsync' on 'GPUBuffer': Buffer was unmapped before mapping was resolved."));
  assert.ok(isModelLost('ModelNotLoadedError: Model not loaded before trying to complete ChatCompletionRequest.'));
  assert.ok(isModelLost(new Error('Device was lost')));
  assert.ok(!isModelLost(new Error('Сервер не ответил (500)')));
  assert.ok(!isModelLost(undefined));
});

test('на телефоне вопрос читается маленькими порциями, на компьютере не меняется', async () => {
  const { isPhoneGpu, shrinkPrefill, PHONE_CHUNK } = await import('../src/js/core.chunk.js');
  assert.ok(isPhoneGpu('Mozilla/5.0 (Linux; Android 17; SM-S938B)', 'qualcomm'));
  assert.ok(!isPhoneGpu('Mozilla/5.0 (Windows NT 10.0)', 'nvidia'));
  const pipeline = { prefillChunkSize: 1024 };
  const engine = { loadedModelIdToPipeline: new Map([['m', pipeline]]) };
  assert.equal(shrinkPrefill(engine), true);
  assert.equal(pipeline.prefillChunkSize, PHONE_CHUNK);
  assert.equal(shrinkPrefill(engine), false);
});

test('шаги модели на телефоне дожидаются видеокарты и попадают в журнал', async () => {
  const { watchSteps } = await import('../src/js/core.chunk.js');
  let synced = 0;
  const pipeline = { device: { sync: async () => { synced += 1; } }, embedAndForward: async (ids, n) => `логиты ${n}` };
  const engine = { loadedModelIdToPipeline: new Map([['m', pipeline]]) };
  const lines = [];
  watchSteps(engine, (l) => lines.push(l), 1);
  watchSteps(engine, (l) => lines.push(l), 1);
  assert.equal(await pipeline.embedAndForward([1], 32), 'логиты 32');
  await pipeline.embedAndForward([1], 1);
  assert.equal(synced, 2);
  assert.equal(lines.length, 2);
});

test('прошлый ответ возвращается модели в том виде, в каком она его запомнила', async () => {
  const { _setEngineForTest, generateLocal } = await import('../src/js/core.js');
  const raw = '<think>\n\n</think>\n\nПривет!';
  const sent = [];
  _setEngineForTest({
    getMessage: async () => raw,
    chat: { completions: { create: async (req) => { sent.push(req.messages); return (async function* () { yield { choices: [{ delta: { content: raw } }] }; })(); } } },
  });
  const history = [{ role: 'user', content: 'привет' }];
  await generateLocal(history, {}, () => {});
  await generateLocal([...history, { role: 'assistant', content: 'Привет!' }, { role: 'user', content: 'как дела' }], {}, () => {});
  assert.equal(sent[1][2].content, raw);
});

test('инструкция для телефона говорит про программы только когда их просили', async () => {
  const { _phonePromptForTest: prompt } = await import('../src/js/core.js');
  const chat = [{ role: 'user', content: 'привет' }, { role: 'assistant', content: 'Привет!' }, { role: 'user', content: 'как дела' }];
  assert.ok(!prompt(chat).includes('html'));
  const code = [{ role: 'user', content: 'напиши игру змейка' }];
  assert.ok(prompt(code).includes('html'));
  // после просьбы инструкция не меняется обратно: иначе модель перечитывала бы разговор каждый раз
  assert.equal(prompt([...code, { role: 'assistant', content: 'готово' }, { role: 'user', content: 'спасибо' }]), prompt(code));
});
