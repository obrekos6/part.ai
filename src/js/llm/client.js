// Клиент на главном потоке: общается с воркером (worker.js).
//
//   const c = new LocalModelClient();
//   const info = await c.load(entry, (p) => ...);      // entry — запись из models.json
//   await c.chat(messages, opts, (ev) => ...);          // ev: {type:'think'|'text', text}
//   c.stop();

export class LocalModelClient {
  constructor() {
    this.worker = null;
    this.seq = 0;
    this.handlers = new Map();
    this.loadedId = null;
  }

  _ensure() {
    if (this.worker) return;
    this.worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => {
      const h = this.handlers.get(e.data.reqId);
      if (h) h(e.data);
    };
    this.worker.onerror = (e) => {
      const err = new Error(e.message || 'не удалось запустить воркер модели');
      for (const h of [...this.handlers.values()]) h({ type: 'error', message: err.message });
      this.worker = null;
      this.loadedId = null;
    };
  }

  _request(msg, onMessage) {
    this._ensure();
    const reqId = ++this.seq;
    return new Promise((resolve, reject) => {
      this.handlers.set(reqId, (m) => {
        if (m.type === 'error') { this.handlers.delete(reqId); reject(new Error(m.message)); return; }
        const fin = onMessage(m);
        if (fin !== undefined) { this.handlers.delete(reqId); resolve(fin); }
      });
      this.worker.postMessage({ ...msg, reqId });
    });
  }

  /** entry: {id, file, bytes, sha256}; baseUrl — откуда брать файл (по умолчанию — страница). */
  load(entry, onProgress = () => {}, baseUrl = location.href) {
    const url = new URL(entry.file, baseUrl).href;
    return this._request({ type: 'load', url, bytes: entry.bytes, sha: entry.sha256, encoding: entry.encoding }, (m) => {
      if (m.type === 'progress') { onProgress(m); return undefined; }
      if (m.type === 'ready') { this.loadedId = entry.id; return { ...m.info, fromCache: !!m.fromCache }; }
      return undefined;
    });
  }

  chat(messages, opts, onEvent) {
    return this._request({ type: 'chat', messages, opts }, (m) => {
      if (m.type === 'think' || m.type === 'text') { onEvent(m); return undefined; }
      if (m.type === 'done') return { stats: m.stats, stopped: !!m.stopped };
      return undefined;
    });
  }

  stop() {
    if (this.worker) this.worker.postMessage({ type: 'stop' });
  }
}
