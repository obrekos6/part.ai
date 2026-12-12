import test from 'node:test';
import assert from 'node:assert/strict';
import { phrases, fill, pick } from '../src/js/greeting.js';

test('фразы по времени и дню, имя подставляется или убирается', () => {
  assert.ok(phrases(new Date(2026, 11, 11, 9)).includes('Пятница, {имя}'));
  assert.ok(!phrases(new Date(2026, 11, 12, 14)).includes('Ещё не спите?'));
  assert.equal(fill('Что дальше, {имя}?', ''), 'Что дальше?');
  assert.equal(fill('Что дальше, {имя}?', 'Обрекос'), 'Что дальше, Обрекос?');
  const a = pick(new Date(), '', () => 0);
  assert.notEqual(pick(new Date(), '', () => 0), a);
});
