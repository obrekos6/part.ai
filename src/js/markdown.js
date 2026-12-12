// Разбор ответа модели: блоки кода (в том числе ещё не закрытые во время печати) и Markdown-текст.
import { esc } from './ui-kit.js';
import { renderMath } from './math.js';

const NUL = String.fromCharCode(0);
const FENCE = /^ {0,3}```([\w+#.-]*)(?::([^\n`]+))?[ \t]*$/;

const EXT = { javascript: 'js', typescript: 'ts', python: 'py', html: 'html', htm: 'html', css: 'css', json: 'json', bash: 'sh', shell: 'sh', sh: 'sh', sql: 'sql', markdown: 'md', md: 'md', 'c++': 'cpp', csharp: 'cs', rust: 'rs', yaml: 'yml' };

/** Делит текст на куски: {type:'text'|'code', ...}. Незакрытый блок в конце помечается closed:false. */
export function splitBlocks(text) {
  const lines = String(text).split('\n');
  const out = [];
  const counts = {};
  let buf = [];
  let code = null;
  const flushText = () => {
    const t = buf.join('\n');
    if (t.trim()) out.push({ type: 'text', content: t });
    buf = [];
  };
  for (const line of lines) {
    if (!code) {
      const m = FENCE.exec(line);
      if (m) {
        flushText();
        const lang = (m[1] || '').toLowerCase();
        let file = (m[2] || '').trim();
        if (!file) {
          const ext = EXT[lang] || lang || 'txt';
          counts[ext] = (counts[ext] || 0) + 1;
          file = counts[ext] === 1 ? `code.${ext}` : `code-${counts[ext]}.${ext}`;
        }
        code = { type: 'code', lang, file, lines: [], closed: false };
      } else buf.push(line);
    } else if (/^ {0,3}```\s*$/.test(line)) {
      code.closed = true;
      out.push({ type: 'code', lang: code.lang, file: code.file, code: code.lines.join('\n'), closed: true });
      code = null;
    } else if (/^\**(Сделал|Исправил):/.test(line) && /<\/html>\s*$/i.test(code.lines.join('\n'))) {
      // модель забыла закрыть блок: страница уже кончилась, дальше идёт обычный текст
      out.push({ type: 'code', lang: code.lang, file: code.file, code: code.lines.join('\n').trimEnd(), closed: true });
      code = null;
      buf.push(line);
    } else code.lines.push(line);
  }
  if (code) out.push({ type: 'code', lang: code.lang, file: code.file, code: code.lines.join('\n'), closed: false });
  else flushText();
  return out;
}

/* ------------------------------------------------------------------ строчная разметка */
export function inline(src) {
  const spans = [];
  const keep = (html) => { spans.push(html); return NUL + (spans.length - 1) + NUL; };
  // код и формулы прячем до разметки: внутри них «*» и «_» значат другое
  const raw = String(src)
    .replace(/`([^`\n]+)`/g, (_, c) => keep(`<code>${esc(c)}</code>`))
    .replace(/\\\((.+?)\\\)|\$\$(.+?)\$\$/g, (_, a, b) => keep(renderMath(a ?? b)))
    // одиночные $…$ считаем формулой, только если это похоже на неё: «$5 и $10» остаются деньгами
    .replace(/\$([^$\n]+?)\$/g, (all, f) => (/[\\^_=]/.test(f) || /^\s*[A-Za-z]{1,3}\s*$/.test(f) ? keep(renderMath(f)) : all));
  let s = esc(raw);
  s = s.replace(/\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g, '$1<a href="$2" target="_blank" rel="noopener noreferrer">$2</a>');
  s = s.replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*?[^\s*])\*(?![*\w])/g, '$1<em>$2</em>');
  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
  return s.replace(new RegExp(`${NUL}(\\d+)${NUL}`, 'g'), (_, i) => spans[+i]);
}

/* ------------------------------------------------------------------ блоки */
const isTableSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l) && l.includes('-');
const splitRow = (l) => l.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const LIST = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

