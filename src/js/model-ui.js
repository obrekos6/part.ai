// Выбор модели в шапке. Сверху без скачивания: Святогор на компьютере-сервере (или «Облако», если сервера нет).
// Снизу Тихон и Попович: скачиваются и работают прямо в браузере на видеокарте (WebGPU).
// Здесь же загрузка весов и настройки ответа.

import { storage } from './storage.js';
import { icon } from './icons.js';
import { esc } from './ui-kit.js';
import { fullyCached } from './cached.js';
import { pcAvailable, pcGenerate, pcStop, pcRemote } from './pc.js';
import '../css/model-ui.css';

/* в сборке для песочницы (VITE_NO_CLOUD=1) облако и локальные модели недоступны: запросы на другие серверы запрещены */
export const cloudAvailable = import.meta.env.VITE_NO_CLOUD !== '1';
const coreOn = import.meta.env.VITE_NO_CLOUD !== '1';
const loadCore = () => (coreOn ? import('./core.js') : Promise.reject(new Error('Тихон недоступен в этой сборке')));
const LS_SEL = 'part-ai-model-3';
const LS_SET = 'part-ai-model-settings-2';

const CORE = {
  id: 'core', engine: 'webllm', webllm: 'core', label: 'Тихон', think: false, sizeText: 'около 1,1 ГБ', paramsText: '1,7 млрд',
  description: '1,7 млрд параметров. Быстрый: подходит для вопросов, текстов и простого кода.',
  sampling: { temperature: 0.55, topP: 0.9 },
};
const CORE_MAX = {
  id: 'coremax', engine: 'webllm', webllm: 'max', label: 'По\u0301пович', think: true, sizeText: 'около 2,5 ГБ', paramsText: '4 млрд',
  description: '4 млрд параметров. Умнее в логике, счёте и коде; на сложные вопросы сначала размышляет. Нужна видеокарта с 4 ГБ памяти и более.',
  sampling: { temperature: 0.6, topP: 0.95 },
};
const PC = {
  id: 'pc', engine: 'pc', label: 'Святогор', think: false, paramsText: '9 млрд',
  description: '9 млрд параметров. Самый умный и быстрый: считает сервер, на устройстве ничего не скачивается.',
  sampling: { temperature: 0.7, topP: 0.9 },
};
let pcReady = false;
const webgpuOk = typeof navigator !== 'undefined' && !!navigator.gpu;

const st = {
  booting: true,
  selected: 'core', // id модели или 'cloud'
  status: 'idle', // idle | loading | ready | error
  progress: 0,
  phase: '',
  infoById: {},
  cached: new Set(),
  tps: null,
  error: null,
  settings: { creativity: 50, showThink: false },
};
const ui = { root: null, pill: null, menu: null };
const progressSubs = new Set();
let loadChain = Promise.resolve();
let loadingId = null;

const stateSubs = new Set();
/** Подписка на изменения состояния модели (выбор, загрузка, готовность). */
export const onModelState = (fn) => { stateSubs.add(fn); return () => stateSubs.delete(fn); };
const emitState = () => stateSubs.forEach((f) => f(st));
export const modelState = () => st;
export const labelOf = (m) => (m ? m.label : 'Облако');

function loadSettings() {
  try {
    const s = storage.getJSON(LS_SET, null);
    if (s && typeof s === 'object') {
      if (typeof s.creativity === 'number') st.settings.creativity = Math.min(100, Math.max(0, s.creativity));
      if (typeof s.showThink === 'boolean') st.settings.showThink = s.showThink;
    }
  } catch { /* повреждённые настройки не страшны */ }
}
const saveSettings = () => storage.setJSON(LS_SET, st.settings);

export const models = () => [...(pcReady ? [PC] : []), ...(coreOn ? [CORE, CORE_MAX] : [])];
export const visibleModels = models;
export const setSettings = (patch) => { Object.assign(st.settings, patch); saveSettings(); emitState(); };
export const currentEntry = () => models().find((m) => m.id === st.selected) || null;
export const isLocalSelected = () => !!currentEntry();
export const getSettings = () => st.settings;

/* ---------------------------------------------------------------- загрузка модели */
function notify(p) {
  for (const f of progressSubs) f(p);
}

