import { button, element as el } from '../ui/dom.js';
import { stages } from './catalog.js';

const paths = {
  arrow: 'M4 12h16m-7-7 7 7-7 7',
  back: 'M20 12H4m7-7-7 7 7 7',
  right: 'm9 5 7 7-7 7',
  down: 'm5 9 7 7 7-7',
  check: 'm6 12 4 4 8-8',
  done: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M7 12l3 3 6-6',
  circle: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0m-2 5 6 6',
  time: 'M3 11a9 9 0 1 1 2 7M3 5v6h6m3-4v5l4 2',
  qr: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zm7 0v3m-7 4h3m4-1v1',
  note: 'M4 17q-2 0-2-2V6q0-3 3-3h14q3 0 3 3v9q0 3-3 3H9l-5 4zm8-10v7m-3.5-3.5h7',
  paper: 'M21 11 12 20A6 6 0 0 1 3.5 11.5l8-8a4.2 4.2 0 0 1 6 6L10 17a2.1 2.1 0 0 1-3-3l7-7',
  lock: 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3',
  export: 'M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6',
  warn: 'm10 4-8 15q-1 2 1 2h18q2 0 1-2L14 4q-2-4-4 0zm2 5v4m0 4h.01',
  calendar: 'M3 5h18v16H3zM7 3v4m10-4v4M3 10h18',
  beacon: 'M6 22 9 9h6l3 13m-14 0h16M8 9V5l4-3 4 3v4M7 9h10M7 17l9-4',
  bolt: 'M14 2 4 14h7l-1 8 10-12h-7z',
  wave: 'M2 7q5-6 10 0t10 0M2 13q5-6 10 0t10 0M2 19q5-6 10 0t10 0',
  cube: 'm12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10',
  book: 'M12 6Q7 3 2 5v14q5-2 10 1 5-3 10-1V5q-5-2-10 1v14',
  launch: 'M5 19 19 5M6 5h13v13',
  close: 'M6 6l12 12M6 18 18 6',
};
export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('glyph');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}

export function emblem(name) {
  const index = [...name].reduce((n, c) => n + c.codePointAt(0), 0) % 4;
  const symbol = ({ маяк: 'beacon', искра: 'bolt', волна: 'wave' })[name.toLowerCase()] ||
    ['cube', 'wave', 'beacon', 'bolt'][index];
  return el('span', { class: 'emblem ' + symbol }, icon(symbol));
}

export const row = (...items) => el('div', { class: 'flex-row' }, items);
export const flex = (...items) => el('div', { class: 'inline' }, items);
export const primary = (label, go, attrs) => button(label, go, 'button button-primary', attrs);
export const quiet = (label, go, attrs) => button(label, go, 'button flat', attrs);
export const caption = value => el('span', { class: 'muted' }, value);
export const nameOf = (journal, id) => journal.students.find(s => s.id === id)?.name ?? 'Студент';
export const popup = (title, ...content) => {
  const dialog = el('dialog', { class: 'course-dialog', 'aria-label': title });
  dialog.append(row(el('h2', {}, title), quiet(icon('close'), () => dialog.close(), { 'aria-label': 'Закрыть' })), ...content.flat());
  document.body.append(dialog);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  dialog.showModal();
  return dialog;
};
export function stageSelect(stage, change, extra) {
  const select = el('select', { 'aria-label': 'Этап', onchange: () => change(select.value) },
    extra, stages.map(s => el('option', { value: s.id }, s.title + ' · ' + s.topic)));
  select.value = stage?.id || 'all';
  return select;
}
export function search(placeholder, value, run) {
  return el('label', { class: 'find' }, icon('search'),
    el('input', { type: 'search', placeholder, 'aria-label': placeholder, value, oninput: event => run(event.target.value) }));
}
export function header(user, nav) {
  const initials = user.name.split(/\s+/).slice(0, 2).map(s => s[0]).join('').toUpperCase();
  return el('header', { class: 'course-head' }, el('div', { class: 'sheet' },
    el('a', { class: 'course-name', href: './' }, el('img', { src: './assets/course-mark.svg', alt: '', width: 38, height: 38 }),
      'От MVP до бизнеса'),
    nav, el('a', { href: '/dashboard', class: 'home-link', title: 'Вернуться в дашборд SITMO AI' },
      'SITMO AI', icon('launch')), el('span', { class: 'avatar', title: user.name }, initials)));
}
