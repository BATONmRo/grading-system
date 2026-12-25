import { request } from '../platform/local.js';
import { button, confirmAction, element as el, feedback, formatTime } from './dom.js';
import { attendanceStatus } from './attendance-status.js';

export function mountAttendance(container, { onError, onStudentsChanged, lessonId }) {
  let active = true;
  let busy = false;
  let records = [];
  let qr;
  let blob;
  let epoch = 0;
  const notice = feedback();
  const lesson = el('select', { 'aria-label': 'Занятие' });
  const minutes = el('input', { type: 'number', min: 1, max: 240, step: 1, value: 15, required: true,
    inputmode: 'numeric', 'aria-label': 'Срок QR, минуты' });
  const pane = el('div', { class: 'form-stack' });
  const create = el('button', { type: 'submit', class: 'button button-primary' }, 'Показать QR');
  const controls = el('form', { class: 'panel padded actions attendance-controls' },
    el('label', { class: 'field' }, 'Занятие', lesson),
    el('label', { class: 'field' }, 'Срок QR, минуты', minutes), create);
  controls.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    if (records.some(record => record.lessonId === lesson.value && record.active)) {
      const confirmed = await confirmAction('Выдать новый QR?',
        'Старая ссылка перестанет действовать. Все отметки занятия сохранятся.', [
          { label: 'Выдать новый QR', value: 'yes', primary: true },
          { label: 'Отмена', value: 'cancel' },
        ]);
      if (confirmed !== 'yes') return;
    }
    await run(async () => {
      qr = await request('/admin/attendance', { lessonId: lesson.value, minutes: Number(minutes.value) });
      await load();
    });
  });
  const countdown = el('p', { class: 'muted small numeric' });
  let expiresAt;
  let projector;
  function updateCountdown() {
    if (!expiresAt) return;
    const remaining = Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000));
    countdown.textContent = remaining
      ? 'Осталось ' + Math.floor(remaining / 60) + ' мин ' + String(remaining % 60).padStart(2, '0') + ' с'
      : 'Срок QR истёк';
    if (!remaining) projector?.close();
  }
  function project(svg, name) {
    const source = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    projector = el('dialog', { class: 'dialog qr-projector', 'aria-label': 'QR для проектора' },
      el('h2', {}, name), el('img', { class: 'attendance-qr', src: source, alt: 'QR занятия' }),
      button('Закрыть', () => projector.close()));
    const dialog = projector;
    dialog.addEventListener('close', () => {
      URL.revokeObjectURL(source);
      dialog.remove();
      projector = undefined;
    }, { once: true });
    document.body.append(dialog);
    dialog.showModal();
  }
  container.replaceChildren(el('section', { class: 'form-stack' }, controls, notice.view, pane));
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
    create.textContent = record?.active ? 'Перевыпустить QR' : 'Показать QR';
    expiresAt = record?.active ? new Date(record.expiresAt).getTime() : null;
    if (record?.active && qr?.id === record.id) {
      blob = URL.createObjectURL(new Blob([qr.qrSvg], { type: 'image/svg+xml' }));
      const lessonName = lesson.selectedOptions[0].textContent;
      updateCountdown();
      children.push(el('div', { class: 'panel padded qr-card form-stack' },
        el('h2', {}, lessonName), countdown,
        el('img', { class: 'attendance-qr', src: blob, alt: 'QR занятия' }),
        el('div', { class: 'actions' }, button('На проектор', () => project(qr.qrSvg, lessonName)), el('a', { class: 'button', href: qr.url, target: '_blank', rel: 'noopener' }, 'Открыть форму отметки'),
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
    if (lessonId) lesson.value = lessonId;
    await load();
  });
  const countdownTimer = setInterval(updateCountdown, 1000);
  const timer = setInterval(() => {
    if (active && !busy && !document.hidden && !projector && !container.contains(document.activeElement)) void run(load);
  }, 5000);
  return () => { active = false; clearInterval(timer); clearInterval(countdownTimer); projector?.close(); if (blob) URL.revokeObjectURL(blob); container.replaceChildren(); };
}
