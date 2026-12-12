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
  'Расскажи анекдот',
  'Напиши стихотворение про осень',
  'Сделай HTML-страницу с кнопкой',
  'Расскажи короткую историю',
  'Что ты умеешь?',
  'Загадай загадку',
  'Придумай название для кофейни',
  'Подбодри меня',
];

let stage, scroll, thread, input, form, sendBtn, toBottom, titleEl, welcomeSub;
let stick = true;
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const PLACEHOLDERS = ['Спросить part.ai', 'Попроси написать стихотворение', 'Попроси сделать HTML-страницу', 'Расскажи, как прошёл день', 'Спроси что угодно'];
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

function fadeRange(root, base, chunks, now) {
  const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const jobs = [];
  let pos = base;
  for (let n = tw.nextNode(); n; n = tw.nextNode()) {
    jobs.push([n, pos, pos + n.data.length]);
    pos += n.data.length;
  }
  for (const [n, a, b] of jobs) {
    const cuts = [];
    for (const c of chunks) {
      const s0 = Math.max(a, c.from);
      const e0 = Math.min(b, c.to);
      if (s0 < e0) cuts.push([s0, e0, c.t]);
    }
    if (!cuts.length) continue;
    cuts.sort((x, y) => x[0] - y[0]);
    const frag = document.createDocumentFragment();
    let cur = a;
    for (const [s0, e0, t] of cuts) {
      if (s0 > cur) frag.append(n.data.slice(cur - a, s0 - a));
      const sp = document.createElement('span');
      sp.className = 'fd';
      sp.style.animationDelay = `-${Math.round(now - t)}ms`;
      sp.textContent = n.data.slice(s0 - a, e0 - a);
      frag.append(sp);
      cur = e0;
    }
    if (cur < b) frag.append(n.data.slice(cur - a));
    n.replaceWith(frag);
  }
}

