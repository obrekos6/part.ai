import test from 'node:test';
import assert from 'node:assert/strict';
import { asksDecode, decodeBinary } from '../server/binary.js';

const bin = (text) => [...new TextEncoder().encode(text)].map((b) => b.toString(2).padStart(8, '0')).join(' ');

test('двоичный код в UTF-8 переводится по блокам', () => {
  assert.deepEqual(decodeBinary(`${bin('Макс')}\n\n${bin('Связь.com')}`), ['Макс', 'Связь.com']);
  assert.deepEqual(decodeBinary(`переведи ${bin('ок')}`), ['ок']);
  assert.equal(decodeBinary('переведи число 10101010'), null);
  assert.equal(decodeBinary('НЕТ'), null);
  assert.ok(asksDecode('переведи'));
});
