import { journalRows, rosterCsv } from '../grading/results.js';
import { STAGES } from '../grading/rules.js';
import { button, element as el } from './dom.js';
import { groupByTeam } from './grade-groups.js';

export function renderRegister(journal, openStage) {
  const results = journalRows(journal);
  const search = el('input', { type: 'search', placeholder: 'Имя, фамилия или команда', 'aria-label': 'Поиск по оценкам' });
  const evaluate = button('Поставить баллы', () => openStage({ teamId: null, stageId: 's1', studentIds: [] }), 'button button-primary');
  const table = el('table', { class: 'register-table grouped-grades' });
  const columns = ['Студент', ...STAGES.map(stage => stage.short), 'Итого /100', 'Оценка'];
  function render() {
    const query = search.value.trim().toLocaleLowerCase('ru');
    const rows = results.filter(row => [row.name, row.teamName].some(value => value?.toLocaleLowerCase('ru').includes(query)));
    table.replaceChildren(el('thead', {}, el('tr', {}, columns.map(label => el('th', { scope: 'col' }, label)))),
      ...groupByTeam(rows).map(group => el('tbody', { 'aria-label': 'Команда: ' + group.name },
        el('tr', { class: 'team-heading' }, el('th', { colspan: columns.length, scope: 'rowgroup' },
          el('div', { class: 'team-heading-content' }, el('span', { class: 'team-heading-name' }, group.name),
            button('Оценить команду', () => openStage({ teamId: group.key, stageId: 's1', studentIds: [] }),
              'button button-small', { disabled: group.key === null, 'aria-label': 'Оценить команду · ' + group.name })))),
        group.rows.map(row => el('tr', {}, el('th', { scope: 'row', class: 'student-name' }, row.name),
          row.stages.map(stage => {
            const teamId = stage.record?.teamId ?? row.currentTeamId;
            const points = stage.kind === 'sprint' ? (stage.team ?? '—') + ' / ' + (stage.personal ?? '—') : stage.team ?? '—';
            return el('td', {}, button(points, () => openStage({ stageId: stage.id, teamId, studentIds: [row.id] }), 'text-button numeric',
              { disabled: !teamId, 'aria-label': row.name + ' · ' + stage.title }));
          }), el('td', { class: 'numeric sum' }, row.total), el('td', { title: row.status }, row.grade ?? '—'))))));
    if (!rows.length) table.append(el('tbody', {}, el('tr', {}, el('td', { colspan: columns.length, class: 'empty' }, 'Студентов пока нет.'))));
  }
  search.addEventListener('input', render);
  render();
  const csv = button('Скачать CSV', () => {
    const ordered = groupByTeam(results).flatMap(group => group.rows);
    const url = URL.createObjectURL(new Blob([rosterCsv(ordered)], { type: 'text/csv;charset=utf-8' }));
    const anchor = el('a', { href: url, download: 'grades.csv' });
    anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  return el('section', { class: 'panel' }, el('div', { class: 'toolbar' }, evaluate, search, csv),
    el('div', { class: 'table-scroll' }, table),
    el('p', { class: 'legend muted' }, 'Спринт: команда / вклад. Нажмите оценку для изменения.'));
}
