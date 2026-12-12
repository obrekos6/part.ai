// Выбор модели в шапке сайта: свои маленькие модели part-mini (v1–v5) работают прямо в браузере,
// «Облако» — прежняя большая модель через интернет. Здесь же — загрузка весов и настройки.

import { LocalModelClient } from './llm/client.js';
import { storage } from './storage.js';
import { icon } from './icons.js';
import { esc, ruPlural, fmtBytes } from './ui-kit.js';
import '../css/model-ui.css';

/* Core (Qwen в браузере через WebGPU) недоступна в песочнице: там запрещены запросы на другие серверы */
const coreOn = import.meta.env.VITE_NO_CLOUD !== '1';
const loadCore = () => (coreOn ? import('./qwen.js') : Promise.reject(new Error('Core недоступна в этой сборке')));
const CORE = {
  id: 'core', engine: 'webllm', version: 0, nick: 'Core', label: 'Core', think: false,
  description: 'Большая модель Qwen3 на 1,7 млрд параметров: понимает русский, пишет код и тексты. Работает на видеокарте вашего устройства (WebGPU), сообщения никуда не уходят.',
  paramsText: '1,7 млрд', bytes: 1100 * 1024 * 1024, sampling: { temperature: 0.55, topP: 0.9 },
};
const CORE_MAX = {
  id: 'coremax', engine: 'webllm', webllm: 'max', version: -1, nick: 'Core Max', label: 'Core Max', think: true, sizeText: 'около 2,5 ГБ',
  description: 'Qwen3 на 4 млрд параметров с размышлениями: умнее в логике, счёте и коде, но скачивается дольше и отвечает медленнее. Нужна видеокарта с 4 ГБ памяти и более.',
  paramsText: '4 млрд', bytes: 2500 * 1024 * 1024, sampling: { temperature: 0.6, topP: 0.95 },
};
CORE.webllm = 'core';
CORE.sizeText = 'около 1,1 ГБ';
const webgpuOk = typeof navigator !== 'undefined' && !!navigator.gpu;

const BASE = import.meta.env.BASE_URL || '/';
/* в сборке для песочницы (VITE_NO_CLOUD=1) облако недоступно: интернет-запросы к другим серверам запрещены */
export const cloudAvailable = import.meta.env.VITE_NO_CLOUD !== '1';
const LS_SEL = 'part-ai-model';
const LS_SET = 'part-ai-model-settings';
const CACHE_NAME = 'part-ai-models-v1';
const modelBase = () => new URL(`${BASE}model/`, location.href).href;

