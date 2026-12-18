import { newCriteria, PERSONAL_LEVELS, STAGE_BY_ID, STAGES } from '../grading/rules.js';
import { stageProgress, teamPoints } from '../grading/results.js';
import { badge, button, confirmAction, element as el, feedback } from './dom.js';

export function savedStage(journal, teamId, stageId) {
  return journal.stages.find(card => card.teamId === teamId && card.stageId === stageId);
}

export function teamsForStage(journal, stageId) {
  return journal.teams.filter(team => team.memberIds.length || savedStage(journal, team.id, stageId));
}

export function makeStage(journal, teamId, stageId) {
  const historical = savedStage(journal, teamId, stageId);
  if (historical) return structuredClone(historical);
  const team = journal.teams.find(candidate => candidate.id === teamId);
  const memberIds = [...team.memberIds];
  const stage = STAGE_BY_ID[stageId];
  return { teamId, stageId, memberIds, criteria: newCriteria(stage), comment: '',
    personal: stage.kind === 'sprint'
      ? memberIds.map(studentId => ({ studentId, score: null, absent: false })) : [] };
}

export function setStageMembers(card, ids, journal) {
  const personal = journal.stages.filter(stage => stage.stageId === card.stageId)
    .flatMap(stage => stage.personal);
  return {
    ...card, memberIds: ids,
    personal: card.criteria.kind === 'sprint' ? ids.map(studentId => {
      const current = card.personal.find(item => item.studentId === studentId);
      const prior = personal.find(item => item.studentId === studentId);
      return { ...(current ?? prior ?? { studentId, score: null, absent: false }) };
    }) : [],
  };
}

export function stageBatch(card, journal) {
  const changedCards = journal.stages.filter(other =>
    other.stageId === card.stageId && other.teamId !== card.teamId
      && other.memberIds.some(id => card.memberIds.includes(id)));
  return [card, ...changedCards.map(other => ({
    ...other,
    memberIds: other.memberIds.filter(id => !card.memberIds.includes(id)),
    personal: other.personal.filter(person => !card.memberIds.includes(person.studentId)),
  }))];
}

function firstUnfinished(journal) {
  return STAGES.find(stage => teamsForStage(journal, stage.id)
    .some(team => !stageProgress(savedStage(journal, team.id, stage.id)).done))?.id ?? STAGES[0].id;
}

