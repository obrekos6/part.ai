// Чат: отправка сообщений, потоковый вывод ответа (локальная модель или облако), история, копирование, повтор.
import * as store from './store.js';
import { icon, logoMark } from './icons.js';
import { h, $, toast, copyText, flashButton } from './ui-kit.js';
import { splitBlocks, renderMarkdown } from './markdown.js';
import { highlight } from './highlight.js';
import { openPreview, isPreviewable } from './preview.js';
import {
  isLocalSelected, currentEntry, ensureModelLoaded, generate, stopGenerating, fallbackToCloud, cloudAvailable,
  labelOf, onModelState, modelState,
} from './model-ui.js';
import { safetyReply } from './llm/guard.js';
import { auroraIdle, waveStart, waveEnd, auroraPulse } from './aurora.js';

const ASK_AI_URL = 'https://ymgxlmeqtpyfgxvcclun.supabase.co/functions/v1/ask-ai';
const MAX_HISTORY = 20;

const SUGGESTIONS = [
  'Объясни простыми словами, как работает интернет',
  'Напиши игру «Змейка» на HTML',
  'Составь план изучения английского на 3 месяца',
  'Помоги написать вежливое письмо',
  'Сравни Python и JavaScript для новичка',
  'Придумай название для кофейни',
  'Сделай HTML-страницу с калькулятором',
  'Что ты умеешь?',
];

let stage, scroll, thread, input, form, sendBtn, toBottom, titleEl, welcomeSub;
let stick = true;
let run = null; // текущая генерация: {stopped, abort, promise}

