// Воркер для Core: тяжёлые вычисления модели идут в отдельном потоке, интерфейс не подвисает.
import './core.diag.js';
import { WebWorkerMLCEngineHandler } from '@mlc-ai/web-llm';
import { isPhoneGpu, shrinkPrefill, watchSteps, PHONE_CHUNK } from './core.chunk.js';

const handler = new WebWorkerMLCEngineHandler();

// видеокарту спрашиваем один раз; без ответа считаем по строке браузера
const phone = (async () => {
  let vendor = '';
  try { vendor = ((await navigator.gpu.requestAdapter()).info || {}).vendor || ''; } catch { /* нет WebGPU */ }
  return isPhoneGpu(navigator.userAgent, vendor);
})();

self.onmessage = async (msg) => {
  // перед каждым запросом: после загрузки модели порция снова заводская
  if (await phone) {
    if (shrinkPrefill(handler.engine)) console.warn(`телефон: вопрос читается порциями по ${PHONE_CHUNK}`);
    watchSteps(handler.engine, (line) => console.warn(line));
  }
  handler.onmessage(msg);
};
