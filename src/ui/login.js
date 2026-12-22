import { request } from '../platform/local.js';
import { button, element as el, feedback, masthead } from './dom.js';

const root = document.getElementById('app');
const login = el('input', { name: 'login', autocomplete: 'username', required: true, maxlength: 120 });
const password = el('input', { id: 'login-password', name: 'password', type: 'password',
  autocomplete: 'current-password', required: true });
const toggle = button('Показать пароль', () => {
  const showing = password.type === 'password';
  password.type = showing ? 'text' : 'password';
  toggle.textContent = showing ? 'Скрыть пароль' : 'Показать пароль';
}, 'button button-quiet', { 'aria-controls': password.id });
const submit = el('button', { type: 'submit', class: 'button button-primary' }, 'Войти в админку');
const notice = feedback();
const form = el('form', { class: 'form-stack login-form' },
  el('label', { class: 'field' }, 'Логин', login),
  el('label', { class: 'field' }, 'Пароль', password), toggle, notice.view, submit);
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled) return;
  submit.disabled = true;
  submit.textContent = 'Входим…';
  notice.show();
  try {
    await request('/login', { login: login.value, password: password.value });
    window.location.replace('./teacher.html');
  } catch (error) {
    notice.show(error.message, 'warning');
    submit.disabled = false;
    submit.textContent = 'Войти в админку';
  }
});
root.replaceChildren(masthead('./index.html', el('a', { class: 'button', href: './index.html' }, 'Оценки')),
  el('main', { class: 'wrap page login-page' },
    el('section', { class: 'login-content form-stack' }, el('h1', {}, 'Вход преподавателя'), form),
    el('img', { class: 'login-art', src: './assets/course-steps.png', width: 650, height: 650, alt: '' })));