const isEmpty = () => stage.classList.contains('is-empty');
const nearBottom = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90;
const follow = () => { if (stick) scroll.scrollTop = scroll.scrollHeight; };
const jumpToBottom = () => { stick = true; scroll.scrollTop = scroll.scrollHeight; toBottom.hidden = true; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ───────────────────────────── отрисовка сообщений ───────────────────────────── */
function makeText(content) {
  return h('div', { class: 'md', html: renderMarkdown(content) });
}

function makeCode(seg) {
  const copy = h('button', { class: 'code-btn', type: 'button', title: 'Копировать код', html: `${icon('copy', 15)}Копировать` });
  copy.addEventListener('click', async () => {
    if (await copyText(seg.code)) {
      copy.classList.add('ok');
      copy.innerHTML = `${icon('check', 15)}Скопировано`;
      setTimeout(() => { copy.classList.remove('ok'); copy.innerHTML = `${icon('copy', 15)}Копировать`; }, 1400);
    } else toast('Не удалось скопировать', { name: 'x' });
  });
  const head = h('div', { class: 'code-head' }, h('span', { class: 'name', text: seg.file }));
  if (seg.closed && isPreviewable(seg.lang)) {
    const run = h('button', { class: 'code-btn primary', type: 'button', title: 'Открыть предпросмотр', html: `${icon('eye', 15)}Предпросмотр` });
    run.addEventListener('click', () => openPreview(seg.file, seg.lang, seg.code));
    head.append(run);
  }
  head.append(copy);
  return h('div', { class: 'code' }, head, h('pre', {}, h('code', { html: highlight(seg.code, seg.lang) })));
}

function createUser(msg) {
  return h('article', { class: 'msg user', dataset: { id: msg.id } }, h('div', { class: 'bubble', text: msg.content }));
}

function createBot(msg) {
  const el = h('article', { class: 'msg bot', dataset: { id: msg ? msg.id : '' } });
  const body = h('div', { class: 'bot-body' });
  el.append(body);
  const view = { el, body, nodes: [], think: null, status: null, foot: null, caret: null };

  // null — убрать; '' — только крутящийся индикатор; строка — индикатор и пояснение (например, загрузка модели)
  view.setStatus = (text, progress) => {
    if (text === null || text === undefined) { if (view.status) { view.status.remove(); view.status = null; } return; }
    if (!view.status) {
      view.status = h('div', { class: 'status' }, h('span', { class: 'loader', html: '<i></i><i></i><i></i>' }), h('span', { class: 'st-text' }), h('span', { class: 'loadbar', hidden: true, html: '<i></i>' }));
      el.insertBefore(view.status, body);
    }
    const t = view.status.querySelector('.st-text');
    t.textContent = text;
    t.hidden = !text;
    const bar = view.status.querySelector('.loadbar');
    bar.hidden = progress == null;
    if (progress != null) bar.firstChild.style.transform = `scaleX(${Math.max(0.03, Math.min(1, progress))})`;
  };

  view.setThink = (text, live, secs) => {
    if (!view.think) {
      view.think = h('details', { class: 'think' },
        h('summary', { html: `${icon('bulb', 16)}<span>Размышления</span><span class="think-time"></span>${icon('chevron', 16, 'chev')}` }),
        h('div', { class: 'think-body' }));
      view.think.open = true;
      el.insertBefore(view.think, body);
    }
    view.think.classList.toggle('live', !!live);
    view.think.querySelector('.think-body').textContent = text;
    view.think.querySelector('.think-time').textContent = secs ? `· ${secs.toFixed(1).replace('.', ',')} с` : '';
    if (!live && view.think.dataset.closed !== '1') { view.think.open = false; view.think.dataset.closed = '1'; }
    if (live) { const b = view.think.querySelector('.think-body'); b.scrollTop = b.scrollHeight; }
  };

  view.setText = (text, streaming) => {
    const segs = splitBlocks(text);
    for (let i = 0; i < segs.length; i++) {
      const sg = segs[i];
      const key = sg.type === 'text' ? `t:${sg.content}` : `c:${sg.lang}|${sg.file}|${sg.closed}|${sg.code}`;
      if (view.nodes[i] && view.nodes[i].key === key) continue;
      const node = sg.type === 'text' ? makeText(sg.content) : makeCode(sg);
      if (view.nodes[i]) view.nodes[i].el.replaceWith(node);
      else body.append(node);
      view.nodes[i] = { key, el: node };
    }
    while (view.nodes.length > segs.length) view.nodes.pop().el.remove();
    if (streaming) {
      if (!view.caret) view.caret = h('span', { class: 'caret' });
      const last = view.nodes[view.nodes.length - 1];
      const host = last && last.el.classList.contains('md') ? last.el.lastElementChild || last.el : body;
      if (view.caret.parentNode !== host) host.append(view.caret);
    } else if (view.caret) { view.caret.remove(); view.caret = null; }
  };

  view.setError = (text, retry) => {
    view.setStatus(null);
    const box = h('div', { class: 'msg-error', html: `${icon('wifiOff', 18)}<span></span>` });
    box.lastChild.textContent = text;
    if (retry) {
      const b = h('button', { class: 'btn', type: 'button', text: 'Повторить' });
      b.addEventListener('click', () => { box.remove(); retry(); });
      box.append(b);
    }
    el.append(box);
  };

  view.setFoot = (m, isLast) => {
    if (view.foot) view.foot.remove();
    const foot = h('div', { class: 'msg-foot' });
    const copy = h('button', { class: 'act', type: 'button', title: 'Копировать', 'aria-label': 'Копировать ответ', html: icon('copy', 16) });
    copy.addEventListener('click', async () => {
      if (await copyText(m.content)) flashButton(copy); else toast('Не удалось скопировать', { name: 'x' });
    });
    foot.append(copy);
    if (isLast) {
      const re = h('button', { class: 'act', type: 'button', 'data-act': 'regen', title: 'Ответить заново', 'aria-label': 'Ответить заново', html: icon('refresh', 16) });
      re.addEventListener('click', () => { regenerate(m.id); });
      foot.append(re);
    }
    const meta = m.meta || {};
    const bits = [];
    if (meta.model) bits.push(meta.model);
    bits.push(meta.source === 'cloud' ? 'облако' : 'в вашем браузере');
    if (meta.tps) bits.push(`${Math.round(meta.tps)} ток/с`);
    if (meta.stopped) bits.push('остановлено');
    foot.append(h('span', { class: 'meta', text: bits.join(' · ') }));
    el.append(foot);
    view.foot = foot;
    if (isLast) el.append(h('p', { class: 'disclaimer', text: 'part.ai — небольшая нейросеть и может ошибаться. Проверяйте важное.' }));
  };

  if (msg) {
    if (msg.think) view.setThink(msg.think, false, msg.meta && msg.meta.thinkSecs);
    view.setText(msg.content, false);
  }
  return view;
}

/* ───────────────────────────── сервер (облако) ───────────────────────────── */
async function cloudStream(history, onThink, onText, signal) {
  const post = () => fetch(ASK_AI_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages: history }), signal });
  let res = await post();
  if (!res.ok) res = await post();
  if (!res.ok) throw new Error(`Сервер не ответил (${res.status})`);
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop() || '';
    for (const line of lines) {
      if (!line.startsWith('data: ')) continue;
      const data = line.slice(6);
      if (data === '[DONE]') continue;
      try {
        const delta = (JSON.parse(data).choices || [{}])[0].delta || {};
        const r = delta.reasoning || delta.reasoning_content;
        if (r) onThink(r);
        if (delta.content) onText(delta.content);
      } catch { /* неполная строка */ }
    }
  }
}

