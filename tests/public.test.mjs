import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicServer, limiter } from '../server/public.js';

test('без пароля к модели не пускаем, подбор блокируется, файлы вне сайта не отдаём', async () => {
  let reached = 0;
  const server = createPublicServer('secret', (req, res) => { reached += 1; res.end('ok'); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const ask = (key) => fetch(`${base}/__pc/chat`, { method: 'POST', headers: key ? { 'X-Part-Key': key } : {}, body: '{}' }).then((r) => r.status);
  try {
    assert.equal(await ask(), 401);
    assert.equal(await ask('secret'), 200);
    assert.equal(reached, 1);
    for (let i = 0; i < 12; i++) assert.equal(await ask(), 401); // без пароля не блокируем
    for (let i = 0; i < 12; i++) await ask('nope');
    assert.equal(await ask('secret'), 429);
    assert.equal((await fetch(`${base}/part.ai/..%2f..%2fpackage.json`)).status, 404);
    assert.equal((await fetch(`${base}/__log`, { method: 'POST' })).status, 404);
  } finally {
    server.close();
  }
});

test('русский пароль приходит кодированным', async () => {
  const server = createPublicServer('пароль', (req, res) => res.end('ok'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/__pc/chat`, { method: 'POST', headers: { 'X-Part-Key': encodeURIComponent('пароль') }, body: '{}' });
    assert.equal(res.status, 200);
  } finally {
    server.close();
  }
});

test('из браузера пускаем только свой сайт', async () => {
  const server = createPublicServer('s', (req, res) => res.end('ok'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const ask = (origin) => fetch(`http://127.0.0.1:${server.address().port}/__pc/chat`, { method: 'OPTIONS', headers: { Origin: origin } });
  try {
    assert.equal((await ask('https://obrekos6.github.io')).headers.get('access-control-allow-origin'), 'https://obrekos6.github.io');
    assert.equal((await ask('https://example.com')).headers.get('access-control-allow-origin'), null);
  } finally {
    server.close();
  }
});

test('лимит в минуту', () => {
  const ok = limiter(2);
  assert.deepEqual([ok('a', 0), ok('a', 1), ok('a', 2), ok('b', 2), ok('a', 61_000)], [true, true, false, true, true]);
});
