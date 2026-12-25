import { request } from '../platform/local.js';
import { calculateResult } from '../grading/results.js';
import { PERSONAL_LEVELS } from '../grading/rules.js';
import { button, element as el, feedback } from '../ui/dom.js';
import { stages, currentStage, stageFor } from './catalog.js';
import { caption, flex, header, icon, primary, quiet, row, stageSelect } from './ui.js';

export async function mountPersonal(app, user, token, clear) {
  const main = el('main', { class: 'personal' });
  app.replaceChildren(header(user), main);
  let profile = await request('/progress');
  function show(...items) {
    main.replaceChildren(...items.flat().filter(Boolean));
    window.scrollTo(0, 0);
    main.querySelector('h1')?.focus({ preventScroll: true });
  }
  const back = () => quiet([icon('back'), 'Мои баллы'], overview);
  const title = text => el('h1', { tabindex: '-1' }, text);
  const points = (value, max) => el('div', { class: 'total' }, el('strong', {}, value), ' из ' + max);
  const leaveQr = () => { clear(); overview(); };

  async function checkIn() {
    const notice = feedback();
    let preview;
    try { preview = await request('/qr/preview', { token }); }
    catch (error) { show(title('Отметка по QR'), el('p', {}, error.message), backToProfile()); return; }
    const stage = stageFor(preview.lessonId);
    const team = el('select', { 'aria-label': 'Команда' }, el('option', { value: '' }, 'Выберите команду'),
      (profile.teams || []).filter(t => t.size < 3).map(t => el('option', { value: t.id }, t.name + ' · ' + t.size + ' из 3')),
      el('option', { value: 'new' }, 'Создать команду'));
    const name = el('input', { placeholder: 'Название команды', maxlength: 120, hidden: true, 'aria-label': 'Название команды' });
    team.onchange = () => { name.hidden = team.value !== 'new'; };
    const register = primary('Отметиться', async () => {
      register.disabled = true;
      try {
        const result = await request('/qr/register', { token, ...(profile.teamName ? {} : team.value === 'new'
          ? { newTeamName: name.value } : { teamId: team.value }) });
        clear();
        profile.teamName = result.teamName;
        const date = new Date(result.markedAt).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
        show(el('div', { class: 'success' }, el('img', { class: 'steps', src: './assets/course-steps.png', alt: '' }),
          el('h1', { tabindex: '-1' }, icon('done'), result.alreadyMarked ? 'Вы уже отметились' : 'Вы отметились'),
          caption(date)), el('section', { class: 'paper stack' }, el('h3', {}, stage.title + ' · ' + stage.topic),
          result.name, flex(icon('beacon'), 'Команда «' + result.teamName + '»')),
          primary('Открыть задание', () => assignment(stage)), backToProfile());
      } catch (error) { notice.show(error.message, 'warning'); }
      finally { register.disabled = false; }
    });
    function backToProfile() { return quiet('Мои баллы', leaveQr); }
    show(title('Отметка по QR'), el('h2', {}, stage.title + ' · ' + stage.topic),
      caption(profile.name), profile.teamName ? el('strong', {}, 'Команда «' + profile.teamName + '»') : [
        el('p', {}, 'Укажите свою команду. После отметки перевести вас в другую команду сможет преподаватель.'),
        team, name], notice.view, register, backToProfile());
  }

  function overview() {
    const result = calculateResult(profile);
    const next = currentStage(profile.closed);
    const list = stages.filter(s => result.stages.find(r => r.id === s.id)?.record).reverse();
    show(title('Мои баллы'), caption([profile.name, profile.teamName].filter(Boolean).join(' · ')),
      el('section', { class: 'score-block' }, points(result.total, 100),
        el('progress', { max: 100, value: result.total, 'aria-label': 'Баллы за курс' }),
        result.status !== 'В процессе' && el('strong', {}, result.status)),
      !profile.teamName && el('p', { class: 'info' }, 'Чтобы присоединиться к команде, отсканируйте QR занятия или обратитесь к преподавателю.'),
      el('section', { class: 'stack' }, el('h2', {}, 'Результаты'),
        list.length ? list.map(stage => {
          const value = result.stages.find(s => s.id === stage.id);
          const score = value.team + (value.personal ?? 0);
          return button([el('span', {}, el('strong', {}, stage.title), caption(stage.topic)),
            flex(score + ' из ' + (stage.maximum + (stage.criteria ? 5 : 0)), icon('right'))],
          () => breakdown(stage, value), 'result-line');
        }) : caption('Здесь появятся оценки после публикации.')),
      !profile.closed.includes(next.id) && el('section', { class: 'info stack' },
        flex(icon('calendar'), 'К ' + next.date), el('h2', {}, next.title + ' · ' + next.topic),
        el('p', {}, next.task), quiet(['Открыть задание', icon('arrow')], () => assignment(next))),
      quiet([icon('book'), 'Все задания'], () => assignment(next)));
  }

  function breakdown(stage, value) {
    const c = value.record.criteria;
    const entries = stage.criteria ? stage.criteria.map((label, i) => [label, c.levels[i], 2]) :
      stage.checks.map((check, i) => [check.label, c.checks[i] ? check.points : 0, check.points]);
    show(back(), title(stage.title), caption(stage.topic), points(value.team + (value.personal ?? 0),
      stage.maximum + (stage.criteria ? 5 : 0)),
      el('section', { class: 'stack' }, row(el('h2', {}, 'Команда'), el('strong', { class: 'blue' }, value.team + ' из ' + stage.maximum)),
        entries.map(([label, n, max]) => el('div', { class: 'criterion' }, label, caption(n + ' из ' + max)))),
      stage.criteria && el('section', { class: 'stack' }, row(el('h2', {}, 'Личный вклад'),
        el('strong', { class: 'blue' }, value.personal + ' из 5')), caption(PERSONAL_LEVELS[value.personal])),
      value.record.feedback && el('section', { class: 'info stack' }, flex(icon('note'), 'От преподавателя'),
        el('p', { class: 'multiline' }, value.record.feedback)));
  }

  function assignment(stage) {
    const existing = profile.materials.find(m => m.stageId === stage.id);
    const fields = stage.fields.map((label, i) => el('textarea', { rows: 2, maxlength: 1200, value: existing?.fields[i] || '' }));
    const links = Array.from({ length: 3 }, (_, i) => el('input', { type: 'url', placeholder: 'https://',
      maxlength: 2048, value: existing?.links[i] || '', 'aria-label': 'Ссылка ' + (i + 1) }));
    const notice = feedback();
    const send = primary(existing ? 'Обновить работу' : 'Сдать работу', null, { type: 'submit' });
    const form = el('form', { class: 'paper stack' }, el('h2', {}, 'Работа команды'),
      existing && caption('Отправлено ' + new Date(existing.at).toLocaleString('ru-RU')),
      fields.map((field, i) => el('label', { class: 'field' }, stage.fields[i], field)),
      el('strong', {}, 'Ссылки на материалы'), caption('Добавьте сообщение в Telegram или документы с доступом для преподавателя.'),
      links, caption('Работу видят преподаватель и ваша команда.'), notice.view, send);
    form.onsubmit = async event => {
      event.preventDefault();
      send.disabled = true;
      try {
        await request('/submit', { stageId: stage.id, fields: fields.map(f => f.value),
          links: links.map(f => f.value), previous: existing?.at });
        profile = await request('/progress');
        show(title('Работа отправлена'), caption(stage.title + ' · ' + stage.topic),
          primary('Мои баллы', overview), quiet('Открыть работу', () => assignment(stage)));
      } catch (error) { notice.show(error.message, 'warning'); }
      finally { send.disabled = false; }
    };
    show(back(), title('Задания'), stageSelect(stage, id => assignment(stageFor(id))),
      flex(icon('calendar'), 'К ' + stage.date), el('p', {}, stage.task),
      el('details', {}, el('summary', {}, 'Критерии оценки'),
        el('ul', {}, (stage.criteria || stage.checks).map(item => el('li', {},
          typeof item === 'string' ? item + ' · до 2 баллов' : item.label + ' · +' + item.points)))),
      profile.closed.includes(stage.id) ? caption('Преподаватель закрыл этот этап.') : profile.teamName ? form :
        el('p', { class: 'info' }, 'Чтобы сдать работу, вступите в команду по QR занятия или через преподавателя.'));
  }
  if (token) await checkIn();
  else overview();
}