/* ───────────────────────────── генерация ответа ───────────────────────────── */
function setBusy(on) {
  document.body.classList.toggle('busy', on);
  refreshSend(on);
}

function refreshSend(busy = !!run) {
  const has = input.value.trim().length > 0;
  const stop = busy && !has;
  sendBtn.classList.toggle('stop', stop);
  sendBtn.disabled = !busy && !has;
  sendBtn.innerHTML = icon(stop ? 'stop' : 'arrowUp', stop ? 20 : 19);
  sendBtn.setAttribute('aria-label', stop ? 'Остановить' : 'Отправить');
}

async function stopRun() {
  if (!run) return;
  run.stopped = true;
  stopGenerating();
  if (run.abort) run.abort.abort();
  try { await run.promise; } catch { /* уже обработано */ }
}

async function reply(chat) {
  document.querySelectorAll('.act[data-act="regen"], .disclaimer').forEach((b) => b.remove());
  const firstReply = !chat.messages.some((m) => m.role === 'assistant');
  if (firstReply) waveStart();
  const view = createBot(null);
  thread.append(view.el);
  stick = true;
  follow();

  const ctl = { stopped: false, abort: null, promise: null };
  run = ctl;
  setBusy(true);
  ctl.promise = (async () => {
    const history = chat.messages.map((m) => ({ role: m.role, content: m.content })).slice(-MAX_HISTORY);
    const lastUser = history[history.length - 1];
    let text = '';
    let think = '';
    let thinkStart = 0;
    let thinkSecs = 0;
    let raf = 0;
    let tps = null;
    let model = '';
    let source = 'local';
    const paint = () => {
      raf = 0;
      if (think) view.setThink(think, !text && !ctl.done, thinkSecs || (thinkStart ? (performance.now() - thinkStart) / 1000 : 0));
      if (text) view.setText(text, true);
      follow();
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(paint); };
    const onThink = (t) => { if (!thinkStart) thinkStart = performance.now(); think += t; schedule(); };
    const onText = (t) => {
      if (thinkStart && !thinkSecs) thinkSecs = (performance.now() - thinkStart) / 1000;
      if (!text) view.setStatus(null);
      text += t;
      auroraPulse(0.17);
      schedule();
    };

    try {
      view.setStatus('');
      const careful = lastUser && lastUser.role === 'user' ? safetyReply(lastUser.content) : null;
      if (careful) {
        model = 'part.ai';
        await sleep(500);
        onText(careful);
      } else {
        let useCloud = !isLocalSelected();
        if (!useCloud) {
          try {
            ctl.loading = true;
            await ensureModelLoaded((p) => {
              const name = labelOf(p.entry);
              if (p.phase === 'download') view.setStatus(`Загружаю модель ${name} — один раз`, p.total ? p.loaded / p.total : 0);
              else if (p.phase === 'cache') view.setStatus(`Открываю ${name} из кэша`);
              else view.setStatus(`Запускаю ${name}`);
            });
          } catch (err) {
            console.warn('Локальная модель не загрузилась:', err);
            if (!cloudAvailable) throw new Error(`Не удалось загрузить модель: ${(err && err.message) || err}`);
            fallbackToCloud();
            useCloud = true;
          } finally {
            ctl.loading = false;
          }
        }
        if (ctl.stopped) throw Object.assign(new Error('stopped'), { stopped: true });
        view.setStatus('');
        if (useCloud) {
          source = 'cloud';
          model = 'Облако';
          ctl.abort = new AbortController();
          await cloudStream(history, onThink, onText, ctl.abort.signal);
        } else {
          const entry = currentEntry();
          model = labelOf(entry);
          const r = await generate(history, (ev) => {
            if (ev.type === 'think') onThink(ev.text);
            else if (ev.type === 'text') onText(ev.text);
          });
          tps = r && r.stats && r.stats.tokensPerSec;
          if (r && r.stopped) ctl.stopped = true;
        }
      }
    } catch (err) {
      if (!(err && (err.stopped || err.name === 'AbortError')) && !ctl.stopped) {
        if (raf) cancelAnimationFrame(raf);
        ctl.done = true;
        const msg = (err && err.message) || String(err);
        view.setError(text ? `Ответ прервался: ${msg}` : msg, () => reply(chat));
        if (!text) { run = null; waveEnd(); setBusy(false); return; }
      }
    }

    if (raf) cancelAnimationFrame(raf);
    ctl.done = true;
    text = text.trim();
    view.setStatus(null);
    if (think) view.setThink(think, false, thinkSecs);
    if (!text) {
      if (!view.el.querySelector('.msg-error')) {
        if (ctl.stopped) view.el.remove();
        else view.setError('Модель не смогла ответить. Попробуйте переформулировать вопрос.', () => reply(chat));
      }
    } else {
      view.setText(text, false);
      const m = store.addMessage(chat, { role: 'assistant', content: text, think: think || undefined, meta: { model, source, tps: tps || undefined, stopped: ctl.stopped || undefined, thinkSecs: thinkSecs || undefined } });
      view.el.dataset.id = m.id;
      view.setFoot(m, true);
    }
    follow();
    if (run === ctl) run = null;
    waveEnd();
    setBusy(false);
  })();
  return ctl.promise;
}

