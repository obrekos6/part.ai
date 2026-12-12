// Окно «О проекте»: что это, как устроено, какие модели доступны.
import { icon, logoMark } from './icons.js';
import { h, esc, fmtBytes } from './ui-kit.js';
import { models, cloudAvailable } from './model-ui.js';

let modal = null;

function build() {
  const rows = models().filter((m) => !m.hidden).map((m) => `<tr><td>${esc(m.label || m.nick)}</td><td>${esc(m.paramsText)} параметров · ${fmtBytes(m.bytes)}</td></tr>`).join('');
  const card = h('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'О проекте' });
  card.innerHTML = `
    <div class="modal-top">${logoMark(34)}<h2>part.ai</h2><button class="icon-btn" type="button" data-close aria-label="Закрыть">${icon('x', 20)}</button></div>
    <p>part.ai — чат с нейросетью, которая написана и обучена с нуля и <b>работает прямо в вашем браузере</b>. Сообщения не покидают устройство: сервер не нужен, а интернет требуется только один раз, чтобы скачать модель.</p>
    <h3>Модели</h3>
    <table class="about-models"><tbody>${rows || '<tr><td colspan="2">Список загружается…</td></tr>'}${cloudAvailable ? '<tr><td>Облако</td><td>большая модель через интернет</td></tr>' : ''}</tbody></table>
    <h3>Как это устроено</h3>
    <ul>
      <li>Архитектура как у современных языковых моделей: трансформер с RMSNorm, RoPE и SwiGLU.</li>
      <li>Собственный токенайзер и компактный формат весов с квантованием int8.</li>
      <li>Вычисления идут в фоновом потоке браузера, веса сохраняются в кэше.</li>
      <li>Модель небольшая, поэтому может ошибаться: важное проверяйте.</li>
    </ul>
    <div class="about-links"><a class="btn" href="https://github.com/obrekos6/part.ai" target="_blank" rel="noopener noreferrer">${icon('github', 17)}Исходный код</a></div>`;
  modal = h('div', { class: 'modal', hidden: true }, card);
  modal.addEventListener('click', (e) => { if (e.target === modal || e.target.closest('[data-close]')) closeAbout(); });
  document.body.appendChild(modal);
}

export function openAbout() {
  if (modal) modal.remove();
  build();
  modal.hidden = false;
  modal.querySelector('[data-close]').focus();
}
export function closeAbout() { if (modal) modal.hidden = true; }
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && modal && !modal.hidden) closeAbout(); });
