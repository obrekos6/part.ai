// Живой фон. Это не «обои»: свет рождается от фиолетовой точки логотипа и дышит вместе с моделью.
//  • пустой экран — спокойное свечение снизу;
//  • отправка — из кнопки расходится «круг по воде», свет поднимается;
//  • пока идёт ответ — каждый новый кусок текста подталкивает свет (пульс);
//  • когда ответ готов — свет медленно оседает до тихого сияния под полем ввода;
//  • набор текста тоже чуть «раздувает» свет.
// Рисуем на маленьком canvas (1/3 размера) и размываем CSS: получается мягкий градиент без полос.
const PAL = [
  { h: 262, s: 92, l: 58, a: 0.95, sp: 0.11, ax: 0.38, ay: 0.05, w: 0.62 }, // фиолетовый — цвет точки логотипа
  { h: 242, s: 90, l: 60, a: 0.8, sp: 0.083, ax: 0.44, ay: 0.07, w: 0.58 }, // индиго
  { h: 286, s: 84, l: 62, a: 0.72, sp: 0.137, ax: 0.34, ay: 0.06, w: 0.5 }, // орхидея
  { h: 214, s: 96, l: 62, a: 0.5, sp: 0.061, ax: 0.5, ay: 0.09, w: 0.46 }, // холодный синий акцент
  { h: 320, s: 82, l: 66, a: 0.42, sp: 0.097, ax: 0.4, ay: 0.08, w: 0.4 }, // тёплая роза у горизонта
];

let main = null;
let cv = null;
let ctx = null;
let W = 0;
let H = 0;
let raf = 0;
let last = 0;
let t = 0;
let level = 0.2;
let target = 0.2;
let pulse = 0;
let bloom = null;
let mode = 'empty'; // empty | chat
let busy = false;
let reduce = false;

const isDark = () => document.documentElement.getAttribute('data-theme') !== 'light';

function resize() {
  if (!main || !cv) return;
  const r = main.getBoundingClientRect();
  const k = 1 / 3;
  W = Math.max(40, Math.round(r.width * k));
  H = Math.max(40, Math.round(r.height * k));
  cv.width = W;
  cv.height = H;
  draw();
}

function retarget() {
  target = busy ? 0.68 : mode === 'empty' ? 0.34 : 0.12;
}

function draw() {
  if (!ctx) return;
  const dark = isDark();
  ctx.clearRect(0, 0, W, H);
  ctx.globalCompositeOperation = dark ? 'lighter' : 'source-over';
  const lv = Math.max(0, Math.min(1.25, level + pulse * 0.35));
  const alphaK = dark ? 1 : 0.62;
  for (let i = 0; i < PAL.length; i++) {
    const p = PAL[i];
    const ph = t * p.sp * 6.283 + i * 1.9;
    const x = W * (0.5 + p.ax * Math.sin(ph) + 0.1 * Math.sin(ph * 2.3 + i));
    const rise = 0.05 + 0.34 * lv + (i % 2 ? 0.03 : -0.02);
    const y = H * (1.04 - rise) + H * p.ay * Math.cos(ph * 1.4);
    const r = W * p.w * (0.5 + 0.42 * lv + 0.16 * pulse);
    const a = p.a * alphaK * 0.85 * Math.min(1, 0.1 + lv * 0.95);
    const hue = p.h + Math.sin(t * 0.07 + i) * 10;
    const l = dark ? p.l : p.l + 13;
    // растягиваем круг в горизонтальный овал: получается «свет у горизонта», а не пятно
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(1.55, 0.72);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    const c = (al) => `hsla(${hue},${p.s}%,${l}%,${al})`;
    g.addColorStop(0, c(a));
    g.addColorStop(0.32, c(a * 0.55));
    g.addColorStop(0.66, c(a * 0.16));
    g.addColorStop(1, c(0));
    ctx.fillStyle = g;
    ctx.fillRect(-W * 2, -H * 2, W * 4, H * 4);
    ctx.restore();
  }
  if (bloom) {
    const p = (performance.now() - bloom.t0) / bloom.dur;
    if (p >= 1) bloom = null;
    else {
      const e = 1 - Math.pow(1 - p, 3);
      const r = Math.max(W, H) * 1.05 * e + 8;
      const fade = Math.pow(1 - p, 1.6);
      const g = ctx.createRadialGradient(bloom.x, bloom.y, r * 0.55, bloom.x, bloom.y, r);
      const hot = dark ? 'hsla(266,95%,66%,' : 'hsla(262,90%,66%,';
      g.addColorStop(0, `${hot}0)`);
      g.addColorStop(0.82, `${hot}${(0.36 * fade * alphaK).toFixed(3)})`);
      g.addColorStop(1, `${hot}0)`);
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, W, H);
    }
  }
}

function frame(ts) {
  raf = requestAnimationFrame(frame);
  if (ts - last < 28) return; // ~35 кадров в секунду: фону этого хватает, батарея цела
  const dt = Math.min(0.08, (ts - last) / 1000);
  last = ts;
  t += dt;
  level += (target - level) * (1 - Math.exp(-dt * (target > level ? 3.2 : 1.1)));
  pulse *= Math.exp(-dt * 3.6);
  draw();
}

function run(on) {
  if (reduce) { draw(); return; }
  if (on && !raf) { last = 0; raf = requestAnimationFrame(frame); }
  else if (!on && raf) { cancelAnimationFrame(raf); raf = 0; }
}

export function initAurora() {
  main = document.getElementById('main');
  cv = document.getElementById('aurora-cv');
  if (!main || !cv) return;
  ctx = cv.getContext('2d');
  reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  resize();
  new ResizeObserver(resize).observe(main);
  document.addEventListener('visibilitychange', () => run(!document.hidden));
  new MutationObserver(() => draw()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  run(true);
}

/** Пустой экран (приветствие) или открытый чат. */
export function auroraIdle(on) {
  mode = on ? 'empty' : 'chat';
  retarget();
  if (reduce) { level = target; draw(); }
}

/** Отправка: круг расходится от кнопки, свет поднимается и остаётся поднятым, пока идёт ответ. */
export function waveStart() {
  busy = true;
  retarget();
  if (!main) return;
  const btn = document.getElementById('send-btn');
  const m = main.getBoundingClientRect();
  const b = btn ? btn.getBoundingClientRect() : { left: m.left + m.width / 2, top: m.bottom - 30, width: 0, height: 0 };
  bloom = { t0: performance.now(), dur: 1500, x: ((b.left + b.width / 2 - m.left) / m.width) * W, y: ((b.top + b.height / 2 - m.top) / m.height) * H };
  pulse = Math.max(pulse, 0.6);
  if (reduce) { level = target; draw(); }
}

/** Свет оседает до тихого сияния. */
export function waveEnd() {
  busy = false;
  retarget();
  if (reduce) { level = target; draw(); }
}

/** Новый кусок ответа или нажатая клавиша: короткий толчок света. */
export function auroraPulse(power = 0.25) {
  pulse = Math.min(1, pulse + power);
}
