import test from 'node:test';
import assert from 'node:assert/strict';
import { searchQuery } from '../src/js/web.js';

test('поиск только по делу', () => {
  for (const m of ['да', 'как дела?', 'ок, ладно', 'привет', 'какой сейчас год', 'какое сегодня число?', 'да добавь', 'ну давай ещё', 'придумай сам задачу', 'что ты сможешь найти в интернете', 'составь план, продемонстрируй']) assert.equal(searchQuery(m), '', m);
  assert.equal(searchQuery('Кто такой Клод Шеннон? Коротко'), 'клод шеннон');
});
