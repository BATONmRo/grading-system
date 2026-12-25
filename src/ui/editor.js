import { newCriteria, PERSONAL_LEVELS, STAGE_BY_ID, STAGES } from '../grading/rules.js';
import { stageProgress, teamPoints } from '../grading/results.js';
import { badge, button, confirmAction, element as el, feedback } from './dom.js';
import { attendanceStatus } from './attendance-status.js';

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
    personal: ['sprint', 'rubric'].includes(card.criteria.kind) ? ids.map(studentId => {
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
  const team = selection.teamId === null ? null
    : candidates.find(item => item.id === selection.teamId) ?? unfinished[0] ?? candidates[0];
  const draft = selection.draft ?? (team ? makeStage(journal, team.id, stageId) : null);
  const base = team ? savedStage(journal, team.id, stageId) : null;
  const note = feedback();
  const students = new Map(journal.students.map(student => [student.id, student.name]));
  let attendance = journal.attendance ?? [];
  let active = true;
  let refreshing = false;
  let timer;
  let saveControls = [];
  const attendanceViews = [];
  function attendanceLabel(studentId) {
    const node = el('span');
    const update = () => {
      const status = attendanceStatus(attendance, studentId, stageId);
      node.className = 'attendance-status attendance-' + status.state;
      node.dataset.attendanceState = status.state;
      node.textContent = status.label;
    };
    attendanceViews.push(update);
    update();
    return node;
  }
  async function refreshAttendance() {
    if (!active || refreshing || !actions.readAttendance) return;
    refreshing = true;
    if (refreshMarks) refreshMarks.disabled = true;
    try {
      const records = await actions.readAttendance();
      if (!active) return;
      attendance = records;
      attendanceViews.forEach(update => update());
    } catch (error) {
      if (active) {
        if (['UNAUTHORIZED', 'FORBIDDEN'].includes(error.code)) actions.accessError?.(error);
        else note.show(error.message, 'warning');
      }
    } finally {
      refreshing = false;
      if (active && refreshMarks) refreshMarks.disabled = false;
    }
  }
  const refreshMarks = team && actions.readAttendance
    ? button('Обновить отметки', () => void refreshAttendance(), 'button button-small') : null;
  const studentIds = (selection.studentIds ?? []).filter(id => draft?.memberIds.includes(id));
  const switchTeam = el('select', { 'aria-label': 'Команда' },
    el('option', { value: '' }, 'Выберите команду'),
    candidates.map(item => el('option', { value: item.id }, item.name)));
  switchTeam.value = team?.id ?? '';
  switchTeam.addEventListener('change', () => {
    const next = switchTeam.value || null;
    switchTeam.value = team?.id ?? '';
    void actions.move({ teamId: next, stageId, studentIds: [] });
  });
  const switchStage = el('select', { 'aria-label': 'Этап' },
    STAGES.map(entry => el('option', { value: entry.id }, entry.title)));
  switchStage.value = stageId;
  switchStage.addEventListener('change', () => {
    const next = switchStage.value;
    switchStage.value = stageId;
    void actions.move({ stageId: next, teamId: team?.id ?? null,
      studentIds: [...studentIds] });
  });

  const sidebar = el('aside', { class: 'panel team-sidebar' },
    el('label', { class: 'field' }, 'Команда', switchTeam),
    el('label', { class: 'field' }, 'Этап', switchStage), refreshMarks);
  container.replaceChildren(el('div', { class: 'editor-layout' }, sidebar, team
    ? renderCard() : el('div', { class: 'panel empty' }, candidates.length ? 'Выберите команду для оценивания.'
      : 'Сначала создайте команду в разделе «Студенты и команды».')));

  function renderCard() {
    const status = stageProgress(base);
    const teamScore = el('strong', { class: 'stage-score numeric' });
    const summary = el('strong', { class: 'editor-summary numeric' });
    const saveButton = button('Сохранить', null, 'button button-primary', { type: 'submit' });
    const nextButton = button('Сохранить и далее', null, 'button',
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
    function updateSummary() {
      const points = teamPoints(draft.criteria);
      teamScore.textContent = (points ?? '—') + '/' + stage.maximum;
      summary.textContent = 'Команда ' + teamScore.textContent;
    }
    const change = () => { actions.edit(draft); updateSummary(); };
    updateSummary();
    const gradeInputs = stage.kind === 'sprint' ? sprintInputs(draft, students, change, studentIds, ids => {
      studentIds.splice(0, studentIds.length, ...ids);
      actions.selectStudents?.(ids);
    }, attendanceLabel)
      : el('div', { class: 'form-stack' }, el('div', { class: 'student-picker', role: 'group', 'aria-label': 'Участники команды' },
        draft.memberIds.map(id => el('div', { class: 'student-option' }, el('span', {}, students.get(id)), attendanceLabel(id)))),
      checklistInputs(stage, draft, change));
    form.append(gradeInputs);
    if (base) form.append(historyEditor(journal, draft, base, students, actions));
    const comment = el('textarea', { rows: '3', placeholder: 'Видно только преподавателю',
      oninput: () => { draft.comment = comment.value; change(); } });
    comment.value = draft.comment;
    form.append(el('label', { class: 'field' }, el('span', {}, 'Закрытый комментарий'), comment),
      el('div', { class: 'actions editor-actions' }, summary, saveButton, nextButton, discard));
    card.append(form);
    saveControls = [form, sidebar];
    saveButton.dataset.saveButton = '';
    return card;
  }

  function alert(message, tone, action) {
    note.show(message, tone, action);
    if (tone === 'warning') note.view.scrollIntoView({ block: 'nearest' });
  }

  if (team && actions.readAttendance) {
    void refreshAttendance();
    timer = setInterval(() => { if (!document.hidden) void refreshAttendance(); }, 5000);
  }
  function setSaving(saving) {
    for (const control of saveControls) control.inert = saving;
    const saveButton = container.querySelector('[data-save-button]');
    if (saveButton) saveButton.textContent = saving ? 'Сохраняем…' : 'Сохранить';
  }
  return { draft, setSaving, selection: { teamId: team?.id ?? null, stageId, studentIds }, alert,
    destroy: () => { active = false; clearInterval(timer); } };
}

function sprintInputs(draft, students, change, selectedIds, selectStudents, attendanceLabel) {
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
  const selected = new Set(selectedIds);
  const personal = el('div', { class: 'form-stack' });
  const personalControls = new Map(draft.personal.map(person => [person.studentId,
    personalInputs(person, students.get(person.studentId), change, attendanceLabel(person.studentId))]));
  function renderPersonal() {
    const visible = draft.personal.filter(person => selected.has(person.studentId));
    personal.replaceChildren(...visible.map(person => personalControls.get(person.studentId)));
    if (!visible.length) personal.append(el('p', { class: 'muted small' }, 'Выберите студентов, которым ставите баллы за вклад.'));
  }
  const picker = el('div', { class: 'student-picker', role: 'group', 'aria-label': 'Студенты команды' },
    draft.personal.map(person => {
      const name = students.get(person.studentId);
      const input = el('input', { type: 'checkbox', checked: selected.has(person.studentId),
        'aria-label': 'Выбрать студента · ' + name, onchange: () => {
          if (input.checked) selected.add(person.studentId); else selected.delete(person.studentId);
          selectStudents([...selected]);
          renderPersonal();
        } });
      return el('label', { class: 'check student-option' }, input,
        el('span', { class: 'student-option-details' }, el('span', {}, name), attendanceLabel(person.studentId)));
    }));
  renderPersonal();
  return el('div', { class: 'form-stack' },
    el('fieldset', {}, el('legend', {}, 'Командная работа'),
      el('p', { class: 'muted small' }, 'Баллы получат все участники команды.'),
      el('label', { class: 'field' }, el('span', {}, 'Ответы разных клиентов'), response),
      el('label', { class: 'check' }, conclusion, el('span', {}, 'Есть вывод с опорой на ответ · +1'))),
    el('fieldset', {}, el('legend', {}, 'Личный вклад'),
      el('p', { class: 'muted small' }, 'Меняются баллы только тех студентов, которых вы оцениваете.'), picker, personal));
}

function personalInputs(person, name, change, attendanceLabel) {
  const score = el('select', { 'aria-label': 'Личный вклад · ' + name, disabled: person.absent },
    el('option', { value: '' }, '— Не проверено'),
    PERSONAL_LEVELS.map((label, index) => el('option', { value: String(index) }, index + ' · ' + label)));
  score.value = person.score ?? '';
  const description = el('p', { class: 'small muted score-description' });
  function describe() {
    description.textContent = person.score === null ? '' : PERSONAL_LEVELS[person.score];
    description.hidden = !description.textContent;
  }
  describe();
  let previous = person.absent ? null : person.score;
  const absence = el('input', { type: 'checkbox', checked: person.absent });
  score.addEventListener('change', () => {
    person.score = score.value === '' ? null : Number(score.value);
    previous = person.score;
    describe();
    change();
  });
  absence.addEventListener('change', () => {
    person.absent = absence.checked;
    person.score = absence.checked ? 0 : previous;
    score.value = person.score ?? '';
    score.disabled = person.absent;
    describe();
    change();
  });
  return el('div', { class: 'personal-line' },
    el('label', { class: 'field' }, el('span', { class: 'personal-student-heading' }, el('span', {}, name), attendanceLabel), score, description),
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
