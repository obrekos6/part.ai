import test from 'node:test';
import assert from 'node:assert/strict';
import { isPublicAddress, listSkills, openPage, pageText, prepare, readSkill } from '../server/tools.js';

test('страницы из домашней сети и с самого компьютера открыть нельзя', async () => {
  for (const ip of ['127.0.0.1', '10.0.0.1', '192.168.1.1', '172.20.0.1', '100.84.93.92', '169.254.1.1', '::1', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1']) assert.equal(isPublicAddress(ip), false, ip);
  assert.ok(isPublicAddress('93.184.216.34') && isPublicAddress('2a00:1450:4001::1'));
  for (const url of ['http://127.0.0.1:11434/api/tags', 'http://localhost/', 'file:///C:/Windows/win.ini', 'http://[::1]/']) await assert.rejects(openPage(url), url);
});

test('инструкции открываются по имени, из текста страницы убираются скрипты', async () => {
  assert.ok(listSkills().every((s) => s.about && s.text));
  assert.ok(readSkill('prices').includes('цен') && readSkill('../../package').startsWith('Нет такой'));
  assert.equal(pageText('<script>x()</script><p>Цена&nbsp;5</p><div>ок</div>'), 'Цена 5\nок');
  assert.equal((await prepare({ function: { name: 'skill', arguments: { name: 'code' } } }).run()).result.includes('html'), true);
});
