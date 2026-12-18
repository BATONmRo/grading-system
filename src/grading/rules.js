export const PERSONAL_LEVELS = [
  'Личный вклад не показан',
  'Назвал свою задачу и объяснил её цель',
  'Показал, что конкретно сделал для решения задачи',
  'Предъявил результат — прототип, запись интервью или данные эксперимента',
  'Объяснил, какой вывод следует из результата',
  'Предложил следующий шаг и назвал способ проверить его успех',
];

export const EQUATOR_CHECKS = [
  'Назван конкретный клиентский сегмент',
  'Проблема подтверждена примером клиента',
  'Сформулирована проверяемая гипотеза',
  'Показано, как команда её проверяла',
  'Есть фактические ответы клиентов или результаты теста',
  'Объяснено, что изменилось после проверки',
  'Назван следующий эксперимент и признак его успеха',
].map(label => ({ label, points: 2 }));

export const DEFENSE_CHECKS = [
  ['Проблема', 'Подтверждена примером реального клиента', 'Объяснено, как клиент решает её сейчас'],
  ['Продукт', 'Вживую показан основной сценарий', 'Виден результат пользователя'],
  ['Рынок', 'Представлены результаты проверок с клиентами', 'Показано решение, принятое по этим данным'],
  ['Ответы комиссии', 'Решения обоснованы фактами', 'Назван оставшийся риск и способ его проверить'],
].flatMap(([group, major, minor]) => [
  { group, label: major, points: 3 }, { group, label: minor, points: 2 },
]);

export const SPRINTS = Array.from({ length: 6 }, (_, index) => ({
  id: 's' + (index + 1), kind: 'sprint', title: 'Спринт ' + (index + 1),
  short: 'С' + (index + 1), maximum: 6,
}));

export const STAGES = [
  ...SPRINTS,
  { id: 'equator', kind: 'equator', title: 'Экватор', short: 'Экватор', date: '12.01',
    maximum: 14, checks: EQUATOR_CHECKS },
  { id: 'defense', kind: 'defense', title: 'Защита', short: 'Защита', date: '27.01',
    maximum: 20, checks: DEFENSE_CHECKS },
];

export const STAGE_BY_ID = Object.fromEntries(STAGES.map(stage => [stage.id, stage]));
export const DEFENSE_MINIMUM = 12;
export const THRESHOLDS = [
  { grade: 3, total: 60 },
  { grade: 4, total: 68 },
  { grade: 5, total: 84 },
];

export function newCriteria(stage) {
  return stage.kind === 'sprint'
    ? { kind: 'sprint', responses: null, conclusion: false }
    : { kind: stage.kind, checks: stage.checks.map(() => false), confirmed: false };
}
