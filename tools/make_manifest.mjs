// Собирает public/model/models.json — «оглавление» моделей для сайта (как index у ggml/gguf-репозитория).
//   node tools/make_manifest.mjs [--default v5]
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { parsePMB } from '../src/js/llm/pmb.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'public', 'model');
const argv = process.argv.slice(2);
const defIdx = argv.indexOf('--default');
const wantDefault = defIdx >= 0 ? argv[defIdx + 1] : null;

const fmtParams = (n) => (n < 1e6 ? `${Math.round(n / 1000)} тыс.` : `${(n / 1e6).toFixed(1).replace('.', ',')} млн`);

const models = [];
for (const f of fs.readdirSync(dir).filter((x) => /^part-.*\.pmb$/.test(x)).sort()) {
  const buf = fs.readFileSync(path.join(dir, f));
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  const { header } = parsePMB(ab);
  const m = header.meta || {};
  let params = m.params;
  if (!params) params = header.tensors.reduce((a, t) => a + t.shape.reduce((x, y) => x * y, 1), 0);
  const id = m.id || f.replace(/^part-|\.pmb$/g, '');
  models.push({
    id,
    version: m.version || 0,
    nick: m.nick || m.name || id,
    file: f,
    bytes: buf.length,
    sha256: crypto.createHash('sha256').update(buf).digest('hex'),
    params,
    paramsText: fmtParams(params),
    layers: header.arch.layers,
    dim: header.arch.dim,
    ctx: header.arch.ctx,
    vocab: header.arch.vocab,
    think: !!m.think,
    description: m.description || '',
    sampling: m.sampling || {},
  });
}
models.sort((a, b) => a.version - b.version);
const best = models.filter((m) => m.version > 0).at(-1);
const def = wantDefault && models.some((m) => m.id === wantDefault) ? wantDefault : best ? best.id : null;
// в меню показываем одну «витринную» модель (лучшую из своих), остальные версии — в разделе «Ранние версии»
for (const m of models) {
  m.label = m.id === def ? 'Nano' : m.nick;
  if (m.id !== def) m.hidden = true;
}
fs.writeFileSync(path.join(dir, 'models.json'), JSON.stringify({ format: 'part-mini-manifest/1', default: def, models }, null, 2) + '\n');
console.log(`models.json: ${models.map((m) => `${m.id} ${m.nick} ${(m.bytes / 1048576).toFixed(2)} МБ`).join(' | ')}; по умолчанию ${def}`);
