#!/usr/bin/env node
// Поговорить с моделью из терминала — на том же JS-движке, что работает в браузере.
//
//   node tools/sample.mjs public/model/part-v2.pmb "привет" "что такое борщ?" --n 3 --t 0.8
//   node tools/sample.mjs public/model/part-v3.pmb --file model/data/eval_prompts.txt --n 2
//
// В файле: одна реплика на строку; «a >> b >> c» — диалог из нескольких реплик пользователя.
import { readFileSync } from 'node:fs';
import { LocalLM } from '../src/js/llm/lm.js';

const args = process.argv.slice(2);
const flag = (name, def) => {
  const i = args.indexOf('--' + name);
  if (i < 0) return def;
  const v = args[i + 1];
  args.splice(i, 2);
  return v;
};
const n = +flag('n', 1);
const temp = flag('t', undefined);
const seed0 = +flag('seed', 1);
const file = flag('file', null);
const quiet = flag('quiet', null) !== null;
const maxNew = flag('max', undefined);
const modelPath = args.shift();
if (!modelPath) { console.error('Использование: sample.mjs модель.pmb [реплики...] [--file f] [--n 3] [--t 0.8] [--seed 1]'); process.exit(1); }

const raw = readFileSync(modelPath);
const lm = LocalLM.fromBuffer(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
const info = lm.info();
const base = { ...(info.sampling || {}) };
if (temp !== undefined) base.temperature = +temp;
if (maxNew !== undefined) base.maxNew = +maxNew;
console.log(`# ${info.name} · ${(info.params / 1e6).toFixed(2)}M параметров · контекст ${info.ctx} · думалка: ${info.think}`);

let prompts = args.filter((a) => !a.startsWith('--'));
if (file) prompts = readFileSync(file, 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));

for (const line of prompts) {
  const users = line.split(' >> ');
  for (let k = 0; k < n; k++) {
    const history = [];
    let last = null;
    for (const u of users) {
      history.push({ role: 'user', content: u });
      const r = await lm.complete(history, { ...base, seed: seed0 + k * 101 });
      history.push({ role: 'assistant', content: r.text });
      last = r;
      if (!quiet) {
        console.log(`\n── Q: ${u}`);
        if (r.think) console.log(`   [думает] ${r.think.replace(/\n/g, ' ')}`);
        console.log(`   A: ${r.text.replace(/\n/g, '\n      ')}`);
      }
    }
    if (!quiet && last) console.log(`   (${last.stats.genTokens} ток, ${last.stats.tokensPerSec} ток/с)`);
  }
}