export function mountEditor(container, journal, selection, actions) {
  const stageId = selection.stageId ?? firstUnfinished(journal);
  const stage = STAGE_BY_ID[stageId];
  const candidates = teamsForStage(journal, stageId);
  const unfinished = candidates.filter(team => !stageProgress(savedStage(journal, team.id, stageId)).done);
  const team = candidates.find(item => item.id === selection.teamId) ?? unfinished[0] ?? candidates[0];
  const draft = selection.draft ?? (team ? makeStage(journal, team.id, stageId) : null);
  const base = team ? savedStage(journal, team.id, stageId) : null;
  const note = feedback();
  const students = new Map(journal.students.map(student => [student.id, student.name]));
  const list = el('div', { class: 'team-list' });
  const switchStage = el('select', { 'aria-label': 'Этап' },
    STAGES.map(entry => el('option', { value: entry.id }, entry.title)));
  switchStage.value = stageId;
  switchStage.addEventListener('change', () => {
    const next = switchStage.value;
    switchStage.value = stageId;
    void actions.move({ stageId: next, teamId: team?.id });
  });

  function renderTeamList() {
    const visible = selection.onlyPending ? unfinished : candidates;
    list.replaceChildren(...visible.map(item => {
      const status = stageProgress(savedStage(journal, item.id, stageId));
      return button([el('strong', {}, item.name), badge(status.label, status.tone)],
        () => actions.move({ teamId: item.id, stageId }), 'team-button', {
          'aria-pressed': String(team?.id === item.id),
        });
    }));
    if (!visible.length) list.append(el('p', { class: 'muted' }, selection.onlyPending
      ? 'Все команды проверены.' : 'Для этапа пока нет команд.'));
  }

  const pending = el('input', { type: 'checkbox', checked: selection.onlyPending, onchange: () => {
    selection.onlyPending = pending.checked;
    renderTeamList();
  } });

  const sidebar = el('aside', { class: 'panel team-sidebar' },
    el('label', { class: 'field' }, el('span', {}, 'Этап'), switchStage),
    el('label', { class: 'check pending' }, pending, el('span', {}, 'Осталось проверить · ' + unfinished.length)),
    list);
  container.replaceChildren(el('div', { class: 'editor-layout' }, sidebar, team
    ? renderCard() : el('div', { class: 'panel empty' }, 'Откройте «Студенты и команды», чтобы составить команды.')));
  renderTeamList();

  function renderCard() {
    const status = stageProgress(base);
    const teamScore = el('strong', { class: 'stage-score' });
    const saveButton = button('Сохранить', null, 'button', { type: 'submit' });
    const nextButton = button('Сохранить и далее', null, 'button button-primary',
      { type: 'submit', name: 'advance', value: 'yes' });
    const discard = button('Отмена', () => actions.discard({ stageId, teamId: team.id }), 'button button-quiet');
    const card = el('section', { class: 'panel editor-card' },
      el('div', { class: 'card-heading' },
        el('div', {}, el('p', { class: 'muted' }, stage.title), el('h3', {}, team.name)),
        el('div', { class: 'stage-meta' }, badge(status.label, status.tone), teamScore)),
      note.view);
    const form = el('form', { class: 'editor-form' });
    form.addEventListener('submit', event => {
      event.preventDefault();
      void actions.save({ draft, next: event.submitter?.name === 'advance' });
    });
    const change = () => {
      actions.edit(draft);
      const points = teamPoints(draft.criteria);
      teamScore.textContent = (points ?? '—') + '/' + stage.maximum;
    };
    teamScore.textContent = (teamPoints(draft.criteria) ?? '—') + '/' + stage.maximum;
    const gradeInputs = stage.kind === 'sprint' ? sprintInputs(draft, students, change)
      : checklistInputs(stage, draft, change);
    form.append(gradeInputs);
    if (base) form.append(historyEditor(journal, draft, base, students, actions));
    const comment = el('textarea', { rows: '3', placeholder: 'Видно только преподавателю',
      oninput: () => { draft.comment = comment.value; change(); } });
    comment.value = draft.comment;
    form.append(el('label', { class: 'field' }, el('span', {}, 'Закрытый комментарий'), comment),
      el('div', { class: 'actions editor-actions' }, nextButton, saveButton, discard));
    card.append(form);
    return card;
  }

  function alert(message, tone, action) {
    note.show(message, tone, action);
  }

  return { draft, selection: { teamId: team?.id ?? null, stageId }, alert };
}

function sprintInputs(draft, students, change) {
  const response = el('select', { 'aria-label': 'Ответы разных клиентов' }, [
    el('option', { value: '' }, '— Не проверено'),
    ...Array.from({ length: 6 }, (_, index) =>
      el('option', { value: String(index) }, index === 5 ? '5+' : String(index))),
  ]);
  response.value = draft.criteria.responses ?? '';
  const conclusion = el('input', { type: 'checkbox', checked: draft.criteria.conclusion,
    disabled: !(draft.criteria.responses > 0) });
  response.addEventListener('change', () => {
    draft.criteria.responses = response.value === '' ? null : Number(response.value);
    conclusion.disabled = !(draft.criteria.responses > 0);
    if (conclusion.disabled) conclusion.checked = false;
    draft.criteria.conclusion = conclusion.checked;
    change();
  });
  conclusion.addEventListener('change', () => {
    draft.criteria.conclusion = conclusion.checked;
    change();
  });
  return el('div', { class: 'form-stack' },
    el('fieldset', {}, el('legend', {}, 'Командная работа'),
      el('label', { class: 'field' }, el('span', {}, 'Ответы разных клиентов'), response),
      el('label', { class: 'check' }, conclusion, el('span', {}, 'Есть вывод с опорой на ответ · +1'))),
    el('fieldset', {}, el('legend', {}, 'Личный вклад'),
      draft.personal.map(person => personalInputs(person, students.get(person.studentId), change))));
}