function startLoad(entry) {
  loadingId = entry.id;
  st.status = 'loading';
  st.progress = 0;
  st.phase = 'download';
  st.error = null;
  render();
  const pending = loadCore().then((q) => q.loadEngine(entry.webllm, (p) => {
    st.phase = p.phase;
    st.progress = p.phase === 'init' ? 1 : Math.min(1, p.loaded || 0);
    renderProgress();
    notify({ ...p, id: entry.id, entry });
  }));
  return pending
    .then((info) => {
      st.infoById[entry.id] = info;
      st.cached.add(entry.id);
      if (st.selected === entry.id) st.status = 'ready';
      loadingId = null;
      render();
      return info;
    })
    .catch((err) => {
      loadingId = null;
      st.status = 'error';
      st.error = String((err && err.message) || err);
      render();
      throw err;
    });
}

const isLoaded = (entry) => entry.engine === 'pc' || !!st.infoById[entry.id];

/** Загружает выбранную модель (если ещё не загружена). onProgress({phase, loaded, total, entry}). */
export function ensureModelLoaded(onProgress) {
  const entry = currentEntry();
  if (!entry) return Promise.reject(new Error('локальная модель не выбрана'));
  if (onProgress) progressSubs.add(onProgress);
  const done = () => { if (onProgress) progressSubs.delete(onProgress); };
  if (isLoaded(entry)) {
    done();
    return Promise.resolve(st.infoById[entry.id]);
  }
  if (loadingId !== entry.id) {
    loadChain = loadChain.catch(() => {}).then(() => (isLoaded(entry) ? st.infoById[entry.id] : startLoad(entry)));
  }
  const p = loadChain;
  p.then(done, done);
  return p;
}

/** Признаки «сложного» вопроса: только на такие Попович размышляет, на приветствия отвечает сразу. */
const HARD = /(\d\s*[-+*/×÷^=]\s*\d|почему|зачем|докаж|реши|посчита|сколько|код|скрипт|напиши|сдела|создай|исправ|перепиш|алгоритм|логик|задач|объясни|сравни|план)/i;
export const needsThinking = (text) => text.length > 80 || HARD.test(text);

export async function generate(messages, onEvent, { think = false, search = false, review = false } = {}) {
  const entry = currentEntry();
  if (!entry) throw new Error('локальная модель не выбрана');
  const s = entry.sampling || {};
  const k = st.settings.creativity / 100;
  const temperature = Math.min(1.3, Math.max(0.2, (s.temperature ?? 0.6) * (0.6 + 0.8 * k)));
  const last = messages[messages.length - 1];
  const thinking = !!entry.think && st.settings.showThink && !!last && needsThinking(last.content);
  if (entry.engine === 'pc') {
    const done = await pcGenerate(messages, { temperature, topP: s.topP ?? 0.9, think, search, review }, onEvent);
    if (done.stats.tokensPerSec) { st.tps = done.stats.tokensPerSec; renderMenuFooter(); }
    return { ...done, entry };
  }
  const q = await loadCore();
  let r;
  try {
    r = await q.generateLocal(messages, { temperature, topP: s.topP ?? 0.9, thinking }, (ev) => {
      if (ev.type === 'think' && !st.settings.showThink) return;
      onEvent(ev);
    });
  } catch (err) {
    // телефону не хватило видеопамяти или он забрал её у вкладки: библиотека молча выгружает модель.
    // Забываем, что она загружена, — тогда «Повторить» поднимет её заново из кэша.
    q.report(`ответ прервался (${entry.id}): ${(err && err.message) || err}`);
    if (!q.isModelLost(err)) throw err;
    await new Promise((resolve) => setTimeout(resolve, 400)); // причина из фонового потока приходит чуть позже
    const why = q.lostReason();
    delete st.infoById[entry.id];
    st.status = 'idle';
    q.unloadEngine(); // не ждём: зависший поток не должен задерживать сообщение
    render();
    throw new Error(`Модель выгрузилась из видеопамяти. Нажмите «Повторить», она загрузится заново из кэша.${why ? ` Причина: ${why.slice(0, 200)}` : ''}`);
  }
  if (r.stats && r.stats.tokensPerSec) { st.tps = r.stats.tokensPerSec; renderMenuFooter(); }
  return { ...r, entry };
}

export const stopGenerating = () => {
  pcStop();
  if (coreOn) loadCore().then((q) => q.stopEngine(), () => {});
};

/** Если локальная модель не взлетела — тихо переключаемся на сервер. */
export function fallbackToCloud() {
  if (pcReady) select('pc', { silent: true });
  else if (cloudAvailable) select('cloud', { silent: true });
}

