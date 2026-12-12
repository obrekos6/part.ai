// Сводка по файлам под ответом: сколько строк добавилось и убралось по сравнению с прошлой версией в этом чате.
import { splitBlocks } from './markdown.js';

const CARD_FROM = 12;
const files = (text) => splitBlocks(text).filter((s) => s.type === 'code' && s.closed && s.code.split('\n').length > CARD_FROM);

/** Считаем одинаковые строки без учёта порядка: для краткой сводки этого достаточно. */
export function lineDiff(before, after) {
  const left = new Map();
  for (const l of before ? before.split('\n') : []) left.set(l, (left.get(l) || 0) + 1);
  let added = 0;
  for (const l of after.split('\n')) {
    const n = left.get(l);
    if (n) left.set(l, n - 1); else added++;
  }
  let removed = 0;
  for (const n of left.values()) removed += n;
  return { added, removed };
}

/** messages — весь чат, index — номер ответа. */
export function summarize(messages, index) {
  const old = new Map();
  for (const m of messages.slice(0, index)) if (m.role === 'assistant') for (const f of files(m.content)) old.set(f.file, f.code);
  return files(messages[index].content).map((f) => ({ ...f, changed: old.has(f.file), ...lineDiff(old.get(f.file), f.code) }));
}
