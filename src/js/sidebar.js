// Боковая панель: история чатов (поиск, переименование, удаление), открытие/закрытие.
import { storage } from './storage.js';
import * as store from './store.js';
import { icon, logoMark } from './icons.js';
import { h, $, groupLabel } from './ui-kit.js';
import { openAbout } from './about.js';

const root = document.documentElement;
const isMobile = () => window.innerWidth < 900;
let list, search, handlers = {};
let editing = false;
let confirmId = null;
let confirmTimer = 0;

export const sidebarOpen = () => root.getAttribute('data-sb') === 'open';
let seen = null;
let enterTimer = 0;
function playEnter() {
  if (!list) return;
  list.classList.add('enter');
  clearTimeout(enterTimer);
  enterTimer = setTimeout(() => list.classList.remove('enter'), 1100);
}

export function setSidebar(open) {
  if (open) playEnter();
  root.setAttribute('data-sb', open ? 'open' : 'closed');
  if (!isMobile()) storage.set('part-ai-sidebar', open ? 'visible' : 'hidden');
}
export const toggleSidebar = () => setSidebar(!sidebarOpen());
export const closeSidebarOnMobile = () => { if (isMobile() && sidebarOpen()) setSidebar(false); };

function matches(chat, q) {
  if (!q) return true;
  const s = q.toLowerCase();
  return chat.title.toLowerCase().includes(s) || chat.messages.some((m) => m.content.toLowerCase().includes(s));
}

export function renderList() {
  if (editing) return;
  const q = search.value.trim();
  const all = store.chats().filter((c) => matches(c, q));
  const activeId = store.activeId();
  list.innerHTML = '';
  if (!all.length) {
    list.append(h('div', { class: 'sb-empty', text: q ? 'Ничего не найдено' : 'Здесь появятся ваши чаты. Всё хранится только на этом устройстве.' }));
    return;
  }
  let group = '';
  let n = 0;
  for (const c of all) {
    const g = groupLabel(c.updatedAt);
    if (g !== group) { group = g; list.append(h('div', { class: 'sb-group', text: g })); }
    const confirm = confirmId === c.id;
    const item = h('div', { class: `chat-item${c.id === activeId ? ' active' : ''}${confirm ? ' confirm' : ''}`, dataset: { id: c.id }, style: `--i:${Math.min(n++, 14)}` },
      h('button', { class: 'chat-open', type: 'button', title: c.title, text: c.title, 'data-act': 'open' }),
      h('div', { class: 'chat-tools' },
        confirm ? null : h('button', { class: 'chat-tool', type: 'button', 'data-act': 'rename', title: 'Переименовать', 'aria-label': 'Переименовать', html: icon('pencil', 15) }),
        h('button', { class: 'chat-tool del', type: 'button', 'data-act': 'delete', title: 'Удалить', 'aria-label': 'Удалить', html: confirm ? `${icon('trash', 14)}Удалить?` : icon('trash', 15) })));
    if (seen && !q && !seen.has(c.id)) item.classList.add('fresh');
    list.append(item);
  }
  if (!q) seen = new Set(all.map((c) => c.id));
}

function startRename(item) {
  const id = item.dataset.id;
  const chat = store.get(id);
  if (!chat) return;
  editing = true;
  const input = h('input', { class: 'chat-rename', value: chat.title, maxlength: '80', 'aria-label': 'Название чата' });
  item.replaceChildren(input);
  input.focus();
  input.select();
  const done = (save) => {
    if (!editing) return;
    editing = false;
    if (save && input.value.trim()) store.rename(id, input.value);
    renderList();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') done(true);
    else if (e.key === 'Escape') { e.stopPropagation(); done(false); }
  });
  input.addEventListener('blur', () => done(true));
}

export function initSidebar(h2) {
  handlers = h2 || {};
  list = $('#chat-list');
  search = $('#chat-search');
  $('#brand').innerHTML = `${logoMark(28)}<span>part<span class="dim">.ai</span></span>`;
  $('#new-chat-btn').innerHTML = `${icon('plus', 18)}Новый чат`;
  $('#search-ico').innerHTML = icon('search', 16);
  $('#sb-close').innerHTML = icon('sidebar', 20);
  $('#toggle-btn').innerHTML = icon('menu', 22);
  $('#top-new').innerHTML = icon('compose', 20);
  $('#about-btn').innerHTML = `${icon('info', 17)}О проекте`;

  $('#toggle-btn').addEventListener('click', toggleSidebar);
  $('#sb-close').addEventListener('click', () => setSidebar(false));
  $('#scrim').addEventListener('click', () => setSidebar(false));
  $('#about-btn').addEventListener('click', () => { closeSidebarOnMobile(); openAbout(); });
  const fresh = () => { handlers.onNew && handlers.onNew(); closeSidebarOnMobile(); };
  $('#new-chat-btn').addEventListener('click', fresh);
  $('#top-new').addEventListener('click', fresh);
  $('#brand').addEventListener('click', (e) => { e.preventDefault(); fresh(); });

  list.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-act]');
    const item = e.target.closest('.chat-item');
    if (!btn || !item) return;
    const id = item.dataset.id;
    const act = btn.dataset.act;
    if (act === 'open') { handlers.onOpen && handlers.onOpen(id); closeSidebarOnMobile(); }
    else if (act === 'rename') startRename(item);
    else if (act === 'delete') {
      if (confirmId === id) {
        clearTimeout(confirmTimer);
        confirmId = null;
        const wasActive = store.activeId() === id;
        item.style.height = `${item.offsetHeight}px`;
        void item.offsetHeight;
        item.classList.add('removing');
        setTimeout(() => {
          store.remove(id);
          if (wasActive && handlers.onActiveRemoved) handlers.onActiveRemoved();
        }, 260);
      } else {
        confirmId = id;
        clearTimeout(confirmTimer);
        confirmTimer = setTimeout(() => { confirmId = null; renderList(); }, 3200);
        renderList();
      }
    }
  });
  search.addEventListener('input', renderList);
  search.addEventListener('keydown', (e) => { if (e.key === 'Escape') { search.value = ''; search.blur(); renderList(); } });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      setSidebar(true);
      search.focus();
      search.select();
    }
  });
  window.addEventListener('resize', () => {
    // при переходе между телефоном и компьютером подстраиваем начальное состояние
    if (!isMobile() && storage.get('part-ai-sidebar') !== 'hidden') root.setAttribute('data-sb', 'open');
  });
  store.onChange(renderList);
  renderList();
  playEnter();
}
