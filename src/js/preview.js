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
  return `<!DOCTYPE html><html><head><meta charset="UTF-8"></head><body style="${base};padding:16px"><div id="app"></div><pre id="out" style="white-space:pre-wrap;font:14px/1.6 ui-monospace,Consolas,monospace"></pre><script>['log','info','warn','error'].forEach(function(k){console[k]=function(){document.getElementById('out').textContent+=Array.prototype.map.call(arguments,function(a){try{return typeof a==='object'?JSON.stringify(a):String(a)}catch(e){return String(a)}}).join(' ')+'\\n'}});<\/script><script>try{${code.replace(/<\/script/gi, '<\\/script')}}catch(e){document.body.insertAdjacentHTML('beforeend','<pre style="color:#c00;white-space:pre-wrap">'+String(e)+'</pre>')}<\/script></body></html>`;
}

// Перехватываем ошибки кода внутри предпросмотра: человек видит, что именно сломалось, и может одним нажатием попросить модель исправить.
const SPY = "<script>(function(){function r(m){try{parent.postMessage({partai:'err',m:String(m).slice(0,300)},'*')}catch(e){}}window.addEventListener('error',function(e){r((e.message||'ошибка')+(e.lineno?' (строка '+e.lineno+')':''))});window.addEventListener('unhandledrejection',function(e){r(e.reason)});})();<\/script>";
const withSpy = (doc) => (/<head[^>]*>/i.test(doc) ? doc.replace(/<head[^>]*>/i, (m) => m + SPY) : SPY + doc);

function showError(msg) {
  const body = $('#pv-body');
  if (!body || body.querySelector('.pv-err')) return;
  const box = h('div', { class: 'pv-err' },
    h('span', { class: 'pv-err-t', text: `Ошибка в коде: ${msg}` }),
    h('button', { class: 'btn', type: 'button', text: 'Попросить исправить' }));
  box.lastChild.addEventListener('click', () => {
    document.dispatchEvent(new CustomEvent('part-ai-ask', { detail: { text: `Код «${state.file}» выдаёт ошибку в браузере: ${msg}. Исправь и выдай полный исправленный код одним блоком.` } }));
    box.remove();
  });
  body.append(box);
}
window.addEventListener('message', (e) => {
  if (e.data && e.data.partai === 'err' && el && !el.hidden && e.source === $('#pv-body iframe')?.contentWindow) showError(e.data.m);
});

/** Открывает код в невидимой песочнице на пару секунд и возвращает ошибки, которые он выдал. */
export function tryPage(lang, code, ms = 2500) {
  return new Promise((resolve) => {
    const errors = [];
    const frame = h('iframe', { sandbox: 'allow-scripts', referrerpolicy: 'no-referrer', style: 'position:fixed;left:-9999px;width:800px;height:600px', 'aria-hidden': 'true' });
    const listen = (e) => { if (e.source === frame.contentWindow && e.data?.partai === 'err' && errors.length < 5) errors.push(e.data.m); };
    window.addEventListener('message', listen);
    frame.srcdoc = withSpy(buildDoc(lang, code));
    document.body.append(frame);
    setTimeout(() => { window.removeEventListener('message', listen); frame.remove(); resolve(errors); }, ms);
  });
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
  frame.srcdoc = withSpy(buildDoc(state.lang, state.code));
  body.append(frame);
}

export function openPreview(file, lang, code, tab = 'view') {
  ensure();
  state = { file, lang, code, tab: isPreviewable(lang) ? tab : 'code' };
  el.hidden = false;
  el.querySelector('.pv-tab[data-tab="view"]').hidden = !isPreviewable(lang);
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
