import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';

const require = process.env.GRADING_TEST_DEPS
  ? createRequire(path.join(process.env.GRADING_TEST_DEPS, 'package.json'))
  : createRequire(import.meta.url);
const { chromium } = require('playwright-core');
const root = path.resolve(process.env.GRADING_ROOT ?? process.cwd());
const prefix = '/grading-system/';
const types = { '.js': 'application/javascript', '.css': 'text/css', '.html': 'text/html' };
const server = createServer(async (request, response) => {
  const relative = new URL(request.url, 'http://localhost').pathname.slice(prefix.length);
  const target = path.resolve(root, relative || 'index.html');
  if (!target.startsWith(root + path.sep)) {
    response.writeHead(404).end();
    return;
  }
  try {
    const data = await readFile(target);
    response.writeHead(200, { 'Content-Type': (types[path.extname(target)] ?? 'text/plain') + '; charset=utf-8' }).end(data);
  } catch {
    response.writeHead(404).end();
  }
});
await new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const base = 'http://127.0.0.1:' + server.address().port + prefix;
let browser;
let db;

async function expectText(locator, pattern) {
  await locator.waitFor();
  await locator.page().waitForFunction(({ target, expression }) => {
    const node = document.querySelector(target);
    return node && new RegExp(expression).test(node.textContent);
  }, { target: await locator.evaluate(node => {
    const tag = 'data-browser-check';
    node.setAttribute(tag, 'yes');
    return '[' + tag + '="yes"]';
  }), expression: pattern.source });
  await locator.evaluate(node => node.removeAttribute('data-browser-check'));
}

