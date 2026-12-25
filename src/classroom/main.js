import { request } from '../platform/local.js';
import { element as el, button } from '../ui/dom.js';
import { mountClassroom } from './teacher.js';
import { mountPersonal } from './student.js';

const app = document.getElementById('app');
const qr = new URLSearchParams(location.hash.slice(1)).get('checkin');
const pending = 'sitmo.checkin';
if (qr) {
  sessionStorage.setItem(pending, qr);
  history.replaceState(null, '', './');
}
function openDashboard() {
  location.replace('/dashboard?course=1');
}

async function start() {
  try {
    const user = await request('/session');
    if (user.role === 'teacher') {
      sessionStorage.removeItem(pending);
      await mountClassroom(app, user);
    } else {
      await mountPersonal(app, user, sessionStorage.getItem(pending), () => sessionStorage.removeItem(pending));
    }
  } catch (error) {
    if (error.code === 'UNAUTHORIZED') return openDashboard();
    app.replaceChildren(el('main', { class: 'sheet page form-stack' }, el('h1', {}, 'От MVP до бизнеса'),
      el('p', { role: 'alert' }, error.message),
      el('div', { class: 'actions' }, button('Повторить', start), el('a', { href: '/dashboard' }, 'Открыть SITMO AI'))));
  }
}
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
void start();
