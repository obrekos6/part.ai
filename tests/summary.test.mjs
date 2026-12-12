import test from 'node:test';
import assert from 'node:assert/strict';
import { summarize, lineDiff } from '../src/js/summary.js';

test('сводка по файлам сравнивает с прошлой версией', () => {
  const code = (extra) => '```html\n' + Array.from({ length: 15 }, (_, i) => `строка ${i}`).join('\n') + extra + '\n```';
  const chat = [{ role: 'assistant', content: code('') }, { role: 'assistant', content: code('\nновая') }];
  assert.equal(summarize(chat, 0)[0].changed, false);
  const [f] = summarize(chat, 1);
  assert.deepEqual([f.changed, f.added, f.removed], [true, 1, 0]);
  assert.deepEqual(lineDiff('a\nb', 'a\nc'), { added: 1, removed: 1 });
});

test('незакрытый блок страницы закрывается перед «Сделал:»', async () => {
  const { splitBlocks } = await import('../src/js/markdown.js');
  const out = splitBlocks('```html\n<html>\n</html>\n\nСделал:\n* всё');
  assert.deepEqual(out.map((s) => s.type), ['code', 'text']);
  assert.equal(out[0].closed, true);
});
