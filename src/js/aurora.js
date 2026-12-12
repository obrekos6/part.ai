// Фоновое свечение: спокойное внизу на пустом экране и «волна» с вращением оттенка сверху при первом ответе в чате.
const WAVE_MS = 3600;
let main = null;
let t0 = 0;
let timer = 0;

export function initAurora() {
  main = document.getElementById('main');
}

/** Пустой экран приветствия: тихое свечение снизу. */
export function auroraIdle(on) {
  if (main) main.classList.toggle('aur-idle', !!on);
}

/** Запуск волны: оттенок делает полный круг; если ответ дольше — волна остаётся, пока он идёт. */
export function waveStart() {
  if (!main) return;
  clearTimeout(timer);
  main.classList.remove('aur-wave');
  void main.offsetWidth; // перезапуск анимации
  main.classList.add('aur-wave');
  document.body.classList.add('wave');
  t0 = performance.now();
}

/** Конец ответа: волна гаснет, но не раньше, чем доиграет круг оттенков. */
export function waveEnd() {
  if (!main) return;
  clearTimeout(timer);
  const left = Math.max(0, WAVE_MS - (performance.now() - t0));
  timer = setTimeout(() => {
    main.classList.remove('aur-wave');
    document.body.classList.remove('wave');
  }, left);
}
