#!/usr/bin/env node
// Прогоняет одни и те же контрольные запросы через все версии part-mini и собирает «музей» в Markdown.
//
//   node tools/eval_all.mjs [--models v1,v2,v3] [--file model/data/eval_prompts.txt] [--seed 7] [--out model/EVAL.md]
//
// Ответы получены тем же JS-движком, что работает в браузере, с рекомендованной для версии температурой.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LocalLM } from '../src/js/llm/lm.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name, def) => {
  const i = args.indexOf('--' + name);
  return i < 0 ? def : args[i + 1];
};
const manifest = JSON.parse(readFileSync(path.join(root, 'public/model/models.json'), 'utf8'));
const want = flag('models', null);
const entries = manifest.models.filter((m) => !want || want.split(',').includes(m.id));
const file = flag('file', path.join(root, 'model/data/eval_prompts.txt'));
const out = flag('out', path.join(root, 'model/EVAL.md'));
const seed = +flag('seed', 7);

// Метрика «чужие слова»: доля слов в ответах, которых нет в обучающих данных (и нет в самом вопросе).
// Склеенный из кусочков мусор («Оnуйте») сразу попадает сюда. Словарь строит model/tools_wordlist.py.
let vocab = null;
try { vocab = new Set(readFileSync(path.join(root, 'model/data/out/words.txt'), 'utf8').split('\n')); } catch { /* без словаря метрики не будет */ }
const WORD = /[а-яёa-z]+/gi;
const wordsOf = (t) => (t.toLowerCase().match(WORD) || []);

const prompts = readFileSync(file, 'utf8').split('\n').map((s) => s.trim()).filter((s) => s && !s.startsWith('#'));

const results = []; // [{entry, info, answers: Map(prompt -> [{q, a, think}]), tps}]
for (const entry of entries) {
  const raw = readFileSync(path.join(root, 'public/model', entry.file));
  const lm = LocalLM.fromBuffer(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const base = { ...(lm.info().sampling || {}), seed };
  const answers = new Map();
  let toks = 0, ms = 0, wTotal = 0, wBad = 0;
  for (const line of prompts) {
    const history = [];
    const turns = [];
    const asked = new Set();
    for (const u of line.split(' >> ')) {
      history.push({ role: 'user', content: u });
      wordsOf(u).forEach((w) => asked.add(w));
      const r = await lm.complete(history, { ...base, seed: seed + 7919 * answers.size });
      if (vocab) for (const w of wordsOf(r.text)) { wTotal++; if (!vocab.has(w) && !asked.has(w)) wBad++; }
      history.push({ role: 'assistant', content: r.text });
      turns.push({ q: u, a: r.text, think: r.think });
      toks += r.stats.genTokens;
      ms += r.stats.genMs;
    }
    answers.set(line, turns);
  }
  results.push({ entry, info: lm.info(), answers, tps: Math.round(toks / (ms / 1000)), oov: wTotal ? (100 * wBad) / wTotal : null });
  console.error(`${entry.id}: ${prompts.length} запросов, ${Math.round(toks / (ms / 1000))} ток/с`);
}

const fmtMB = (n) => (n / 1048576).toFixed(2).replace('.', ',') + ' МБ';
let md = '# Музей part-mini: одни и те же вопросы — разные версии\n\n';
md += 'Все ответы получены тем же движком на JavaScript, который работает в браузере (int8-веса, KV-кэш), ';
md += `с рекомендованными для версии настройками и фиксированным зерном ${seed}. Ничего не отобрано вручную: что выдала модель — то и записано.\n\n`;
md += '| версия | прозвище | параметры | файл | слоёв | думает вслух | val loss | чужих слов в ответах | скорость в Node |\n|---|---|---|---|---|---|---|---|---|\n';
for (const r of results) {
  const t = (r.info.trained && r.info.trained.val_loss) ?? '—';
  md += `| ${r.entry.id} | ${r.entry.nick} | ${r.entry.paramsText} | ${fmtMB(r.entry.bytes)} | ${r.entry.layers} | ${r.entry.think ? 'да' : 'нет'} | ${t} | ${r.oov === null ? '—' : r.oov.toFixed(1).replace('.', ',') + '%'} | ${r.tps} ток/с |\n`;
}
md += '\n';
for (const line of prompts) {
  md += `## ${line.replace(/ >> /g, ' ➜ ')}\n\n`;
  for (const r of results) {
    const turns = r.answers.get(line);
    md += `**${r.entry.nick}** (${r.entry.id})\n\n`;
    turns.forEach((t, i) => {
      if (turns.length > 1) md += `> *${t.q}*\n>\n`;
      if (t.think) md += `> 💭 *${t.think.replace(/\n/g, ' ')}*\n>\n`;
      md += t.a.split('\n').map((l) => `> ${l}`).join('\n') + '\n\n';
    });
  }
}
writeFileSync(out, md);
console.error(`записано: ${out}`);
