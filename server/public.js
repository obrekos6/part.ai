// Сайт для доступа из интернета через туннель: собранные файлы и модель, модель — только по паролю.
// Слушает лишь сам компьютер (127.0.0.1); наружу его выводит туннель.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { handlePc, json } from './pc-model.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const BASE = '/part.ai/';
const SITE = 'https://obrekos6.github.io'; // только этому чужому сайту можно обращаться к модели из браузера
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.wasm': 'application/wasm' };

/** Пароль создаётся один раз и лежит в certs.local/password.txt (в git не попадает). */
export function loadPassword(file = path.join(root, 'certs.local', 'password.txt')) {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${crypto.randomBytes(6).toString('hex')}\n`);
  }
  return fs.readFileSync(file, 'utf8').trim();
}

const digest = (text) => crypto.createHash('sha256').update(String(text)).digest();
// сайт присылает пароль в кодированном виде, иначе русские буквы в заголовок не помещаются
const decoded = (text) => { try { return decodeURIComponent(text); } catch { return ''; } };

/** Не больше limit событий в минуту на один ключ. */
export function limiter(limit, windowMs = 60_000) {
  const seen = new Map();
  return (key, now = Date.now()) => {
    const fresh = (seen.get(key) || []).filter((t) => now - t < windowMs);
    const ok = fresh.length < limit;
    if (ok) fresh.push(now);
    seen.set(key, fresh);
    if (seen.size > 5000) seen.clear();
    return ok;
  };
}

export function createPublicServer(password, handle = handlePc) {
  const ask = limiter(12);
  const askAll = limiter(40);
  const wrong = limiter(8, 10 * 60_000);
  const blocked = new Map();
  let running = 0;

  return http.createServer((req, res) => {
    const url = req.url.split('?')[0];
    if (req.headers.origin === SITE && url.startsWith('/__pc/')) {
      res.setHeader('Access-Control-Allow-Origin', SITE);
      res.setHeader('Vary', 'Origin');
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Allow-Headers': 'Content-Type, X-Part-Key', 'Access-Control-Allow-Private-Network': 'true', 'Access-Control-Max-Age': '600' });
        return res.end();
      }
    }
    // за туннелем все приходят с 127.0.0.1, настоящий адрес — в заголовке
    const who = String(req.headers['cf-connecting-ip'] || req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();

    if (url === '/__pc/status' && req.method === 'GET') { req.url = '/status'; return handle(req, res); }
    if (url === '/__pc/chat' && req.method === 'POST') {
      if ((blocked.get(who) || 0) > Date.now()) return json(res, 429, { error: 'слишком много неверных паролей, подождите 10 минут' });
      if (!crypto.timingSafeEqual(digest(decoded(req.headers['x-part-key'] || '')), digest(password))) {
        // вопрос без пароля — не попытка подбора: так сайт спрашивает в первый раз
        if (req.headers['x-part-key'] && !wrong(who)) blocked.set(who, Date.now() + 10 * 60_000);
        return json(res, 401, { error: 'нужен пароль' });
      }
      if (running >= 3 || !ask(who) || !askAll('все')) return json(res, 429, { error: 'сервер занят, подождите минуту' });
      running += 1;
      res.on('close', () => { running -= 1; });
      req.url = '/chat';
      return handle(req, res);
    }

    if (url === '/' || url === '/part.ai') { res.writeHead(302, { Location: BASE }); return res.end(); }
    if (req.method !== 'GET' || !url.startsWith(BASE)) return json(res, 404, { error: 'нет такого адреса' });
    let file;
    try { file = path.join(dist, decodeURIComponent(url.slice(BASE.length)) || 'index.html'); } catch { return json(res, 400, { error: 'плохой адрес' }); }
    if (!file.startsWith(dist + path.sep)) return json(res, 404, { error: 'нет такого адреса' });
    return fs.readFile(file, (err, data) => {
      if (err) return json(res, 404, { error: 'нет такого файла' });
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
      return res.end(data);
    });
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  createPublicServer(loadPassword()).listen(8787, '127.0.0.1', () => console.log('part.ai для туннеля: http://127.0.0.1:8787/part.ai/  (пароль в certs.local/password.txt)'));
}
