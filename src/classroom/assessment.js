import { PERSONAL_LEVELS } from '../grading/rules.js';
import { teamPoints } from '../grading/results.js';
import { element as el, button, formatTime } from '../ui/dom.js';
import { setStageMembers } from '../ui/editor.js';
import { attendanceStatus } from '../ui/attendance-status.js';
import { anchors } from './catalog.js';
import { icon, row, flex, caption, quiet, primary, popup, nameOf, emblem } from './ui.js';

function segments(label, descriptions, get, set) {
  const box = el('div', { class: 'segments', role: 'group', 'aria-label': label });
  function paint() {
    [...box.children].forEach((btn, i) => btn.setAttribute('aria-pressed', String(get() === i)));
  }
  descriptions.forEach((description, i) => box.append(button(String(i), () => {
    set(get() === i ? null : i);
    paint();
  }, 'segment', { title: description, 'aria-label': label + ' · ' + i + ' · ' + description })));
  paint();
  return box;
}

function notes(draft, change) {
  return ['feedback', 'comment'].map((key, index) => {
    const field = el('textarea', { rows: 3, maxlength: index ? 5000 : 3000, value: draft[key] || '',
      oninput: () => { draft[key] = field.value; change(); } });
    return el('label', { class: 'field' }, flex(icon(index ? 'lock' : 'note'),
      index ? 'Личная заметка преподавателя' : 'Комментарий для команды'), field);
  });
}

function materials({ stage, team, draft, change, journal, back }, criterion = 0) {
  const work = journal.materials.find(m => m.stageId === stage.id && m.teamId === team.id);
  const assessment = el('section', { class: 'paper stack' });
  const criteria = el('div', { class: 'stack' });
  function choose(i) {
    const levels = draft.criteria.levels;
    const select = el('select', { 'aria-label': 'Критерий', onchange: () => choose(Number(select.value)) },
      stage.criteria.map((name, j) => el('option', { value: j }, name)));
    select.value = String(i);
    criteria.replaceChildren(row(select, el('strong', { class: 'blue' }, (levels[i] ?? '–') + ' из 2')),
      ...anchors(stage, i).map((text, n) => button([el('b', {}, n), text, levels[i] === n && icon('check')],
        () => { levels[i] = levels[i] === n ? null : n; change(); choose(i); }, 'anchor',
        { 'aria-pressed': String(n === levels[i]) })), el('hr'));
  }
  if (stage.criteria) choose(criterion);
  const [feedback, note] = notes(draft, change);
  assessment.append(criteria, feedback, el('details', {}, el('summary', {}, draft.comment ? 'Личная заметка' : 'Добавить личную заметку'), note), primary(['Применить и вернуться', icon('arrow')], back));
  const links = (work?.links || []).map((href, i) => {
    const url = new URL(href);
    return el('a', { class: 'file', href, target: '_blank', rel: 'noopener noreferrer' },
      icon('paper'), url.hostname === 't.me' ? 'Открыть в Telegram' : 'Ссылка ' + (i + 1) + ' · ' + url.hostname, icon('launch'));
  });
  return [quiet([icon('back'), 'К оценке команды'], back),
    el('h1', {}, team.name + ' · ' + (stage.criteria ? 'Материалы спринта ' + stage.id.slice(1) : stage.title)), el('div', { class: 'materials-grid' },
      el('section', { class: 'paper stack' }, el('h2', {}, 'Работа команды'),
        work ? [caption(work.author + ' · ' + formatTime(work.at)),
          stage.fields.map((label, i) => work.fields[i] && [el('hr'), el('strong', {}, label),
            el('p', { class: 'multiline' }, work.fields[i])]), links] :
          [caption('Команда пока не отправила работу через журнал.'), el('hr'), el('h3', {}, 'Задание'), stage.task]),
      assessment)];
}

