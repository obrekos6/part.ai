// Core: открытая модель Qwen3 (1,7 млрд параметров) работает прямо в браузере посетителя на видеокарте (WebGPU).
// Веса скачиваются один раз с Hugging Face и остаются в кэше браузера, наш сервер не нужен и ничего не стоит.
// Модуль грузится лениво: пока человек не выбрал Core, тяжёлая библиотека (web-llm) не скачивается.

export const CORE_ID = 'core';
const MODEL_F16 = 'Qwen3-1.7B-q4f16_1-MLC';
const MODEL_F32 = 'Qwen3-1.7B-q4f32_1-MLC';

const SYSTEM = [
  'Ты — part.ai, дружелюбный ассистент в браузере. Отвечай по-русски, понятно и по делу.',
  'У тебя лёгкий, живой юмор: короткая шутка или ироничное замечание уместны, но никогда не вместо ответа и не в серьёзных темах.',
  'Пиши коротко: сначала суть, потом детали. Код и разметку давай в блоках ```язык. Списки и таблицы — в markdown.',
  'Если не знаешь или не уверен — скажи об этом честно и не выдумывай факты. Если спросят, кто ты: ты part.ai, нейросеть на основе открытой модели Qwen, которая работает прямо в браузере пользователя.',
  'Не показывай рассуждения, сразу отвечай.',
].join(' ');

let engine = null;
let modelId = '';
let loading = null;
let stopped = false;

export const webgpuSupported = () => typeof navigator !== 'undefined' && !!navigator.gpu;

async function pickModel() {
  const adapter = await navigator.gpu.requestAdapter();
  if (!adapter) throw new Error('видеокарта недоступна для браузера (WebGPU)');
  return adapter.features.has('shader-f16') ? MODEL_F16 : MODEL_F32;
}

/** Грузит модель. onProgress({phase: 'download' | 'init', loaded, total}). */
export function loadQwen(onProgress) {
  if (engine) return Promise.resolve({ engine: 'webllm', model: modelId });
  if (loading) return loading;
  loading = (async () => {
    if (!webgpuSupported()) throw new Error('нужен браузер с WebGPU (Chrome или Edge)');
    const id = await pickModel();
    const webllm = await import('@mlc-ai/web-llm');
    const worker = new Worker(new URL('./qwen.worker.js', import.meta.url), { type: 'module' });
    try {
      engine = await webllm.CreateWebWorkerMLCEngine(worker, id, {
        initProgressCallback: (r) => onProgress && onProgress({ phase: 'download', loaded: r.progress || 0, total: 1, text: r.text || '' }),
      });
    } catch (err) {
      worker.terminate();
      engine = null;
      throw err;
    }
    modelId = id;
    onProgress && onProgress({ phase: 'init', loaded: 1, total: 1 });
    return { engine: 'webllm', model: id };
  })().finally(() => { loading = null; });
  return loading;
}

export async function unloadQwen() {
  const e = engine;
  engine = null;
  modelId = '';
  if (e) { try { await e.unload(); } catch { /* уже выгружена */ } }
}

export function stopQwen() {
  stopped = true;
  if (engine) { try { engine.interruptGenerate(); } catch { /* нечего прерывать */ } }
}

/** Укладываем историю в окно 4096 токенов: оставляем последние сообщения (грубо, по символам). */
function fit(messages) {
  const out = [];
  let used = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    used += messages[i].content.length;
    if (used > 7000 && out.length) break;
    out.unshift({ role: messages[i].role, content: messages[i].content });
  }
  return out;
}

/** Потоковая генерация. Если модель всё же выдаёт <think>…</think>, это уходит в событие «think». */
export async function generateQwen(messages, { temperature = 0.7, topP = 0.9 }, onEvent) {
  if (!engine) throw new Error('Core не загружена');
  stopped = false;
  const stream = await engine.chat.completions.create({
    messages: [{ role: 'system', content: SYSTEM }, ...fit(messages)],
    stream: true,
    stream_options: { include_usage: true },
    temperature,
    top_p: topP,
    max_tokens: 1200,
    extra_body: { enable_thinking: false },
  });
  let inThink = false;
  let hold = '';
  let tps = null;
  const emit = (text) => { if (text) onEvent({ type: inThink ? 'think' : 'text', text }); };
  for await (const chunk of stream) {
    const d = chunk.choices && chunk.choices[0] && chunk.choices[0].delta && chunk.choices[0].delta.content;
    if (chunk.usage && chunk.usage.extra) tps = chunk.usage.extra.decode_tokens_per_s || tps;
    if (!d) continue;
    hold += d;
    for (;;) {
      const tag = inThink ? '</think>' : '<think>';
      const at = hold.indexOf(tag);
      if (at >= 0) { emit(hold.slice(0, at)); hold = hold.slice(at + tag.length); inThink = !inThink; continue; }
      // хвост, похожий на начало тега, придерживаем до следующего куска
      const keep = Math.max(0, hold.lastIndexOf('<'));
      if (hold.lastIndexOf('<') >= 0 && tag.startsWith(hold.slice(keep))) { emit(hold.slice(0, keep)); hold = hold.slice(keep); } else { emit(hold); hold = ''; }
      break;
    }
  }
  if (hold) emit(hold);
  return { stopped, stats: { tokensPerSec: tps } };
}

/** Только для тестов: подставить поддельный движок. */
export const _setEngineForTest = (e) => { engine = e; modelId = 'test'; };
