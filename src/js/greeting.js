// Строка приветствия на пустом экране: по времени суток и дню недели, с именем, если его назвали.

const ANY = ['Привет, мир', 'Что дальше, {имя}?', 'С чего начнём?', 'Есть мысль?', 'Чистый лист', 'Я слушаю', 'Опять за дело', 'Давайте разберёмся', 'Рад видеть, {имя}', 'Присаживайтесь, {имя}', 'Стул свободен'];

/** Фразы, подходящие к этому моменту. */
export function phrases(date) {
  const h = date.getHours();
  const d = date.getDay();
  const now = [];
  if (h < 5) now.push('Ещё не спите?');
  else if (h < 12) now.push('Утро. Начнём понемногу', 'Кофе и один вопрос');
  else if (h >= 18) now.push('Вечер на идеи');
  if (d === 5) now.push('Пятница, {имя}');
  if (d === 1) now.push('Понедельник. Начнём');
  return [...now, ...now, ...ANY]; // подходящие по времени выпадают чаще
}

/** Без имени убираем и обращение: «Что дальше, {имя}?» → «Что дальше?». */
export const fill = (text, name) => (name ? text.replace('{имя}', name) : text.replace(', {имя}', ''));

let last = '';
export function pick(date = new Date(), name = '', random = Math.random) {
  const list = phrases(date).filter((p) => p !== last);
  last = list[Math.floor(random() * list.length)];
  return fill(last, name);
}
