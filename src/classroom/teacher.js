import { request, createLocalPlatform } from '../platform/local.js';
import { stageProgress } from '../grading/results.js';
import { newCriteria } from '../grading/rules.js';
import { mountRosterWithPlatform } from '../roster/index.js';
import { button, confirmAction, element as el, feedback } from '../ui/dom.js';
import { savedStage, stageBatch } from '../ui/editor.js';
import { mountAttendance } from '../ui/attendance.js';
import { currentStage, stageFor } from './catalog.js';
import { assessment, paintMarks } from './assessment.js';
import { availableTeams, history, review } from './review.js';
import { caption, emblem, flex, header, icon, popup, primary, quiet, row, search, stageSelect } from './ui.js';

function newCard(team, stage) {
  return { teamId: team.id, stageId: stage.id, memberIds: team.memberIds,
    criteria: stage.criteria ? { kind: 'rubric', levels: [null, null, null] } : newCriteria(stage),
    personal: stage.criteria ? team.memberIds.map(studentId => ({ studentId, score: null, absent: false })) : [],
    comment: '', feedback: '' };
}

function reasonForRevision() {
  const reason = el('textarea', { rows: 3, required: true, maxlength: 500, 'aria-label': 'Причина исправления' });
  const dialog = popup('Оценка опубликована', caption('Укажите причину исправления. Студент сразу увидит новый результат.'),
    reason, primary('Исправить оценку', () => {
      if (reason.value.trim()) dialog.close('apply');
      else reason.focus();
    }));
  return new Promise(resolve => dialog.addEventListener('close', () =>
    resolve(dialog.returnValue === 'apply' ? reason.value.trim() : null), { once: true }));
}

