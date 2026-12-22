import { request } from '../platform/local.js';
import { button, element as el, feedback, formatTime } from './dom.js';
import { attendanceStatus } from './attendance-status.js';

export function mountAttendance(container, { onError, onStudentsChanged }) {
  let active = true;
  let busy = false;
  let records = [];
  let qr;
  let blob;
  let epoch = 0;
  const notice = feedback();
  const lesson = el('select', { 'aria-label': 'Занятие' });
  const minutes = el('select', { 'aria-label': 'Срок QR' }, [5, 15, 30, 60].map(value =>
    el('option', { value, selected: value === 15 }, value + ' мин.')));
  const pane = el('div', { class: 'form-stack' });
  const create = button('Показать QR', () => void run(async () => {
    qr = await request('/admin/attendance', { lessonId: lesson.value, minutes: Number(minutes.value) });
    await load();
  }), 'button button-primary');
  container.replaceChildren(el('section', { class: 'form-stack' },
    el('div', { class: 'panel padded actions' }, lesson, minutes, create), notice.view, pane));
  async function run(operation) {
    if (busy) return;
    busy = true; create.disabled = true; container.inert = true;
    try { await operation(); notice.show(); }
    catch (error) { if (active) { notice.show(error.message, 'warning'); onError(error); } }
    finally { busy = false; create.disabled = false; container.inert = false; }
  }
  async function load() {
    const current = ++epoch;
    records = await request('/admin/attendance');
    const record = records.find(item => item.lessonId === lesson.value);
    const details = record ? await request('/admin/attendance/' + record.id) : null;
    if (!active || current !== epoch) return;
    if (blob) URL.revokeObjectURL(blob);
    const children = [];
    if (record?.active && qr?.id === record.id) {
      blob = URL.createObjectURL(new Blob([qr.qrSvg], { type: 'image/svg+xml' }));
      children.push(el('div', { class: 'panel padded qr-card form-stack' },
        el('img', { class: 'attendance-qr', src: blob, alt: 'QR занятия' }),
        el('div', { class: 'actions' }, el('a', { class: 'button', href: qr.url, target: '_blank', rel: 'noopener' }, 'Открыть форму отметки'),
          button('Закрыть QR', () => void run(async () => {
            await request('/admin/attendance/' + record.id + '/close', {}); qr = null; await load();
          }))), el('p', { class: 'muted small' }, 'Действует до ' + formatTime(record.expiresAt))));
    }
    const marks = details?.students.filter(student => student.markedAt).map(student => ({
      studentId: student.id, lessonId: record.lessonId, present: student.present, source: student.source,
    })) ?? [];
    if (details) children.push(el('section', { class: 'panel padded form-stack' },
      el('div', { class: 'actions' }, el('h3', {}, 'Отмечено: ' + details.students.filter(s => s.present).length),
        button('Обновить', () => void run(load))),
      el('div', { class: 'table-scroll' }, el('table', { class: 'attendance-table' },
        el('thead', {}, el('tr', {}, ['Студент', 'Отметка', ''].map(label => el('th', {}, label)))),
        el('tbody', {}, details.students.map(student => {
          const status = attendanceStatus(marks, student.id, record.lessonId);
          return el('tr', { class: 'attendance-row attendance-row-' + status.state }, el('td', {}, student.name),
          el('td', {}, el('span', { class: 'attendance-status attendance-' + status.state }, status.label)), el('td', {}, button(student.present ? 'Снять' : 'Отметить', () => void run(async () => {
            await request('/admin/attendance/' + record.id + '/mark', { studentId: student.id, present: !student.present });
            await load();
          }), 'button button-small')));
        }))))));
    if (!details) children.push(el('p', { class: 'muted' }, 'Покажите QR для выбранного занятия.'));
    pane.replaceChildren(...children);
    await onStudentsChanged();
  }
  lesson.addEventListener('change', () => { qr = null; void run(load); });
  void run(async () => {
    const lessons = await request('/admin/lessons');
    if (!active) return;
    lesson.replaceChildren(...lessons.map(item => el('option', { value: item.id }, item.title)));
    await load();
  });
  const timer = setInterval(() => {
    if (active && !busy && !document.hidden && document.activeElement?.tagName !== 'SELECT') void run(load);
  }, 5000);
  return () => { active = false; clearInterval(timer); if (blob) URL.revokeObjectURL(blob); container.replaceChildren(); };
}
