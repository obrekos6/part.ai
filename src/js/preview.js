// Панель предпросмотра: показывает HTML/CSS/JS из ответа в изолированном iframe (без доступа к сайту).
import { icon } from './icons.js';
import { highlight } from './highlight.js';
import { h, $ } from './ui-kit.js';

let el = null;
let state = { file: '', lang: '', code: '', tab: 'view' };
const onOpenChange = new Set();

export const onPreviewChange = (fn) => onOpenChange.add(fn);
export const isPreviewable = (lang) => ['html', 'htm', 'css', 'js', 'javascript', 'svg'].includes(String(lang || '').toLowerCase());

function buildDoc(lang, code) {
  const l = String(lang || '').toLowerCase();
  const base = 'font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif';
  if (l === 'html' || l === 'htm') {
    return /<html[\s>]/i.test(code) ? code : `<!DOCTYPE html><html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>${code}</body></html>`;
  }
  if (l === 'svg') return `<!DOCTYPE html><html><body style="margin:0;display:grid;place-items:center;min-height:100vh">${code}</body></html>`;
  if (l === 'css') return `<!DOCTYPE html><html><head><meta charset="UTF-8"><style>${code}</style></head><body><div style="${base};padding:16px;color:#555">Стили применены к пустой странице: разметки в блоке нет.</div></body></html>`;
  // javascript
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body style="${base};padding:16px"><div id="app"></div><script>try{${code.replace(/<\/script/gi, '<\\/script')}}catch(e){document.body.insertAdjacentHTML('beforeend','<pre style="color:#c00;white-space:pre-wrap">'+String(e)+'</pre>')}<\/script></body></html>`;
}

function ensure() {
  if (el) return el;
  el = $('#preview');
  el.innerHTML = '';
  const head = h('div', { class: 'pv-head' },
    h('div', { class: 'pv-title', html: icon('eye', 17) }, h('span', { id: 'pv-name' })),
    h('div', { class: 'pv-tabs' },
      h('button', { class: 'pv-tab on', type: 'button', 'data-tab': 'view', text: 'Просмотр' }),
      h('button', { class: 'pv-tab', type: 'button', 'data-tab': 'code', text: 'Код' })),
    h('button', { class: 'icon-btn', type: 'button', id: 'pv-refresh', title: 'Обновить', 'aria-label': 'Обновить', html: icon('refresh', 18) }),
    h('button', { class: 'icon-btn', type: 'button', id: 'pv-close', title: 'Закрыть', 'aria-label': 'Закрыть', html: icon('x', 19) }));
  el.append(head, h('div', { class: 'pv-body', id: 'pv-body' }));
  head.addEventListener('click', (e) => {
    const t = e.target.closest('.pv-tab');
    if (t) { state.tab = t.dataset.tab; draw(); }
  });
  $('#pv-refresh').addEventListener('click', draw);
  $('#pv-close').addEventListener('click', closePreview);
  return el;
}

function draw() {
  if (!el) return;
  $('#pv-name').textContent = state.file;
  el.querySelectorAll('.pv-tab').forEach((b) => b.classList.toggle('on', b.dataset.tab === state.tab));
  const body = $('#pv-body');
  body.innerHTML = '';
  if (state.tab === 'code') {
    body.append(h('div', { class: 'pv-code' }, h('pre', {}, h('code', { html: highlight(state.code, state.lang) }))));
    return;
  }
  const frame = h('iframe', { title: 'Предпросмотр', sandbox: 'allow-scripts allow-forms allow-modals allow-popups', referrerpolicy: 'no-referrer' });
  frame.srcdoc = buildDoc(state.lang, state.code);
  body.append(frame);
}

export function openPreview(file, lang, code) {
  ensure();
  state = { file, lang, code, tab: 'view' };
  el.hidden = false;
  draw();
  onOpenChange.forEach((f) => f(true));
}

export function closePreview() {
  if (!el || el.hidden) return;
  el.hidden = true;
  $('#pv-body').innerHTML = '';
  onOpenChange.forEach((f) => f(false));
}

export const previewOpen = () => !!el && !el.hidden;