export async function mountClassroom(app, user) {
  const api = createLocalPlatform();
  let journal = await api.loadJournal();
  let stage = stageFor(localStorage.getItem('sitmo-stage')) || currentStage(Object.keys(journal.published));
  let view = 'class';
  let selected, draft, stop, dirty = false, saving = false, query = '', wholeCourse = false;
  const main = el('main', { class: 'sheet workspace' });
  const nav = el('nav', { 'aria-label': 'Разделы курса' });
  const notice = feedback();
  const tabs = { class: 'Занятие', sheet: 'Ведомость', teams: 'Команды' };
  app.replaceChildren(header(user, nav), el('div', { class: 'sheet message' }, notice.view), main);

  window.addEventListener('beforeunload', event => {
    if (dirty) { event.preventDefault(); event.returnValue = ''; }
  });
  function error(err) {
    if (err.code === 'UNAUTHORIZED' || err.code === 'FORBIDDEN') {
      app.replaceChildren(el('main', { class: 'page sheet' }, el('p', {}, err.message),
        el('a', { href: '/dashboard?course=1' }, 'Открыть SITMO AI')));
      stop?.();
      return;
    }
    notice.show(err.message, 'warning', err.code === 'CONFLICT' && {
      label: 'Сверить изменения', run: () => busy(reconcile),
    });
  }
  async function busy(fn) {
    if (saving) return;
    saving = true;
    main.inert = true;
    nav.inert = true;
    notice.show();
    try { return await fn(); }
    catch (err) { error(err); }
    finally { saving = false; main.inert = nav.inert = false; }
  }
  // Another teacher, a new submission or a QR registration can advance the journal version.
  async function reconcile() {
    const latest = await api.loadJournal();
    if (!dirty) { journal = latest; draw(); return; }
    const match = j => savedStage(j, selected, stage.id);
    const members = availableTeams(latest, stage).find(t => t.id === selected)?.memberIds;
    const sameRoster = members && JSON.stringify(members) === JSON.stringify(draft.memberIds);
    const describe = card => card ? [card.criteria.levels?.join(' / ') ?? card.criteria.checks.map(Number).join(' '),
      card.personal.map(p => p.score ?? '–').join(' / '), card.comment, card.feedback].join(' · ') : 'Нет оценки';
    const action = await confirmAction('Журнал изменился', sameRoster ?
      'Сохранено в журнале · ' + describe(match(latest)) + '\nВ вашем черновике · ' + describe(draft) :
      'Состав команды изменился. Откройте свежие данные и проверьте участников.', [
      ...(sameRoster ? [{ label: 'Оставить черновик', value: 'keep', primary: true }] : []),
      { label: 'Загрузить сохранённое', value: 'load' }, { label: 'Отмена', value: 'cancel' }]);
    if (action !== 'keep' && action !== 'load') return;
    journal = latest;
    dirty = action === 'keep';
    draw(dirty);
  }
  async function save(next) {
    const reason = journal.published[stage.id] ? await reasonForRevision() : '';
    if (reason === null) return false;
    journal = await api.saveStages({ expectedVersion: journal.version, stages: stageBatch(draft, journal), reason });
    dirty = false;
    if (next) {
      const teams = availableTeams(journal, stage);
      const idx = teams.findIndex(t => t.id === selected);
      const pending = [...teams.slice(idx + 1), ...teams.slice(0, idx)]
        .find(t => !stageProgress(savedStage(journal, t.id, stage.id)).done);
      if (pending) { selected = pending.id; query = ''; }
      else { view = 'sheet'; wholeCourse = false; }
    }
    draw();
    notice.show('Оценка сохранена.', 'success');
    return true;
  }
  function move(change) {
    void busy(async () => {
      if (dirty) {
        const choice = await confirmAction('Сохранить изменения?', 'У команды есть несохранённые оценки.', [
          { label: 'Сохранить', value: 'save', primary: true },
          { label: 'Выйти без сохранения', value: 'discard' }, { label: 'Отмена', value: 'cancel' }]);
        if (choice === 'save' && !await save(false)) return;
        if (choice !== 'save' && choice !== 'discard') {
          const field = main.querySelector('select[aria-label="Этап"]');
          if (field) field.value = stage.id;
          return;
        }
      }
      journal = await api.loadJournal();
      dirty = false;
      change();
      draw();
      window.scrollTo(0, 0);
    });
  }
  function chooseStage(id) {
    move(() => {
      wholeCourse = id === 'all';
      if (!wholeCourse) {
        stage = stageFor(id);
        localStorage.setItem('sitmo-stage', id);
        selected = undefined;
      }
    });
  }
  function attendance() {
    const body = el('div');
    const dialog = popup('QR занятия', body);
    dialog.classList.add('attendance-dialog');
    const unmount = mountAttendance(body, { lessonId: stage.id, onError: error, onStudentsChanged: async () => {} });
    dialog.addEventListener('close', () => {
      unmount();
      void busy(async () => {
        if (!dirty) { journal = await api.loadJournal(); draw(); }
        else paintMarks(main, await api.loadAttendance(), stage.id);
      });
    }, { once: true });
  }
  const onHistory = () => busy(() => history(journal));
  function draw(keep = false) {
    stop?.();
    stop = undefined;
    nav.replaceChildren(...Object.entries(tabs).map(([id, label]) => button(label,
      () => move(() => { view = id; wholeCourse = false; }), 'section-tab', { 'aria-current': view === id && 'page' })));
    main.replaceChildren();
    if (view === 'teams') {
      stop = mountRosterWithPlatform(main, { onError: error, onChange: updated => { journal = updated; } },
        { ...api, dashboardRoster: () => request('/admin/roster') });
      return;
    }
    if (view === 'sheet') {
      main.replaceChildren(...review({ journal, stage: wholeCourse ? null : stage, select: chooseStage, busy, onHistory,
        open: (id, person) => move(() => {
          selected = id;
          view = id ? 'class' : 'teams';
          query = '';
          if (id) requestAnimationFrame(() => main.querySelector('[data-person="' + person + '"] button')?.focus());
        }),
        publish: async () => {
          journal = await request('/admin/publish', { stageId: stage.id, expectedVersion: journal.version });
          draw();
          notice.show('Оценки опубликованы.', 'success');
        } }));
      return;
    }
    const teams = availableTeams(journal, stage);
    const progress = t => stageProgress(savedStage(journal, t.id, stage.id));
    const done = teams.filter(t => progress(t).done).length;
    const team = teams.find(t => t.id === selected) || teams.find(t => !progress(t).done) || teams[0];
    selected = team?.id;
    const selector = stageSelect(stage, chooseStage);
    const list = el('div', { class: 'team-list' });
    function filter(value) {
      query = value;
      const visible = teams.filter(t => t.name.toLowerCase().includes(query.trim().toLowerCase()));
      list.replaceChildren(...visible.map(t => button([emblem(t.name), el('strong', {}, t.name),
        icon(selected === t.id ? 'right' : progress(t).done ? 'done' : 'circle')],
      () => move(() => { selected = t.id; }), 'team-option' + (progress(t).done ? ' done' : ''),
      { 'aria-current': selected === t.id && 'true', 'aria-label': t.name + ' · ' + progress(t).label })));
      if (!visible.length) list.append(caption(teams.length ? 'Нет совпадений' : 'Команд пока нет'));
    }
    filter(query);
    const sidebar = el('aside', { class: 'paper queue' }, row(el('h2', {}, 'Команды'), caption(done + ' из ' + teams.length)),
      el('progress', { max: teams.length || 1, value: done, 'aria-label': 'Оценены команды' }),
      search('Найти команду', query, filter), list, quiet([icon('time'), 'История оценок'], onHistory));
    if (!keep) draft = team && structuredClone(savedStage(journal, team.id, stage.id) || newCard(team, stage));
    const editor = team ? assessment({ team, draft, journal, stage, main, change: () => { dirty = true; },
      onSave: next => busy(() => save(next)), redraw: () => draw(true) }) :
      el('section', { class: 'paper blank' }, icon('book'), el('h2', {}, 'Начните с команды'),
        el('p', {}, 'Добавьте участников из SITMO AI или покажите QR. При первой отметке студенты смогут создать команду.'),
        primary('Открыть команды', () => move(() => { view = 'teams'; })));
    main.replaceChildren(el('div', { class: 'lesson-tools' }, el('div', {},
      el('div', { class: 'lesson-select' }, el('h1', {}, stage.title + ' · ' + stage.topic), icon('down'), selector),
      caption(stage.date + (journal.published[stage.id] ? ' · Опубликовано' : ''))),
      button([icon('qr'), 'Показать QR'], attendance)),
      el('div', { class: 'desk' }, sidebar, editor));
    const activeOption = list.querySelector('[aria-current]');
    if (activeOption) {
      list.scrollTop = activeOption.offsetTop - list.offsetTop - list.clientHeight / 2;
      list.scrollLeft = activeOption.offsetLeft - list.offsetLeft - list.clientWidth / 3;
    }
    paintMarks(main, journal.attendance, stage.id);
    let active = true;
    const timer = setInterval(async () => {
      if (document.hidden || saving || !main.querySelector('[data-student]')) return;
      try {
        const marks = await api.loadAttendance();
        if (active) paintMarks(main, marks, stage.id);
      } catch (err) { if (active) error(err); }
    }, 10000);
    stop = () => { active = false; clearInterval(timer); };
  }
  draw();
}
