// Чат: отправка сообщений, потоковый вывод ответа (локальная модель или облако), история, копирование, повтор.
import * as store from './store.js';
import { storage } from './storage.js';
import { wikiSearch, withSources, searchQuery } from './web.js';
import { shrink } from './photo.js';
import { runPython, stopPython } from './python.js';
import { askText } from './dialog.js';
import { summarize } from './summary.js';
import { pick } from './greeting.js';
import { icon } from './icons.js';
import { h, $, toast, copyText, flashButton } from './ui-kit.js';
import { splitBlocks, renderMarkdown } from './markdown.js';
import { highlight } from './highlight.js';
import { openPreview, isPreviewable, tryPage } from './preview.js';
import { collect, reviewRequest, approved } from './check.js';
import {
  isLocalSelected, currentEntry, ensureModelLoaded, generate, stopGenerating, fallbackToCloud, cloudAvailable,
  labelOf, needsThinking,
} from './model-ui.js';
import { safetyReply } from './llm/guard.js';
import { auroraState, auroraPulse, auroraType, waveStart } from './aurora.js';

const ASK_AI_URL = 'https://ymgxlmeqtpyfgxvcclun.supabase.co/functions/v1/ask-ai';
const MAX_HISTORY = 20;

let stage, scroll, thread, input, form, sendBtn, toBottom, titleEl;
let stick = true;
let run = null; // текущая генерация: {stopped, abort, promise}
let photo = null; // выбранное, но ещё не отправленное фото: {full, thumb}
const photos = new Map(); // id сообщения → фото для модели (только пока открыта вкладка)
const SEARCH_KEY = 'part-ai-search';

