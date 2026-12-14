// Самопроверка: что получилось на самом деле (ошибки, вывод, картинки) — и один вопрос модели, всё ли верно.
import { shrink } from './photo.js';
import { runPython } from './python.js';

/** Запускает код из ответа и собирает итоги, ничего не показывая. null — проверять нечего. */
export async function collect(segments, tryPage) {
  const code = segments.filter((s) => s.type === 'code' && ['python', 'py', 'html', 'htm', 'js', 'javascript'].includes(s.lang));
  if (!code.length) return null;
  const notes = [];
  let picture = null;
  for (const s of code.filter((x) => ['python', 'py'].includes(x.lang))) {
    const { out, error, images, broken } = await runPython(s.code);
    if (broken) return null; // Python не загрузился: это не ошибка модели
    notes.push(error ? `Python выдал ошибку:\n${error}` : `Python выполнился. Вывод:\n${out.slice(0, 2000) || '(пусто)'}`);
    if (images[0] && !picture) picture = await (await fetch(`data:image/png;base64,${images[0]}`)).blob();
  }
  for (const s of code.filter((c) => !['python', 'py'].includes(c.lang))) {
    const errors = await tryPage(s.lang, s.code);
    notes.push(errors.length ? `Страница выдала ошибки:\n${errors.join('\n')}` : 'Страница открылась без ошибок.');
  }
  const failed = notes.some((n) => /^(Python выдал ошибку|Страница выдала ошибки)/.test(n));
  return { failed, notes: notes.join('\n\n'), image: picture ? (await shrink(picture, 900)).split(',')[1] : null };
}

export function reviewRequest(request, answer, { notes, image }, simpler = false) {
  const content = [
    'Проверка своей работы. Просьба пользователя была такой:',
    request,
    '',
    'Итог запуска твоего ответа:',
    notes,
    image ? 'Получившаяся картинка приложена: посмотри на неё. Всё ли из просьбы на ней есть, видно ли целиком, читается ли текст? Если просили что-то посчитать или решить, на картинке должен быть сам результат после знака «=», а не только условие.' : '',
    'Не доверяй своему ответу. Сверь код с просьбой по пунктам: каждое число и границу диапазона (range не включает конец), каждое требование. Начни с одной короткой фразы своими словами: что видишь в результате и что сделаешь. Если всё в порядке, после неё напиши отдельной строкой: ИТОГ: OK. Если нет, после неё дай полный новый код одним блоком.',
    simpler ? 'Ошибки повторяются. Напиши код заново и намного проще: только самые простые команды, без циклов по дробным числам.' : '',
  ].join('\n');
  return [{ role: 'user', content: request }, { role: 'assistant', content: answer }, { role: 'user', content, ...(image ? { images: [image] } : {}) }];
}

export const approved = (text) => !text.includes('```') && (/итог:\s*(ok|ок)/i.test(text) || /^\W*(ok|ок)(?![а-яёa-z])/i.test(text.trim()));
