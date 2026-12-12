import test from 'node:test';
import assert from 'node:assert/strict';
import { fullyCached } from '../src/js/cached.js';

const base = 'https://hf.co/mlc-ai/Qwen3-4B/resolve/main/';
const cacheWith = (...files) => ({
  keys: async () => files.map((f) => ({ url: base + f })),
  match: async () => ({ json: async () => ({ records: [{ dataPath: 'a.bin' }, { dataPath: 'b.bin' }, { dataPath: 'b.bin' }] }) }),
});

test('недокачанная модель не считается скачанной', async () => {
  assert.equal(await fullyCached(cacheWith('tensor-cache.json', 'a.bin'), 'Qwen3-4B'), false);
  assert.equal(await fullyCached(cacheWith('a.bin', 'b.bin'), 'Qwen3-4B'), false);
  assert.equal(await fullyCached(cacheWith('ndarray-cache.json', 'a.bin', 'b.bin'), 'Qwen3-4B'), true);
});
