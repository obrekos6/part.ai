// Диагностика фонового потока: почему пропала видеокарта. Подключается до web-llm, чтобы поймать и его сообщения.
const channel = new BroadcastChannel('part-ai-diag');
const say = (text) => channel.postMessage(String(text).slice(0, 600));
const describe = (x) => (x && x.message ? `${x.name}: ${x.message}` : String(x));

for (const level of ['error', 'warn']) {
  const original = console[level].bind(console);
  console[level] = (...args) => { say(`${level}: ${args.map(describe).join(' ')}`); original(...args); };
}

if (self.GPUAdapter) {
  const request = self.GPUAdapter.prototype.requestDevice;
  self.GPUAdapter.prototype.requestDevice = async function requestDevice(...args) {
    const info = this.info || {};
    say(`видеокарта: ${info.vendor} ${info.architecture} ${info.description || ''}, f16: ${this.features.has('shader-f16')}`);
    const device = await request.apply(this, args);
    device.lost.then((lost) => say(`видеокарта потеряна: ${lost.reason || 'без кода'} — ${lost.message}`));
    device.addEventListener('uncapturederror', (e) => say(`ошибка видеокарты: ${e.error.message}`));
    return device;
  };
}

self.addEventListener('error', (e) => say(`сбой потока: ${e.message}`));
self.addEventListener('unhandledrejection', (e) => say(`сбой: ${describe(e.reason)}`));