export function assessment(ctx) {
  const { team, draft, stage, journal, onSave, change, main, redraw } = ctx;
  const c = draft.criteria;
  const summary = el('strong', { class: 'blue', 'aria-live': 'polite' });
  function refresh() {
    summary.textContent = (teamPoints(c) ?? '–') + ' из ' + stage.maximum;
  }
  function edit() { refresh(); change(); }
  function details(index) {
    main.replaceChildren(...materials({ ...ctx, back: redraw }, index));
    window.scrollTo(0, 0);
  }
  function noteEditor() {
    const modal = popup('Комментарий и заметка', ...notes(draft, edit),
      primary('Вернуться к оценке', () => modal.close()));
  }
  const scores = el('section', { class: 'grading' },
    row(el('h3', {}, 'Результат команды'), summary));
  if (stage.criteria) {
    stage.criteria.forEach((label, i) => scores.append(el('div', { class: 'criterion' },
      button(label, () => details(i), 'criterion-link', { title: 'Показать критерий и материалы' }),
      segments(label, anchors(stage, i), () => c.levels[i], n => { c.levels[i] = n; edit(); }))));
  } else {
    stage.checks.forEach((item, i) => {
      const field = el('input', { type: 'checkbox', checked: c.checks[i],
        onchange: () => { c.checks[i] = field.checked; edit(); } });
      scores.append(el('label', { class: 'criterion check' }, field, item.label, caption('+' + item.points)));
    });
    const checked = el('input', { type: 'checkbox', checked: c.confirmed,
      onchange: () => { c.confirmed = checked.checked; edit(); } });
    scores.append(el('label', { class: 'criterion check' }, checked, el('strong', {}, 'Проверка завершена')));
  }
  refresh();

  function editMembers() {
    const choices = journal.students.map(s => {
      const field = el('input', { type: 'checkbox', value: s.id, checked: draft.memberIds.includes(s.id) });
      const other = journal.stages.find(r => r.stageId === stage.id && r.teamId !== team.id && r.memberIds.includes(s.id));
      const from = journal.teams.find(t => t.id === other?.teamId);
      return el('label', { class: 'check' }, field, s.name, from && caption('Перевести из команды «' + from.name + '»'));
    });
    const warning = el('p', { role: 'alert' });
    const modal = popup('Состав на этапе', caption('Изменения затронут только этот этап. При переводе личные баллы сохранятся, а командный результат изменится.'),
      choices, warning, primary('Применить к черновику', () => {
        const ids = [...modal.querySelectorAll('input:checked')].map(input => input.value);
        if (!ids.length || ids.length > 3) {
          warning.textContent = 'Выберите от одного до трёх участников.';
          return;
        }
        Object.assign(draft, setStageMembers(draft, ids, journal));
        modal.close();
        edit();
        redraw();
      }));
  }
  const students = el('section', { class: 'grading' }, row(flex(el('h3', {}, stage.criteria ? 'Личный вклад' : 'Участники'),
    stage.criteria && quiet('?', () => popup('Личный вклад', PERSONAL_LEVELS.map((rule, n) => flex(el('strong', {}, n), rule))),
      { 'aria-label': 'Как оценить вклад' })),
    !journal.published[stage.id] && quiet('Состав на этапе', editMembers)));
  for (const id of draft.memberIds) {
    const name = nameOf(journal, id);
    const person = draft.personal.find(p => p.studentId === id);
    const status = el('span', { 'data-student': id });
    const line = el('div', { class: 'personal-line2', 'data-person': id }, el('strong', {}, name), status);
    if (person) {
      const controls = el('div', { class: 'inline member-controls' });
      function showScore() {
        const absent = () => {
          person.absent = !person.absent;
          person.score = person.absent ? 0 : null;
          edit();
          showScore();
        };
        controls.replaceChildren(...(person.absent ? [quiet('Пропуск · отменить', absent)] : [
          segments(name, PERSONAL_LEVELS, () => person.score, n => { person.score = n; edit(); }),
          quiet('•••', () => {
            const modal = popup(name, caption(PERSONAL_LEVELS[person.score] || 'Вклад пока не оценён.'),
              caption('Пропуск установит 0 за личный вклад. Командные баллы сохранятся.'),
              button('Поставить пропуск', () => { absent(); modal.close(); }));
          }, { 'aria-label': 'Пропуск · ' + name })]));
      }
      showScore();
      line.append(controls);
    }
    students.append(line);
  }
  const hasWork = journal.materials.some(m => m.stageId === stage.id && m.teamId === team.id);
  return el('article', { class: 'paper assessment' },
    row(flex(emblem(team.name), el('h2', {}, team.name)),
      quiet([icon('paper'), 'Материалы', hasWork && el('span', { class: 'dot', title: 'Работа сдана' })], () => details(0))),
    scores, students,
    el('footer', { class: 'save-bar' }, quiet([icon('note'), draft.comment || draft.feedback ? 'Заметки' : 'Добавить заметку'], noteEditor),
      flex(button('Сохранить', () => onSave(false)), primary(['Сохранить и далее', icon('arrow')], () => onSave(true)))));
}

export function paintMarks(main, marks, stageId) {
  for (const status of main.querySelectorAll('[data-student]')) {
    const info = attendanceStatus(marks, status.dataset.student, stageId);
    const present = info.state === 'qr' || info.state === 'manual';
    status.className = 'presence ' + info.state;
    status.title = info.label;
    status.replaceChildren(present ? icon('done') : el('span', {}, '–'), { qr: 'QR', manual: 'Вручную',
      missing: 'Нет отметки', removed: 'Отметка снята' }[info.state]);
  }
}
