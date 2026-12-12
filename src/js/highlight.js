// Лёгкая подсветка кода без зависимостей: достаточно для коротких фрагментов в ответах.
import { esc } from './ui-kit.js';

const words = (s) => `\\b(?:${s.trim().split(/\s+/).join('|')})\\b`;

const JS_KW = 'const let var function return if else for while do switch case break continue new class extends import export from default async await try catch finally throw typeof instanceof in of this super null undefined true false void delete yield static get set interface type enum implements public private protected readonly as';
const PY_KW = 'def class return if elif else for while in not and or is import from as try except finally raise with lambda pass break continue None True False yield global nonlocal async await self print';
const C_KW = 'int long short char float double void bool boolean string var let val fn func fun if else for while do switch case break continue return new class struct enum interface public private protected static final const using namespace package import include def impl trait mut pub use mod match null nil true false this self try catch throw throws extends implements';
const SQL_KW = 'select from where group by order having insert into values update set delete create table alter drop join left right inner outer on as and or not null is in like limit offset distinct union all primary key foreign references index count sum avg min max case when then else end';
const BASH_KW = 'if then else elif fi for while do done case esac in function echo cd ls cat grep export source return exit sudo npm npx git pip python node mkdir rm cp mv curl';

const STR = `"(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'`;
const NUM = '\\b(?:0x[0-9a-fA-F]+|\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\b';

const LANGS = {
  js: [['c', '//[^\\n]*|/\\*[\\s\\S]*?(?:\\*/|$)'], ['s', '`(?:\\\\.|[^`\\\\])*`?|' + STR], ['k', words(JS_KW)], ['n', NUM], ['f', '[A-Za-z_$][\\w$]*(?=\\()']],
  py: [['c', '#[^\\n]*'], ['s', '"""[\\s\\S]*?(?:"""|$)|\'\'\'[\\s\\S]*?(?:\'\'\'|$)|' + STR], ['k', words(PY_KW)], ['n', NUM], ['f', '[A-Za-z_]\\w*(?=\\()']],
  c: [['c', '//[^\\n]*|/\\*[\\s\\S]*?(?:\\*/|$)'], ['s', STR], ['k', words(C_KW)], ['n', NUM], ['f', '[A-Za-z_]\\w*(?=\\()']],
  css: [['c', '/\\*[\\s\\S]*?(?:\\*/|$)'], ['s', STR], ['k', '@[\\w-]+'], ['n', '#[0-9a-fA-F]{3,8}\\b|-?\\d*\\.?\\d+(?:px|em|rem|%|vh|vw|s|ms|deg|fr)?\\b'], ['a', '[\\w-]+(?=\\s*:)'], ['f', '[.#]?[A-Za-z_-][\\w-]*(?=\\s*[{,])']],
  json: [['a', '"(?:\\\\.|[^"\\\\\\n])*"(?=\\s*:)'], ['s', STR], ['k', '\\b(?:true|false|null)\\b'], ['n', '-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?']],
  bash: [['c', '#[^\\n]*'], ['s', STR], ['n', '\\$\\{?\\w+\\}?'], ['k', words(BASH_KW)]],
  sql: [['c', '--[^\\n]*|/\\*[\\s\\S]*?(?:\\*/|$)'], ['s', "'(?:''|[^'])*'"], ['n', NUM], ['k', `\\b(?:${SQL_KW.split(' ').join('|')})\\b`, 'i']],
};
const ALIAS = {
  js: 'js', javascript: 'js', jsx: 'js', ts: 'js', typescript: 'js', tsx: 'js', mjs: 'js', node: 'js',
  py: 'py', python: 'py',
  c: 'c', cpp: 'c', 'c++': 'c', cs: 'c', csharp: 'c', java: 'c', go: 'c', rust: 'c', rs: 'c', php: 'c', kotlin: 'c', swift: 'c',
  css: 'css', scss: 'css',
  json: 'json', jsonc: 'json',
  bash: 'bash', sh: 'bash', shell: 'bash', zsh: 'bash', console: 'bash',
  sql: 'sql',
};

const compiled = {};
function compile(name) {
  if (compiled[name]) return compiled[name];
  const rules = LANGS[name];
  const flags = rules.some((r) => r[2] === 'i') ? 'gi' : 'g';
  const re = new RegExp(rules.map((r) => `(${r[1]})`).join('|'), flags);
  return (compiled[name] = { re, classes: rules.map((r) => r[0]) });
}

function tokenize(code, name) {
  const { re, classes } = compile(name);
  re.lastIndex = 0;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(code))) {
    if (m[0] === '') { re.lastIndex++; continue; }
    let gi = 1;
    while (gi < m.length && m[gi] === undefined) gi++;
    out += esc(code.slice(last, m.index)) + `<span class="tk-${classes[gi - 1]}">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + esc(code.slice(last));
}

function htmlTokenize(code) {
  const TAG = /<!--[\s\S]*?(?:-->|$)|<\/?[A-Za-z][^\s>/]*(?:"[^"]*"|'[^']*'|[^>"'])*>?/g;
  let out = '';
  let last = 0;
  let m;
  let raw = null; // внутри <script>/<style>
  while ((m = TAG.exec(code))) {
    const chunk = code.slice(last, m.index);
    out += raw ? tokenize(chunk, raw) : esc(chunk);
    const t = m[0];
    if (t.startsWith('<!--')) out += `<span class="tk-c">${esc(t)}</span>`;
    else {
      const head = /^<\/?[A-Za-z][^\s>/]*/.exec(t)[0];
      let rest = t.slice(head.length);
      let r = '';
      const AT = /("[^"]*"|'[^']*')|([^\s=<>"'/]+)|([\s\S])/g;
      let a;
      while ((a = AT.exec(rest))) {
        if (a[1]) r += `<span class="tk-s">${esc(a[1])}</span>`;
        else if (a[2]) r += `<span class="tk-a">${esc(a[2])}</span>`;
        else r += esc(a[3]);
      }
      rest = r;
      out += `<span class="tk-t">${esc(head)}</span>${rest}`;
    }
    const tag = /^<(script|style)\b/i.exec(t);
    const close = /^<\/(script|style)/i.test(t);
    if (tag && !/\/>$/.test(t)) raw = tag[1].toLowerCase() === 'script' ? 'js' : 'css';
    else if (close) raw = null;
    last = m.index + t.length;
  }
  const tail = code.slice(last);
  return out + (raw ? tokenize(tail, raw) : esc(tail));
}

/** Возвращает безопасный HTML с подсветкой; для неизвестных языков — просто экранированный текст. */
export function highlight(code, lang) {
  const l = String(lang || '').toLowerCase();
  try {
    if (l === 'html' || l === 'htm' || l === 'xml' || l === 'svg' || l === 'vue') return htmlTokenize(code);
    const name = ALIAS[l];
    if (name) return tokenize(code, name);
  } catch { /* не удалось — покажем как есть */ }
  return esc(code);
}
