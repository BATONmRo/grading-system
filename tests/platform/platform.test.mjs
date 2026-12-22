import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import * as platform from '../../src/platform/index.js';
import { createLocalPlatform } from '../../src/platform/local.js';
import { previewCsv } from '../../src/roster/csv.js';
import { mountRoster, mountRosterWithPlatform } from '../../src/roster/index.js';

const optionalRequire = process.env.GRADING_TEST_DEPS
  ? createRequire(join(process.env.GRADING_TEST_DEPS, 'package.json'))
  : createRequire(import.meta.url);
const demoCsv = 'id,name\n001,Анна Соколова\n002,Илья Миронов\n003,Дарья Лебедева\n004,Марк Орлов\n005,Вера Соколова\n006,Павел Волков\n';

test('экспорты платформы и вкладки студентов соответствуют интерфейсу', () => {
  assert.deepEqual(Object.keys(platform).sort(),
    ['getSession', 'loadAttendance', 'loadJournal', 'loadProgress', 'saveStages', 'signIn', 'signOut']);
  assert.equal(typeof mountRoster, 'function');
});

test('локальный API передаёт версии, JSON и cookie на том же адресе', async t => {
  const outbound = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    outbound.push({ url, ...options });
    return new Response(JSON.stringify(url === '/api/session' ? { role: 'teacher' } : {}));
  });
  const api = createLocalPlatform();
  await api.loadProgress();
  assert.deepEqual(await api.getSession(), { role: 'teacher' });
  await api.loadJournal();
  await api.saveStages({ expectedVersion: 4, stages: [] });
  await api.importStudents({ expectedVersion: 5, students: [{ externalId: '001', name: 'Студент' }] });
  await api.saveTeam({ expectedVersion: 6, teamId: null, name: 'Маяк', memberIds: ['u1'] });
  await api.signOut();
  assert.deepEqual(outbound.map(call => call.url), ['/api/progress', '/api/session', '/api/admin/journal',
    '/api/admin/stages', '/api/admin/students', '/api/admin/team', '/api/logout']);
  for (const call of outbound) {
    assert.equal(call.credentials, 'same-origin');
    assert.equal(call.cache, 'no-store');
  }
  const save = outbound[3];
  assert.equal(save.method, 'POST');
  assert.equal(save.headers['Content-Type'], 'application/json');
  assert.equal(save.headers['X-Grading-Request'], '1');
  assert.deepEqual(JSON.parse(save.body), { expectedVersion: 4, stages: [] });
});

test('локальный API сохраняет код конфликта и обрабатывает сетевой сбой', async t => {
  let unavailable = false;
  t.mock.method(globalThis, 'fetch', async () => {
    if (unavailable) throw new Error('Internal network detail');
    return new Response(JSON.stringify({ code: 'CONFLICT', message: 'Журнал уже изменился.' }), { status: 409 });
  });
  const api = createLocalPlatform();
  await assert.rejects(api.saveStages({ expectedVersion: 1, stages: [] }), { code: 'CONFLICT' });
  unavailable = true;
  await assert.rejects(api.loadProgress(), error => error.code === 'NETWORK' && !error.message.includes('Internal'));
});

test('CSV с BOM, кавычками, нулями, ошибками и предпросмотром обновления', () => {
  const csv = '\uFEFFid;name\r\n001;"Илья; ""Тест"""\r\n002;"Анна\r\nТест"\r\n002;Дубль\r\n003;\r\n004;"Незакрыто';
  const data = previewCsv(csv, [{ externalId: '001', name: 'Илья' }]);
  assert.deepEqual(data.rows, [
    { externalId: '001', name: 'Илья; "Тест"', previousName: 'Илья' },
    { externalId: '002', name: 'Анна\nТест', previousName: null },
  ]);
  assert.deepEqual(data.errors.map(message => message.match(/^Строка (\d+)/)?.[1]), ['5', '6', '7']);
  assert.equal(previewCsv(demoCsv, []).rows.length, 6);
});

test('вкладка подключается, очищает DOM и снимает обработчики', async () => {
  const { parseHTML } = optionalRequire('linkedom');
  const { document, Event } = parseHTML('<html><head></head><body><main></main></body></html>');
  const container = document.querySelector('main');
  let reads = 0;
  let writes = 0;
  const changes = [];
  const journal = { version: 1, teams: [], stages: [], students: [
    { id: 's1', externalId: '001', name: '<img src=x>', code: 'CODE1' },
  ] };
  const cleanup = mountRosterWithPlatform(container, {
    onError: error => assert.fail(error.message),
    onChange: result => changes.push(result),
  }, {
    loadJournal: async () => { reads += 1; return journal; },
    updateStudent: async ({ studentId, name, nickname }) => {
      writes += 1;
      assert.equal(studentId, 's1');
      assert.equal(name, 'Другой студент');
      assert.equal(nickname, '');
      return { ...journal, version: 2, students: [{ ...journal.students[0], name }] };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads, 1);
  assert.equal(container.querySelector('img'), null);
  const event = name => new Event(name, { bubbles: true, cancelable: true });
  const button = container.querySelector('[data-action="rename"]');
  button.dispatchEvent(event('click'));
  const input = container.querySelector('[name="studentName"]');
  input.value = 'Другой студент';
  input.closest('form').dispatchEvent(event('submit'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes, 1);
  assert.equal(changes[0].version, 2);
  assert.match(container.textContent, /Другой студент/);
  const detachedButton = container.querySelector('[data-action="rename"]');
  cleanup();
  detachedButton.dispatchEvent(event('click'));
  assert.equal(container.childNodes.length, 0);
  assert.equal(detachedButton.closest('.roster')?.querySelector('[name="studentName"]'), null);
});
