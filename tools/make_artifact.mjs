#!/usr/bin/env node
// Собирает «песочничную» версию сайта: все пути относительные, облака нет (внешние запросы в песочнице запрещены),
// веса моделей лежат как base64-текст (в песочнице отдаются только известные типы файлов).
// Нужна для публикации сайта как страницы-артефакта; для GitHub Pages обычный `npm run build`.
//
//   node tools/make_artifact.mjs <папка-вывода>        # печатает список файлов для публикации (JSON)
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.resolve(process.argv[2] || path.join(root, 'dist-sandbox'));

execFileSync('npx', ['vite', 'build', '--base', './', '--outDir', out, '--emptyOutDir'], {
  cwd: root,
  stdio: ['ignore', 'ignore', 'inherit'],
  env: { ...process.env, VITE_NO_CLOUD: '1' },
});

const modelDir = path.join(out, 'model');
const manifestPath = path.join(modelDir, 'models.json');
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
for (const m of manifest.models) {
  const src = path.join(modelDir, m.file);
  const dst = m.file.replace(/\.pmb$/, '.b64.txt');
  fs.writeFileSync(path.join(modelDir, dst), fs.readFileSync(src).toString('base64'));
  fs.unlinkSync(src);
  m.file = dst;
  m.encoding = 'base64';
}
fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
for (const f of ['icons.svg']) fs.rmSync(path.join(out, f), { force: true });

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p);
    else files.push({ as: path.relative(out, p).split(path.sep).join('/'), path: p });
  }
})(out);
console.log(JSON.stringify(files));
