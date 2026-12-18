import { DEFENSE_CHECKS, DEFENSE_MINIMUM, PERSONAL_LEVELS, STAGES } from '../grading/rules.js';
import { calculateResult, defenseScenario, defenseTargets, explainStage } from '../grading/results.js';
import { badge, button, element as el, feedback, footer, formatTime, masthead } from './dom.js';

const CHECKLIST_INTROS = {
  equator: ['Покажите историю проверок от сегмента и гипотезы до следующего эксперимента.',
    'Например, команда тестировала подписку для кафе, собрала ответы, объяснила смену модели и описала следующий тест.'],
  defense: ['Пять минут на живой показ продукта и семь минут на вопросы.',
    'Например, покажите, как клиент оформляет заказ, объясните результаты теста и назовите главную гипотезу для следующей проверки.'],
};

function criterionPanel(title, points, preparation, rules, example) {
  return el('details', { class: 'criterion' },
    el('summary', {}, el('strong', {}, title), el('span', { class: 'muted' }, points)),
    el('div', { class: 'criterion-body' },
      el('p', {}, el('strong', {}, 'Что подготовить. '), preparation),
      el('ul', {}, rules.map(rule => el('li', {}, rule))),
      el('p', { class: 'example' }, el('strong', {}, 'Пример. '), example)));
}

function criteriaSection() {
  return el('section', { class: 'section', id: 'criteria', 'aria-labelledby': 'criteria-title' },
    el('div', { class: 'section-heading' }, el('div', {}, el('h2', { id: 'criteria-title' }, 'Как получить 100 баллов'),
      el('p', { class: 'muted' }, 'Проект критериев. Детализация начислений уточняется с преподавателем.'))),
    el('div', { class: 'scales' }, [
      ['60–67 баллов', 'Оценка «3»'], ['68–83 балла', 'Оценка «4»'], ['84–100 баллов', 'Оценка «5»'],
    ].map(([range, grade]) => el('div', {}, el('strong', {}, range), el('span', {}, grade)))),
    criterionPanel('Спринты 1–6 · Команда', 'до 6 за спринт',
      'Покажите, кому сделали предложение, что ответили клиенты и какой вывод из этого следует.',
      ['По 1 баллу за ответ каждого отдельного клиента, до 5. Отказ считается ответом.',
        'Ещё 1 балл за вывод с опорой на ответ. При нуле ответов итог всегда 0.'],
      'Три ответа и вывод дают 4/6, пять отказов и вывод дают 6/6.'),
    criterionPanel('Спринты 1–6 · Личный вклад', 'до 5 за занятие',
      'Покажите собственную работу над проектом. Уровни накопительные.',
      PERSONAL_LEVELS.map((label, index) => index + ' · ' + label),
      'Если вы назвали задачу, показали свою часть работы и предъявили прототип, это 3/5.'),
    STAGES.filter(stage => stage.kind !== 'sprint').map(stage => criterionPanel(
      stage.title + ' · ' + stage.date, 'до ' + stage.maximum + ' баллов',
      CHECKLIST_INTROS[stage.id][0], stage.checks.map(check =>
        (check.group ? check.group + ' · ' : '') + check.label + ' · +' + check.points),
      CHECKLIST_INTROS[stage.id][1],
    )));
}

function scoreTiles() {
  return el('div', { class: 'score-tiles', 'aria-label': 'Структура оценки за курс' }, [
    ['50', 'Командная работа', '6 спринтов и Экватор'],
    ['30', 'Личный вклад', 'До 5 за занятие'],
    ['20', 'Защита', 'Обязательный минимум ' + DEFENSE_MINIMUM + '/20'],
  ].map(([value, name, note], index) => el('article', { class: 'score-tile score-tile-' + index },
    el('div', { class: 'tile-value' }, value, el('span', {}, ' баллов')),
    el('strong', {}, name), el('p', {}, note))));
}

function forecast(result) {
  const targetList = result.missing.length === 1 && result.defense === null
    ? el('ul', { class: 'target-list' }, defenseTargets(result.team + result.personal).map(target => el('li', {},
      el('strong', {}, 'На «' + target.grade + '»'),
      target.minimum === null ? 'Одной защиты недостаточно. Не хватает ' + target.deficit + ' б.'
        : 'Нужно ' + target.minimum + '/20')))
    : null;
  const output = el('p', { class: 'what-if-result', role: 'status' });
  const marks = DEFENSE_CHECKS.map(({ group, label, points }) =>
    el('label', { class: 'check' }, el('input', { type: 'checkbox' }),
      el('span', {}, group + ' · ' + label), el('strong', {}, '+' + points)));
  function calculate() {
    const next = defenseScenario(result, marks.map(label => label.firstChild.checked));
    output.textContent = 'Прогноз · Защита ' + next.defense + '/20 · Всего '
      + next.total + '/100 · ' + next.status;
  }
  const checklist = el('div', { class: 'check-list', onchange: calculate }, marks);
  calculate();
  return el('section', { class: 'forecast' }, el('h4', {}, 'Прогноз на защиту'), targetList,
    el('details', {}, el('summary', {}, 'Рассчитать свой вариант'),
      el('div', { class: 'forecast-checklist' }, checklist, output)));
}

