// Окно «О проекте»: что это, как устроено, какие модели доступны.
import { icon, logoMark } from './icons.js';
import { h, esc } from './ui-kit.js';
import { models, cloudAvailable } from './model-ui.js';

let modal = null;

function build() {
  const rows = models().map((m) => `<tr><td>${esc(m.label)}</td><td>${esc(m.paramsText)} параметров · ${esc(m.sizeText)}</td></tr>`).join('');
  const card = h('div', { class: 'modal-card', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'О проекте' });
  card.innerHTML = `
    <div class="modal-top">${logoMark(34)}<h2>part.ai</h2><button class="icon-btn" type="button" data-close aria-label="Закрыть">${icon('x', 20)}</button></div>
    <p>part.ai — чат с нейросетью, которая <b>работает прямо в вашем браузере</b> на основе открытой модели Qwen. Сообщения не покидают устройство: свой сервер не нужен, а интернет требуется только один раз, чтобы скачать модель.</p>
    <h3>Модели</h3>
    <table class="about-models"><tbody>${rows || '<tr><td colspan="2">Список загружается…</td></tr>'}${cloudAvailable ? '<tr><td>Облако</td><td>большая модель через интернет</td></tr>' : ''}</tbody></table>
    <h3>Как это устроено</h3>
    <ul>
      <li>Вычисления идут на видеокарте через WebGPU, в фоновом потоке браузера.</li>
      <li>Веса скачиваются один раз и сохраняются в кэше браузера.</li>
      <li>Core отвечает быстро; Core Max крупнее и умеет рассуждать над сложными задачами.</li>
      <li>Модели небольшие и могут ошибаться: важное проверяйте.</li>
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
