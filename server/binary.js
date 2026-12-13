// Двоичный код переводит программа, а не модель: модель путается в байтах и выдумывает.

/** Блоки (разделены пустой строкой) из байтов по 8 бит → строки текста UTF-8. null, если это не двоичный текст. */
export function decodeBinary(source) {
  const runs = String(source).match(/(?<![\p{L}\d])[01]{8}(?:[\s,]*[01]{8})*(?![\p{L}\d])/gu);
  if (!runs) return null;
  const out = [];
  for (const block of runs.flatMap((run) => run.split(/\n[ \t]*\n/))) {
    const bytes = block.match(/[01]{8}/g);
    if (!bytes) continue;
    try {
      out.push(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes, (b) => parseInt(b, 2))));
    } catch {
      return null;
    }
  }
  // один байт — скорее число из вопроса, чем зашифрованный текст
  return out.join('').length > 1 ? out : null;
}

export const binaryAnswer = (parts) => (parts.length === 1 ? `Перевод: ${parts[0]}` : parts.map((p, i) => `${i + 1}. ${p}`).join('\n'));

/** Просят перевести или прочитать — только тогда разбираем двоичный код сами. */
export const asksDecode = (text) => /перевед|переведи|расшифр|декод|раскодир|двоичн|бинарн|что (тут|здесь|там) (написано|зашифровано)|прочитай|прочти/i.test(text);
