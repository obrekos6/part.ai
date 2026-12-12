// Загрузчик формата PMB1 (см. model/pm/pmb.py). Веса остаются int8 — это просто «окна» в скачанный буфер.

export function parsePMB(buf) {
  const u8 = new Uint8Array(buf);
  if (String.fromCharCode(u8[0], u8[1], u8[2], u8[3]) !== 'PMB1') throw new Error('Это не файл модели PMB1');
  const hl = new DataView(buf).getUint32(4, true);
  const header = JSON.parse(new TextDecoder('utf-8').decode(u8.subarray(8, 8 + hl)));
  const base = 8 + hl;
  const tensors = {};
  for (const t of header.tensors) {
    const rows = t.shape.length === 2 ? t.shape[0] : 1;
    const cols = t.shape.length === 2 ? t.shape[1] : t.shape[0];
    if (t.dtype === 'q8') {
      tensors[t.name] = {
        rows, cols,
        q: new Int8Array(buf, base + t.offset, rows * cols),
        s: new Float32Array(buf, base + t.scale_offset, rows),
      };
    } else {
      tensors[t.name] = { rows, cols, f: new Float32Array(buf, base + t.offset, rows * cols) };
    }
  }
  return { header, tensors };
}