function personalInputs(person, name, change) {
  const score = el('select', { 'aria-label': 'Личный вклад · ' + name, disabled: person.absent },
    el('option', { value: '' }, '— Не проверено'),
    PERSONAL_LEVELS.map((label, index) => el('option', { value: String(index) }, index + ' · ' + label)));
  score.value = person.score ?? '';
  let previous = person.absent ? null : person.score;
  const absence = el('input', { type: 'checkbox', checked: person.absent });
  score.addEventListener('change', () => {
    person.score = score.value === '' ? null : Number(score.value);
    previous = person.score;
    change();
  });
  absence.addEventListener('change', () => {
    person.absent = absence.checked;
    person.score = absence.checked ? 0 : previous;
    score.value = person.score ?? '';
    score.disabled = person.absent;
    change();
  });
  return el('div', { class: 'personal-line' },
    el('label', { class: 'field' }, el('span', {}, name), score),
    el('label', { class: 'check' }, absence, el('span', {}, 'Пропуск')));
}

function checklistInputs(stage, draft, change) {
  const checks = stage.checks.map(({ label, group, points }, index) => {
    const input = el('input', { type: 'checkbox', checked: draft.criteria.checks[index], onchange: () => {
      draft.criteria.checks[index] = input.checked;
      change();
    } });
    return el('label', { class: 'check' }, input, el('span', {}, group ? group + ' · ' + label : label),
      el('strong', {}, '+' + points));
  });
  const confirmed = el('input', { type: 'checkbox', checked: draft.criteria.confirmed, onchange: () => {
    draft.criteria.confirmed = confirmed.checked;
    change();
  } });
  return el('fieldset', {}, el('legend', {}, 'Критерии · ' + stage.title),
    el('div', { class: 'check-list' }, checks),
    el('label', { class: 'check confirmed' }, confirmed, el('strong', {}, 'Проверка завершена')));
}

function historyEditor(journal, draft, base, students, actions) {
  const summary = el('summary', {}, 'Исправить состав на этом этапе');
  const error = el('p', { role: 'status', class: 'muted' });
  const drafts = journal.students.map(student => {
    const previous = journal.stages.find(stage =>
      stage.stageId === draft.stageId && stage.memberIds.includes(student.id));
    const teamName = journal.teams.find(team => team.id === previous?.teamId)?.name;
    const input = el('input', { type: 'checkbox', value: student.id, checked: draft.memberIds.includes(student.id) });
    return { input, label: el('label', { class: 'check' }, input,
      el('span', {}, student.name + (teamName ? ' · ' + teamName : ''))) };
  });
  const apply = button('Применить состав', async () => {
    const ids = drafts.filter(item => item.input.checked).map(item => item.input.value);
    if (ids.length > 3) {
      error.textContent = 'В составе этапа может быть до трёх студентов.';
      return;
    }
    const added = ids.filter(id => !draft.memberIds.includes(id));
    const removed = draft.memberIds.filter(id => !ids.includes(id));
    if (!added.length && !removed.length) {
      error.textContent = 'Состав совпадает с текущей правкой.';
      return;
    }
    const batch = stageBatch({ ...draft, memberIds: ids }, journal);
    const moved = batch.slice(1).map(card => journal.teams.find(team => team.id === card.teamId)?.name).filter(Boolean);
    const changes = [
      added.length ? 'Добавить · ' + added.map(id => students.get(id)).join(', ') : '',
      removed.length ? 'Убрать · ' + removed.map(id => students.get(id)).join(', ') : '',
      moved.length ? 'Изменятся оценки команд · ' + moved.join(', ') : '',
      ids.length === 0 && base ? 'После сохранения оценка этой команды за этап будет удалена.' : '',
    ].filter(Boolean);
    const decision = await confirmAction('Изменить состав этапа?', changes.join('. '), [
      { label: 'Продолжить', value: 'yes', primary: true }, { label: 'Отмена', value: 'no' },
    ]);
    if (decision === 'yes') actions.editMembers(setStageMembers(draft, ids, journal));
  });
  return el('details', { class: 'history-editor' }, summary,
    el('div', { class: 'history-body' }, el('p', { class: 'muted' },
      'Исправление касается выбранного этапа. Составы на остальных этапах сохраняются.'),
    el('div', { class: 'history-list' }, drafts.map(entry => entry.label)), error, apply));
}
