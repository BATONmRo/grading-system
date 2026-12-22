import { STAGES } from '../grading/rules.js';
import { calculateResult } from '../grading/results.js';
import { badge, button, element as el, feedback, masthead } from './dom.js';
import { groupByTeam } from './grade-groups.js';

export function mountStudent(root, { loadProgress }, { home = './index.html', teacher = './teacher.html' } = {}) {
  const search = el('input', { type: 'search', 'aria-label': 'Имя или команда',
    placeholder: 'Имя, фамилия или команда' });
  const notice = feedback();
  const viewport = el('div', { class: 'table-scroll public-scroll', role: 'region', 'aria-label': 'Таблица оценок' });
  const table = el('table', { class: 'register-table public-grades grouped-grades' });
  const empty = el('p', { class: 'empty', role: 'status', hidden: true });
  const expanded = new Set();
  const columns = ['Студент', 'Итого /100', 'Оценка', ...STAGES.map(stage => stage.short)];
  let rows = [];
  let active = true;
  let loaded = false;
  const compact = window.matchMedia('(max-width: 820px)');
  const columnSpan = () => compact.matches ? 3 : columns.length;
  function resize() {
    table.querySelectorAll('.team-heading th, .grade-details td').forEach(cell => { cell.colSpan = columnSpan(); });
    viewport.tabIndex = compact.matches ? -1 : 0;
  }
  compact.addEventListener('change', resize);

  function studentRows(row, key) {
    const details = el('tr', { id: 'grade-details-' + key, class: 'grade-details', hidden: !expanded.has(key) },
      el('td', { colspan: columnSpan() },
        el('div', { class: 'grade-detail-content' },
          row.missing.length ? el('p', {}, 'Ждут оценки: ' + row.missing.map(stage => stage.title).join(', ')) : null,
          el('dl', { class: 'stage-breakdown' }, row.stages.map(stage => el('div', {},
            el('dt', {}, stage.title),
            el('dd', { class: 'numeric' }, stage.kind === 'sprint'
              ? 'Команда ' + (stage.team ?? '—') + ' · Вклад ' + (stage.personal ?? '—')
              : (stage.team ?? '—') + ' / ' + stage.maximum)))))));
    const toggle = button([
      badge(row.grade ?? row.status, row.tone), el('span', { class: 'grade-chevron', 'aria-hidden': 'true' }, '⌄'),
    ], () => {
      if (expanded.has(key)) expanded.delete(key);
      else expanded.add(key);
      details.hidden = !expanded.has(key);
      toggle.setAttribute('aria-expanded', String(!details.hidden));
    }, 'grade-toggle', {
      'aria-label': row.name + ' · ' + row.status + ' · Баллы по этапам',
      'aria-expanded': String(expanded.has(key)), 'aria-controls': details.id,
    });
    return [el('tr', { class: 'progress-row', onclick: event => {
      if (compact.matches && !toggle.contains(event.target) && !window.getSelection()?.toString()) toggle.click();
    } },
      el('th', { scope: 'row', class: 'student-name sticky-name' }, row.name),
      el('td', { class: 'numeric sum point-value' }, row.total),
      el('td', { class: 'grade-result' }, toggle),
      row.stages.map(stage => el('td', { class: 'numeric stage-column' }, stage.kind === 'sprint'
        ? (stage.team ?? '—') + ' / ' + (stage.personal ?? '—') : stage.team ?? '—'))), details];
  }

  function render() {
    const query = search.value.trim().toLocaleLowerCase('ru');
    const visible = rows.filter(row => [row.name, row.teamName].some(value => value?.toLocaleLowerCase('ru').includes(query)));
    if (!loaded) return;
    viewport.hidden = visible.length === 0;
    empty.hidden = visible.length > 0;
    empty.textContent = rows.length ? 'Ничего не найдено. Проверьте запрос или очистите поиск.' : 'Оценок пока нет.';
    table.replaceChildren(el('thead', {}, el('tr', {}, columns.map((label, index) =>
      el('th', { scope: 'col', class: index >= 3 ? 'stage-column' : null }, label)))),
    ...groupByTeam(visible).map(group => el('tbody', { 'aria-label': 'Команда: ' + group.name },
      el('tr', { class: 'team-heading' }, el('th', { colspan: columnSpan(), scope: 'rowgroup' },
        el('span', { class: 'team-heading-name' }, group.name))),
      group.rows.map(row => studentRows(row, row.displayId)))));
  }

  async function reload() {
    if (refresh.disabled) return;
    refresh.disabled = true;
    notice.show('Загружаем оценки…');
    try {
      const progress = await loadProgress();
      if (!active) return;
      rows = progress.rows.map((row, id) => ({ ...calculateResult(row), displayId: id }));
      loaded = true;
      expanded.clear();
      render();
      notice.show();
    } catch (error) {
      if (active) notice.show(error.message, 'warning', { label: 'Повторить', run: reload });
    } finally { refresh.disabled = false; }
  }

  const refresh = button('Обновить', reload);
  const clear = button('Очистить', () => {
    search.value = '';
    render();
    search.focus();
    clear.hidden = true;
  }, 'button button-quiet', { hidden: true });
  search.addEventListener('input', () => {
    clear.hidden = !search.value;
    render();
  });
  viewport.append(table);
  resize();
  viewport.hidden = true;
  root.replaceChildren(masthead(home, el('a', { class: 'button', href: teacher }, 'Админка')),
    el('main', { class: 'wrap page form-stack' }, el('h1', {}, 'Оценки'),
      el('section', { class: 'panel grades-panel' },
        el('div', { class: 'toolbar' }, el('div', { class: 'search search-control' }, search, clear), refresh),
        notice.view, empty, viewport,
        el('p', { class: 'legend muted' }, 'Спринт: команда / вклад. «—» — оценка не выставлена.'))));
  void reload();
  return () => { active = false; compact.removeEventListener('change', resize); };
}
