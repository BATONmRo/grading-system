import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import test from 'node:test';
import * as platform from '../../src/platform/index.js';
import { createPlatform } from '../../src/platform/client.js';
import { previewCsv } from '../../src/roster/csv.js';
import { mountRoster, mountRosterWithPlatform } from '../../src/roster/index.js';

const optionalRequire = process.env.GRADING_TEST_DEPS
  ? createRequire(join(process.env.GRADING_TEST_DEPS, 'package.json'))
  : createRequire(import.meta.url);
const requirements = await readFile(new URL('../../tasks/requirements.md', import.meta.url), 'utf8');
const demoCsv = requirements.split('~~~csv\n')[1].split('~~~')[0];

test('точные публичные экспорты и ошибка ненастроенного подключения', async () => {
  assert.deepEqual(Object.keys(platform).sort(),
    ['getSession', 'loadJournal', 'loadProgress', 'saveStages', 'signIn', 'signOut']);
  assert.equal(typeof mountRoster, 'function');
  await assert.rejects(platform.loadProgress(), { code: 'CONFIG' });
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

test('вход на отдельной форме, токен для журнала и анонимный прогресс', async () => {
  const outbound = [];
  let session = null;
  let redirect;
  let clerkLoads = 0;
  let allowed = true;
  let conflict = false;
  const settings = {
    clerkPublishableKey: 'pk_test_example',
    clerkSignInUrl: 'https://accounts.example.com/sign-in',
    supabaseUrl: 'https://database.example.com/',
    supabasePublishableKey: 'sb_publishable_test',
  };
  const client = createPlatform(settings, {
    loadClerk: async (_key, signInUrl) => {
      clerkLoads += 1;
      assert.equal(signInUrl, settings.clerkSignInUrl);
      return {
        get session() { return session; },
        redirectToSignIn: async options => { redirect = options.signInForceRedirectUrl; },
        signOut: async () => { session = null; },
      };
    },
    location: () => ({ href: 'https://example.github.io/grading-system/teacher.html?test=1' }),
    fetch: async (url, request) => {
      outbound.push({ name: url.pathname.split('/').at(-1), headers: request.headers });
      const { name } = outbound.at(-1);
      if (name === 'grading_is_teacher') return new Response(JSON.stringify(allowed));
      if (name === 'grading_save_stages' && conflict) {
        return new Response(JSON.stringify({ code: '40001', message: 'raw database detail' }), { status: 409 });
      }
      return new Response('{}');
    },
  });
  await client.loadProgress();
  assert.equal(clerkLoads, 0);
  assert.equal(outbound[0].headers.Authorization, undefined);
  assert.deepEqual(await client.getSession(), { role: 'guest' });
  await assert.rejects(client.loadJournal(), { code: 'UNAUTHORIZED' });
  await client.signIn();
  assert.equal(redirect, 'https://example.github.io/grading-system/teacher.html');
  session = { getToken: async () => 'teacher-token' };
  assert.deepEqual(await client.getSession(), { role: 'teacher' });
  await client.loadJournal();
  assert.equal(outbound.at(-1).headers.Authorization, 'Bearer teacher-token');
  conflict = true;
  await assert.rejects(client.saveStages({ expectedVersion: 0, stages: [] }),
    error => error.code === 'CONFLICT' && !error.message.includes('raw'));
  allowed = false;
  assert.deepEqual(await client.getSession(), { role: 'forbidden' });
  await client.signOut();
  assert.deepEqual(await client.getSession(), { role: 'guest' });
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
    importStudents: async ({ students }) => {
      writes += 1;
      assert.deepEqual(students, [{ externalId: '001', name: 'Другой студент' }]);
      return { ...journal, version: 2, students: [{ ...journal.students[0], name: students[0].name }] };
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

test('PostgreSQL применяет права, новые составы, снимки, правки и атомарность', async () => {
  const { PGlite } = optionalRequire('@electric-sql/pglite');
  const db = new PGlite();
  try {
    await db.exec('create role anon; create role authenticated;');
    await db.exec(await readFile(new URL('../../supabase/migrations/20261219000100_grading.sql',
      import.meta.url), 'utf8'));
    const issuer = 'https://clerk.example.com';
    await db.query('insert into grading_private.teacher values ($1,$2)', [issuer, 'user_teacher']);
    async function asRole(role, subject, tokenIssuer = issuer) {
      await db.exec('set role ' + role);
      await db.query("select set_config('request.jwt.claims', $1, false)",
        [JSON.stringify({ role, iss: tokenIssuer, sub: subject })]);
    }
    async function rpc(name, args = [], placeholders = args.map((_, i) => '$' + (i + 1)).join(',')) {
      return (await db.query('select public.grading_' + name + '(' + placeholders + ') as result', args)).rows[0].result;
    }
    await asRole('anon');
    assert.deepEqual(await rpc('progress'), { rows: [], updatedAt: null });
    await assert.rejects(rpc('journal'), { code: '42501' });
    await assert.rejects(db.query('select * from grading_private.student'), { code: '42501' });
    await asRole('authenticated', 'user_other');
    assert.equal(await rpc('is_teacher'), false);
    await assert.rejects(rpc('journal'), { code: '42501' });
    await assert.rejects(rpc('import_students', [0, '[]']), { code: '42501' });
    await asRole('authenticated', 'user_teacher', 'https://other.example.com');
    assert.equal(await rpc('is_teacher'), false);
    await asRole('authenticated', 'user_teacher');
    assert.equal(await rpc('is_teacher'), true);
    await assert.rejects(db.query('select * from grading_private.student'), { code: '42501' });

    const students = previewCsv(demoCsv, []).rows.map(({ externalId, name }) => ({ externalId, name }));
    let state = await rpc('import_students', [0, JSON.stringify(students)]);
    const codes = Object.fromEntries(state.students.map(item => [item.externalId, item.code]));
    const id = key => state.students.find(student => student.externalId === key).id;
    const saveTeam = (teamId, name, members) =>
      rpc('save_team', [state.version, teamId, name, members], '$1,$2,$3,$4::uuid[]');
    const saveStages = (cards, version = state.version) =>
      rpc('save_stages', [version, JSON.stringify(cards)]);
    const team = name => state.teams.find(item => item.name === name).id;

    await assert.rejects(saveTeam(null, '0', []), { code: '22023' });
    await assert.rejects(saveTeam(null, '4', ['001', '002', '003', '004'].map(id)), { code: '22023' });
    state = await saveTeam(null, 'Луч', [id('001')]);
    state = await saveTeam(null, 'Маяк', ['002', '003'].map(id));
    state = await saveTeam(null, 'Волна', ['004', '005', '006'].map(id));
    state = await rpc('import_students', [state.version, JSON.stringify(students)]);
    await assert.rejects(rpc('import_students', [state.version, JSON.stringify([students[0], students[0]])]),
      { code: '21000' });
    assert.deepEqual(await rpc('journal'), state);
    assert.deepEqual(Object.fromEntries(state.students.map(item => [item.externalId, item.code])), codes);
    assert.deepEqual(state.teams.map(item => item.memberIds.length).sort(), [1, 2, 3]);

    const card = {
      teamId: team('Маяк'), stageId: 's1', memberIds: ['002', '003'].map(id),
      criteria: { kind: 'sprint', responses: 3, conclusion: true, private: 'discarded' },
      personal: [
        { studentId: id('002'), score: 5, absent: false },
        { studentId: id('003'), score: 3, absent: false },
      ],
      comment: 'Закрытый комментарий',
    };
    state = await saveStages([card]);
    await asRole('anon');
    const publicRows = await rpc('progress');
    const totals = (progress, stageId) => ['002', '003'].map(key => {
      const row = progress.rows.find(item => item.code === codes[key]);
      const stage = row.stages.find(item => item.stageId === stageId);
      return stage.criteria.responses + Number(stage.criteria.conclusion) + stage.personalScore;
    });
    assert.deepEqual(totals(publicRows, 's1'), [9, 7]);
    assert.match(publicRows.updatedAt, /Z$/);
    const exposed = JSON.stringify(publicRows);
    assert.doesNotMatch(exposed, /externalId|studentId|teamId|Закрытый|Миронов|absent|discarded/);
    await assert.rejects(rpc('save_stages', [state.version, JSON.stringify([card])]), { code: '42501' });
    await asRole('authenticated', 'user_teacher');

    card.criteria.responses = 5;
    const previousVersion = state.version;
    state = await saveStages([card]);
    assert.deepEqual(totals(await rpc('progress'), 's1'), [11, 9]);
    await assert.rejects(saveStages([card], previousVersion), { code: '40001' });
    state = await saveStages([card]);
    assert.equal(state.stages.length, 1);

    state = await saveTeam(team('Луч'), 'Луч', [id('001'), id('003')]);
    const old = state.stages[0];
    assert.deepEqual(new Set(old.memberIds), new Set(card.memberIds));
    const transferred = (await rpc('progress')).rows.find(row => row.code === codes['003']);
    assert.equal(transferred.teamName, 'Луч');
    assert.equal(transferred.stages[0].personalScore, 3);
    const newSprint = {
      ...card, teamId: team('Луч'), stageId: 's2', memberIds: ['001', '003'].map(id),
      personal: [
        { studentId: id('001'), score: null, absent: false },
        { studentId: id('003'), score: 0, absent: true },
      ],
    };
    await assert.rejects(saveStages([{ ...newSprint, teamId: team('Маяк') }]), { code: '22023' });
    state = await saveStages([newSprint]);
    assert.deepEqual(state.stages.find(stage => stage.stageId === 's2').teamId, team('Луч'));

    const other = {
      ...card, teamId: team('Луч'), memberIds: ['001', '003'].map(id),
      personal: [
        { studentId: id('001'), score: 0, absent: true },
        { studentId: id('003'), score: null, absent: false },
      ],
    };
    await assert.rejects(saveStages([other]), { code: '23505' });
    assert.deepEqual(await rpc('journal'), state);
    const corrected = { ...card, memberIds: [id('002')], personal: [card.personal[0]] };
    state = await saveStages([other, corrected]);
    assert.equal(state.stages.length, 3);

    const defense = {
      ...corrected, stageId: 'defense', personal: [],
      criteria: { kind: 'defense', checks: Array(8).fill(false), confirmed: false },
    };
    state = await saveStages([defense]);
    const defenseFor = async () => (await rpc('progress')).rows
      .find(row => row.code === codes['002']).stages.find(stage => stage.stageId === 'defense');
    assert.equal(await defenseFor(), undefined);
    defense.criteria.confirmed = true;
    state = await saveStages([defense]);
    assert.equal((await defenseFor()).criteria.confirmed, true);
    assert.equal((await defenseFor()).personalScore, null);

    state = await rpc('import_students', [state.version, JSON.stringify([{ ...students[1], name: 'Илья Тестов' }])]);
    assert.equal(state.students.find(student => student.externalId === '002').code, codes['002']);
    assert.equal(state.students.find(student => student.externalId === '002').name, 'Илья Тестов');
    assert.equal(state.stages.length, 4);
  } finally {
    await db.close();
  }
});