/* ---------------------------------------------------------------- выбор */
function select(id, { silent = false } = {}) {
  const prev = models().find((m) => m.id === st.selected);
  if (prev && prev.engine === 'webllm' && id !== prev.id && coreOn) {
    // освобождаем видеопамять, когда уходим с модели
    delete st.infoById[prev.id];
    loadCore().then((q) => q.unloadEngine(), () => {});
  }
  st.selected = id;
  storage.set(LS_SEL, id);
  st.error = null;
  st.status = id === 'pc' ? 'ready' : 'idle';
  st.tps = null;
  if (id !== 'cloud' && !silent) preload();
  render();
}

function preload() {
  if (currentEntry()?.engine !== 'webllm') return;
  ensureModelLoaded().catch(() => { /* ошибку покажет значок; при первом вопросе — запасной путь через облако */ });
}

async function detectCached() {
  try {
    if (!('caches' in window) || !(await caches.has('webllm/model'))) return;
    const cache = await caches.open('webllm/model');
    if (await fullyCached(cache, 'Qwen3-1.7B')) st.cached.add('core');
    if (await fullyCached(cache, 'Qwen3-4B')) st.cached.add('coremax');
  } catch { /* ok */ }
}

/* ---------------------------------------------------------------- отрисовка */
function dotClass() {
  if (st.booting) return 'idle';
  if (!isLocalSelected()) return 'cloud';
  return st.status === 'ready' ? 'ready' : st.status === 'loading' ? 'loading' : st.status === 'error' ? 'error' : 'idle';
}

function renderPill() {
  const e = currentEntry();
  const label = st.booting ? '…' : labelOf(e);
  let extra = '';
  if (e && st.status === 'loading') extra = ` · ${Math.round(st.progress * 100)}%`;
  ui.pill.innerHTML =
    `<span class="model-dot ${dotClass()}"></span>` +
    `<span class="model-name">Ермолич</span>` +
    `<span class="model-sub">${esc(label)}${extra}</span>` +
    icon('chevron', 14, 'model-chev') +
    `<span class="model-bar" style="transform:scaleX(${e && st.status === 'loading' ? st.progress : 0})"></span>`;
  ui.pill.title = e ? `${labelOf(e)}: ${e.description}` : 'Облачная модель (нужен интернет)';
}

function renderProgress() {
  renderPill();
  const bar = ui.menu && ui.menu.querySelector('.model-item.selected .model-item-bar');
  if (bar) bar.style.transform = `scaleX(${st.status === 'loading' ? st.progress : 0})`;
}

function itemHTML(m) {
  const sel = st.selected === m.id;
  const local = m.engine === 'webllm';
  const off = local && !webgpuOk;
  const badge = st.cached.has(m.id) ? '<span class="model-badge ok">скачана</span>' : '';
  const thinks = m.think ? '<span class="model-badge">размышляет</span>' : '';
  return (
    `<button type="button" class="model-item${sel ? ' selected' : ''}${off ? ' off' : ''}" role="option" aria-selected="${sel}" data-id="${esc(m.id)}"${off ? ' disabled' : ''}>` +
    `<span class="model-radio"></span>` +
    `<span class="model-item-main">` +
    `<span class="model-item-title"><b>${esc(m.label)}</b>${badge}${thinks}</span>` +
    `<span class="model-item-desc">${esc(m.description)}</span>` +
    (off
      ? '<span class="model-item-meta">Нужен браузер с WebGPU: Chrome или Edge на компьютере, Chrome на Android.</span>'
      : `<span class="model-item-meta">${esc(m.paramsText)} параметров · ${local ? `первая загрузка ${esc(m.sizeText)}, потом из кэша` : 'без скачивания, нужна сеть'}</span>`) +
    `</span><span class="model-item-bar"></span></button>`
  );
}

