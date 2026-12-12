#!/usr/bin/env node
// Подбор температуры: прогоняет контрольные запросы при разных температурах и считает «чужие слова» —
// долю слов в ответах, которых нет в обучающих данных. Чем меньше, тем аккуратнее модель; но слишком низкая
// температура делает ответы однообразными, поэтому смотрим ещё на долю повторяющихся ответов.
//
//   node tools/calibrate.mjs public/model/part-v3.pmb [--temps 0.4,0.55,0.7,0.85,1.0] [--seeds 2]
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalLM } from '../src/js/llm/lm.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name, def) => {
  const i = args.indexOf('--' + name);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const temps = flag('temps', '0.4,0.55,0.7,0.85,1.0').split(',').map(Number);
const nSeeds = +flag('seeds', 2);
const file = flag('file', path.join(root, 'model/data/eval_prompts.txt'));
const modelPath = args.shift();
const raw = readFileSync(modelPath);
const lm = LocalLM.fromBuffer(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
const base = { ...(lm.info().sampling || {}) };
const vocab = new Set(readFileSync(path.join(root, 'model/data/out/words.txt'), 'utf8').split('\n'));
const wordsOf = (t) => t.toLowerCase().match(/[а-яёa-z]+/gi) || [];
const prompts = readFileSync(file, 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));

console.log(`# ${lm.info().name}; базовые настройки: ${JSON.stringify(base)}`);
console.log('temp  чужих слов  уникальных ответов  средняя длина (симв.)');
for (const t of temps) {
  let tot = 0, bad = 0, len = 0, n = 0;
  const seen = new Set();
  for (let s = 0; s < nSeeds; s++) {
    for (const line of prompts) {
      const history = [];
      const asked = new Set();
      let last = '';
      for (const u of line.split(' >> ')) {
        history.push({ role: 'user', content: u });
        wordsOf(u).forEach((w) => asked.add(w));
        const r = await lm.complete(history, { ...base, temperature: t, seed: 100 + s * 37 + n });
        for (const w of wordsOf(r.text)) { tot++; if (!vocab.has(w) && !asked.has(w)) bad++; }
        history.push({ role: 'assistant', content: r.text });
        last = r.text;
        len += r.text.length;
        n++;
      }
      seen.add(line + '→' + last);
    }
  }
  console.log(`${t.toFixed(2)}  ${((100 * bad) / tot).toFixed(1).padStart(8)}%  ${String(seen.size).padStart(10)}/${nSeeds * prompts.length}  ${Math.round(len / n).toString().padStart(14)}`);
}
