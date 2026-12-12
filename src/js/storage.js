// Безопасное хранилище: localStorage может быть недоступен (песочница, приватный режим, запрет cookies).
// Тогда всё работает в памяти до закрытия вкладки — сайт не падает.

const mem = new Map();
let usable = null;

function canUse() {
  if (usable !== null) return usable;
  try {
    const k = '__part_ai_probe__';
    localStorage.setItem(k, '1');
    localStorage.removeItem(k);
    usable = true;
  } catch {
    usable = false;
  }
  return usable;
}

export const storage = {
  get(key, fallback = null) {
    try {
      if (canUse()) {
        const v = localStorage.getItem(key);
        if (v !== null) return v;
      }
    } catch { /* ниже — память */ }
    return mem.has(key) ? mem.get(key) : fallback;
  },
  set(key, value) {
    const s = String(value);
    mem.set(key, s);
    try { if (canUse()) localStorage.setItem(key, s); } catch { /* квота — не беда */ }
  },
  remove(key) {
    mem.delete(key);
    try { if (canUse()) localStorage.removeItem(key); } catch { /* ok */ }
  },
  getJSON(key, fallback = null) {
    const raw = storage.get(key, null);
    if (raw === null) return fallback;
    try { return JSON.parse(raw); } catch { return fallback; }
  },
  setJSON(key, value) {
    try { storage.set(key, JSON.stringify(value)); } catch { /* ok */ }
  },
};
