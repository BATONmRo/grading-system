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
  await page.getByRole('button', { name: 'Илья Миронов · Спринт 1', exact: true }).click();
  await page.getByRole('combobox', { name: 'Этап' }).selectOption('s1');
  const responses = page.getByRole('combobox', { name: 'Ответы разных клиентов' });
  assert.equal(await responses.inputValue(), '3');
  await responses.selectOption('5');
  await page.getByText('Сбой следующей записи', { exact: true }).evaluate(button => button.click());
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await page.getByText('Тестовый сбой записи.').waitFor();
  assert.equal(await responses.inputValue(), '5');

  await page.getByText('Конфликт следующей записи', { exact: true }).evaluate(button => button.click());
  await page.getByRole('button', { name: 'Повторить сохранение' }).click();
  await page.getByRole('button', { name: 'Сверить изменения' }).click();
  await page.getByRole('button', { name: 'Оставить правки' }).click();
  assert.equal(await responses.inputValue(), '5');
  await page.getByRole('button', { name: 'Сохранить', exact: true }).click();
  await page.getByText('Оценка сохранена.').waitFor();

  await page.keyboard.press('Escape');
  assert.equal(await page.getByRole('button', { name: 'Илья Миронов · Спринт 1', exact: true }).innerText(), '6 / 5');
  const downloading = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Скачать CSV' }).click();
  const csv = await readFile(await (await downloading).path(), 'utf8');
  assert.match(csv, /"Илья Миронов","K7FR","Маяк",6,5/);
  await page.getByRole('button', { name: 'Илья Миронов · Спринт 1', exact: true }).click();
  assert.equal(await responses.inputValue(), '5');
  await responses.selectOption('4');
  await page.keyboard.press('Escape');
  await page.getByRole('dialog', { name: 'Сохранить изменения?' }).getByRole('button', { name: 'Выйти без сохранения' }).click();
  await page.getByRole('button', { name: 'Экран студента' }).click();

  await page.getByRole('searchbox').fill('Дарья');
  const row = page.locator('.progress-row');
  await expectText(row.locator('.sum'), /9/);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  await page.close();
  console.log('Мобильный стенд: редактирование, повтор, конфликт, CSV и поиск прошли.');
}

try {
  browser = await chromium.launch({ executablePath: process.env.CHROME_BIN || undefined });
  await testStandalone();
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
