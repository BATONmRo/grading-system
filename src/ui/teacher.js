import { STAGE_BY_ID } from '../grading/rules.js';
import { stageProgress, teamPoints } from '../grading/results.js';
import { button, confirmAction, element as el, feedback, footer, masthead } from './dom.js';
import { makeStage, mountEditor, savedStage, stageBatch, teamsForStage } from './editor.js';
import { renderRegister } from './register.js';
import { mountAttendance } from './attendance.js';

const TABS = [
  ['register', 'Оценки'], ['roster', 'Студенты и команды'], ['attendance', 'QR занятия'],
];
const ACCESS_ERRORS = ['UNAUTHORIZED', 'FORBIDDEN'];

export function mountTeacher(root, api, { home = './index.html' } = {}) {
  let tab = 'register';
  let journal;
  let editor;
  let stopRoster;
  let selection = {};
  let sessionEpoch = 0;
  let dirty = false;
  let busy = false;
  let editorDialog;
  let journalFocus;
  const registerView = { query: '', top: 0, left: 0 };

  function beforeUnload(event) {
    event.preventDefault();
    event.returnValue = '';
  }
  function setDirty(value) {
    if (value === dirty) return;
    dirty = value;
    if (value) window.addEventListener('beforeunload', beforeUnload);
    else window.removeEventListener('beforeunload', beforeUnload);
  }

  const pane = el('div', { class: 'teacher-pane' });
  const global = feedback();
  const title = el('h1', {}, 'Журнал преподавателя');
  let tabBar;

  function resetView() {
    editor?.destroy?.();
    editorDialog?.close();
    editorDialog = undefined;
    stopRoster?.();
    stopRoster = undefined;
    pane.replaceChildren();
    editor = undefined;
  }

  function hidePrivate() {
    resetView();
    journal = undefined;
    selection = {};
    setDirty(false);
    busy = false;
    pane.inert = false;
    global.show();
  }

  function authScreen(state, message, action) {
    hidePrivate();
    const cardNote = feedback();
    const controls = [];
    if (action) controls.push(button(action.label, async event => {
      const pressed = event.currentTarget;
      pressed.disabled = true;
      try {
        await action.go();
      } catch (error) {
        cardNote.show(error.message, 'warning');
      } finally {
        pressed.disabled = false;
      }
    }, 'button button-primary'));
    controls.push(el('a', { class: 'button', href: home }, 'На страницу курса'));
    root.replaceChildren(masthead(home), el('main', { class: 'wrap page auth-page' },
      el('section', { class: 'panel auth-card' }, el('h1', {}, 'Кабинет преподавателя'),
        el('h2', {}, state), el('p', { class: 'muted' }, message), cardNote.view,
        el('div', { class: 'actions' }, controls))), footer());
  }

  async function signOut() {
    ++sessionEpoch;
    hidePrivate();
    authScreen('Выход из кабинета', 'Завершаем сессию.');
    try {
      await api.signOut();
      window.location.replace(home);
    } catch (error) {
      authScreen('Не удалось завершить выход', error.message, { label: 'Повторить выход', go: signOut });
    }
  }

  function teacherError(error) {
    if (ACCESS_ERRORS.includes(error.code)) {
      void enter();
      return;
    }
    global.show(error.message, 'warning');
  }

  async function enter() {
    const epoch = ++sessionEpoch;
    authScreen('Проверяем доступ', 'Загружаем состояние сессии.');
    try {
      const { role } = await api.getSession();
      if (epoch !== sessionEpoch) return;
      if (role === 'guest') {
        authScreen('Вход преподавателя', 'Войдите с логином и паролем, созданными при запуске сервера.',
          { label: 'Войти', go: api.signIn });
        return;
      }
      if (role !== 'teacher') {
        authScreen('Нет доступа к журналу', 'Для этого раздела нужна учётная запись преподавателя.',
          { label: 'Выйти', go: signOut });
        return;
      }
      const loaded = await api.loadJournal();
      if (epoch !== sessionEpoch) return;
      journal = loaded;
      const logout = button('Выйти', () => guardNavigation(signOut));
      tabBar = el('nav', { class: 'tabs', 'aria-label': 'Разделы кабинета' });
      root.replaceChildren(masthead(home, logout),
        el('main', { class: 'wrap page' }, el('div', { class: 'hero teacher-hero' }, title),
          tabBar, global.view, pane), footer());
      renderTab();
    } catch (error) {
      if (epoch !== sessionEpoch) return;
      authScreen('Кабинет недоступен', error.message, { label: 'Повторить', go: enter });
    }
  }

  async function guardNavigation(next) {
    if (busy) return;
    if (!dirty) {
      await next();
      return;
    }
    const choice = await confirmAction('Сохранить изменения?', 'В форме есть несохранённые оценки.', [
      { label: 'Сохранить', value: 'save', primary: true },
      { label: 'Выйти без сохранения', value: 'discard' },
      { label: 'Продолжить редактирование', value: 'stay' },
    ]);
    if (choice === 'save' && await save({ draft: editor.draft, next: false })) await next();
    if (choice === 'discard') {
      setDirty(false);
      await next();
    }
  }

  async function reconcile(draft, version) {
    if (busy) return;
    try {
      const newest = await api.loadJournal();
      if (!editor || editor.draft !== draft || journal.version !== version) return;
      const stored = savedStage(newest, draft.teamId, draft.stageId);
      const currentTeam = newest.teams.find(team => team.id === draft.teamId);
      if (!stored && (!currentTeam?.memberIds.length || !sameMembers(currentTeam.memberIds, draft.memberIds))) {
        editor.alert('Состав команды изменился. Откройте актуальный этап, чтобы проверить участников.', 'warning',
          { label: 'Открыть актуальные данные', run: () => useLatest(newest, false, draft) });
        return;
      }
      const storedCard = stored ?? makeStage(newest, draft.teamId, draft.stageId);
      const describe = card => {
        const points = teamPoints(card.criteria);
        const members = card.memberIds.map(id => newest.students.find(student => student.id === id)?.name ?? id)
          .join(', ');
        const personal = card.personal.map(item => item.score ?? '—').join(', ');
        return 'Командная оценка ' + (points ?? '—') + '. Состав · ' + members
          + (personal ? '. Личные баллы · ' + personal : '') + '.';
      };
      const choice = await confirmAction('Сверить сохранённую карточку', [
        'В базе. ' + describe(storedCard), 'В форме. ' + describe(draft),
        'Если оставите свои правки, проверьте их перед сохранением.',
      ].join('\n'), [
        { label: 'Оставить правки', value: 'draft', primary: true },
        { label: 'Взять из базы', value: 'latest' },
        { label: 'Закрыть', value: 'stay' },
      ]);
      if (choice === 'draft' || choice === 'latest') useLatest(newest, choice === 'draft', draft);
    } catch (error) {
      teacherError(error);
    }
  }

  function sameMembers(first, second) {
    return first.length === second.length && first.every(id => second.includes(id));
  }

  function useLatest(newest, keep, draft) {
    journal = newest;
    selection = { ...selection, teamId: draft.teamId, stageId: draft.stageId };
    if (keep) selection.draft = draft;
    else delete selection.draft;
    setDirty(keep);
    renderTab();
    editor?.alert(keep ? 'Правки восстановлены поверх актуальной версии. Проверьте форму и сохраните.'
      : 'Открыта актуальная версия.');
  }

  async function save({ draft, next }) {
    if (busy || !editor || !draft) return false;
    const editing = editor;
    const version = journal.version;
    busy = true;
    editing.setSaving(true);
    editor.alert('Сохраняем оценку…');
    try {
      const loaded = await api.saveStages({ expectedVersion: version, stages: stageBatch(draft, journal) });
      if (editor !== editing) return false;
      journal = loaded;
      setDirty(false);
      delete selection.draft;
      if (next) {
        const teams = teamsForStage(journal, draft.stageId);
        const index = teams.findIndex(team => team.id === draft.teamId);
        const order = [...teams.slice(index + 1), ...teams.slice(0, Math.max(0, index))];
        selection.teamId = order.find(team => !stageProgress(savedStage(journal, team.id, draft.stageId)).done)?.id
          ?? draft.teamId;
      }
      renderTab();
      editor?.alert('Оценка сохранена.', 'success');
      return true;
    } catch (error) {
      if (editor !== editing) return false;
      if (ACCESS_ERRORS.includes(error.code)) {
        teacherError(error);
      } else if (error.code === 'CONFLICT') {
        editor.alert(error.message, 'warning', { label: 'Сверить изменения', run: () => reconcile(draft, version) });
      } else {
        editor.alert(error.message, 'warning', { label: 'Повторить сохранение', run: () => save({ draft, next }) });
      }
      return false;
    } finally {
      busy = false;
      editing.setSaving(false);
    }
  }

  function switchTo(nextTab, target) {
    return guardNavigation(() => {
      delete selection.draft;
      if (target) selection = { ...selection, ...target };
      tab = nextTab;
      renderTab();
    });
  }

  function renderTab() {
    resetView();
    global.show();
    tabBar.replaceChildren(...TABS.map(([id, label]) =>
      button(label, () => { if (!busy && tab !== id) void switchTo(id); }, 'tab',
        { 'aria-current': tab === id || (tab === 'journal' && id === 'register') ? 'page' : null })));

    if (tab === 'roster') {
      stopRoster = api.mountRoster(pane, {
        onChange: result => { journal = result; },
        onError: teacherError,
      });
    } else if (tab === 'attendance') {
      stopRoster = mountAttendance(pane, {
        onError: teacherError,
        onStudentsChanged: async () => { journal = await api.loadJournal(); },
      });
    } else {
      const register = renderRegister(journal, (target, opener) => {
        journalFocus = opener.dataset.editorKey;
        return switchTo('journal', target);
      }, registerView);
      pane.append(register);
      const scroll = register.querySelector('.table-scroll');
      scroll.scrollTo(registerView.left, registerView.top);
      if (tab === 'register') {
        if (journalFocus) {
          const opener = [...register.querySelectorAll('[data-editor-key]')]
            .find(button => button.dataset.editorKey === journalFocus);
          (opener ?? register.querySelector('input[type="search"]'))?.focus({ preventScroll: true });
          journalFocus = undefined;
        }
        return;
      }

      const close = () => void switchTo('register');
      const heading = el('h2', { id: 'editor-heading' }, 'Оценивание');
      const context = el('p', { class: 'editor-context muted small' });
      const editorBody = el('div', { class: 'editor-body' });
      editorDialog = el('dialog', { class: 'grading-dialog', 'aria-labelledby': heading.id },
        el('div', { class: 'editor-top' }, el('div', {}, heading, context),
          button('К таблице оценок', close, 'button back-to-grades')), editorBody);
      editorDialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
      pane.append(editorDialog);
      editor = mountEditor(editorBody, journal, selection, {
        move: target => switchTo('journal', target),
        edit: () => setDirty(true),
        selectStudents: ids => { selection.studentIds = [...ids]; },
        readAttendance: api.loadAttendance,
        accessError: teacherError,
        editMembers: edited => {
          selection.draft = edited;
          setDirty(true);
          renderTab();
          editor.alert('Состав изменён в форме. Сохраните карточку, чтобы применить правку.');
        },
        discard: target => {
          setDirty(false);
          delete selection.draft;
          selection = { ...selection, ...target };
          renderTab();
        },
        save,
      });
      selection = { ...selection, ...editor.selection };
      const team = journal.teams.find(team => team.id === selection.teamId);
      context.textContent = team ? team.name + ' · ' + STAGE_BY_ID[selection.stageId].title : '';
      context.hidden = !team;
      editorDialog.showModal();
      editorBody.querySelector('select')?.focus({ preventScroll: true });
    }
  }

  function pageShow(event) {
    if (event.persisted) void enter();
  }
  function pageHide() {
    ++sessionEpoch;
    if (journal) authScreen('Проверяем доступ', 'Для открытия журнала требуется активная сессия.');
  }
  window.addEventListener('pageshow', pageShow);
  window.addEventListener('pagehide', pageHide);
  void enter();
  return () => {
    ++sessionEpoch;
    window.removeEventListener('pageshow', pageShow);
    window.removeEventListener('pagehide', pageHide);
    hidePrivate();
  };
}
