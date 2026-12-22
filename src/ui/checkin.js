import { request } from '../platform/local.js';
import { button, element as el, feedback, formatTime, masthead } from './dom.js';

const root = document.getElementById('app');
const token = new URLSearchParams(location.hash.slice(1)).get('checkin');
window.addEventListener('hashchange', () => location.reload());
const notice = feedback();
const panel = el('section', { class: 'panel auth-card checkin-card form-stack' },
  el('h1', {}, 'Отметка на занятии'));
root.replaceChildren(masthead('./index.html'), el('main', { class: 'wrap page auth-page checkin-page' }, panel));
panel.append(notice.view);

async function enter() {
  if (!token) { notice.show('Отсканируйте QR-код, который показывает преподаватель.', 'warning'); return; }
  try {
    const lesson = await request('/qr/preview', { token });
    const firstName = el('input', { name: 'firstName', autocomplete: 'given-name', required: true, maxlength: 100,
      value: '' });
    const lastName = el('input', { name: 'lastName', autocomplete: 'family-name', required: true, maxlength: 100,
      value: '' });
    const nickname = el('input', { name: 'nickname', placeholder: '@username', required: true,
      maxlength: 33, autocapitalize: 'none', spellcheck: 'false', 'aria-describedby': 'nickname-hint' });
    const confirmation = el('div', { class: 'notice', hidden: true });
    const confirmInput = el('input', { type: 'checkbox' });
    const teamChoice = el('select', { name: 'teamId', disabled: true, required: true });
    const newTeamName = el('input', { name: 'newTeamName', maxlength: 120, disabled: true,
      placeholder: 'Например, Маяк' });
    const newTeamField = el('label', { class: 'field', hidden: true }, 'Название новой команды', newTeamName);
    const teamPanel = el('fieldset', { class: 'registration-team form-stack', hidden: true },
      el('legend', {}, 'Команда'), el('label', { class: 'field' }, 'Выберите команду', teamChoice), newTeamField,
      button('Обновить список команд', () => {
        if (!busy) void checkNickname().catch(error => notice.show(error.message, 'warning'));
      }, 'button button-small'),
      el('p', { class: 'muted small' }, 'До трёх студентов в команде.'));
    let needsTeam = false;
    function showNewTeam() {
      const creating = needsTeam && teamChoice.value === '__new';
      newTeamField.hidden = !creating;
      newTeamName.disabled = !creating;
      newTeamName.required = creating;
    }
    teamChoice.addEventListener('change', showNewTeam);
    const submit = el('button', { type: 'submit', class: 'button button-primary' }, 'Отметиться');
    let checkedNickname;
    let isNew = false;
    let busy = false;
    const normalized = () => nickname.value.trim().replace(/^@/, '').toLowerCase();
    const form = el('form', { class: 'form-stack' },
      el('label', { class: 'field' }, 'Имя', firstName),
      el('label', { class: 'field' }, 'Фамилия', lastName),
      el('label', { class: 'field' }, 'Ник в Telegram', nickname),
      el('p', { id: 'nickname-hint', class: 'muted small nickname-hint' }, '5–32 латинские буквы, цифры или _. Первый символ — буква.'),
      confirmation, teamPanel, notice.view, submit);
    nickname.addEventListener('input', () => {
      checkedNickname = undefined;
      confirmInput.checked = false;
      confirmation.hidden = true;
      teamPanel.hidden = true;
      teamChoice.disabled = true;
      needsTeam = false;
      showNewTeam();
      submit.textContent = 'Отметиться';
    });
    async function checkNickname() {
      const queried = normalized();
      const result = await request('/qr/preview', { token, nickname: queried });
      if (queried !== normalized()) return false;
      checkedNickname = queried;
      isNew = result.isNew;
      needsTeam = result.needsTeam;
      teamPanel.hidden = !needsTeam;
      teamChoice.disabled = !needsTeam;
      const previousChoice = teamChoice.value;
      teamChoice.replaceChildren(el('option', { value: '' }, 'Выберите команду'),
        ...result.teams.map(team => el('option', { value: team.id, disabled: team.memberCount >= team.capacity },
          team.name + ' · ' + team.memberCount + '/' + team.capacity + (team.memberCount >= team.capacity ? ' · мест нет' : ''))),
        el('option', { value: '__new' }, 'Создать новую команду'));
      if (Array.from(teamChoice.options).some(option => option.value === previousChoice && !option.disabled)) {
        teamChoice.value = previousChoice;
      } else if (!result.teams.length) teamChoice.value = '__new';
      showNewTeam();
      confirmation.hidden = !isNew;
      if (isNew) {
        confirmation.dataset.tone = 'warning';
        confirmation.replaceChildren(el('label', { class: 'check' }, confirmInput,
          el('span', {}, 'Ник @' + queried + ' ещё не найден. Будет создан новый студент. '
            + 'Подтверждаю, что ник написан верно и нужно создать запись.')));
        submit.textContent = 'Создать студента и отметиться';
      } else submit.textContent = 'Отметиться';
      return true;
    }
    nickname.addEventListener('blur', () => {
      if (nickname.value.trim() && !busy) void checkNickname().catch(error => notice.show(error.message, 'warning'));
    });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (busy) return;
      busy = true;
      submit.disabled = true;
      notice.show();
      try {
        if (checkedNickname !== normalized() && !await checkNickname()) return;
        if (isNew && !confirmInput.checked) {
          notice.show('Проверьте ник и подтвердите создание нового студента.', 'warning');
          confirmInput.focus();
          return;
        }
        if (!form.reportValidity()) return;
        const result = await request('/qr/register', { token, firstName: firstName.value,
          lastName: lastName.value, nickname: nickname.value, confirmNew: isNew && confirmInput.checked,
          ...(needsTeam ? teamChoice.value === '__new' ? { newTeamName: newTeamName.value }
            : { teamId: teamChoice.value } : {}) });
        form.replaceChildren(el('div', { class: 'notice', 'data-tone': 'success', role: 'status' },
          result.alreadyMarked ? 'Вы уже отмечены на этом занятии.' : 'Готово, вы отмечены!'),
        el('p', {}, result.name),
        el('a', { class: 'button', href: './index.html' }, 'Оценки'));
      } catch (error) { notice.show(error.message, 'warning'); }
      finally { busy = false; submit.disabled = false; }
    });
    panel.append(el('p', { class: 'checkin-lesson' }, lesson.title),
      el('p', { class: 'muted small' }, 'QR действует до ' + formatTime(lesson.expiresAt)), form);
  } catch (error) { notice.show(error.message, 'warning'); }
}
void enter();
