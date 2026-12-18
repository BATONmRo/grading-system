import { journalRows, resultText, rosterCsv } from '../grading/results.js';
import { SPRINTS } from '../grading/rules.js';
import { badge, button, element as el, feedback } from './dom.js';
import { stageBreakdown } from './student.js';

export function renderRegister(journal, openStage) {
  const results = journalRows(journal).sort((a, b) =>
    (a.teamName ?? '').localeCompare(b.teamName ?? '', 'ru') || a.name.localeCompare(b.name, 'ru'));
  const search = el('input', { type: 'search', placeholder: 'Например, Соколова или K7FR',
    'aria-label': 'ФИО или код студента' });
  const body = el('tbody');
  const status = feedback();
  const expanded = new Set();
  const labels = ['Студент', 'Код', 'Команда',
    ...SPRINTS.map(stage => stage.short),
    'Экватор', 'Команда /50', 'Лично /30', 'Защита /20', 'Всего /100', 'Статус'];
  const grid = el('table', { class: 'register-table' },
    el('caption', { class: 'sr-only' }, 'Оценки студентов'),
    el('thead', {}, el('tr', {}, labels.map(label => el('th', { scope: 'col' }, label)))), body);

  const searchLabel = el('label', { class: 'field search' }, el('span', {}, 'ФИО или код студента'), search);
  const csv = button('Скачать CSV', () => {
    const url = URL.createObjectURL(new Blob([rosterCsv(results)], { type: 'text/csv;charset=utf-8' }));
    const anchor = el('a', { href: url, download: 'grading-system.csv' });
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, 'button', { disabled: !results.length });

  async function copy(row, copySection) {
    const text = resultText(row);
    try {
      await navigator.clipboard.writeText(text);
      status.show('Разбор скопирован.', 'success');
    } catch {
      const field = el('textarea', { rows: '6', readonly: true, 'aria-label': 'Текст разбора' });
      field.value = text;
      copySection.replaceChildren(el('p', {}, 'Выделенный разбор можно скопировать вручную.'), field);
      field.focus();
      field.select();
    }
  }

  function renderRows() {
    const query = search.value.trim().toLocaleLowerCase('ru');
    const visible = results.filter(row => [row.name, row.code].some(value =>
      value.toLocaleLowerCase('ru').includes(query)));
    body.replaceChildren(...visible.flatMap(row => {
      const detailId = 'result-' + row.id;
      const isOpen = expanded.has(row.id);
      const detail = el('tr', { id: detailId, hidden: !isOpen, class: 'register-detail' });
      const toggle = button(row.name, () => {
        detail.hidden = !detail.hidden;
        detail.hidden ? expanded.delete(row.id) : expanded.add(row.id);
        toggle.setAttribute('aria-expanded', String(!detail.hidden));
      }, 'text-button', { 'aria-expanded': String(isOpen), 'aria-controls': detailId });
      const copySection = el('div', { class: 'copy-result' });
      function edit(target) {
        const teamId = target.record?.teamId ?? row.currentTeamId;
        if (teamId) openStage({ stageId: target.id, teamId });
        else status.show('Для редактирования назначьте студента в команду.', 'warning');
      }
      function stageCell(stage) {
        const points = (stage.team ?? '—') + (stage.kind === 'sprint' ? ' / ' + (stage.personal ?? '—') : '');
        return el('td', {}, button(points, () => edit(stage), 'text-button numeric', {
          'aria-label': 'Редактировать · ' + row.name + ' · ' + stage.title + ' · ' + points,
        }));
      }
      const main = el('tr', {},
        el('th', { scope: 'row', class: 'sticky-name' }, toggle), el('td', { class: 'numeric' }, row.code),
        el('td', {}, row.teamName ?? 'Без команды'),
        row.stages.filter(stage => stage.kind !== 'defense').map(stageCell),
        el('td', { class: 'numeric' }, row.team), el('td', { class: 'numeric' }, row.personal),
        stageCell(row.stages.at(-1)),
        el('td', { class: 'sum numeric' }, row.total), el('td', {}, badge(row.status, row.tone)));
      detail.append(el('td', { colspan: labels.length },
        el('div', { class: 'register-breakdown' },
          button('Скопировать разбор', () => copy(row, copySection)), copySection,
          row.missing.length ? el('p', { class: 'muted' }, 'Осталось проверить · '
            + row.missing.map(stage => stage.title).join(', ')) : null, stageBreakdown(row, edit))));
      return [main, detail];
    }));
    if (!visible.length) {
      body.append(el('tr', {}, el('td', { colspan: labels.length, class: 'empty' }, results.length
        ? 'По этому запросу студентов нет.' : 'В журнале пока нет студентов.')));
    }
  }

  search.addEventListener('input', renderRows);
  renderRows();
  return el('section', { class: 'panel' }, el('div', { class: 'toolbar' }, searchLabel, csv),
    el('p', { class: 'muted legend' }, 'В колонках С1–С6 указаны командный и личный баллы. «—» означает, что оценка ещё не выставлена.'),
    status.view, el('div', { class: 'table-scroll', tabindex: '0', 'aria-label': 'Таблица оценок' }, grid));
}
