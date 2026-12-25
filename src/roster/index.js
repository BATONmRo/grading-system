import { platform } from '../platform/service.js';
import { previewCsv } from './csv.js';

function node(document, tag, content) {
  const element = document.createElement(tag);
  if (content !== undefined) element.textContent = content;
  return element;
}

function button(document, text, action, data = {}) {
  const element = node(document, 'button', text);
  element.type = 'button';
  Object.assign(element.dataset, { action, ...data });
  return element;
}

function mountStyle(document) {
  const url = new URL('./roster.css', import.meta.url).href;
  if (Array.from(document.querySelectorAll('link[data-roster]')).some(link => link.href === url)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = url;
  link.dataset.roster = '';
  document.head.append(link);
}

export function mountRoster(container, { onChange, onError }) {
  return mountRosterWithPlatform(container, { onChange, onError }, platform);
}

export function mountRosterWithPlatform(container, { onChange, onError }, api) {
  const document = container.ownerDocument;
  mountStyle(document);

  const root = node(document, 'section');
  root.className = 'roster';
  const notice = node(document, 'p');
  notice.className = 'roster-notice';
  notice.setAttribute('role', 'status');
  const content = node(document, 'div');
  root.append(node(document, 'h2', 'Студенты и команды'), notice, content);
  container.replaceChildren(root);

  let journal;
  let preview;
  let editTeamId = null;
  let editStudentId = null;
  let active = true;
  let busy = false;

  function report(message = '', error = false) {
    notice.textContent = message;
    notice.dataset.error = String(error);
  }

  function renderImport() {
    const panel = node(document, 'section');
    panel.className = 'roster-panel';
    if (api.dashboardRoster) {
      panel.append(node(document, 'h3', 'Участники SITMO AI'),
        node(document, 'p', 'Студенты также могут выбрать команду при первой отметке по QR.'));
      if (!preview) panel.append(button(document, 'Добавить из SITMO', 'dashboard-preview'));
      else {
        const list = node(document, 'fieldset');
        list.append(node(document, 'legend', preview.length ? 'Кого добавить в журнал' : 'Все участники уже в журнале'));
        for (const person of preview) {
          const label = node(document, 'label');
          const input = node(document, 'input');
          input.type = 'checkbox';
          input.name = 'sitmo-user';
          input.value = person.id;
          label.append(input, document.createTextNode(person.name));
          list.append(label);
        }
        panel.append(list);
        if (preview.length) panel.append(button(document, 'Добавить выбранных', 'dashboard-add'));
        panel.append(button(document, 'Отмена', 'cancel-import'));
      }
      return panel;
    }
    const label = node(document, 'label', 'Загрузить список студентов (CSV)');
    const file = node(document, 'input');
    file.type = 'file';
    file.accept = '.csv,text/csv';
    label.append(file);
    panel.append(node(document, 'h3', 'Импорт CSV'), label,
      node(document, 'p', 'Две колонки — id и name. Повторный импорт обновляет ФИО по ID.'));
    if (!preview) return panel;

    panel.append(node(document, 'h4', 'Предпросмотр импорта'));
    const { rows, errors } = preview;
    const fresh = rows.filter(row => row.previousName === null).length;
    const changed = rows.filter(row => row.previousName !== null && row.previousName !== row.name).length;
    panel.append(node(document, 'p', 'Новых студентов — ' + fresh + '. Изменённых имён — ' + changed + '.'));
    const list = node(document, 'ul');
    for (const error of errors) list.append(node(document, 'li', error));
    for (const row of rows) {
      const change = row.previousName && row.previousName !== row.name ? ' → ' + row.name : '';
      list.append(node(document, 'li', (row.previousName ?? row.name) + change));
    }
    panel.append(list);
    const confirm = button(document, 'Подтвердить импорт', 'import');
    confirm.disabled = errors.length > 0;
    panel.append(confirm, button(document, 'Отмена', 'cancel-import'));
    return panel;
  }

  function renderStudents(teamsByMember) {
    const panel = node(document, 'section');
    panel.className = 'roster-panel';
    panel.append(node(document, 'h3', 'Список студентов'));
    if (!journal.students.length) {
      panel.append(node(document, 'p', api.dashboardRoster ? 'Студентов пока нет.' : 'Загрузите CSV со списком студентов.'));
      return panel;
    }

    const list = node(document, 'ul');
    list.className = 'roster-list';
    for (const student of journal.students) {
      const row = node(document, 'li');
      const team = teamsByMember.get(student.id);
      row.append(node(document, 'strong', student.name),
        node(document, 'span', team?.name ?? 'Без команды'));
      if (editStudentId === student.id) {
        const form = node(document, 'form');
        form.dataset.studentId = student.id;
        const label = node(document, 'label', 'ФИО');
        const input = node(document, 'input');
        input.name = 'studentName';
        input.required = true;
        input.maxLength = 240;
        input.value = student.name;
        const nicknameLabel = node(document, 'label', 'Ник Telegram');
        const nickname = node(document, 'input');
        nickname.name = 'nickname';
        nickname.maxLength = 33;
        nickname.value = student.nickname ?? '';
        nicknameLabel.append(nickname);
        nicknameLabel.hidden = Boolean(api.dashboardRoster);
        const save = node(document, 'button', 'Сохранить данные');
        save.type = 'submit';
        label.append(input);
        form.append(label, nicknameLabel, save, button(document, 'Отмена', 'cancel-rename'));
        row.append(form);
      } else {
        const edit = button(document, 'Исправить ФИО', 'rename', { id: student.id });
        edit.setAttribute('aria-label', 'Исправить ФИО — ' + student.name);
        row.append(edit);
      }
      list.append(row);
    }
    panel.append(list);
    return panel;
  }

  function renderTeams(teamsByMember) {
    const panel = node(document, 'section');
    panel.className = 'roster-panel';
    const unassigned = journal.students.filter(student => !teamsByMember.has(student.id)).length;
    panel.append(node(document, 'h3', 'Команды'),
      node(document, 'p', 'Без команды: ' + unassigned));
    for (const team of journal.teams.filter(entry => entry.memberIds.length)) {
      panel.append(button(document, team.name + ' · ' + team.memberIds.length + ' из 3',
        'edit-team', { id: team.id }));
    }
    panel.append(button(document, 'Новая команда', 'new-team'));
    if (!journal.students.length) return panel;

    const team = journal.teams.find(entry => entry.id === editTeamId);
    const form = node(document, 'form');
    form.dataset.team = '';
    form.append(node(document, 'p', 'В команде до трёх студентов. Перевод сохраняет баллы прошлых этапов.'));
    const nameLabel = node(document, 'label', 'Название команды');
    const name = node(document, 'input');
    name.name = 'teamName';
    name.required = true;
    name.maxLength = 120;
    name.value = team?.name ?? '';
    nameLabel.append(name);
    form.append(node(document, 'h4', team ? 'Изменить состав' : 'Создать команду'), nameLabel);

    const groups = [
      ['Без команды', student => !teamsByMember.has(student.id)],
      ['В этой команде', student => team && teamsByMember.get(student.id)?.id === team.id],
      ['В других командах', student => {
        const current = teamsByMember.get(student.id);
        return current && current.id !== team?.id;
      }],
    ];
    for (const [title, includes] of groups) {
      const students = journal.students.filter(includes);
      if (!students.length) continue;
      const group = node(document, 'fieldset');
      group.append(node(document, 'legend', title));
      for (const student of students) {
        const label = node(document, 'label');
        const member = node(document, 'input');
        member.type = 'checkbox';
        member.name = 'members';
        member.value = student.id;
        member.checked = team?.memberIds.includes(student.id) ?? false;
        const current = teamsByMember.get(student.id);
        const caption = student.name + (current && current.id !== team?.id ? ' · ' + current.name : '');
        label.append(member, document.createTextNode(caption));
        group.append(label);
      }
      form.append(group);
    }

    const capacity = node(document, 'p');
    capacity.setAttribute('role', 'status');
    function updateCapacity() {
      const members = [...form.querySelectorAll('input[name="members"]')];
      const selected = members.filter(member => member.checked).length;
      capacity.textContent = 'Выбрано ' + selected + ' из 3.' +
        (selected === 3 ? ' Чтобы заменить участника, снимите одну галочку.' : '');
      members.forEach(member => { member.disabled = selected >= 3 && !member.checked; });
    }
    form.addEventListener('change', updateCapacity);
    updateCapacity();
    form.append(capacity);
    const save = node(document, 'button', 'Сохранить команду');
    save.type = 'submit';
    form.append(save);
    panel.append(form);
    return panel;
  }

  function render() {
    if (!active) return;
    if (!journal) {
      content.replaceChildren(button(document, 'Загрузить список', 'reload'));
      return;
    }
    const teamsByMember = new Map();
    for (const team of journal.teams) {
      for (const id of team.memberIds) teamsByMember.set(id, team);
    }
    content.replaceChildren(renderImport(), renderTeams(teamsByMember), renderStudents(teamsByMember));
  }

  async function run(operation, success) {
    if (!active || busy) return;
    busy = true;
    root.setAttribute('aria-busy', 'true');
    report('Загрузка…');
    try {
      const result = await operation();
      if (active) success(result);
    } catch (error) {
      if (active) {
        report(error.message, true);
        if (!journal || error.code === 'CONFLICT') {
          content.prepend(button(document, 'Обновить список', 'reload'));
        }
        onError(error);
      }
    } finally {
      busy = false;
      root.removeAttribute('aria-busy');
    }
  }

  function reload() {
    return run(() => api.loadJournal(), result => {
      journal = result;
      preview = undefined;
      render();
      report();
    });
  }

  function commit(operation, message) {
    return run(operation, result => {
      journal = result;
      preview = undefined;
      editStudentId = null;
      render();
      report(message);
      onChange(result);
    });
  }

  function handleClick(event) {
    const target = event.target.closest('button[data-action]');
    if (!target || busy) return;
    const { action, id } = target.dataset;
    if (action === 'reload') return reload();
    if (action === 'dashboard-preview') return run(api.dashboardRoster, users => {
      const known = new Set(journal.students.map(s => s.externalId));
      preview = users.filter(user => !known.has('sitmo:' + user.id));
      render();
      report();
    });
    if (action === 'dashboard-add') {
      const ids = Array.from(root.querySelectorAll('[name="sitmo-user"]:checked'), input => Number(input.value));
      if (!ids.length) return report('Выберите студентов.', true);
      return commit(() => api.importStudents({ expectedVersion: journal.version, ids }), 'Студенты добавлены.');
    }
    if (action === 'import') {
      if (!preview?.rows.length || preview.errors.length) return;
      const students = preview.rows.map(({ externalId, name }) => ({ externalId, name }));
      return commit(() => api.importStudents({ expectedVersion: journal.version, students }), 'Список сохранён.');
    }
    if (action === 'cancel-import') preview = undefined;
    if (action === 'edit-team') editTeamId = id;
    if (action === 'new-team') editTeamId = null;
    if (action === 'rename') editStudentId = id;
    if (action === 'cancel-rename') editStudentId = null;
    render();
  }

  function handleChange(event) {
    const file = event.target.files?.[0];
    if (!file || busy || !journal) return;
    void run(() => file.text(), text => {
      preview = previewCsv(text, journal.students);
      render();
      report(preview.errors.length ? 'Исправьте ошибки в файле.' : 'Проверьте список перед импортом.',
        preview.errors.length > 0);
    });
  }

  function handleSubmit(event) {
    event.preventDefault();
    if (busy) return;
    const form = event.target;
    if (form.hasAttribute('data-team')) {
      const name = form.querySelector('[name="teamName"]').value.trim();
      const memberIds = Array.from(form.querySelectorAll('[name="members"]:checked'), input => input.value);
      if (!name || memberIds.length < 1 || memberIds.length > 3) {
        report('Укажите название и выберите от одного до трёх студентов.', true);
        return;
      }
      const teamId = editTeamId;
      return commit(() => api.saveTeam({ expectedVersion: journal.version, teamId, name, memberIds }),
        'Состав команды сохранён.');
    }
    if (form.hasAttribute('data-student-id')) {
      const student = journal.students.find(entry => entry.id === form.dataset.studentId);
      const name = form.querySelector('[name="studentName"]').value.trim();
      if (!name) return report('Введите ФИО студента.', true);
      const nickname = form.querySelector('[name="nickname"]').value.trim();
      return commit(() => api.updateStudent({ expectedVersion: journal.version, studentId: student.id, name, nickname }), 'Данные сохранены.');
    }
  }

  root.addEventListener('click', handleClick);
  root.addEventListener('change', handleChange);
  root.addEventListener('submit', handleSubmit);
  void reload();

  return () => {
    active = false;
    root.removeEventListener('click', handleClick);
    root.removeEventListener('change', handleChange);
    root.removeEventListener('submit', handleSubmit);
    root.remove();
  };
}