export function stageBreakdown(result, editStage) {
  return el('ul', { class: 'breakdown' }, result.stages.map(stage => {
    const resultLine = (stage.team ?? '—') + '/' + stage.maximum
      + (stage.kind === 'sprint' ? ' · лично ' + (stage.personal ?? '—') + '/5' : '');
    return el('li', {},
      el('div', { class: 'breakdown-heading' }, editStage
        ? button(stage.title, () => editStage(stage), 'text-button', {
          'aria-label': 'Редактировать · ' + stage.title,
        })
        : el('strong', {}, stage.title),
      el('b', {}, resultLine)),
      editStage && stage.record?.teamName ? el('small', { class: 'muted' }, stage.record.teamName) : null,
      el('p', {}, explainStage(stage)));
  }));
}

export function mountStudent(root, { loadProgress }, { home = './index.html', teacher = './teacher.html' } = {}) {
  const data = el('div', { class: 'progress-data' });
  const search = el('input', { type: 'search', placeholder: 'Например, K7FR или Маяк', 'aria-label': 'Код студента или команда' });
  const notice = feedback();
  const stamp = el('p', { class: 'stamp' });
  const collapsible = new Set();
  let current = null;
  let reading = false;

  function renderRows() {
    if (!current) return;
    const query = search.value.trim().toLocaleLowerCase('ru');
    const results = current.rows.filter(row => [row.code, row.teamName].some(value =>
      value?.toLocaleLowerCase('ru').includes(query))).map(calculateResult);
    if (!results.length) {
      data.replaceChildren(el('div', { class: 'empty' }, el('p', {}, current.rows.length
        ? 'По этому запросу результатов нет.' : 'Баллы появятся, когда преподаватель добавит студентов.')));
      return;
    }

    const gridRows = results.map(row => {
      const detailId = 'progress-' + row.code;
      const isOpen = collapsible.has(row.code);
      const detail = el('div', { id: detailId, class: 'row-details', hidden: !isOpen },
        el('h3', {}, 'Баллы по этапам'), row.missing.length ? el('p', { class: 'muted' },
          'Осталось проверить · ' + row.missing.map(stage => stage.title).join(', ')) : null,
        stageBreakdown(row), forecast(row));
      const trigger = button(row.code, () => {
        detail.hidden = !detail.hidden;
        detail.hidden ? collapsible.delete(row.code) : collapsible.add(row.code);
        trigger.setAttribute('aria-expanded', String(!detail.hidden));
      }, 'code-button', { 'aria-expanded': String(isOpen), 'aria-controls': detailId,
        'aria-label': 'Разбивка баллов · ' + row.code });
      const figures = [['Команда /50', row.team], ['Лично /30', row.personal],
        ['Защита /20', row.defense ?? '—'], ['Всего /100', row.total]];
      return el('article', { class: 'progress-row' },
        el('div', { class: 'progress-grid' },
          el('span', { class: 'progress-team' }, row.teamName ?? 'Без команды'), trigger,
          figures.map(([label, points], index) => el('span', { class: index === 3 ? 'sum' : '' },
            el('small', { class: 'mobile-label' }, label), el('span', { class: 'point-value' }, String(points)))),
          badge(row.status, row.tone)), detail);
    });
    data.replaceChildren(el('div', { class: 'progress-head progress-grid', 'aria-hidden': 'true' },
      ['Команда', 'Код', 'Команда /50', 'Лично /30', 'Защита /20', 'Всего /100', 'Статус']
        .map(label => el('span', {}, label))), ...gridRows);
  }

  async function refresh() {
    if (reading) return;
    reading = true;
    refreshButton.disabled = true;
    notice.show('Загружаем результаты…');
    try {
      current = await loadProgress();
      stamp.textContent = 'Проверено ' + formatTime(Date.now())
        + (current.updatedAt ? ' · Последняя запись ' + formatTime(current.updatedAt) : '');
      renderRows();
      notice.show();
    } catch (error) {
      notice.show(error.message + (current ? ' Показанные данные могли устареть.' : ''), 'warning');
    } finally {
      reading = false;
      refreshButton.disabled = false;
    }
  }

  const refreshButton = button('Обновить', refresh);
  search.addEventListener('input', renderRows);
  const header = masthead(home, el('a', { class: 'button', href: teacher }, 'Вход для преподавателя'), [
    el('a', { href: '#progress' }, 'Прогресс'),
    el('a', { href: '#criteria' }, 'Как получить 100 баллов'),
  ]);
  root.replaceChildren(header,
    el('main', { class: 'wrap page' },
      el('div', { class: 'hero' }, el('h1', {}, 'Прогресс курса'),
        el('p', {}, 'Найдите свои баллы по коду студента или названию команды.')),
      scoreTiles(),
      el('section', { id: 'progress', class: 'section', 'aria-labelledby': 'progress-title' },
        el('div', { class: 'section-heading' }, el('h2', { id: 'progress-title' }, 'Результаты'), stamp),
        el('div', { class: 'panel' }, el('div', { class: 'toolbar' },
          el('label', { class: 'field search' }, el('span', {}, 'Код студента или команда'), search),
          refreshButton), notice.view, data)),
      criteriaSection()), footer());
  void refresh();
}