const client = new LocalModelClient();
const st = {
  booting: true,
  manifest: null,
  selected: 'cloud', // id модели или 'cloud'
  status: 'idle', // idle | loading | ready | error
  progress: 0,
  phase: '',
  infoById: {},
  cached: new Set(),
  tps: null,
  error: null,
  settings: { creativity: 50, showThink: true },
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
export const labelOf = (m) => (m ? m.label || m.nick : 'Облако');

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

export const models = () => [...(st.manifest ? st.manifest.models : []), ...(coreOn ? [CORE, CORE_MAX] : [])];
export const visibleModels = () => models().filter((m) => !m.hidden);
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
  let pending;
  try {
    pending = entry.engine === 'webllm'
      ? loadCore().then((q) => q.loadQwen(entry.webllm, (p) => {
        st.phase = p.phase;
        st.progress = p.phase === 'init' ? 1 : Math.min(1, p.loaded || 0);
        renderProgress();
        notify({ ...p, id: entry.id, entry });
      }))
      : client.load(entry, (p) => {
      st.phase = p.phase;
      st.progress = p.total ? Math.min(1, p.loaded / p.total) : 0;
      if (p.phase === 'init') st.progress = 1;
      renderProgress();
      notify({ ...p, id: entry.id, entry });
    }, modelBase());
  } catch (err) {
    pending = Promise.reject(err); /* например, браузер не умеет модульные воркеры */
  }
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

/** Загружает выбранную локальную модель (если ещё не загружена). onProgress({phase, loaded, total, entry}). */
const isLoaded = (entry) => !!st.infoById[entry.id] && (entry.engine === 'webllm' || client.loadedId === entry.id);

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

export async function generate(messages, onEvent) {
  const entry = currentEntry();
  if (!entry) throw new Error('локальная модель не выбрана');
  const s = entry.sampling || {};
  const k = st.settings.creativity / 100;
  const base = typeof s.temperature === 'number' ? s.temperature : 0.8;
  const opts = {
    temperature: Math.min(1.6, Math.max(0.15, base * (0.55 + 0.9 * k))),
    topK: s.topK ?? 50,
    topP: s.topP ?? 0.95,
    repeatPenalty: s.repeatPenalty ?? 1.08,
  };
  if (entry.engine === 'webllm') {
    const q = await loadCore();
    const rc = await q.generateQwen(messages, { temperature: opts.temperature, topP: opts.topP, thinking: !!entry.think && st.settings.showThink }, (ev) => {
      if (ev.type === 'think' && !st.settings.showThink) return;
      onEvent(ev);
    });
    if (rc.stats && rc.stats.tokensPerSec) { st.tps = rc.stats.tokensPerSec; renderMenuFooter(); }
    return { ...rc, entry };
  }
  const r = await client.chat(messages, opts, (ev) => {
    if (ev.type === 'think' && !st.settings.showThink) return;
    onEvent(ev);
  });
  if (r.stats && r.stats.tokensPerSec) { st.tps = r.stats.tokensPerSec; renderMenuFooter(); }
  return { ...r, entry };
}

export const stopGenerating = () => { client.stop(); if (coreOn) loadCore().then((q) => q.stopQwen(), () => {}); };

/** Если локальная модель не взлетела — тихо переключаемся на облако. */
export function fallbackToCloud() {
  if (cloudAvailable) select('cloud', { silent: true });
}

/* ---------------------------------------------------------------- выбор */
function select(id, { silent = false } = {}) {
  const prev = models().find((m) => m.id === st.selected);
  if (prev && prev.engine === 'webllm' && id !== prev.id && coreOn) {
    // освобождаем видеопамять, когда уходим с Core
    delete st.infoById[prev.id];
    loadCore().then((q) => q.unloadQwen(), () => {});
  }
  st.selected = id;
  storage.set(LS_SEL, id);
  st.error = null;
  if (id === 'cloud') {
    st.status = 'idle';
  } else if (models().some((m) => m.id === id && isLoaded(m))) {
    st.status = 'ready';
  } else {
    st.status = 'idle';
    if (!silent) preload();
  }
  render();
}

function preload() {
  if (!isLocalSelected()) return;
  ensureModelLoaded().catch(() => { /* ошибку покажет значок; при первом вопросе — запасной путь через облако */ });
}

async function detectCached() {
  try {
    if (!('caches' in window)) return;
    const cache = await caches.open(CACHE_NAME);
    const keys = await cache.keys();
    try {
      if (await caches.has('webllm/model')) {
        const wc = await caches.open('webllm/model');
        const ks = await wc.keys();
        if (ks.some((k) => k.url.includes('Qwen3-1.7B'))) st.cached.add('core');
        if (ks.some((k) => k.url.includes('Qwen3-4B'))) st.cached.add('coremax');
      }
    } catch { /* ok */ }
    for (const m of models().filter((x) => x.file)) {
      const u = new URL(m.file, modelBase()).href + '?h=';
      if (keys.some((k) => k.url.startsWith(u + (m.sha256 || 'x').slice(0, 16)))) st.cached.add(m.id);
    }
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
    `<span class="model-name">part.ai</span>` +
    `<span class="model-sub">${esc(label)}${extra}</span>` +
    icon('chevron', 14, 'model-chev') +
    `<span class="model-bar" style="transform:scaleX(${e && st.status === 'loading' ? st.progress : 0})"></span>`;
  ui.pill.title = e ? `${labelOf(e)}: ${e.description}` : 'Большая облачная модель (нужен интернет)';
}

function renderProgress() {
  renderPill();
  const bar = ui.menu && ui.menu.querySelector('.model-item.selected .model-item-bar');
  if (bar) bar.style.transform = `scaleX(${st.status === 'loading' ? st.progress : 0})`;
}

function itemHTML(m) {
  const sel = st.selected === m.id;
  const off = m.engine === 'webllm' && !webgpuOk;
  const badge = st.cached.has(m.id) ? '<span class="model-badge ok">скачана</span>' : '';
  const thinks = m.think ? '<span class="model-badge">думает вслух</span>' : '';
  return (
    `<button type="button" class="model-item${sel ? ' selected' : ''}${off ? ' off' : ''}" role="option" aria-selected="${sel}" data-id="${esc(m.id)}"${off ? ' disabled' : ''}>` +
    `<span class="model-radio"></span>` +
    `<span class="model-item-main">` +
    `<span class="model-item-title"><b>${esc(labelOf(m))}</b>${m.hidden ? `<i>${esc(m.id)}</i>` : ''}${badge}${thinks}</span>` +
    `<span class="model-item-desc">${esc(m.description)}</span>` +
    (off ? `<span class="model-item-meta">Нужен браузер с WebGPU: Chrome или Edge на компьютере, Chrome на Android.</span>` : `<span class="model-item-meta">${esc(m.paramsText)} параметров · ${m.engine === 'webllm' ? `первая загрузка ${m.sizeText}, потом из кэша` : fmtBytes(m.bytes)}</span>`) +
    `</span><span class="model-item-bar"></span></button>`
  );
}

function renderMenu() {
  const list = visibleModels().sort((a, b) => b.version - a.version);
  const older = models().filter((m) => m.hidden).sort((a, b) => b.version - a.version);
  const olderOpen = older.some((m) => m.id === st.selected);
  const cloudSel = st.selected === 'cloud';
  ui.menu.innerHTML =
    `<div class="model-menu-head">Модель</div>` +
    `<div class="model-note">Модели работают <b>прямо в вашем браузере</b>: веса скачиваются один раз и остаются в кэше. Nano — своя маленькая, Core — большая Qwen.</div>` +
    list.map(itemHTML).join('') +
    (older.length ? `<details class="model-more"${olderOpen ? ' open' : ''}><summary>Ранние версии</summary>${older.map(itemHTML).join('')}</details>` : '') +
    (cloudAvailable
      ? `<div class="model-sep"></div>` +
        `<button type="button" class="model-item${cloudSel ? ' selected' : ''}" role="option" aria-selected="${cloudSel}" data-id="cloud">` +
        `<span class="model-radio"></span><span class="model-item-main">` +
        `<span class="model-item-title"><b>Облако</b><span class="model-badge">большая модель</span></span>` +
        `<span class="model-item-desc">Умная и серьёзная, отвечает через интернет.</span></span></button>`
      : '') +
    `<div class="model-foot" id="model-foot"></div>`;
  renderMenuFooter();
}

function renderMenuFooter() {
  const f = ui.menu && ui.menu.querySelector('#model-foot');
  if (!f) return;
  const e = currentEntry();
  if (!e) { f.textContent = 'Режим «Облако»: сообщения уходят на сервер.'; return; }
  const i = st.infoById[e.id];
  const bits = [];
  if (st.status === 'error') bits.push(`ошибка загрузки: ${esc(st.error || '')}`);
  else if (i && i.layers) bits.push(`${i.layers} ${ruPlural(i.layers, 'слой', 'слоя', 'слоёв')} · память ${i.ctx} токенов`);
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
  ui.menu.hidden = !want;
  ui.pill.setAttribute('aria-expanded', String(want));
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
    if (item) {
      select(item.dataset.id);
      toggleMenu(false);
    }
  });
  ui.menu.addEventListener('input', (e) => {
    if (e.target.id === 'model-creativity') {
      st.settings.creativity = +e.target.value;
      ui.menu.querySelector('#model-creativity-out').textContent = `${st.settings.creativity}%`;
      saveSettings();
    } else if (e.target.id === 'model-showthink') {
      st.settings.showThink = e.target.checked;
      saveSettings();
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
  try {
    const res = await fetch(`${BASE}model/models.json`, { cache: 'no-cache' });
    if (res.ok) st.manifest = await res.json();
  } catch { /* без манифеста остаётся облако */ }

  const saved = storage.get(LS_SEL);
  const ids = models().map((m) => m.id);
  if (saved === 'cloud' && cloudAvailable) st.selected = 'cloud';
  else if (saved && ids.includes(saved)) st.selected = saved;
  else if (st.manifest && ids.includes(st.manifest.default)) st.selected = st.manifest.default;
  else st.selected = cloudAvailable ? 'cloud' : ids[ids.length - 1] || 'cloud';

  await detectCached();
  st.booting = false;
  render();

  // заранее качаем выбранную модель, пока человек читает страницу (если трафик не экономят)
  const saveData = navigator.connection && navigator.connection.saveData;
  const entry = currentEntry();
  if (entry && !saveData && entry.bytes <= 16 * 1024 * 1024) {
    const kick = () => preload();
    if ('requestIdleCallback' in window) requestIdleCallback(kick, { timeout: 2500 });
    else setTimeout(kick, 800);
  }
}
