// Web Worker: скачивает веса (с прогрессом и кэшем), строит модель и генерирует ответ,
// не блокируя интерфейс. Протокол — см. client.js.

import { LocalLM } from './lm.js';

const CACHE_NAME = 'part-ai-models-v1';

let lm = null;
let loadedKey = null;
let stopFlag = { aborted: false };

const post = (msg) => self.postMessage(msg);

async function sha256Hex(buf) {
  if (!self.crypto || !self.crypto.subtle) return null; // небезопасный контекст — проверку пропускаем
  const h = await self.crypto.subtle.digest('SHA-256', buf);
  return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
}

function b64ToBuffer(text) {
  const bin = atob(text.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out.buffer;
}

// Некоторые хостинги отдают только «текстовые» типы файлов — тогда веса лежат как base64-текст (encoding: "base64" в models.json).
async function downloadBase64(url, total, onProgress) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  const dec = new TextDecoder();
  let text = '';
  if (!reader) {
    text = await res.text();
  } else {
    let loaded = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      text += dec.decode(value, { stream: true });
      loaded += value.length;
      onProgress(Math.round(loaded * 0.75), total || Math.round(loaded * 0.75));
    }
    text += dec.decode();
  }
  const buf = b64ToBuffer(text);
  onProgress(buf.byteLength, buf.byteLength);
  return buf;
}

async function download(url, total, onProgress, encoding) {
  if (encoding === 'base64') return downloadBase64(url, total, onProgress);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`сервер ответил ${res.status}`);
  const reader = res.body && res.body.getReader ? res.body.getReader() : null;
  if (!reader) {
    const buf = await res.arrayBuffer();
    onProgress(buf.byteLength, buf.byteLength);
    return buf;
  }
  const chunks = [];
  let loaded = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.length;
    onProgress(loaded, total || loaded);
  }
  const out = new Uint8Array(loaded);
  let off = 0;
  for (const c of chunks) { out.set(c, off); off += c.length; }
  return out.buffer;
}

async function loadModel({ reqId, url, bytes, sha, encoding }) {
  const key = `${url}?h=${(sha || 'x').slice(0, 16)}`;
  if (lm && loadedKey === key) {
    post({ type: 'ready', reqId, info: lm.info(), fromCache: true, already: true });
    return;
  }
  lm = null;
  loadedKey = null;

  let buf = null;
  let fromCache = false;
  let cache = null;
  try { cache = self.caches ? await self.caches.open(CACHE_NAME) : null; } catch { cache = null; }

  if (cache) {
    try {
      const hit = await cache.match(key);
      if (hit) {
        buf = await hit.arrayBuffer();
        fromCache = true;
        post({ type: 'progress', reqId, phase: 'cache', loaded: buf.byteLength, total: buf.byteLength });
      }
    } catch { buf = null; }
  }

  if (!buf) {
    buf = await download(url, bytes, (loaded, total) => post({ type: 'progress', reqId, phase: 'download', loaded, total }), encoding);
    if (sha) {
      const got = await sha256Hex(buf);
      if (got && got !== sha) throw new Error('файл модели повреждён (контрольная сумма не совпала)');
    }
    if (cache) {
      try {
        // чистим старые версии того же файла и кладём свежую
        for (const req of await cache.keys()) {
          if (req.url.startsWith(url + '?') && req.url !== new URL(key, self.location.href).href) await cache.delete(req);
        }
        await cache.put(key, new Response(buf.slice(0), { headers: { 'Content-Type': 'application/octet-stream' } }));
      } catch { /* кэш — приятный бонус, не обязанность */ }
    }
  }

  post({ type: 'progress', reqId, phase: 'init', loaded: 1, total: 1 });
  lm = LocalLM.fromBuffer(buf);
  loadedKey = key;
  post({ type: 'ready', reqId, info: lm.info(), fromCache });
}

async function runChat({ reqId, messages, opts }) {
  if (!lm) throw new Error('модель ещё не загружена');
  stopFlag = { aborted: false };
  const signal = stopFlag;
  let stats = null;
  for await (const ev of lm.chat(messages, { ...opts, signal })) {
    if (ev.type === 'done') stats = ev.stats;
    else post({ type: ev.type, reqId, text: ev.text });
    if (signal.aborted) break;
  }
  post({ type: 'done', reqId, stats, stopped: signal.aborted });
}

self.onmessage = async (e) => {
  const m = e.data || {};
  try {
    if (m.type === 'load') await loadModel(m);
    else if (m.type === 'chat') await runChat(m);
    else if (m.type === 'stop') stopFlag.aborted = true;
  } catch (err) {
    post({ type: 'error', reqId: m.reqId, message: String((err && err.message) || err) });
  }
};
