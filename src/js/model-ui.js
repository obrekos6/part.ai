// Выбор модели в шапке сайта: свои маленькие модели part-mini (v1–v5) работают прямо в браузере,
// «Облако» — прежняя большая модель через интернет. Здесь же — загрузка весов и настройки.

import { LocalModelClient } from './llm/client.js';
import '../css/model-ui.css';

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

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ruPlural = (n, one, few, many) => { const a = n % 100, b = n % 10; return a >= 11 && a <= 14 ? many : b === 1 ? one : b >= 2 && b <= 4 ? few : many; };
const fmtBytes = (n) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} КБ` : `${(n / 1048576).toFixed(1).replace('.', ',')} МБ`);

function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(LS_SET) || 'null');
    if (s && typeof s === 'object') {
      if (typeof s.creativity === 'number') st.settings.creativity = Math.min(100, Math.max(0, s.creativity));
      if (typeof s.showThink === 'boolean') st.settings.showThink = s.showThink;
    }
  } catch { /* повреждённые настройки не страшны */ }
}
const saveSettings = () => { try { localStorage.setItem(LS_SET, JSON.stringify(st.settings)); } catch { /* ok */ } };

export const models = () => (st.manifest ? st.manifest.models : []);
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
    pending = client.load(entry, (p) => {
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
export function ensureModelLoaded(onProgress) {
  const entry = currentEntry();
  if (!entry) return Promise.reject(new Error('локальная модель не выбрана'));
  if (onProgress) progressSubs.add(onProgress);
  const done = () => { if (onProgress) progressSubs.delete(onProgress); };
  if (client.loadedId === entry.id && st.infoById[entry.id]) {
    done();
    return Promise.resolve(st.infoById[entry.id]);
  }
  if (loadingId !== entry.id) {
    loadChain = loadChain.catch(() => {}).then(() => (client.loadedId === entry.id && st.infoById[entry.id] ? st.infoById[entry.id] : startLoad(entry)));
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
  const r = await client.chat(messages, opts, (ev) => {
    if (ev.type === 'think' && !st.settings.showThink) return;
    onEvent(ev);
  });
  if (r.stats && r.stats.tokensPerSec) { st.tps = r.stats.tokensPerSec; renderMenuFooter(); }
  return { ...r, entry };
}

export const stopGenerating = () => client.stop();

/** Если локальная модель не взлетела — тихо переключаемся на облако. */
export function fallbackToCloud() {
  if (cloudAvailable) select('cloud', { silent: true });
}

/* ---------------------------------------------------------------- выбор */
function select(id, { silent = false } = {}) {
  st.selected = id;
  try { localStorage.setItem(LS_SEL, id); } catch { /* ok */ }
  st.error = null;
  if (id === 'cloud') {
    st.status = 'idle';
  } else if (client.loadedId === id && st.infoById[id]) {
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
    for (const m of models()) {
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
  const name = st.booting ? 'Модель' : e ? e.nick : 'Облако';
  const sub = st.booting ? '…' : e ? e.paramsText : 'интернет';
  let extra = '';
  if (e && st.status === 'loading') extra = ` · ${Math.round(st.progress * 100)}%`;
  ui.pill.innerHTML =
    `<span class="model-dot ${dotClass()}"></span>` +
    `<span class="model-name">${esc(name)}</span>` +
    `<span class="model-sub">${esc(sub)}${extra}</span>` +
    `<svg class="model-chev" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>` +
    `<span class="model-bar" style="transform:scaleX(${e && st.status === 'loading' ? st.progress : 0})"></span>`;
  ui.pill.title = e ? `${e.nick}: ${e.description}` : 'Большая облачная модель (нужен интернет)';
}

function renderProgress() {
  renderPill();
  const bar = ui.menu && ui.menu.querySelector('.model-item.selected .model-item-bar');
  if (bar) bar.style.transform = `scaleX(${st.status === 'loading' ? st.progress : 0})`;
}

function itemHTML(m) {
  const sel = st.selected === m.id;
  const badge = st.cached.has(m.id) ? '<span class="model-badge ok">скачана</span>' : '';
  const thinks = m.think ? '<span class="model-badge">думает вслух</span>' : '';
  return (
    `<button type="button" class="model-item${sel ? ' selected' : ''}" role="option" aria-selected="${sel}" data-id="${esc(m.id)}">` +
    `<span class="model-radio"></span>` +
    `<span class="model-item-main">` +
    `<span class="model-item-title"><b>${esc(m.nick)}</b> <i>${esc(m.id)}</i>${badge}${thinks}</span>` +
    `<span class="model-item-desc">${esc(m.description)}</span>` +
    `<span class="model-item-meta">${esc(m.paramsText)} параметров · ${fmtBytes(m.bytes)}</span>` +
    `</span><span class="model-item-bar"></span></button>`
  );
}

function renderMenu() {
  const list = [...models()].sort((a, b) => b.version - a.version);
  const cloudSel = st.selected === 'cloud';
  ui.menu.innerHTML =
    `<div class="model-menu-head">Модель</div>` +
    `<div class="model-note">Свои нейросети part-mini обучены с нуля и работают <b>прямо в вашем браузере</b>: веса скачиваются один раз и остаются в кэше.</div>` +
    list.map(itemHTML).join('') +
    (cloudAvailable
      ? `<div class="model-sep"></div>` +
        `<button type="button" class="model-item${cloudSel ? ' selected' : ''}" role="option" aria-selected="${cloudSel}" data-id="cloud">` +
        `<span class="model-radio"></span><span class="model-item-main">` +
        `<span class="model-item-title"><b>Облако</b><span class="model-badge">большая модель</span></span>` +
        `<span class="model-item-desc">Умная и серьёзная, отвечает через интернет.</span></span></button>`
      : '') +
    `<div class="model-sep"></div>` +
    `<div class="model-settings">` +
    `<label class="model-row"><span>Креативность</span><input type="range" min="0" max="100" step="5" value="${st.settings.creativity}" id="model-creativity"><output id="model-creativity-out">${st.settings.creativity}%</output></label>` +
    `<label class="model-row check"><input type="checkbox" id="model-showthink"${st.settings.showThink ? ' checked' : ''}><span>Показывать размышления</span></label>` +
    `</div><div class="model-foot" id="model-foot"></div>`;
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
  else if (i) bits.push(`${i.layers} ${ruPlural(i.layers, 'слой', 'слоя', 'слоёв')} · память ${i.ctx} токенов`);
  if (st.tps) bits.push(`${Math.round(st.tps)} ток/с на вашем устройстве`);
  f.textContent = bits.join(' · ') || 'Ничего не отправляется на сервер.';
}

function render() {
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
  const header = document.querySelector('.header');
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

  const saved = (() => { try { return localStorage.getItem(LS_SEL); } catch { return null; } })();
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