function renderList(lines, i) {
  // собирает вложенный список начиная с lines[i]; возвращает [html, следующий индекс]
  const first = LIST.exec(lines[i]);
  const baseIndent = first[1].length;
  const ordered = /\d/.test(first[2]);
  let html = '';
  let j = i;
  while (j < lines.length) {
    const m = LIST.exec(lines[j]);
    if (!m) break;
    const indent = m[1].length;
    if (indent < baseIndent) break;
    if (indent > baseIndent) {
      // вложенный список — приклеиваем к предыдущему пункту
      const [sub, next] = renderList(lines, j);
      html = html.replace(/<\/li>$/, sub + '</li>');
      j = next;
      continue;
    }
    if (/\d/.test(m[2]) !== ordered) break;
    let text = m[3];
    let cls = '';
    const task = /^\[([ xX])\]\s+(.*)$/.exec(text);
    if (task) { cls = ' class="task"'; text = `<input type="checkbox" disabled${task[1] !== ' ' ? ' checked' : ''}> ${inline(task[2])}`; } else text = inline(text);
    html += `<li${cls}>${text}</li>`;
    j++;
  }
  const tag = ordered ? 'ol' : 'ul';
  const start = ordered && +/\d+/.exec(first[2])[0] !== 1 ? ` start="${+/\d+/.exec(first[2])[0]}"` : '';
  return [`<${tag}${start}>${html}</${tag}>`, j];
}

/** Markdown-текст (без блоков кода) → безопасный HTML. */
export function renderMarkdown(text) {
  const lines = String(text).replace(/\r/g, '').split('\n');
  let html = '';
  let i = 0;
  let para = [];
  const flushPara = () => {
    if (para.length) html += `<p>${para.map(inline).join('<br>')}</p>`;
    para = [];
  };
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { flushPara(); i++; continue; }
    let m;
    if ((m = /^\s*(\$\$|\\\[)(.*)$/.exec(line))) {
      // формула отдельной строкой; пока ответ печатается, закрывающего знака может ещё не быть
      const close = m[1] === '$$' ? '$$' : '\\]';
      let rest = m[2];
      const body = [];
      i++;
      while (!rest.includes(close)) {
        body.push(rest);
        if (i >= lines.length) { rest = ''; break; }
        rest = lines[i++];
      }
      const at = rest.indexOf(close);
      body.push(at < 0 ? rest : rest.slice(0, at));
      flushPara();
      html += `<div class="math-block">${renderMath(body.join(' '))}</div>`;
      if (at >= 0 && rest.slice(at + 2).trim()) para.push(rest.slice(at + 2));
    } else if ((m = /^(#{1,4})\s+(.+?)\s*#*$/.exec(line))) {
      flushPara();
      const lvl = Math.min(4, m[1].length) + 1; // h1 в ответе слишком крупный → h2…h5
      html += `<h${lvl}>${inline(m[2])}</h${lvl}>`;
      i++;
    } else if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flushPara();
      html += '<hr>';
      i++;
    } else if (/^\s*>/.test(line)) {
      flushPara();
      const q = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) q.push(lines[i++].replace(/^\s*> ?/, ''));
      html += `<blockquote>${renderMarkdown(q.join('\n'))}</blockquote>`;
    } else if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      flushPara();
      const head = splitRow(line);
      const al = splitRow(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-+:$/.test(c) ? 'right' : ''));
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(splitRow(lines[i++]));
      const cell = (tag, c, k) => `<${tag}${al[k] ? ` style="text-align:${al[k]}"` : ''}>${inline(c)}</${tag}>`;
      html += `<div class="table-wrap"><table><thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_, k) => cell('td', r[k] || '', k)).join('')}</tr>`).join('')}</tbody></table></div>`;
    } else if (LIST.test(line)) {
      flushPara();
      const [l, next] = renderList(lines, i);
      html += l;
      i = next;
    } else {
      para.push(line);
      i++;
    }
  }
  flushPara();
  return html;
}
