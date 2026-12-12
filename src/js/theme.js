import { storage } from './storage.js';
import { icon } from './icons.js';

const root = document.documentElement;
let btn;

const current = () => root.getAttribute('data-theme') || 'light';
const paint = () => {
  if (!btn) return;
  btn.innerHTML = icon(current() === 'dark' ? 'sun' : 'moon', 19);
  btn.firstElementChild.classList.add('turn-in');
};
function apply(theme) {
  root.setAttribute('data-theme', theme);
  paint();
}

export function initTheme() {
  btn = document.getElementById('theme-toggle');
  paint();
  const canVT = !!document.startViewTransition;
  if (!canVT) document.body.classList.add('safari-fallback');

  btn.addEventListener('click', (e) => {
    const next = current() === 'dark' ? 'light' : 'dark';
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (canVT && !reduce) {
      const r = btn.getBoundingClientRect();
      const x = e.clientX || r.left + r.width / 2;
      const y = e.clientY || r.top + r.height / 2;
      root.style.setProperty('--x', `${x}px`);
      root.style.setProperty('--y', `${y}px`);
      root.style.setProperty('--r', `${Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y))}px`);
      document.startViewTransition(() => apply(next));
    } else apply(next);
    storage.set('part-ai-theme', next);
  });

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (!storage.get('part-ai-theme')) apply(e.matches ? 'dark' : 'light');
  });
}
