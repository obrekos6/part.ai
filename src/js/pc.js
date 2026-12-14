// Модель на компьютере-сервере: на устройстве ничего не скачивается и не считается.

import { askText } from './dialog.js';

// сайт на GitHub сам модель не считает: он спрашивает компьютер-сервер по его постоянному адресу
const SERVER = typeof location !== 'undefined' && location.hostname.endsWith('github.io') ? 'https://desktop-jitnv9c.tail8be6f4.ts.net' : '';

let current = null;
const KEY = 'part-ai-server-key';
const savedKey = () => { try { return localStorage.getItem(KEY) || ''; } catch { return ''; } };

/** Есть ли сервер с моделью рядом. На обычном хостинге (без сервера) вернёт false. */
export async function pcAvailable() {
  try {
    const res = await fetch(`${SERVER}/__pc/status`, { signal: AbortSignal.timeout(SERVER ? 15000 : 2500) });
    return res.ok && (await res.json()).ok === true;
  } catch {
    return false;
  }
}

/** Модель живёт на чужом для этой страницы компьютере: тогда о молчании сервера стоит сказать. */
export const pcRemote = Boolean(SERVER);

/** Ответ упёрся в предел длины: закрываем незаконченный блок кода и говорим об этом прямо. */
export const cutNote = (answer) => `${(answer.match(/^```/gm) || []).length % 2 ? '\n```' : ''}\n\n*Ответ не поместился целиком. Напишите «продолжи».*`;

export const pcStop = () => { if (current) current.abort(); };

export async function pcGenerate(messages, { temperature, topP, think, search, review }, onEvent) {
  current = new AbortController();
  const { signal } = current;
  let tps = null;
  let answer = '';
  try {
    const post = (key) => fetch(`${SERVER}/__pc/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(key ? { 'X-Part-Key': encodeURIComponent(key) } : {}) },
      body: JSON.stringify({ messages, temperature, topP, think, search, review }),
      signal,
    });
    let res = await post(savedKey());
    // из интернета сервер пускает только по паролю: спрашиваем один раз и запоминаем
    if (res.status === 401 && typeof window !== 'undefined') {
      const key = ((await askText('Пароль от сервера Ермолича', { type: 'password' })) || '').trim();
      if (key) {
        res = await post(key);
        if (res.ok) try { localStorage.setItem(KEY, key); } catch { /* без памяти */ }
      }
    }
    if (!res.ok) {
      const info = await res.json().catch(() => ({}));
      throw new Error(info.error || `код ${res.status}`);
    }
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const data = JSON.parse(line);
        if (data.error) throw new Error(data.error);
        if (data.action) {
          // действие модели остаётся в тексте ответа отдельной строкой
          if (data.action.running) onEvent({ type: 'action', title: data.action.title });
          else {
            const block = `\n\n\`\`\`action\n${JSON.stringify(data.action)}\n\`\`\`\n\n`;
            answer += block;
            onEvent({ type: 'text', text: block });
          }
        }
        if (data.message && data.message.thinking) onEvent({ type: 'think', text: data.message.thinking });
        if (data.message && data.message.content) { answer += data.message.content; onEvent({ type: 'text', text: data.message.content }); }
        if (data.done_reason === 'length') onEvent({ type: 'text', text: cutNote(answer) });
        if (data.done && data.eval_duration) tps = data.eval_count / (data.eval_duration / 1e9);
      }
    }
  } catch (err) {
    if (signal.aborted) return { stopped: true, stats: { tokensPerSec: tps } };
    throw new Error(`Компьютер с моделью не отвечает (${err.message || err}). Нажмите «Повторить» или выберите модель для скачивания.`);
  }
  return { stopped: false, stats: { tokensPerSec: tps } };
}
