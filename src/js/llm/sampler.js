// Выбор следующего токена: температура, top-k, top-p, штраф за повторы. Детерминирован при заданном seed.

export function makeRng(seed = 0x9e3779b9) {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * @param logits Float32Array (будет изменён!)
 * @param opts {temperature, topK, topP, repeatPenalty}
 * @param recent массив недавно выданных id (для штрафа)
 * @param banned Uint8Array флагов «запрещённых» токенов
 */
export function sampleToken(logits, opts, recent, banned, rng) {
  const V = logits.length;
  const { temperature = 0.8, topK = 50, topP = 0.95, repeatPenalty = 1.1 } = opts;

  if (repeatPenalty !== 1 && recent.length) {
    for (const id of recent) {
      const l = logits[id];
      logits[id] = l > 0 ? l / repeatPenalty : l * repeatPenalty;
    }
  }
  for (let i = 0; i < V; i++) if (banned[i]) logits[i] = -Infinity;

  if (temperature <= 0) {
    let best = 0;
    for (let i = 1; i < V; i++) if (logits[i] > logits[best]) best = i;
    return best;
  }

  // кандидаты: top-k по логитам
  const k = Math.min(topK > 0 ? topK : V, V);
  const idx = new Int32Array(V);
  for (let i = 0; i < V; i++) idx[i] = i;
  const arr = Array.from(idx).sort((a, b) => logits[b] - logits[a]).slice(0, k);

  const max = logits[arr[0]];
  const probs = new Float64Array(arr.length);
  let sum = 0;
  for (let i = 0; i < arr.length; i++) {
    const p = Math.exp((logits[arr[i]] - max) / temperature);
    probs[i] = p;
    sum += p;
  }
  // top-p
  let cut = arr.length;
  if (topP < 1) {
    let cum = 0;
    for (let i = 0; i < arr.length; i++) {
      cum += probs[i] / sum;
      if (cum >= topP) { cut = i + 1; break; }
    }
  }
  let tot = 0;
  for (let i = 0; i < cut; i++) tot += probs[i];
  let r = rng() * tot;
  for (let i = 0; i < cut; i++) {
    r -= probs[i];
    if (r <= 0) return arr[i];
  }
  return arr[cut - 1];
}
