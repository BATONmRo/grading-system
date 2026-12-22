import { STAGES } from '../grading/rules.js';
import { calculateResult } from '../grading/results.js';
import { button, element as el, feedback, masthead } from './dom.js';
import { groupByTeam } from './grade-groups.js';

export function mountStudent(root, { loadProgress }, { home = './index.html', teacher = './teacher.html' } = {}) {
  const search = el('input', { type: 'search', 'aria-label': 'Имя или команда', placeholder: 'Имя, фамилия или команда' });
  const notice = feedback();
  const table = el('div', { class: 'table-scroll' });
  const columns = ['Студент', 'Итого /100', 'Оценка', ...STAGES.map(stage => stage.short)];
  let rows = [];
  let active = true;

  function render() {
    const query = search.value.trim().toLocaleLowerCase('ru');
    const visible = rows.filter(row => [row.name, row.teamName].some(value => value?.toLocaleLowerCase('ru').includes(query)));
    const groups = groupByTeam(visible);
    table.replaceChildren(el('table', { class: 'register-table public-grades grouped-grades' },
      el('thead', {}, el('tr', {}, columns.map(label => el('th', { scope: 'col' }, label)))),
      groups.map(group => el('tbody', { 'aria-label': 'Команда: ' + group.name },
        el('tr', { class: 'team-heading' }, el('th', { colspan: columns.length, scope: 'rowgroup' },
          el('span', { class: 'team-heading-name' }, group.name))),
        group.rows.map(row => el('tr', { class: 'progress-row' }, el('th', { scope: 'row', class: 'student-name' }, row.name),
          el('td', { class: 'numeric sum point-value' }, row.total), el('td', { title: row.status }, row.grade ?? '—'),
          row.stages.map(stage => el('td', { class: 'numeric' }, stage.kind === 'sprint'
            ? (stage.team ?? '—') + ' / ' + (stage.personal ?? '—') : stage.team ?? '—'))))))));
    if (!visible.length) table.append(el('p', { class: 'empty' }, rows.length ? 'Ничего не найдено.' : 'Оценок пока нет.'));
  }
  const refresh = button('Обновить', async () => {
    refresh.disabled = true;
    try {
      const progress = await loadProgress();
      if (!active) return;
      rows = progress.rows.map(calculateResult);
      render(); notice.show();
    } catch (error) { if (active) notice.show(error.message, 'warning'); }
    finally { refresh.disabled = false; }
  });
  search.addEventListener('input', render);
  root.replaceChildren(masthead(home, el('a', { class: 'button', href: teacher }, 'Админка')),
    el('main', { class: 'wrap page form-stack' }, el('h1', { class: 'compact-title' }, 'Оценки'),
      el('section', { class: 'panel' }, el('div', { class: 'toolbar' }, search, refresh), notice.view, table,
        el('p', { class: 'legend muted' }, 'Спринт: команда / вклад. «—» — оценка не выставлена.'))));
  refresh.click();
  return () => { active = false; };
}
