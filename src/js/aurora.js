// Живой свет. Виден только когда что-то происходит, в покое его нет:
//  • набор текста — спокойное свечение, без рывков на каждую клавишу;
//  • отправка первого сообщения — цвета перетекают друг в друга: на телефоне занавесом сверху, на компьютере вокруг поля;
//  • пока модель думает — от поля ввода мягко расходятся волны;
//  • пока идёт ответ — каждый новый кусок текста подталкивает свет (пульс);
//  • когда всё готово — свет медленно оседает и гаснет.
// На компьютере свет живёт вокруг поля ввода, на телефоне поднимается снизу.
// Рисуем на маленьком canvas (1/3 размера) и размываем CSS: получается мягкий градиент без полос.
const PAL = [
  { h: 262, s: 92, l: 58, a: 0.95, sp: 0.11, ax: 0.38, ay: 0.05, w: 0.62 }, // фиолетовый — цвет точки логотипа
  { h: 242, s: 90, l: 60, a: 0.8, sp: 0.083, ax: 0.44, ay: 0.07, w: 0.58 }, // индиго
  { h: 286, s: 84, l: 62, a: 0.72, sp: 0.137, ax: 0.34, ay: 0.06, w: 0.5 }, // орхидея
  { h: 214, s: 96, l: 62, a: 0.5, sp: 0.061, ax: 0.5, ay: 0.09, w: 0.46 }, // холодный синий акцент
  { h: 320, s: 82, l: 66, a: 0.42, sp: 0.097, ax: 0.4, ay: 0.08, w: 0.4 }, // тёплая роза у горизонта
];

const PAD = 40; // насколько canvas выступает за края (см. .aurora canvas)
const K = 1 / 3;
const TYPING_MS = 1400; // столько свет держится после последнего нажатия

const desktop = window.matchMedia('(min-width: 900px)');

let main = null;
let composer = null;
let cv = null;
let ctx = null;
let W = 0;
let H = 0;
let raf = 0;
let last = 0;
let t = 0;
let state = 'idle'; // idle | think | answer
let typedAt = -Infinity;
let level = 0; // насколько высоко поднят свет
let vis = 0; // насколько он виден
let pulse = 0;
let waves = 0;
let waveClock = 0;
let bloom = null;
let curtain = null; // занавес первого сообщения: {t0}
let energy = 0; // сглаженные толчки от ответа
let box = null; // поле ввода в координатах canvas; догоняет настоящее плавно
let reduce = false;

const ease = (from, to, up, down, dt) => from + (to - from) * (1 - Math.exp(-dt * (to > from ? up : down)));

function goal() {
  if (state === 'think') return 0.68;
  if (state === 'answer') return 0.55;
  return performance.now() - typedAt < TYPING_MS ? 0.4 : 0;
}

// занавес: проявляется, держится и гаснет; цвета за это время проходят от синего до фиолетового
const RISE = 1.2;
const HOLD = 3.1;
const FADE = 1.7;
const HUES = [[0, 222], [0.17, 196], [0.33, 142], [0.48, 78], [0.6, 42], [0.72, -28], [0.86, -88], [1, -128]];
const smooth = (x) => { const v = Math.max(0, Math.min(1, x)); return v * v * (3 - 2 * v); };

function hueAt(p) {
  const v = Math.max(0, Math.min(1, p));
  let i = 1;
  while (i < HUES.length - 1 && HUES[i][0] < v) i++;
  const [a, ha] = HUES[i - 1];
  const [b, hb] = HUES[i];
  return (ha + (hb - ha) * ((v - a) / (b - a)) + 360) % 360;
}

function curtainNow(now) {
  if (!curtain) return null;
  const s = (now - curtain.t0) / 1000;
  if (s >= HOLD + FADE) { curtain = null; return null; }
  return { s, alpha: smooth(s / RISE) * (1 - smooth((s - HOLD) / FADE)), p: s / (HOLD + FADE * 0.6) };
}