async function regenerate(botId) {
  const chat = store.active();
  if (!chat) return;
  if (run) await stopRun();
  const last = chat.messages[chat.messages.length - 1];
  if (!last || last.id !== botId) return;
  store.truncateFrom(chat, botId);
  const el = thread.querySelector(`.msg[data-id="${botId}"]`);
  if (el) el.remove();
  await reply(chat);
}

async function send(text) {
  if (run) await stopRun();
  const chat = store.ensureActive();
  const um = store.addMessage(chat, { role: 'user', content: text });
  setEmpty(false);
  const u = createUser(um);
  thread.append(u);
  stick = true;
  scroll.scrollTop = scroll.scrollHeight;
  await reply(chat);
}

/* ───────────────────────────── экраны ───────────────────────────── */
function setEmpty(on) {
  stage.classList.toggle('is-empty', on);
  auroraIdle(on);
  toBottom.hidden = true;
  const chat = store.active();
  titleEl.textContent = on || !chat ? '' : chat.title;
}

export async function showChat(id) {
  if (run) await stopRun();
  const chat = id ? store.setActive(id) : store.setActive(null);
  thread.innerHTML = '';
  if (!chat || !chat.messages.length) {
    setEmpty(true);
    drawSuggestions();
    drawRecent();
    return;
  }
  chat.messages.forEach((m, i) => {
    thread.append(m.role === 'user' ? createUser(m) : (() => {
      const v = createBot(m);
      v.setFoot(m, i === chat.messages.length - 1);
      return v.el;
    })());
  });
  setEmpty(false);
  requestAnimationFrame(jumpToBottom);
}

export const newChat = async () => { await showChat(null); input.focus(); };

