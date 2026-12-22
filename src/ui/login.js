import { request } from '../platform/local.js';
import { element as el, feedback, footer, masthead } from './dom.js';

const root = document.getElementById('app');
const login = el('input', { name: 'login', autocomplete: 'username', required: true, maxlength: 120 });
const password = el('input', { name: 'password', type: 'password', autocomplete: 'current-password', required: true });
const submit = el('button', { type: 'submit', class: 'button button-primary' }, 'Войти в админку');
const notice = feedback();
const form = el('form', { class: 'form-stack' },
  el('label', { class: 'field' }, 'Логин', login),
  el('label', { class: 'field' }, 'Пароль', password), notice.view, submit);
form.addEventListener('submit', async event => {
  event.preventDefault();
  submit.disabled = true;
  try {
    await request('/login', { login: login.value, password: password.value });
    window.location.replace('./teacher.html');
  } catch (error) { notice.show(error.message, 'warning'); }
  finally { submit.disabled = false; }
});
root.replaceChildren(masthead('./index.html'), el('main', { class: 'wrap page auth-page' },
  el('section', { class: 'panel auth-card form-stack' }, el('h1', {}, 'Преподавателю'),
    el('h2', {}, 'Вход в админку'), form)), footer());