function createBot(msg) {
  const el = h('article', { class: 'msg bot', dataset: { id: msg ? msg.id : '' } });
  const body = h('div', { class: 'bot-body' });
  el.append(body);
  const view = { el, body, nodes: [], think: null, status: null, foot: null, caret: null, fadeLen: 0, chunks: [] };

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
    const now = performance.now();
    const fresh = [];
    for (let i = 0; i < segs.length; i++) {
      const sg = segs[i];
      const key = sg.type === 'text' ? `t:${sg.content}` : `c:${sg.lang}|${sg.file}|${sg.closed}|${sg.code}`;
      if (view.nodes[i] && view.nodes[i].key === key) continue;
      const node = sg.type === 'text' ? makeText(sg.content) : makeCode(sg);
      if (view.nodes[i]) view.nodes[i].el.replaceWith(node);
      else body.append(node);
      view.nodes[i] = { key, el: node };
      if (sg.type === 'text') fresh.push(node);
    }
    while (view.nodes.length > segs.length) view.nodes.pop().el.remove();
    if (streaming) {
      // новые символы проявляются плавно (как в Gemini): помечаем их и красим в спан с анимацией
      const mds = view.nodes.map((n) => n.el).filter((e) => e.classList.contains('md'));
      const total = mds.reduce((a, e) => a + e.textContent.length, 0);
      if (total > view.fadeLen) { view.chunks.push({ from: view.fadeLen, to: total, t: now }); view.fadeLen = total; }
      view.chunks = view.chunks.filter((c) => now - c.t < 700);
      let base = 0;
      for (const e of mds) {
        if (fresh.includes(e)) fadeRange(e, base, view.chunks, now);
        base += e.textContent.length;
      }
    }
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
      re.addEventListener('click', () => { re.firstElementChild.classList.add('spin'); regenerate(m.id); });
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
  const wasOff = sendBtn.disabled;
  sendBtn.classList.toggle('stop', stop);
  sendBtn.disabled = !busy && !has;
  if (wasOff && !sendBtn.disabled) { sendBtn.classList.remove('pop'); void sendBtn.offsetWidth; sendBtn.classList.add('pop'); }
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

/** Сообщение «вылетает» из поля ввода на своё место в ленте. */
function flyIn(u, from) {
  const b = u.querySelector('.bubble');
  if (!b || !from || reduceMotion) return;
  const to = b.getBoundingClientRect();
  const dx = from.right - to.right;
  const dy = from.bottom - to.bottom - 6;
  b.style.transformOrigin = '100% 100%';
  b.animate(
    [{ transform: `translate(${dx}px, ${dy}px) scale(0.86)`, opacity: 0.2 }, { transform: 'none', opacity: 1 }],
    { duration: 600, easing: 'cubic-bezier(0.2, 0.85, 0.25, 1.05)' },
  );
}

async function send(text, from) {
  if (run) await stopRun();
  const chat = store.ensureActive();
  const um = store.addMessage(chat, { role: 'user', content: text });
  if (isEmpty() && !reduceMotion) {
    stage.classList.add('leaving');
    await sleep(230);
    stage.classList.remove('leaving');
  }
  setEmpty(false);
  const u = createUser(um);
  thread.append(u);
  stick = true;
  scroll.scrollTop = scroll.scrollHeight;
  flyIn(u, from);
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
    b.addEventListener('click', () => { send(t, b.getBoundingClientRect()); });
    box.append(b);
  });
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
  splitWords($('#welcome-title'));
  initPlaceholder();
  toBottom.innerHTML = icon('arrowDown', 19);
  sendBtn.innerHTML = `<span class="s-ico s-arrow">${icon('arrowUp', 19)}</span><span class="s-ico s-stop">${icon('stop', 20)}</span>`;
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
  let kickAt = 0;
  input.addEventListener('input', () => {
    autosize();
    refreshSend();
    auroraPulse(0.07);
    const now = performance.now();
    if (now - kickAt > 140) {
      kickAt = now;
      const mk = document.querySelector('#welcome-logo .mk');
      if (mk) { mk.classList.remove('kick'); void mk.offsetWidth; mk.classList.add('kick'); }
    }
  });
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
    const from = input.getBoundingClientRect();
    input.value = '';
    autosize();
    refreshSend();
    if (navigator.vibrate) navigator.vibrate(8);
    send(text, from);
    if (!coarse) input.focus();
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && run && !document.querySelector('.modal:not([hidden])')) stopRun();
    if (e.key === '/' && document.activeElement === document.body) { e.preventDefault(); input.focus(); }
  });

  onModelState(drawWelcome);
  drawWelcome();
  store.onChange(() => { const c = store.active(); if (c && !isEmpty()) titleEl.textContent = c.title; });

  // открываем последний активный чат или пустой экран
  const a = store.active();
  showChat(a ? a.id : null);
}

/** Заголовок приветствия: каждое слово появляется со своей задержкой (из размытия, снизу вверх). */
function splitWords(el) {
  const words = el.textContent.trim().split(/\s+/);
  el.setAttribute('aria-label', el.textContent.trim());
  el.innerHTML = words.map((w, i) => `<span class="w" style="--i:${i}" aria-hidden="true">${w}</span>`).join(' ');
}

/** Подсказка в поле ввода: фразы по очереди сменяют друг друга. */
function initPlaceholder() {
  const ph = $('#ph');
  let i = 0;
  ph.textContent = PLACEHOLDERS[0];
  input.addEventListener('input', () => ph.classList.toggle('hide', !!input.value));
  if (reduceMotion) return;
  setInterval(() => {
    if (input.value || document.hidden || !isEmpty()) return;
    ph.classList.add('out');
    setTimeout(() => {
      i = (i + 1) % PLACEHOLDERS.length;
      ph.textContent = PLACEHOLDERS[i];
      ph.classList.remove('out');
      ph.classList.add('in');
      requestAnimationFrame(() => requestAnimationFrame(() => ph.classList.remove('in')));
    }, 260);
  }, 4200);
}
