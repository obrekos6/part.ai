// Нижняя шторка «+»: настройки ответа, тема и «О проекте».
import { icon } from './icons.js';
import { h, $ } from './ui-kit.js';
import { getSettings, setSettings, currentEntry } from './model-ui.js';
import { openAbout } from './about.js';

let sheet = null;
const STYLES = [['Точнее', 20], ['Баланс', 50], ['Креативнее', 85]];
const styleIndex = (c) => (c <= 30 ? 0 : c < 70 ? 1 : 2);

function close() {
  if (!sheet) return;
  const el = sheet;
  sheet = null;
  const pn = el.querySelector('.sheet-panel');
  if (pn) pn.style.transform = '';
  el.classList.remove('open');
  setTimeout(() => el.remove(), 420);
}

function open() {
  if (sheet) return;
  const dark = document.documentElement.getAttribute('data-theme') === 'dark';
  const entry = currentEntry();
  const s = getSettings();

  const seg = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': 'Стиль ответа', style: `--k:${styleIndex(s.creativity)}` }, h('i', { class: 'thumb' }));
  STYLES.forEach(([name, val], i) => {
    const b = h('button', { type: 'button', role: 'radio', class: i === styleIndex(s.creativity) ? 'on' : '', text: name });
    b.addEventListener('click', () => {
      setSettings({ creativity: val });
      seg.style.setProperty('--k', i);
      seg.querySelectorAll('button').forEach((x, k) => { x.classList.toggle('on', k === i); x.setAttribute('aria-checked', String(k === i)); });
    });
    seg.append(b);
  });

  const panel = h('div', { class: 'sheet-panel', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Настройки ответа' },
    h('div', { class: 'sheet-grab' }),
    h('div', { class: 'sheet-tiles' },
      h('button', { class: 'tile', type: 'button', 'data-act': 'theme', html: `${icon(dark ? 'sun' : 'moon', 22)}<span>${dark ? 'Светлая тема' : 'Тёмная тема'}</span>` }),
      h('button', { class: 'tile', type: 'button', 'data-act': 'about', html: `${icon('info', 22)}<span>О проекте</span>` })),
    h('div', { class: 'sheet-row' },
      h('div', { class: 'sheet-ico', html: icon('sparkle', 20) }),
      h('div', { class: 'sheet-txt' }, h('b', { text: 'Стиль ответа' }), h('small', { text: 'Точнее — суше, креативнее — смелее и веселее' })),
    ),
    seg);

  if (entry && entry.think) {
    const on = s.showThink;
    const sw = h('button', { class: `switch${on ? ' on' : ''}`, type: 'button', role: 'switch', 'aria-checked': String(on), 'aria-label': 'Показывать размышления' }, h('i'));
    sw.addEventListener('click', () => {
      const next = !getSettings().showThink;
      setSettings({ showThink: next });
      sw.classList.toggle('on', next);
      sw.setAttribute('aria-checked', String(next));
    });
    panel.append(h('div', { class: 'sheet-row' },
      h('div', { class: 'sheet-ico', html: icon('bulb', 20) }),
      h('div', { class: 'sheet-txt' }, h('b', { text: 'Размышления' }), h('small', { text: 'Показывать, как модель «думает» перед ответом' })),
      sw));
  }

  sheet = h('div', { class: 'sheet' }, h('div', { class: 'sheet-backdrop' }), panel);
  sheet.addEventListener('click', (e) => {
    if (e.target.classList.contains('sheet-backdrop')) return close();
    const t = e.target.closest('[data-act]');
    if (!t) return;
    close();
    if (t.dataset.act === 'about') openAbout();
    else if (t.dataset.act === 'theme') setTimeout(() => document.getElementById('theme-toggle').click(), 120);
  });
  document.body.appendChild(sheet);

  // потяните шторку вниз, чтобы закрыть: она следует за пальцем, а при отпускании либо улетает, либо пружинит обратно
  const backdrop = sheet.querySelector('.sheet-backdrop');
  let y0 = 0, dy = 0, t0 = 0, drag = false;
  panel.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    drag = true; y0 = e.clientY; t0 = performance.now(); dy = 0;
    panel.setPointerCapture(e.pointerId);
    panel.style.transition = 'none';
  });
  panel.addEventListener('pointermove', (e) => {
    if (!drag) return;
    dy = Math.max(0, e.clientY - y0);
    panel.style.transform = `translateY(${dy}px)`;
    backdrop.style.opacity = String(Math.max(0, 1 - dy / panel.offsetHeight));
  });
  const release = () => {
    if (!drag) return;
    drag = false;
    panel.style.transition = '';
    const v = dy / Math.max(1, performance.now() - t0);
    backdrop.style.opacity = '';
    if (dy > 90 || v > 0.6) close();
    else panel.style.transform = '';
  };
  panel.addEventListener('pointerup', release);
  panel.addEventListener('pointercancel', release);
  requestAnimationFrame(() => sheet && sheet.classList.add('open'));
}

export function initSheet() {
  const btn = $('#plus-btn');
  btn.innerHTML = icon('plus', 22);
  btn.addEventListener('click', open);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && sheet) close(); });
}