async function testStandalone() {
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(base + 'tests/ui/demo.html');
  await page.getByRole('combobox', { name: 'Этап' }).selectOption('s1');
  const responses = page.getByRole('combobox', { name: 'Ответы разных клиентов' });
  assert.equal(await responses.inputValue(), '3');
  await responses.selectOption('5');
  await page.getByRole('button', { name: 'Сбой следующей записи' }).click();
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await page.getByText('Тестовый сбой записи.').waitFor();
  assert.equal(await responses.inputValue(), '5');

  await page.getByRole('button', { name: 'Конфликт следующей записи' }).click();
  await page.getByRole('button', { name: 'Повторить сохранение' }).click();
  await page.getByRole('button', { name: 'Сверить изменения' }).click();
  await page.getByRole('button', { name: 'Оставить правки' }).click();
  assert.equal(await responses.inputValue(), '5');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await page.getByText('Оценка сохранена.').waitFor();

  await page.getByRole('button', { name: 'Ведомость' }).click();
  await page.getByRole('button', { name: 'Илья Миронов', exact: true }).click();
  assert.match(await page.locator('.register-detail:not([hidden])').innerText(), /6\/6 · лично 5\/5/);
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Скачать CSV' }).click();
  const csv = await readFile(await (await downloading).path(), 'utf8');
  assert.match(csv, /"Илья Миронов","K7FR","Маяк",6,5/);
  await page.getByRole('button', { name: 'Редактировать · Спринт 1', exact: true }).click();
  assert.equal(await responses.inputValue(), '5');
  await responses.selectOption('4');
  await page.getByRole('button', { name: 'Ведомость' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Отменить правки' }).click();
  await page.getByRole('button', { name: 'Экран студента' }).click();

  await page.getByRole('searchbox').fill('P2LN');
  const row = page.locator('.progress-row');
  await expectText(row.locator('.sum'), /9/);
  await page.getByRole('button', { name: 'Разбивка баллов · P2LN' }).click();
  await page.getByText('Ответы клиентов — 5.', { exact: false }).waitFor();
  await page.getByText('Рассчитать свой вариант').click();
  await row.getByRole('checkbox').first().check();
  await expectText(row.locator('.what-if-result'), /Защита 3\/20/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Мобильный стенд: редактирование, повтор, конфликт, CSV, поиск и прогноз прошли.');
}

async function testIntegrated() {
  const teacher = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const guest = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = [];
  for (const page of [teacher, guest]) page.on('pageerror', error => errors.push(error.message));

  // Real entry points first, with the checked-in unconfigured services.
  await guest.goto(base);
  await guest.getByText('Подключение к сервису ещё не настроено.').waitFor();
  await guest.getByRole('heading', { name: 'Как получить 100 баллов' }).waitFor();
  await teacher.goto(base + 'teacher.html');
  await teacher.getByRole('heading', { name: 'Кабинет недоступен' }).waitFor();

  // Local substitutes are installed outside the application. Writes execute the real migration.
  const { PGlite } = require('@electric-sql/pglite');
  db = new PGlite();
  await db.exec('create role anon; create role authenticated;');
  await db.exec(await readFile(path.join(root, 'supabase/migrations/20261219000100_grading.sql'), 'utf8'));
  const iss = 'https://clerk.example.test';
  await db.query('insert into grading_private.teacher values ($1,$2)', [iss, 'teacher']);
  let sqlQueue = Promise.resolve();
  const publishableKey = 'pk_test_' + Buffer.from('clerk.example.test$').toString('base64');
  const testConfig = {
    clerkPublishableKey: publishableKey, clerkSignInUrl: 'https://clerk.example.test/sign-in',
    supabaseUrl: 'https://db.example.test/', supabasePublishableKey: 'sb_publishable_test',
  };

  let signedIn = false;
  const responses = {
    grading_is_teacher: ['', []],
    grading_journal: ['', []],
    grading_progress: ['', []],
    grading_save_stages: ['$1,$2', ['expected_version', 'changes']],
    grading_import_students: ['$1,$2', ['expected_version', 'rows']],
    grading_save_team: ['$1,$2,$3,$4::uuid[]', ['expected_version', 'target_id', 'team_name', 'member_ids']],
  };
  for (const page of [teacher, guest]) {
    const headers = {
      'access-control-allow-origin': '*', 'access-control-allow-methods': 'POST, OPTIONS',
      'access-control-allow-headers': 'apikey, authorization, content-type',
    };
    await page.route('**/src/platform/config.js', route => route.fulfill({
      contentType: 'application/javascript', body: 'export const config = ' + JSON.stringify(testConfig),
    }));
    await page.route('https://clerk.example.test/npm/**', route => route.fulfill({
      headers, contentType: 'application/javascript',
      body: `
        window.Clerk = {
          get session() { return ${signedIn && page === teacher} ? { getToken: async () => 'teacher-test' } : null },
          async load() {},
          async redirectToSignIn({signInForceRedirectUrl}) { location.assign(signInForceRedirectUrl) },
          async signOut() {}
        };
      `,
    }));
    await page.route('https://db.example.test/rest/v1/rpc/**', async route => {
      if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const work = async () => {
        const request = route.request();
        const allowed = page === teacher && request.headers().authorization === 'Bearer teacher-test';
        const fn = new URL(request.url()).pathname.split('/').at(-1);
        assert.ok(Object.hasOwn(responses, fn));
        const [placeholders, keys] = responses[fn];
        const params = request.postDataJSON();
        await db.exec('set role ' + (allowed ? 'authenticated' : 'anon'));
        await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(
          allowed ? { role: 'authenticated', iss, sub: 'teacher' } : { role: 'anon' },
        )]);
        const values = keys.map(key => Array.isArray(params[key]) && key !== 'member_ids'
          ? JSON.stringify(params[key]) : params[key]);
        try {
          const result = await db.query('select public.' + fn + '(' + placeholders + ') as result', values);
          await route.fulfill({ headers, json: result.rows[0].result });
        } catch (error) {
          await route.fulfill({ headers, status: 400, json: { code: error.code } });
        }
      };
      sqlQueue = sqlQueue.then(work, work);
      await sqlQueue;
    });
  }

  await teacher.goto(base + 'teacher.html');
  await teacher.getByRole('heading', { name: 'Вход преподавателя' }).waitFor();
  signedIn = true;
  await teacher.getByRole('button', { name: 'Войти', exact: true }).click();
  await teacher.getByRole('button', { name: 'Студенты и команды' }).click();
  await teacher.locator('input[type=file]').setInputFiles({
    name: 'students.csv', mimeType: 'text/csv',
    buffer: Buffer.from('id,name\n002,Илья Миронов\n003,Дарья Лебедева'),
  });
  await teacher.getByRole('button', { name: 'Подтвердить импорт' }).click();
  await teacher.getByText('Список сохранён.').waitFor();
  await teacher.getByLabel('Название команды').fill('Маяк');
  await teacher.getByRole('checkbox', { name: 'Илья Миронов' }).check();
  await teacher.getByRole('checkbox', { name: 'Дарья Лебедева' }).check();
  await teacher.getByRole('button', { name: 'Сохранить команду' }).click();
  await teacher.getByText('Состав команды сохранён.').waitFor();

  await teacher.getByRole('button', { name: 'Журнал', exact: true }).click();
  const answers = teacher.getByRole('combobox', { name: 'Ответы разных клиентов' });
  await answers.selectOption('3');
  await teacher.getByRole('checkbox', { name: 'Есть вывод', exact: false }).check();
  await teacher.getByRole('combobox', { name: 'Личный вклад · Илья Миронов' }).selectOption('5');
  await teacher.getByRole('combobox', { name: 'Личный вклад · Дарья Лебедева' }).selectOption('3');
  await teacher.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await teacher.getByText('Оценка сохранена.').waitFor();

  await guest.goto(base);
  await guest.waitForFunction(() => Array.from(document.querySelectorAll('.progress-row .sum .point-value'))
    .map(node => Number(node.textContent)).sort().join(',') === '7,9');
  assert.doesNotMatch(await guest.locator('main').innerText(), /Илья|Дарья/);
  await teacher.reload();
  await teacher.getByRole('combobox', { name: 'Этап' }).selectOption('s1');
  assert.equal(await answers.inputValue(), '3');
  await answers.selectOption('5');
  await teacher.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await teacher.getByText('Оценка сохранена.').waitFor();
  await guest.getByRole('button', { name: 'Обновить', exact: true }).click();
  await guest.waitForFunction(() => Array.from(document.querySelectorAll('.progress-row .sum .point-value'))
    .map(node => Number(node.textContent)).sort((a, b) => a - b).join(',') === '9,11');
  signedIn = false;
  await teacher.getByRole('button', { name: 'Выйти', exact: true }).click();
  await teacher.getByRole('heading', { name: 'Прогресс курса' }).waitFor();
  await teacher.goBack();
  if (!new URL(teacher.url()).pathname.endsWith('teacher.html')) await teacher.goto(base + 'teacher.html');
  await teacher.getByRole('heading', { name: 'Вход преподавателя' }).waitFor();
  assert.deepEqual(errors, []);
  console.log('Объединённые страницы: вход с тестовым Clerk, импорт и запись в PostgreSQL, 9/7 → 11/9, выход прошли.');
}

try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
  await testStandalone();
  if (process.env.GRADING_INTEGRATED === '1') await testIntegrated();
} finally {
  await browser?.close();
  await db?.close();
  await new Promise(resolve => server.close(resolve));
}