function renderMenu() {
  const cloudSel = st.selected === 'cloud';
  const cloud = !pcReady && cloudAvailable
    ? `<button type="button" class="model-item${cloudSel ? ' selected' : ''}" role="option" aria-selected="${cloudSel}" data-id="cloud">` +
      `<span class="model-radio"></span><span class="model-item-main">` +
      `<span class="model-item-title"><b>Облако</b><span class="model-badge">через интернет</span></span>` +
      `<span class="model-item-desc">Ничего не скачивается: сообщения уходят на сервер.</span></span></button>`
    : '';
  // сервер молчит — пишем это прямо, а не прячем модель без объяснений
  const silentPc = !pcReady && pcRemote
    ? '<button type="button" class="model-item off" disabled><span class="model-radio"></span><span class="model-item-main">' +
      `<span class="model-item-title"><b>${esc(PC.label)}</b></span>` +
      '<span class="model-item-desc">Сейчас не отвечает. Проверяю ещё раз…</span>' +
      '<span class="model-item-meta">Если это компьютер с самой моделью, откройте http://127.0.0.1:8787/part.ai/</span></span></button>'
    : '';
  const remote = pcReady ? itemHTML(PC) : silentPc + cloud;
  const local = models().filter((m) => m.engine === 'webllm');
  ui.menu.innerHTML =
    (remote ? `<div class="model-menu-head">Без скачивания</div>${remote}` : '') +
    (local.length
      ? (remote ? '<div class="model-sep"></div>' : '') +
        `<div class="model-menu-head">Скачать на устройство</div>` +
        `<div class="model-note">Работают <b>прямо в вашем браузере</b>: скачиваются один раз, сообщения никуда не уходят.</div>` +
        local.map(itemHTML).join('')
      : '') +
    `<div class="model-foot" id="model-foot"></div>`;
  renderMenuFooter();
}

function renderMenuFooter() {
  const f = ui.menu && ui.menu.querySelector('#model-foot');
  if (!f) return;
  const e = currentEntry();
  if (!e) { f.textContent = 'Режим «Облако»: сообщения уходят на сервер.'; return; }
  if (e.engine === 'pc') { f.textContent = `Сообщения уходят на сервер Ермолича.${st.tps ? ` · ${Math.round(st.tps)} ток/с` : ''}`; return; }
  const bits = [];
  if (st.status === 'error') bits.push(`ошибка загрузки: ${esc(st.error || '')}`);
  if (st.tps) bits.push(`${Math.round(st.tps)} ток/с на вашем устройстве`);
  f.textContent = bits.join(' · ') || 'Ничего не отправляется на сервер.';
}

function render() {
  emitState();
  if (!ui.pill) return;
  renderPill();
  if (!ui.menu.hidden) renderMenu();
}

function toggleMenu(open) {
  const want = open === undefined ? ui.menu.hidden : open;
  if (want) renderMenu();
  if (want) recheckPc();
  ui.menu.hidden = !want;
  ui.pill.setAttribute('aria-expanded', String(want));
}

let checking = false;
/** Сервер не ответил при открытии страницы (слабая сеть, только включили): спрашиваем снова. */
async function recheckPc() {
  if (pcReady || checking || st.booting) return;
  checking = true;
  const ok = await pcAvailable();
  checking = false;
  if (!ok) return;
  pcReady = true;
  if (storage.get(LS_SEL) === 'pc') select('pc', { silent: true });
  else render();
}

function buildUI() {
  const header = document.getElementById('model-slot');
  if (!header) return;
  const root = document.createElement('div');
  root.className = 'model-switch';
  root.innerHTML =
    `<button type="button" class="model-pill" id="model-pill" aria-haspopup="listbox" aria-expanded="false"></button>` +
    `<div class="model-menu" id="model-menu" role="listbox" hidden></div>`;
  header.appendChild(root);
  ui.root = root;
  ui.pill = root.querySelector('#model-pill');
  ui.menu = root.querySelector('#model-menu');

  ui.pill.addEventListener('click', (e) => { e.stopPropagation(); toggleMenu(); });
  ui.menu.addEventListener('click', (e) => {
    const item = e.target.closest('.model-item');
    if (item && !item.disabled) {
      select(item.dataset.id);
      toggleMenu(false);
    }
  });
  document.addEventListener('click', (e) => { if (!ui.root.contains(e.target)) toggleMenu(false); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !ui.menu.hidden) toggleMenu(false); });
  renderPill();
}

/* ---------------------------------------------------------------- старт */
export async function initModelUI() {
  loadSettings();
  buildUI();
  pcReady = await pcAvailable();
  const saved = storage.get(LS_SEL);
  const ids = models().map((m) => m.id);
  if (saved === 'cloud' && cloudAvailable && !pcReady) st.selected = 'cloud';
  else if (saved && ids.includes(saved)) st.selected = saved;
  else st.selected = ids[0] || 'cloud';
  if (st.selected === 'pc') st.status = 'ready';
  await detectCached();
  st.booting = false;
  render();
  // если модель уже скачана, поднимаем её заранее: первый ответ придёт без ожидания
  const entry = currentEntry();
  if (entry && st.cached.has(entry.id) && webgpuOk) preload();
  if (!pcReady && pcRemote) setTimeout(recheckPc, 3000);
}