/** Телефон: занавес света сверху. Новый цвет приходит слева, поэтому столбцы чуть разных оттенков. */
function drawCurtain(c) {
  const depth = H * (0.42 + 0.24 * smooth(c.s / (RISE * 1.4)));
  const n = 6;
  for (let i = 0; i <= n; i++) {
    const hue = hueAt(c.p + (1 - i / n) * 0.16 - 0.08);
    const x = W * (i / n) + W * 0.05 * Math.sin(t * 0.9 + i * 1.7);
    const long = depth * (0.82 + 0.18 * Math.sin(t * 1.1 + i * 2.3));
    const r = W * 0.34;
    ctx.save();
    ctx.translate(x, 0);
    ctx.scale(1, long / r);
    const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
    const col = (al) => `hsla(${hue},72%,46%,${al})`;
    g.addColorStop(0, col(0.82 * c.alpha));
    g.addColorStop(0.45, col(0.5 * c.alpha));
    g.addColorStop(0.75, col(0.16 * c.alpha));
    g.addColorStop(1, col(0));
    ctx.fillStyle = g;
    ctx.fillRect(-r, 0, r * 2, r);
    ctx.restore();
  }
}

function measure() {
  const m = main.getBoundingClientRect();
  W = Math.max(40, Math.round((m.width + PAD * 2) * K));
  H = Math.max(40, Math.round((m.height + PAD * 2) * K));
  if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
  return m;
}

function inputBox(m) {
  const c = composer.getBoundingClientRect();
  return { cx: (c.left + c.width / 2 - m.left + PAD) * K, cy: (c.top + c.height / 2 - m.top + PAD) * K, w: c.width * K, h: c.height * K };
}

/** Мягкое пятно света, растянутое в горизонтальный овал. */
function blob(p, x, y, r, a, hue, sx, sy) {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(sx, sy);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, r);
  const c = (al) => `hsla(${hue},${p.s}%,${p.l}%,${al})`;
  g.addColorStop(0, c(a));
  g.addColorStop(0.32, c(a * 0.55));
  g.addColorStop(0.66, c(a * 0.16));
  g.addColorStop(1, c(0));
  ctx.fillStyle = g;
  ctx.fillRect(-W * 3, -H * 3, W * 6, H * 6);
  ctx.restore();
}

function drawGlow(shown, shift, lift = 0) {
  const lv = Math.max(0, Math.min(1.25, Math.max(level, lift) + energy * 0.3));
  const near = desktop.matches;
  for (let i = 0; i < PAL.length; i++) {
    const p = PAL[i];
    const ph = t * p.sp * 6.283 + i * 1.9;
    const drift = p.ax * Math.sin(ph) + 0.1 * Math.sin(ph * 2.3 + i);
    const a = p.a * 0.85 * Math.min(1, 0.1 + lv * 0.95) * shown;
    // во время занавеса свет вокруг поля на компьютере проходит те же цвета
    const own = p.h + Math.sin(t * 0.07 + i) * 10;
    const hue = shift === null ? own : hueAt(shift + i * 0.05);
    if (near) {
      // вокруг поля ввода: пятна плавают вдоль него, чуть выше и чуть ниже
      const x = box.cx + box.w * drift;
      const y = box.cy + (i % 2 ? 1 : -1) * box.h * (0.25 + 0.25 * lv) + box.h * 0.3 * Math.cos(ph * 1.4);
      const r = box.w * p.w * (0.2 + 0.2 * lv + 0.06 * energy);
      blob(p, x, y, r, a * 0.8, hue, 1.55, 0.6);
    } else {
      const rise = 0.05 + 0.34 * lv + (i % 2 ? 0.03 : -0.02);
      const x = W * (0.5 + drift);
      const y = H * (1.04 - rise) + H * p.ay * Math.cos(ph * 1.4);
      const r = W * p.w * (0.5 + 0.42 * lv + 0.1 * energy);
      blob(p, x, y, r, a, hue, 1.55, 0.72);
    }
  }
}

/** Кольцо света: прозрачное → цвет → прозрачное. */
function ring(x, y, r, alpha, hue, sx) {
  if (r <= 0 || alpha <= 0.004) return;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(sx, 1);
  const g = ctx.createRadialGradient(0, 0, r * 0.55, 0, 0, r);
  const c = (al) => `hsla(${hue},95%,66%,${al})`;
  g.addColorStop(0, c(0));
  g.addColorStop(0.82, c(alpha.toFixed(3)));
  g.addColorStop(1, c(0));
  ctx.fillStyle = g;
  ctx.fillRect(-W * 3, -H * 3, W * 6, H * 6);
  ctx.restore();
}