const isEmpty = () => stage.classList.contains('is-empty');
const nearBottom = () => scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 90;
const follow = () => { if (stick) scroll.scrollTop = scroll.scrollHeight; };
const jumpToBottom = () => { stick = true; scroll.scrollTop = scroll.scrollHeight; toBottom.hidden = true; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const seconds = (s) => {
  const n = Math.max(1, Math.round(s));
  return `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'секунды' : 'секунд'}`;
};

/* ───────────────────────────── отрисовка сообщений ───────────────────────────── */
function makeText(content) {
  return h('div', { class: 'md', html: renderMarkdown(content) });
}

function download(name, code) {
  const a = h('a', { href: URL.createObjectURL(new Blob([code], { type: 'text/plain' })), download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

const CARD_FROM = 12; // файл длиннее стольких строк показываем карточкой, а не текстом

function makeAction(seg) {
  let a = {};
  try { a = JSON.parse(seg.code); } catch { return h('div'); }
  const row = a.detail
    ? h('details', { class: 'step' }, h('summary', { html: `<span></span>${icon('chevron', 13, 'chev')}` }), h('pre', { text: a.detail }))
    : h('div', { class: 'step' }, h('span'));
  row.querySelector('span').textContent = a.title || '';
  return h('div', { class: 'think action' }, row);
}

function makeCode(seg) {
  if (seg.lang === 'action') return makeAction(seg);
  const copy = h('button', { class: 'code-btn', type: 'button', title: 'Копировать код', html: `${icon('copy', 15)}Копировать` });
  copy.addEventListener('click', async () => {
    if (await copyText(seg.code)) {
      copy.classList.add('ok');
      copy.innerHTML = `${icon('check', 15)}Скопировано`;
      setTimeout(() => { copy.classList.remove('ok'); copy.innerHTML = `${icon('copy', 15)}Копировать`; }, 1400);
    } else toast('Не удалось скопировать', { name: 'x' });
  });
  const lines = seg.code.split('\n').length;
  const card = lines > CARD_FROM;
  const head = h('div', { class: 'code-head' }, h('span', { class: 'name', text: seg.file }));
  if (card) head.append(h('span', { class: 'code-meta', text: `${seg.closed ? '' : 'пишу… '}строк: ${lines}` }));
  if (seg.closed && isPreviewable(seg.lang)) {
    const script = ['js', 'javascript'].includes(seg.lang);
    const run = h('button', { class: 'code-btn primary', type: 'button', title: script ? 'Выполнить в отдельной песочнице' : 'Открыть предпросмотр', html: `${icon(script ? 'zap' : 'eye', 15)}${script ? 'Запустить' : 'Предпросмотр'}` });
    run.addEventListener('click', () => openPreview(seg.file, seg.lang, seg.code));
    head.append(run);
  }
  if (card && seg.closed) {
    const open = h('button', { class: 'code-btn', type: 'button', html: `${icon('code', 15)}Код` });
    open.addEventListener('click', () => openPreview(seg.file, seg.lang, seg.code, 'code'));
    const save = h('button', { class: 'code-btn', type: 'button', title: 'Скачать файл', 'aria-label': 'Скачать файл', html: icon('download', 15) });
    save.addEventListener('click', () => download(seg.file, seg.code));
    head.append(open, save);
  }
  head.append(copy);
  const box = card ? h('div', { class: `code card${seg.closed ? '' : ' live'}` }, head) : h('div', { class: 'code' }, head, h('pre', {}, h('code', { html: highlight(seg.code, seg.lang) })));
  if (seg.closed && ['python', 'py'].includes(seg.lang)) addPython(box, head, seg.code);
  return box;
}

/** Кнопка «Запустить» и результат под кодом: что напечатано и какие получились картинки. */
function addPython(box, head, code) {
  const run = h('button', { class: 'code-btn primary py-run', type: 'button', title: 'Выполнить Python в песочнице браузера', html: `${icon('zap', 15)}Запустить` });
  const result = h('div', { class: 'py-out' });
  result.hidden = true;
  run.addEventListener('click', async () => {
    run.disabled = true;
    result.hidden = false;
    result.replaceChildren(h('span', { class: 'py-wait', text: 'Выполняю… первый раз Python загружается дольше' }));
    run.result = runPython(code, !!run.result);
    const { out, error, images } = await run.result;
    const parts = [];
    if (out.trim()) parts.push(h('pre', { text: out.trimEnd() }));
    for (const data of images) parts.push(h('img', { src: `data:image/png;base64,${data}`, alt: 'Картинка из Python' }));
    if (error) parts.push(h('pre', { class: 'py-err', text: error }));
    result.replaceChildren(...(parts.length ? parts : [h('span', { class: 'py-wait', text: 'Выполнено, вывода нет' })]));
    run.disabled = false;
  });
  head.insertBefore(run, head.querySelector('.code-btn'));
  box.append(result);
  // картинка нужна сразу, без кнопки — и при повторном открытии чата тоже (только в последнем ответе)
  setTimeout(() => { if (!run.result && box.closest('.msg') === thread.lastElementChild) run.click(); }, 0);
}

const FADE_MS = 550;

/** Новые буквы ответа проявляются плавно. Разметка пересобирается на каждом куске, поэтому «возраст» текста
 *  помним в marks и продолжаем анимацию с того же места (отрицательная задержка). */
function fadeIn(root, offset, marks) {
  const now = performance.now();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (walker.nextNode()) texts.push(walker.currentNode);
  let pos = offset;
  for (let node of texts) {
    const end = pos + node.length;
    for (const m of marks) {
      if (m.end <= pos) continue;
      const cut = Math.min(end, m.end) - pos;
      const rest = cut < node.length ? node.splitText(cut) : null;
      const age = now - m.at;
      if (age < FADE_MS) {
        const span = h('span', { class: 'fd', style: `animation-delay:${-Math.round(age)}ms` });
        node.replaceWith(span);
        span.append(node);
      }
      pos += cut;
      if (!rest) break;
      node = rest;
    }
    pos = end;
  }
}

/** Список с галочками до первого заголовка «Шаг N» — это план; остальные показываем обычными списками.
 *  Строка перед ним становится заголовком карточки. Кружки идут по ходу ответа: текст → файл → готово. */
function markPlan(body, text, streaming) {
  const lists = [...new Set([...body.querySelectorAll('li.task')].map((li) => li.parentElement))];
  if (!lists.length) return;
  const heading = [...body.querySelectorAll('h2, h3, h4, h5')].find((el) => /^\s*Шаг\s+\d/i.test(el.textContent));
  const list = lists.find((l) => !heading || l.compareDocumentPosition(heading) & Node.DOCUMENT_POSITION_FOLLOWING);
  for (const other of lists) other.classList.toggle('plain', other !== list);
  if (!list) return;
  list.classList.add('plan');
  if (list.previousElementSibling?.tagName === 'P') list.previousElementSibling.classList.add('plan-title');
  const steps = [...text.matchAll(/^#{1,4}\s*\**\s*Шаг\s+(\d+)/gim)].map((m) => +m[1]);
  const fences = (withoutActions(text).match(/^ {0,3}```/gm) || []).length;
  const count = list.children.length;
  // без заголовков: пока файла нет — первый пункт, файл пишется — второй, файл готов — последний
  const now = steps.length ? Math.max(...steps) : !fences ? 1 : fences % 2 ? Math.min(2, count) : count;
  const made = steps.length || fences;
  [...list.children].forEach((li, i) => {
    // если ничего не сделано (ни файла, ни шагов), это план на будущее: галочек нет
    const state = streaming ? (i + 1 < now ? 'done' : i + 1 === now ? 'active' : 'wait') : made ? 'done' : 'wait';
    li.dataset.state = state;
  });
}

function showSummary(el, m) {
  el.querySelector('.changes')?.remove();
  const messages = store.active()?.messages || [];
  const index = messages.findIndex((x) => x.id === m.id);
  const list = index < 0 ? [] : summarize(messages, index);
  if (!list.length) return;
  const changed = list.some((f) => f.changed);
  const n = list.length;
  const word = n % 10 === 1 && n % 100 !== 11 ? 'файл' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 > 20) ? 'файла' : 'файлов';
  const box = h('div', { class: 'changes' }, h('div', { class: 'changes-head', text: `${changed ? 'Изменено' : 'Создано'}: ${n} ${word}` }));
  for (const f of list) {
    const row = h('button', { class: 'changes-row', type: 'button', html: `${icon('code', 15)}<span class="changes-name"></span><span class="plus">+${f.added}</span><span class="minus">−${f.removed}</span>` });
    row.querySelector('.changes-name').textContent = f.file;
    row.addEventListener('click', () => openPreview(f.file, f.lang, f.code, 'code'));
    box.append(row);
  }
  el.insertBefore(box, el.querySelector('.msg-foot'));
}

function createUser(msg) {
  return h('article', { class: 'msg user', dataset: { id: msg.id } }, msg.thumb ? h('img', { class: 'shot', src: msg.thumb, alt: 'Фото' }) : '', h('div', { class: 'bubble', text: msg.content }));
}

function createBot(msg) {
  const el = h('article', { class: 'msg bot', dataset: { id: msg ? msg.id : '' } });
  const body = h('div', { class: 'bot-body' });
  el.append(body);
  const view = { el, body, nodes: [], marks: [], think: null, status: null, foot: null, caret: null };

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

  // поиск и раздумья: одна тихая строка, которая раскрывается на части; сайт рисует её сам, модель об этом не знает
  let info = { search: null, think: '', live: null, secs: 0, tokens: 0 };
  let timer = 0;
  let since = 0;
  const part = (cls, title) => h('details', { class: `think-part ${cls}`, hidden: true }, h('summary', { html: `<span></span>${icon('chevron', 14, 'chev')}` }), h('div', { class: `${cls}-body` }));
  const label = () => {
    const { think, live, secs, tokens } = info;
    let text;
    if (live) text = [`${Math.round((performance.now() - since) / 1000)} с`, tokens ? `токенов: ${tokens}` : '', live === 'search' ? 'Поиск в Википедии' : 'Размышление'].filter(Boolean).join(' · ');
    else if (think) text = secs ? `Думал на протяжении ${seconds(secs)}` : 'Размышления';
    else text = 'Искал в Википедии';
    view.think.querySelector('.think-label').textContent = text;
  };
  const drawActivity = () => {
    const { search, think, live } = info;
    if (!view.think) {
      since = performance.now();
      view.think = h('details', { class: 'think' },
        h('summary', { html: `<span class="dots"><i></i><i></i><i></i><i></i></span><span class="think-label"></span>${icon('chevron', 14, 'chev')}` }),
        part('think-found', 'Поиск'), part('think-text', 'Размышления'));
      el.insertBefore(view.think, body);
    }
    const box = view.think;
    box.classList.toggle('live', !!live);
    if (live && !timer) timer = setInterval(() => (box.isConnected ? label() : clearInterval(timer)), 500);
    if (!live && timer) { clearInterval(timer); timer = 0; }
    label();
    const [found, text] = box.querySelectorAll('.think-part');
    const key = search ? JSON.stringify(search) : '';
    if (found.dataset.key !== key) {
      found.dataset.key = key;
      found.hidden = !search;
      if (search) {
        found.querySelector('summary span').textContent = `Поиск: ${search.query}`;
        const list = found.lastChild;
        list.innerHTML = '';
        for (const r of search.results || []) list.append(h('a', { href: r.url, target: '_blank', rel: 'noopener noreferrer', text: r.title }));
        if (search.results && !search.results.length) list.append(h('span', { class: 'think-none', text: 'ничего не нашлось' }));
      }
    }
    text.hidden = !think;
    text.querySelector('summary span').textContent = 'Что надумал';
    text.lastChild.textContent = think;
  };
  view.setSearch = (search, live) => { info = { ...info, search, live: live ? 'search' : null }; drawActivity(); };
  view.setThink = (text, live, secs, tokens = 0) => { info = { ...info, think: text, live: live ? 'think' : null, secs, tokens }; drawActivity(); };

  /** Как получился ответ: одна строка, по нажатию раскрываются шаги. */
  view.setSteps = (steps, title) => {
    if (!steps?.length) return;
    const rows = steps.map((st) => (st.detail
      ? h('details', { class: 'step' }, h('summary', { html: `<span></span>${icon('chevron', 13, 'chev')}` }), h('pre', { text: st.detail }))
      : h('div', { class: 'step', text: st.title })));
    rows.forEach((row, i) => { if (steps[i].detail) row.querySelector('span').textContent = steps[i].title; });
    const box = h('details', { class: 'think steps' }, h('summary', { html: `<span class="think-label"></span>${icon('chevron', 14, 'chev')}` }), ...rows);
    box.querySelector('.think-label').textContent = title;
    el.insertBefore(box, body);
  };

  view.setText = (text, streaming) => {
    const segs = splitBlocks(text);
    let offset = 0; // сколько букв обычного текста было до этого куска
    for (let i = 0; i < segs.length; i++) {
      const sg = segs[i];
      const key = sg.type === 'text' ? `t:${sg.content}` : `c:${sg.lang}|${sg.file}|${sg.closed}|${sg.code}`;
      if (view.nodes[i] && view.nodes[i].key === key) { offset += view.nodes[i].len; continue; }
      const node = sg.type === 'text' ? makeText(sg.content) : makeCode(sg);
      const len = sg.type === 'text' ? node.textContent.length : 0;
      // история открывается сразу (marks пуст и streaming выключен), живой ответ проявляется
      if (len && (streaming || view.marks.length)) {
        const known = view.marks.length ? view.marks[view.marks.length - 1].end : 0;
        if (offset + len > known) view.marks.push({ end: offset + len, at: performance.now() });
        fadeIn(node, offset, view.marks);
      }
      if (view.nodes[i]) view.nodes[i].el.replaceWith(node);
      else body.append(node);
      view.nodes[i] = { key, el: node, len };
      offset += len;
    }
    while (view.nodes.length > segs.length) view.nodes.pop().el.remove();
    markPlan(body, text, streaming);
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
    el.append(foot);
    view.foot = foot;
    showSummary(el, m);
  };

  if (msg) {
    if (msg.meta && msg.meta.search) view.setSearch(msg.meta.search, false);
    if (msg.think || (msg.meta && msg.meta.search)) view.setThink(msg.think || '', false, msg.meta && msg.meta.thinkSecs);
    view.setSteps(msg.meta?.steps, msg.meta?.stepsTitle);
    el.classList.toggle('only-picture', !!msg.meta?.onlyPicture);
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
  const has = input.value.trim().length > 0 || !!photo;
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
  stopPython();
  if (run.abort) run.abort.abort();
  try { await run.promise; } catch { /* уже обработано */ }
}

async function reply(chat) {
  document.querySelectorAll('.act[data-act="regen"]').forEach((b) => b.remove());
  if (!chat.messages.some((m) => m.role === 'assistant')) waveStart();
  auroraState('think');
  const view = createBot(null);
  thread.append(view.el);
  stick = true;
  follow();

  const ctl = { stopped: false, abort: null, promise: null };
  run = ctl;
  setBusy(true);
  ctl.promise = (async () => {
    const history = chat.messages.slice(-MAX_HISTORY).map((m) => ({ role: m.role, content: withoutActions(m.content), ...(photos.has(m.id) ? { images: [photos.get(m.id)] } : {}) }));
    const lastUser = history[history.length - 1];
    let text = '';
    let think = '';
    let thinkStart = 0;
    let thinkSecs = 0;
    let thinkTokens = 0; // модель присылает примерно по одному токену за раз
    let raf = 0;
    let tps = null;
    let model = '';
    let source = 'local';
    let search = null;
    let think2 = false; // нужны ли раздумья
    const started = performance.now();
    const holding = () => source === 'local' && currentEntry()?.engine === 'pc'; // Святогор сначала проверяет себя
    const paint = () => {
      raf = 0;
      if (think) view.setThink(think, !text && !ctl.done, thinkSecs, thinkTokens);
      if (text && holding() && hasDraftCode(text)) {
        const code = splitBlocks(text).findIndex((x) => x.type === 'code' && x.lang !== 'action');
        view.setText(text.split('\n').slice(0, fenceLine(text)).join('\n'), true);
        view.setStatus(code < 0 ? '' : `строк кода: ${splitBlocks(text)[code].code.split('\n').length}`);
      } else if (text) view.setText(text, true);
      follow();
    };
    const schedule = () => { if (!raf) raf = requestAnimationFrame(paint); };
    const onThink = (t) => { if (!thinkStart) { thinkStart = performance.now(); view.setStatus(null); } think += t; thinkTokens++; schedule(); };
    const onText = (t) => {
      // время поиска и раздумий — до первых слов ответа
      if ((thinkStart || search) && !thinkSecs) { thinkSecs = (performance.now() - started) / 1000; view.setThink(think, false, thinkSecs); }
      if (!text) { view.setStatus(null); auroraState('answer'); }
      text += t;
      auroraPulse(0.17);
      schedule();
    };

    try {
      view.setStatus('');
      const careful = lastUser && lastUser.role === 'user' ? safetyReply(lastUser.content) : null;
      if (careful) {
        model = 'Ермолич Ай Ай';
        await sleep(500);
        onText(careful);
      } else {
        let useCloud = !isLocalSelected();
        if (!useCloud) {
          try {
            ctl.loading = true;
            await ensureModelLoaded((p) => {
              const name = labelOf(p.entry);
              if (p.phase === 'download') {
                const share = p.total ? p.loaded / p.total : 0;
                // библиотека сообщает о прогрессе только после каждой целиком скачанной части, поэтому поначалу долго 0%
                const note = share ? '' : ' (первые проценты появятся после первой части)';
                view.setStatus(`Загружаю модель ${name}, ${p.entry.sizeText}, один раз · ${Math.round(share * 100)}%${note}`, share);
              }
              else if (p.phase === 'cache') view.setStatus(`Открываю ${name} из кэша`);
              else view.setStatus(`Запускаю ${name}`);
            });
          } catch (err) {
            console.warn('Локальная модель не загрузилась:', err);
            if (!cloudAvailable) throw new Error(`Не удалось загрузить модель: ${(err && err.message) || err}`);
            fallbackToCloud();
            useCloud = !isLocalSelected();
          } finally {
            ctl.loading = false;
          }
        }
        if (ctl.stopped) throw Object.assign(new Error('stopped'), { stopped: true });
        const question = lastUser ? lastUser.content : '';
        const allowed = storage.get(SEARCH_KEY) === '1';
        // Святогор сам решает, искать ли; остальным моделям искать помогает сайт по простому правилу
        const byModel = !useCloud && currentEntry()?.engine === 'pc';
        const query = allowed && !byModel && lastUser && !lastUser.images ? searchQuery(question) : '';
        if (query) {
          view.setStatus(null);
          search = { query };
          view.setSearch(search, true);
          follow();
          try {
            const [found] = await Promise.all([wikiSearch(question), sleep(700)]); // чтобы шаг поиска было видно
            search = { query, results: found.map(({ title, url }) => ({ title, url })) };
            if (found.length) lastUser.content = withSources(question, found);
          } catch {
            search = { query, results: [] };
            toast('Поиск не отвечает, отвечаю без него', { name: 'wifiOff' });
          }
          view.setSearch(search, false);
        }
        think2 = needsThinking(question); // только сложные вопросы: на простых модель долго ходит по кругу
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
            else if (ev.type === 'text') { view.setStatus(null); onText(ev.text); }
            else if (ev.type === 'action') { view.setStatus(ev.title); follow(); }
            else if (ev.type === 'search') {
              view.setStatus(null);
              search = ev.search;
              view.setSearch(search, !search.results);
              if (search.results && text) text += '\n\n';
              follow();
            }
          }, { think: think2, search: allowed });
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
        if (!text) { run = null; auroraState('idle'); setBusy(false); return; }
      }
    }

    if (raf) cancelAnimationFrame(raf);
    ctl.done = true;
    text = text.trim();
    view.setStatus(null);
    if ((think || search) && !thinkSecs) thinkSecs = (performance.now() - started) / 1000;
    if (think || search) view.setThink(think, false, thinkSecs);
    if (!text) {
      if (!view.el.querySelector('.msg-error')) {
        if (ctl.stopped) view.el.remove();
        else view.setError('Модель не смогла ответить. Попробуйте переформулировать вопрос.', () => reply(chat));
      }
    } else {
      let checked = null;
      if (!ctl.stopped && holding()) checked = await selfCheck(view, ctl, lastUser.content, text);
      if (checked) { text = checked.answer; view.setSteps(checked.steps, checked.title); }
      const onlyPicture = wantsOnlyPicture(lastUser.content);
      view.el.classList.toggle('only-picture', onlyPicture);
      view.setStatus(null);
      view.setText(text, false);
      const m = store.addMessage(chat, { role: 'assistant', content: text, think: think || undefined, meta: { model, source, tps: tps || undefined, stopped: ctl.stopped || undefined, thinkSecs: thinkSecs || undefined, search: search || undefined, steps: checked?.steps, stepsTitle: checked?.title, onlyPicture: onlyPicture || undefined } });
      view.el.dataset.id = m.id;
      view.setFoot(m, true);
      view.foot.classList.add('appear');
    }
    follow();
    if (run === ctl) run = null;
    auroraState('idle');
    setBusy(false);
  })();
  return ctl.promise;
}

const ACTION = /```action\n(.*)\n```/g;
const withoutActions = (text) => text.replace(ACTION, (_, json) => { try { return `(сделал: ${JSON.parse(json).title})`; } catch { return ''; } });
/** Номер строки, где начинается первый настоящий блок кода. */
function fenceLine(text) {
  const lines = text.split('\n');
  const i = lines.findIndex((l) => /^ {0,3}```(?!action)\S/.test(l));
  return i < 0 ? lines.length : i;
}
const hasDraftCode = (text) => text.replace(ACTION, '').includes('```');

const wantsOnlyPicture = (text) => /только (картинк|изображени|фото|рисун)|(картинк|изображени|рисун)[а-яё]* без [^.!?]{0,15}текста/i.test(text);

const FIXES = 4; // столько раз подряд модель может переделывать свой код

/** Пока ответ не проверен, человек видит только строку с ходом работы. Возвращает проверенный ответ и шаги; null — кода нет. */
async function selfCheck(view, ctl, request, draft) {
  const codeOf = (text) => splitBlocks(text).filter((x) => x.type === 'code' && x.lang !== 'action');
  const fence = (x) => `\`\`\`${x.lang}\n${x.code}\n\`\`\``;
  // слова и действия из черновика остаются, меняется только код
  const talk = splitBlocks(draft).map((x) => (x.type === 'text' ? x.content : x.lang === 'action' ? fence(x) : '')).join('\n').trim();
  const firstPhrase = (text) => text.split(/(?<=[.!?…])\s|\n/)[0].replace(/^ИТОГ:\s*/i, '').slice(0, 90);
  if (!codeOf(draft).some((x) => ['python', 'py', 'html', 'htm', 'js', 'javascript'].includes(x.lang))) return null; // проверять нечего
  const listing = (text) => codeOf(text).map((x) => x.code).join('\n\n');
  const steps = [{ title: 'Написал код', detail: listing(draft) }];
  const started = performance.now();
  let what = '';
  const show = () => view.setStatus([what, `${Math.round((performance.now() - started) / 1000)} с`].filter(Boolean).join(' · '));
  const say = (text) => { what = text; show(); follow(); };
  const timer = setInterval(show, 1000);
  let answer = draft;
  let fixes = 0;
  let title = 'Проверил себя';
  let broken = false; // последний запуск упал с ошибкой
  try {
    for (;;) {
      say('');
      const found = await collect(splitBlocks(answer), tryPage);
      if (!found) title = 'Проверить не получилось';
      if (!found || ctl.stopped) break;
      broken = found.failed;
      steps.push({ title: found.failed ? 'Запустил: ошибка' : 'Запустил и посмотрел', detail: found.notes });
      if (fixes === FIXES) { if (found.failed) title = 'Не всё получилось'; else title = 'Сделал, сколько смог'; break; }
      let verdict = '';
      const r = await generate(reviewRequest(request, answer, found, found.failed && fixes >= 2), (ev) => {
        if (ev.type !== 'text') return;
        verdict += ev.text;
        what = firstPhrase(verdict.split('```')[0]); // ход работы своими словами модели
        show();
      }, { think: !found.image && !found.failed, search: false, review: true });
      if (ctl.stopped || r?.stopped) break;
      verdict = verdict.trim();
      if (approved(verdict) && !found.failed) { steps.push({ title: firstPhrase(verdict) || 'OK' }); break; }
      const blocks = codeOf(verdict);
      const why = verdict.split('```')[0].trim();
      if (!blocks.length) { steps.push({ title: 'Замечание', detail: verdict.slice(0, 600) }); if (found.failed) title = 'Не всё получилось'; break; }
      steps.push({ title: firstPhrase(why) || 'Переделал', detail: why || listing(verdict) });
      answer = [talk, ...blocks.map(fence)].filter(Boolean).join('\n\n');
      fixes += 1;
    }
  } catch (err) {
    console.warn('Самопроверка не удалась:', err);
    steps.push({ title: 'Проверить не получилось' });
  } finally {
    clearInterval(timer);
  }
  // неготовый результат не выдаём: код остаётся только в шагах
  if (ctl.stopped || broken) {
    steps.push({ title: 'Последний вариант кода', detail: listing(answer) });
    answer = ctl.stopped ? 'Остановил: результат ещё не был готов.' : 'Не получилось сделать это без ошибок. Попробуйте попросить проще или напишите «ещё раз».';
    title = ctl.stopped ? 'Проверка остановлена' : 'Не получилось';
  }
  return { answer, steps, title: fixes && title === 'Проверил себя' ? `${title} · переделок: ${fixes}` : title };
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
  const shot = photo;
  setPhoto(null);
  const um = store.addMessage(chat, { role: 'user', content: text, thumb: shot ? shot.thumb : undefined });
  if (shot) photos.set(um.id, shot.full.split(',')[1]);
  // на компьютере поле ввода переезжает из центра вниз — плавно, а не скачком
  const from = form.getBoundingClientRect().top;
  setEmpty(false);
  const shift = from - form.getBoundingClientRect().top;
  if (shift && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    form.animate([{ transform: `translateY(${shift}px)` }, { transform: 'none' }], { duration: 550, easing: 'cubic-bezier(0.32, 0.72, 0, 1)' });
  }
  const u = createUser(um);
  u.classList.add('appear');
  thread.append(u);
  stick = true;
  scroll.scrollTop = scroll.scrollHeight;
  await reply(chat);
}

/* ───────────────────────────── фото и поиск ───────────────────────────── */
const canSee = () => isLocalSelected() && currentEntry()?.engine === 'pc';

function setPhoto(next) {
  photo = next;
  const box = $('#attached');
  box.hidden = !next;
  if (next) box.firstElementChild.src = next.thumb;
  refreshSend();
}

async function takePhoto(file) {
  if (!file || !file.type.startsWith('image/')) return;
  if (!canSee()) { toast('Фото умеет смотреть только Святогор', { name: 'info' }); return; }
  try {
    setPhoto({ full: await shrink(file, 1280), thumb: await shrink(file, 320, 0.7) });
  } catch { toast('Не получилось открыть картинку', { name: 'x' }); }
}

function initTools() {
  const file = $('#photo-input');
  const clip = $('#photo-btn');
  const web = $('#search-btn');
  clip.innerHTML = icon('clip', 19);
  web.innerHTML = icon('globe', 19);
  $('#attached-x').innerHTML = icon('x', 14);
  const paintWeb = () => web.setAttribute('aria-pressed', String(storage.get(SEARCH_KEY) === '1'));
  paintWeb();
  web.addEventListener('click', () => {
    const on = storage.get(SEARCH_KEY) !== '1';
    storage.set(SEARCH_KEY, on ? '1' : '0');
    paintWeb();
    toast(on ? 'Поиск в Википедии включён' : 'Поиск выключен', { name: 'info' });
  });
  clip.addEventListener('click', () => (canSee() ? file.click() : toast('Фото умеет смотреть только Святогор', { name: 'info' })));
  file.addEventListener('change', () => { takePhoto(file.files[0]); file.value = ''; });
  input.addEventListener('paste', (e) => {
    const img = [...(e.clipboardData?.files || [])].find((f) => f.type.startsWith('image/'));
    if (img) { e.preventDefault(); takePhoto(img); }
  });
  $('#attached-x').addEventListener('click', () => setPhoto(null));
}

/* ───────────────────────────── экраны ───────────────────────────── */
function setEmpty(on) {
  stage.classList.toggle('is-empty', on);
  if (on) greet();
  toBottom.hidden = true;
  const chat = store.active();
  titleEl.textContent = on || !chat ? '' : chat.title;
}

// приветствие: имя спрашиваем по нажатию на строку и храним только на этом устройстве
const NAME_KEY = 'part-ai-name';
function greet() {
  $('#greet').textContent = pick(new Date(), storage.get(NAME_KEY) || '');
}

export async function showChat(id) {
  if (run) await stopRun();
  const chat = id ? store.setActive(id) : store.setActive(null);
  thread.innerHTML = '';
  if (!chat || !chat.messages.length) {
    setEmpty(true);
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

/* ───────────────────────────── запуск ───────────────────────────── */
export function initChat() {
  stage = $('#stage'); scroll = $('#scroll'); thread = $('#thread'); input = $('#message-input'); form = $('#chat-form');
  sendBtn = $('#send-btn'); toBottom = $('#to-bottom'); titleEl = $('#topbar-title');
  toBottom.innerHTML = icon('arrowDown', 19);
  refreshSend();
  initTools();
  const mainEl = $('#main');

  scroll.addEventListener('scroll', () => {
    mainEl.classList.toggle('scrolled', scroll.scrollTop > 4);
    stick = nearBottom();
    toBottom.hidden = stick || isEmpty();
  }, { passive: true });
  toBottom.addEventListener('click', jumpToBottom);
  $('#greet').addEventListener('click', async () => {
    const name = await askText('Как вас называть?', { value: storage.get(NAME_KEY) || '' });
    if (name === null) return;
    storage.set(NAME_KEY, name.trim().slice(0, 30));
    greet();
  });

  const coarse = window.matchMedia('(pointer: coarse)').matches;
  const autosize = () => { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, 200)}px`; };
  input.addEventListener('input', () => { autosize(); refreshSend(); auroraType(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !coarse) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim() || (photo ? 'Что на фото?' : '');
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
  store.onChange(() => { const c = store.active(); if (c && !isEmpty()) titleEl.textContent = c.title; });

  // открываем последний активный чат или пустой экран
  const a = store.active();
  showChat(a ? a.id : null);
}
