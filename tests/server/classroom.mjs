import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';

const service = spawn(process.env.PYTHON || '.venv/bin/python', ['tests/server/classroom_fixture.py'],
  { stdio: ['ignore', 'pipe', 'inherit'] });
let browser;
const errors = [];
const shots = '.tools/screenshots/';
const click = (p, name) => p.getByRole('button', { name, exact: true }).click();
async function capture(p, name) {
  await p.evaluate(() => document.fonts.ready);
  assert.doesNotMatch(await p.locator('body').innerText(), /\[object |undefined|false|null/);
  const overflow = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
  assert.equal(overflow, 0, name + ': horizontal page overflow ' + overflow);
  await p.screenshot({ path: shots + name + '.png', fullPage: true });
}

try {
  const lines = createInterface({ input: service.stdout });
  const base = (await lines[Symbol.asyncIterator]().next()).value;
  assert.ok(base);
  await mkdir(shots, { recursive: true });
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
  async function create(actor, width, height) {
    const page = await browser.newPage({ viewport: { width, height }, locale: 'ru-RU' });
    page.setDefaultTimeout(5000);
    page.on('pageerror', err => { errors.push(err); console.error(err); });
    if (process.env.SITMO_FONT_DIR) await page.route('**/dashboard/assets/*.woff2', route =>
      route.fulfill({ path: process.env.SITMO_FONT_DIR + '/' + route.request().url().split('/').pop() }));
    await page.context().addCookies([{ name: 'sitmo_dash_session', value: actor, url: new URL(base).origin + '/dashboard/' }]);
    await page.addInitScript(() => localStorage.setItem('sitmo-stage', 's2'));
    await page.goto(base);
    return page;
  }
  const teacher = await create('teacher', 1440, 900);
  await teacher.getByText('5 из 6').first().waitFor();
  await capture(teacher, 'course-teacher');
  for (const width of [360, 390, 768, 960, 1024]) {
    await teacher.setViewportSize({ width, height: 840 });
    await capture(teacher, 'course-teacher-' + width);
  }
  await teacher.setViewportSize({ width: 1440, height: 900 });
  await click(teacher, 'Первые контакты');
  await teacher.getByText('Открыть в Telegram').waitFor();
  await capture(teacher, 'course-materials');
  await click(teacher, 'Применить и вернуться');
  await click(teacher, 'Ведомость');
  await teacher.getByText('Нет оценки за вклад').waitFor();
  await capture(teacher, 'course-review');
  assert.equal(await teacher.getByRole('button', { name: 'Закрыть спринт' }).isDisabled(), true);
  await click(teacher, 'Оценить вклад');
  await teacher.getByRole('button', { name: /^Ирина Белова · 3 ·/ }).click();
  await click(teacher, 'Сохранить и далее');
  await teacher.getByRole('button', { name: 'Закрыть спринт' }).waitFor();
  const student = await create('2', 390, 844);
  await student.getByText('Мои баллы').waitFor();
  assert.equal(await student.locator('.total strong').innerText(), '10');
  await click(teacher, 'Закрыть спринт');
  await click(teacher, 'Опубликовать');
  await teacher.getByText('Этап опубликован').waitFor();
  await student.reload();
  await student.getByText('Мои баллы').waitFor();
  assert.equal(await student.locator('.total strong').innerText(), '19');
  await capture(student, 'course-progress');
  await student.locator('.result-line').first().click();
  await student.getByText(/В списке 12/).waitFor();
  await capture(student, 'course-breakdown');
  await click(student, 'Мои баллы');
  await click(student, 'Все задания');
  await student.getByLabel('Этап').selectOption('s3');
  await student.locator('textarea').first().fill('Проверили спрос.');
  await click(student, 'Сдать работу');
  await student.getByText('Работа отправлена').waitFor();
  await click(teacher, 'Занятие');
  await click(teacher, 'Показать QR');
  await click(teacher, 'Перевыпустить QR');
  await click(teacher, 'Выдать новый QR');
  const qrUrl = await teacher.getByRole('link', { name: 'Открыть форму отметки' }).getAttribute('href');
  assert.ok(qrUrl.startsWith(base + 'checkin.html#checkin='));
  await student.goto(qrUrl);
  await click(student, 'Отметиться');
  await student.getByText('Вы уже отметились').waitFor();
  await capture(student, 'course-qr');
  const newcomer = await create('12', 360, 800);
  await newcomer.goto(qrUrl);
  await newcomer.getByRole('combobox', { name: 'Команда' }).selectOption('new');
  await newcomer.getByPlaceholder('Название команды').fill('Новая команда');
  await click(newcomer, 'Отметиться');
  await newcomer.getByText('Вы отметились').waitFor();
  await capture(newcomer, 'course-checkin');
  await teacher.keyboard.press('Escape');
  await click(teacher, 'Команды');
  await click(teacher, 'Добавить из SITMO');
  await teacher.getByText('Все участники уже в журнале').waitFor();
  await click(teacher, 'Ведомость');
  await click(teacher, 'История оценок');
  await teacher.getByRole('dialog').getByText(/Этап опубликован/).first().waitFor();
  await teacher.keyboard.press('Escape');
  assert.deepEqual(errors, []);
  console.log('PASS: SITMO class, sheet, publication, private results, materials, QR and roster');
} finally {
  await browser?.close();
  service.kill();
}
