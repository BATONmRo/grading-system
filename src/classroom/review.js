import { journalRows, rosterCsv, teamPoints } from '../grading/results.js';
import { savedStage, teamsForStage } from '../ui/editor.js';
import { button, confirmAction, element as el, formatTime } from '../ui/dom.js';
import { request } from '../platform/local.js';
import { stageFor } from './catalog.js';
import { caption, emblem, flex, icon, nameOf, popup, primary, row, search, stageSelect } from './ui.js';

export function availableTeams(journal, stage) {
  const claimed = new Set(journal.stages.filter(s => s.stageId === stage.id).flatMap(s => s.memberIds));
  return teamsForStage(journal, stage.id).map(team => {
    const saved = savedStage(journal, team.id, stage.id);
    return { ...team, memberIds: saved?.memberIds || team.memberIds.filter(id => !claimed.has(id)) };
  }).filter(team => team.memberIds.length);
}

function summary(card, journal) {
  if (!card) return 'Нет оценки';
  return ['Команда ' + (teamPoints(card.criteria) ?? '–'),
    ...card.personal.map(p => nameOf(journal, p.studentId) + ' ' + (p.absent ? 'пропуск' : p.score ?? '–'))].join(' · ');
}

export async function history(journal) {
  const events = await request('/admin/history');
  popup('История оценок', events.length ? events.map(event =>
    el('section', { class: 'paper stack' }, el('h3', {}, [stageFor(event.stageId).title, event.team].filter(Boolean).join(' · ')),
      caption(formatTime(event.at) + ' · ' + event.actor),
      event.team && [el('p', {}, 'Было · ' + summary(event.previous, journal)),
        el('p', {}, 'Стало · ' + summary(event.current, journal))],
      event.reason && el('strong', {}, event.reason))) : caption('Здесь появятся сохранённые оценки и исправления.'));
}

function download(journal) {
  const a = el('a', { download: 'grades.csv', href: URL.createObjectURL(
    new Blob([rosterCsv(journalRows(journal))], { type: 'text/csv;charset=utf-8' })) });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function review({ journal, stage, select, open, onHistory, publish, busy }) {
  const all = !stage;
  const published = stage && journal.published[stage.id];
  const roster = journalRows(journal);
  const teams = all ? journal.teams : availableTeams(journal, stage);
  const members = new Set(teams.flatMap(t => t.memberIds));
  // Bring unfinished teams into view when checking for missing scores.
  if (!all) teams.sort((a, b) => Number(pendingTeam(b)) - Number(pendingTeam(a)));
  function pendingTeam(team) {
    return team.memberIds.some(id => {
      const entry = roster.find(r => r.id === id).stages.find(s => s.id === stage.id);
      return entry.team === null || Boolean(stage.criteria && entry.personal === null);
    });
  }
  const groups = [...teams, { name: all ? 'Без команды' : 'Без команды на этапе',
    memberIds: roster.filter(s => !members.has(s.id)).map(s => s.id) }];
  const people = groups.flatMap(team => team.memberIds.map(id => {
    const person = roster.find(r => r.id === id);
    const grade = person.stages.find(s => s.id === stage?.id);
    const missing = grade?.team === null || (stage?.criteria && grade.personal === null);
    return { team, person, grade, missing };
  }));
  const pending = people.filter(p => p.missing);
  const table = el('table', { class: 'sheet-table' });
  const result = el('div', { class: 'paper book-panel' }, el('div', { class: 'table-scroll' }, table));
  function filter(query) {
    table.replaceChildren(el('thead', {}, el('tr', {},
      (all ? ['Студент', 'Команда', 'Вклад', 'Защита', 'Итог', 'Оценка'] :
        stage.criteria ? ['Студент', 'Команда', 'Вклад', 'За спринт'] : ['Студент', 'Баллы'])
        .map(label => el('th', {}, label)))));
    const list = people.filter(p => (p.person.name + ' ' + p.team.name).toLowerCase().includes(query.trim().toLowerCase()));
    const cols = all ? 6 : stage.criteria ? 4 : 2;
    for (const team of groups) {
      const rows = list.filter(p => p.team === team);
      if (!rows.length) continue;
      const body = el('tbody', {}, el('tr', {}, el('th', { colspan: cols }, flex(emblem(team.name), team.name))));
      for (const { person, grade, missing } of rows) {
        const edit = () => open(team.id || person.currentTeamId, person.id);
        const score = value => el('td', {}, button(value ?? '–', edit, value === null ? 'grade-cell unset' : 'grade-cell', {
          'aria-label': person.name + ' · ' + (value ?? 'Оценить') }));
        body.append(el('tr', { class: missing && !published ? 'missing' : '' },
          el('th', { scope: 'row' }, person.name),
          all ? [person.team, person.personal, person.defense ?? '–', person.total, person.grade ?? person.status]
            .map(value => el('td', {}, value)) :
            [score(grade.team), stage.criteria && [score(grade.personal),
              el('td', {}, missing ? '–' : grade.team + grade.personal)]]));
      }
      table.append(body);
    }
    if (!list.length) table.append(el('tbody', {}, el('tr', {}, el('td', { colspan: cols },
      people.length ? 'Нет совпадений' : 'Добавьте участников на вкладке «Команды».'))));
  }
  filter('');
  const closed = published && el('div', { class: 'stack' }, flex(icon('done'), 'Этап опубликован'),
    caption(formatTime(published)), caption('Чтобы изменить оценку, нажмите на балл в таблице и укажите причину.'));
  const first = pending[0];
  const done = roster.length - pending.length;
  const close = async () => {
    if (await confirmAction('Опубликовать оценки?', stage.title + '. Студенты увидят свои баллы и комментарии для команды. Для исправлений понадобится причина.', [
      { label: 'Опубликовать', value: 'yes', primary: true }, { label: 'Отмена', value: 'no' }]) === 'yes') await publish();
  };
  const total = el('aside', { class: 'paper stack preflight' }, el('h2', {}, 'Перед закрытием'),
    caption('Оценены ' + done + ' из ' + roster.length),
    el('progress', { max: roster.length || 1, value: done, 'aria-label': 'Выставлены оценки' }),
    first && [el('hr'), flex(icon('warn'), el('strong', {}, !first.team.id ? 'Нет команды на этапе' :
      first.grade.team === null ? 'Нет оценки команды' : 'Нет оценки за вклад')),
    caption(first.person.name + ' · ' + first.team.name),
    primary([!first.team.id ? (first.person.currentTeamId ? 'Проверить состав' : 'Распределить') : first.grade.team === null ? 'Оценить команду' : 'Оценить вклад', icon('arrow')],
      () => open(first.team.id || first.person.currentTeamId, first.person.id))],
    el('hr'), caption('После закрытия для исправления оценки понадобится причина.'),
    button([icon('lock'), stage?.criteria ? 'Закрыть спринт' : 'Закрыть этап'], () => busy(close),
      first || !people.length ? 'button' : 'button button-primary', { disabled: Boolean(first) || !people.length }));
  return [row(el('h1', {}, 'Ведомость'), flex(button([icon('time'), 'История оценок'], onHistory),
    button([icon('export'), 'Скачать CSV'], () => download(journal)))),
    el('div', { class: 'book-tools' }, stageSelect(stage, select, el('option', { value: 'all' }, 'За весь курс')),
      search('Студент или команда', '', filter)),
    all ? result : el('div', { class: 'book-grid' }, result,
      published ? el('aside', { class: 'paper preflight' }, closed) : total)];
}
