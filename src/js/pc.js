// Модель на компьютере-сервере: на устройстве ничего не скачивается и не считается.

let current = null;

/** Есть ли сервер с моделью рядом. На обычном хостинге (без сервера) вернёт false. */
export async function pcAvailable() {
  try {
    const res = await fetch('/__pc/status', { signal: AbortSignal.timeout(2500) });
    return res.ok && (await res.json()).ok === true;
  } catch {
    return false;
  }
}

export const pcStop = () => { if (current) current.abort(); };

export async function pcGenerate(messages, { temperature, topP }, onEvent) {
  current = new AbortController();
  const { signal } = current;
  let tps = null;
  try {
    const res = await fetch('/__pc/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages, temperature, topP }),
      signal,
    });
    if (!res.ok) throw new Error(`код ${res.status}`);
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        const data = JSON.parse(line);
        if (data.error) throw new Error(data.error);
        if (data.message && data.message.content) onEvent({ type: 'text', text: data.message.content });
        if (data.done && data.eval_duration) tps = data.eval_count / (data.eval_duration / 1e9);
      }
    }
  } catch (err) {
    if (signal.aborted) return { stopped: true, stats: { tokensPerSec: tps } };
    throw new Error(`Компьютер с моделью не отвечает (${err.message || err}). Нажмите «Повторить» или выберите модель для скачивания.`);
  }
  return { stopped: false, stats: { tokensPerSec: tps } };
}