function drawSuggestions() {
  const box = $('#suggestions');
  box.innerHTML = '';
  [...SUGGESTIONS].sort(() => Math.random() - 0.5).slice(0, 4).forEach((t, i) => {
    const b = h('button', { class: 'chip', type: 'button', text: t, style: `animation-delay:${0.08 * i + 0.15}s` });
    b.addEventListener('click', () => { send(t); });
    box.append(b);
  });
}

const ago = (ts) => {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'только что';
  if (m < 60) return `${m} мин. назад`;
  const hh = Math.round(m / 60);
  if (hh < 24) return `${hh} ч. назад`;
  const d = Math.round(hh / 24);
  if (d === 1) return 'вчера';
  if (d < 7) return `${d} дн. назад`;
  return new Date(ts).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
};

/** Недавние чаты под полем ввода на пустом экране (на компьютере). */
function drawRecent() {
  const box = $('#recent');
  if (!box) return;
  box.innerHTML = '';
  const cs = store.chats().filter((x) => x.messages.length).sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3);
  if (!cs.length) return;
  box.append(h('div', { class: 'recent-head' }, h('span', { text: 'Недавние чаты' })));
  for (const x of cs) {
    const b = h('button', { class: 'rc', type: 'button' }, h('span', { class: 'rc-t', text: x.title }), h('span', { class: 'rc-d', text: ago(x.updatedAt) }));
    b.addEventListener('click', () => showChat(x.id));
    box.append(b);
  }
}

function drawWelcome() {
  const s = modelState();
  const e = currentEntry();
  let t;
  if (s.booting) t = '';
  else if (!e) t = 'Облачная модель: сообщения отправляются на сервер.';
  else if (s.status === 'loading') t = `Загружаю модель ${labelOf(e)}: ${Math.round(s.progress * 100)}% — это один раз, потом из кэша.`;
  else if (s.status === 'error') t = `Не удалось загрузить модель: ${s.error || ''}`;
  else t = `${labelOf(e)} работает прямо в вашем браузере — сообщения не покидают устройство.`;
  welcomeSub.textContent = t;
}

/* ───────────────────────────── запуск ───────────────────────────── */
export function initChat() {
  stage = $('#stage'); scroll = $('#scroll'); thread = $('#thread'); input = $('#message-input'); form = $('#chat-form');
  sendBtn = $('#send-btn'); toBottom = $('#to-bottom'); titleEl = $('#topbar-title'); welcomeSub = $('#welcome-sub');
  $('#welcome-logo').innerHTML = logoMark(64);
  toBottom.innerHTML = icon('arrowDown', 19);
  refreshSend();
  const mainEl = $('#main');

  scroll.addEventListener('scroll', () => {
    mainEl.classList.toggle('scrolled', scroll.scrollTop > 4);
    stick = nearBottom();
    toBottom.hidden = stick || isEmpty();
  }, { passive: true });
  toBottom.addEventListener('click', jumpToBottom);

  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 200)}px`; };
  input.addEventListener('input', () => { autosize(); refreshSend(); auroraPulse(0.07); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) {
      if (run) stopRun();
      else { form.classList.add('shake'); setTimeout(() => form.classList.remove('shake'), 380); }
      return;
    }
    if (run && run.loading) {
      // модель ещё скачивается: новое сообщение не должно отменять предыдущий вопрос — просим подождать, текст остаётся в поле
      toast('Модель ещё загружается. Ваш вопрос уже в очереди, отправьте следующий, когда придёт ответ.', { name: 'info', ms: 3200 });
      return;
    }
    input.value = '';
    autosize();
    refreshSend();
    if (navigator.vibrate) navigator.vibrate(8);
    send(text);
    if (!coarse) input.focus();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && run && !document.querySelector('.modal:not([hidden])')) stopRun();
    if (e.key === '/' && document.activeElement === document.body) { e.preventDefault(); input.focus(); }
  });

  document.addEventListener('part-ai-ask', (e) => { if (e.detail && e.detail.text) send(e.detail.text); });
  onModelState(drawWelcome);
  drawWelcome();
  store.onChange(() => { const c = store.active(); if (c && !isEmpty()) titleEl.textContent = c.title; });

  // открываем последний активный чат или пустой экран
  const a = store.active();
  showChat(a ? a.id : null);
}
