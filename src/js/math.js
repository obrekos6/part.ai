// Формулы в ответах: модель пишет их в записи LaTeX, а мы показываем «как в учебнике».
// Это не полный LaTeX, а то, что встречается в школьных задачах: дроби, степени, индексы, корни, значки и греческие буквы.
import { esc } from './ui-kit.js';

const SIGNS = {
  cdot: '\u2009·\u2009', times: '×', div: '÷', pm: '±', mp: '∓', approx: '≈', neq: '≠', ne: '≠', leq: '≤', le: '≤', geq: '≥', ge: '≥',
  equiv: '≡', sim: '∼', propto: '∝', infty: '∞', sum: '∑', prod: '∏', int: '∫', partial: '∂', nabla: '∇',
  to: '→', rightarrow: '→', leftarrow: '←', Rightarrow: '⇒', Leftrightarrow: '⇔', degree: '°', circ: '°', angle: '∠', perp: '⊥', parallel: '∥',
  in: '∈', forall: '∀', exists: '∃', cup: '∪', cap: '∩', ldots: '…', dots: '…', cdots: '⋯',
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', lambda: 'λ', mu: 'μ',
  nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  quad: ' ', qquad: '  ',
};
const FUNCS = ['sin', 'cos', 'tan', 'tg', 'ctg', 'cot', 'log', 'ln', 'lg', 'exp', 'lim', 'max', 'min', 'arcsin', 'arccos', 'arctan', 'arctg'];
const SPACED = new Set(['=', '+', '−', '<', '>']);

export function renderMath(tex) {
  const s = String(tex);
  let i = 0;

  /** Аргумент команды: группа в фигурных скобках или один знак. */
  const arg = () => {
    while (s[i] === ' ') i++;
    if (s[i] === '{') { i++; return run('}'); }
    return atom();
  };
  const raw = () => {
    while (s[i] === ' ') i++;
    if (s[i] !== '{') return s[i++] || '';
    let depth = 0;
    const from = ++i;
    for (; i < s.length; i++) {
      if (s[i] === '{') depth++;
      else if (s[i] === '}' && depth-- === 0) break;
    }
    return s.slice(from, i++);
  };

  function command() {
    const m = /^[A-Za-z]+/.exec(s.slice(i));
    if (!m) { // \, \; \{ \% и прочее
      const c = s[i++] || '';
      return ',;: '.includes(c) ? ' ' : c === '!' ? '' : c === '\\' ? '<br>' : esc(c);
    }
    const name = m[0];
    i += name.length;
    if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
      const top = arg();
      return `<span class="frac"><span>${top}</span><span>${arg()}</span></span>`;
    }
    if (name === 'sqrt') {
      let n = '';
      if (s[i] === '[') { const end = s.indexOf(']', i); if (end > i) { n = `<sup>${esc(s.slice(i + 1, end))}</sup>`; i = end + 1; } }
      return `${n}√<span class="sqrt">${arg()}</span>`;
    }
    if (name === 'text' || name === 'mathrm' || name === 'textbf' || name === 'operatorname') return esc(raw());
    if (name === 'mathbf' || name === 'boldsymbol') return `<b>${arg()}</b>`;
    if (name === 'vec' || name === 'overrightarrow') return `${arg()}⃗`;
    if (name === 'bar' || name === 'overline') return `<span class="bar">${arg()}</span>`;
    if (name === 'boxed') return `<span class="boxed">${arg()}</span>`;
    if (name === 'left' || name === 'right') { if (s[i] === '.') i++; return ''; }
    if (name === 'begin' || name === 'end') { raw(); return ''; }
    if (FUNCS.includes(name)) return name;
    return SIGNS[name] ?? esc(name);
  }

  function atom() {
    const c = s[i++];
    if (c === undefined) return '';
    if (c === '\\') return command();
    if (c === '{') return run('}');
    const word = /^[A-Za-z]+/.exec(s.slice(i - 1));
    if (word) { i += word[0].length - 1; return `<i>${word[0]}</i>`; }
    const num = /^\d+(?:[.,]\d+)?/.exec(s.slice(i - 1));
    if (num) { i += num[0].length - 1; return num[0]; }
    if (c === '&') return '';
    const sign = c === '-' ? '−' : c === '*' ? '·' : c;
    return SPACED.has(sign) ? ` ${esc(sign)} ` : esc(sign);
  }

  function run(stop) {
    let out = '';
    while (i < s.length) {
      const c = s[i];
      if (c === stop) { i++; break; }
      if (c === '^' || c === '_') {
        i++;
        const tag = c === '^' ? 'sup' : 'sub';
        out += `<${tag}>${arg()}</${tag}>`;
      } else if (c === ' ' || c === '\n') i++;
      else {
        let next = atom();
        // минус в «10^{-11}» или после «=» — это знак числа, а не вычитание: без отступов
        if (next.startsWith('\u2009') && (!out || out.endsWith('\u2009'))) next = next.trim();
        out += next;
      }
    }
    return out;
  }

  return `<span class="math">${run()}</span>`;
}