function drawWaves() {
  if (waves < 0.005) return;
  const near = desktop.matches;
  const x = near ? box.cx : W / 2;
  const y = near ? box.cy : H;
  const max = near ? box.h * 4 : H * 0.55;
  for (let i = 0; i < 3; i++) {
    const ph = (waveClock * 0.36 + i / 3) % 1;
    ring(x, y, 8 + max * ph, waves * 0.34 * Math.sin(Math.PI * ph), PAL[i].h, near ? 2.4 : 1.5);
  }
}

/** Отправка первого сообщения: круг расходится от кнопки. */
function drawBloom(now) {
  if (!bloom) return;
  const p = (now - bloom.t0) / bloom.dur;
  if (p >= 1) { bloom = null; return; }
  const e = 1 - Math.pow(1 - p, 3);
  ring(bloom.x, bloom.y, Math.max(W, H) * 1.05 * e + 8, 0.36 * Math.pow(1 - p, 1.6), 266, 1);
}

function draw(now) {
  ctx.clearRect(0, 0, W, H);
  ctx.globalCompositeOperation = 'lighter';
  const c = curtainNow(now);
  if (c && desktop.matches) {
    drawGlow(Math.max(vis, c.alpha), c.p, 0.75 * c.alpha); // ответ мог уже прийти, а перелив всё равно яркий
    drawBloom(now);
    return;
  }
  // на телефоне, пока виден занавес, нижний свет уступает ему место
  const shown = vis * (1 - (c ? c.alpha : 0));
  if (shown > 0.003) {
    drawGlow(shown, null);
    drawWaves();
  }
  if (c) {
    ctx.globalCompositeOperation = 'source-over';
    drawCurtain(c);
  }
}

function frame(ts) {
  raf = 0;
  const dt = Math.min(0.08, (ts - (last || ts - 16)) / 1000);
  last = ts;
  const to = goal();
  const m = measure();
  const real = inputBox(m);
  // поле ввода переезжает из центра вниз — свет не прыгает, а перетекает следом
  if (!box || vis < 0.01) box = real;
  else for (const k of ['cx', 'cy', 'w', 'h']) box[k] = ease(box[k], real[k], 14, 14, dt);
  if (!reduce) {
    t += dt;
    waveClock += dt;
    pulse *= Math.exp(-dt * 2.2);
    energy = ease(energy, pulse, 3.5, 2.5, dt);
  }
  if (to) level = ease(level, to, 1.8, 1.0, dt);
  vis = ease(vis, to ? 1 : 0, 2.2, 1.4, dt);
  waves = ease(waves, state === 'think' && !reduce ? 1 : 0, 1.6, 2.2, dt);
  draw(performance.now());
  if (to || vis > 0.003 || bloom || curtain) raf = requestAnimationFrame(frame);
  else {
    vis = 0; level = 0; pulse = 0; energy = 0; waves = 0;
    ctx.clearRect(0, 0, W, H);
  }
}

function wake() {
  if (raf || !ctx || document.hidden) return;
  last = 0;
  raf = requestAnimationFrame(frame);
}

export function initAurora() {
  main = document.getElementById('main');
  composer = document.getElementById('chat-form');
  cv = document.getElementById('aurora-cv');
  if (!main || !composer || !cv) return;
  ctx = cv.getContext('2d');
  reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  new ResizeObserver(() => wake()).observe(main);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) { cancelAnimationFrame(raf); raf = 0; }
    else wake();
  });
}

/** Что делает модель: 'think' — думает, 'answer' — пишет ответ, 'idle' — ничего. */
export function auroraState(next) {
  state = next;
  wake();
}

/** Человек печатает: свет проявляется и держится, без толчков на каждую клавишу. */
export function auroraType() {
  typedAt = performance.now();
  wake();
}

/** Новый кусок ответа: мягко подталкивает свет. */
export function auroraPulse(power = 0.25) {
  pulse = Math.min(1, pulse + power);
  wake();
}

/** Отправка первого сообщения: запускает перелив цветов; на компьютере ещё и круг из кнопки. */
export function waveStart() {
  if (!ctx || reduce) return;
  const m = measure();
  const b = (document.getElementById('send-btn') || composer).getBoundingClientRect();
  curtain = { t0: performance.now() };
  if (desktop.matches) bloom = { t0: performance.now(), dur: 1900, x: (b.left + b.width / 2 - m.left + PAD) * K, y: (b.top + b.height / 2 - m.top + PAD) * K };
  wake();
}
