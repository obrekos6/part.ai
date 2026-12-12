// История чатов: хранится только в браузере (localStorage), на сервер не уходит.
import { storage } from './storage.js';
import { uid } from './ui-kit.js';

const KEY = 'part-ai-chats-v2';
const OLD_KEY = 'part-ai-chat'; // прежний формат: один чат
const MAX_CHATS = 80;
const MAX_MSGS = 200;

let state = { activeId: null, chats: [] };
const subs = new Set();

const clean = (m) => ({
  id: m.id || uid(),
  role: m.role === 'user' ? 'user' : 'assistant',
  content: String(m.content ?? ''),
  think: m.think ? String(m.think) : undefined,
  thumb: typeof m.thumb === 'string' && m.thumb.startsWith('data:image/') ? m.thumb : undefined,
  meta: m.meta && typeof m.meta === 'object' ? m.meta : undefined,
  ts: +m.ts || Date.now(),
});

function persist() {
  if (state.chats.length > MAX_CHATS) state.chats = state.chats.slice(0, MAX_CHATS);
  storage.setJSON(KEY, state);
}

function emit() {
  for (const f of subs) f(state);
}

export function load() {
  const data = storage.getJSON(KEY, null);
  if (data && Array.isArray(data.chats)) {
    state = {
      activeId: data.activeId || null,
      chats: data.chats.map((c) => ({
        id: c.id || uid(),
        title: String(c.title || 'Новый чат'),
        createdAt: +c.createdAt || Date.now(),
        updatedAt: +c.updatedAt || Date.now(),
        messages: Array.isArray(c.messages) ? c.messages.map(clean) : [],
      })),
    };
  } else {
    // миграция: единственный чат старой версии сайта
    const old = storage.getJSON(OLD_KEY, null);
    const msgs = old && Array.isArray(old.allMessages) ? old.allMessages : [];
    if (msgs.length) {
      const messages = msgs.filter((m) => m && typeof m.text === 'string').map((m) => clean({ role: m.isUser ? 'user' : 'assistant', content: m.text }));
      const first = messages.find((m) => m.role === 'user');
      state = { activeId: null, chats: [{ id: uid(), title: titleFrom(first ? first.content : ''), createdAt: Date.now(), updatedAt: Date.now(), messages }] };
      persist();
    }
    storage.remove(OLD_KEY);
  }
  if (state.activeId && !state.chats.some((c) => c.id === state.activeId)) state.activeId = null;
  return state;
}

export const onChange = (fn) => { subs.add(fn); return () => subs.delete(fn); };
export const chats = () => [...state.chats].sort((a, b) => b.updatedAt - a.updatedAt);
export const get = (id) => state.chats.find((c) => c.id === id) || null;
export const active = () => get(state.activeId);
export const activeId = () => state.activeId;

export function titleFrom(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim();
  if (!t) return 'Новый чат';
  return t.length > 44 ? t.slice(0, 43).trimEnd() + '…' : t;
}

/** Делает текущим чат с этим id (null — «пустой» экран приветствия). */
export function setActive(id) {
  state.activeId = id && get(id) ? id : null;
  persist();
  emit();
  return active();
}

/** Чат создаётся при первом сообщении, чтобы пустые не копились. */
export function ensureActive() {
  let c = active();
  if (!c) {
    c = { id: uid(), title: 'Новый чат', createdAt: Date.now(), updatedAt: Date.now(), messages: [] };
    state.chats.unshift(c);
    state.activeId = c.id;
    persist();
    emit();
  }
  return c;
}

export function addMessage(chat, msg) {
  const m = clean(msg);
  chat.messages.push(m);
  if (chat.messages.length > MAX_MSGS) chat.messages = chat.messages.slice(-MAX_MSGS);
  chat.updatedAt = Date.now();
  if (chat.title === 'Новый чат' && m.role === 'user') chat.title = titleFrom(m.content);
  persist();
  emit();
  return m;
}

export function updateMessage(chat, id, patch) {
  const m = chat.messages.find((x) => x.id === id);
  if (!m) return null;
  Object.assign(m, patch);
  chat.updatedAt = Date.now();
  persist();
  emit();
  return m;
}

/** Удаляет сообщение и всё, что после него (для «Повторить ответ»). */
export function truncateFrom(chat, id) {
  const i = chat.messages.findIndex((x) => x.id === id);
  if (i < 0) return;
  chat.messages = chat.messages.slice(0, i);
  persist();
  emit();
}

export function rename(id, title) {
  const c = get(id);
  if (!c) return;
  c.title = titleFrom(title) || c.title;
  persist();
  emit();
}

export function remove(id) {
  state.chats = state.chats.filter((c) => c.id !== id);
  if (state.activeId === id) state.activeId = null;
  persist();
  emit();
}

export function clearAll() {
  state = { activeId: null, chats: [] };
  persist();
  emit();
}
