import test from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../src/js/markdown.js';

const plain = (html) => html.replace(/<[^>]+>/g, '').replace(/\u2009/g, ' ');

test('формула блоком: дробь, степень, индексы', () => {
  const html = renderMarkdown('$$\nF = G \\cdot \\frac{m_1 \\cdot m_2}{r^2}\n$$');
  assert.ok(html.includes('class="math-block"') && html.includes('class="frac"'));
  assert.ok(html.includes('<sub>1</sub>') && html.includes('<sup>2</sup>'));
  assert.ok(!html.includes('\\') && !html.includes('$'));
});

test('формулы в строке и в списке', () => {
  const html = renderMarkdown('- $ G $ — постоянная ($ 6.674 \\times 10^{-11} \\, \\text{Н} $)');
  assert.ok(!plain(html).includes('$') && !plain(html).includes('\\'));
  assert.ok(plain(html).includes('6.674×10−11') && plain(html).includes('Н'));
});

test('деньги и код формулами не считаются', () => {
  assert.ok(plain(renderMarkdown('было $5, стало $10')).includes('$5, стало $10'));
  assert.ok(renderMarkdown('пиши `$x_1$` так').includes('<code>$x_1$</code>'));
});

test('незакрытая формула во время печати и опасные символы', () => {
  assert.ok(renderMarkdown('$$\nE = mc^2').includes('math-block'));
  assert.ok(!renderMarkdown('$$ \\text{<img src=x onerror=1>} <b $$').includes('<img'));
});
