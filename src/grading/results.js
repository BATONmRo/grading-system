import { DEFENSE_CHECKS, DEFENSE_MINIMUM, SPRINTS, STAGES, STAGE_BY_ID, THRESHOLDS } from './rules.js';

export function teamPoints(criteria) {
  if (!criteria) return null;
  if (criteria.kind === 'rubric') {
    return criteria.levels.includes(null) ? null : criteria.levels.reduce((sum, n) => sum + n, 0);
  }
  if (criteria.kind === 'sprint') {
    if (criteria.responses === null) return null;
    return criteria.responses + Number(criteria.responses > 0 && criteria.conclusion);
  }
  if (!criteria.confirmed) return null;
  return checklistPoints(STAGE_BY_ID[criteria.kind].checks, criteria.checks);
}

export function checklistPoints(rules, checkmarks) {
  return rules.reduce((sum, rule, index) => sum + (checkmarks[index] ? rule.points : 0), 0);
}

function fromJournal(student, journal, currentTeam) {
  const stages = journal.stages.filter(stage => stage.memberIds.includes(student.id)).map(stage => ({
    stageId: stage.stageId,
    teamId: stage.teamId,
    teamName: journal.teams.find(team => team.id === stage.teamId)?.name,
    criteria: stage.criteria,
    personalScore: stage.personal.find(entry => entry.studentId === student.id)?.score ?? null,
    comment: stage.comment,
  }));
  return { ...student, teamName: currentTeam?.name ?? null, currentTeamId: currentTeam?.id ?? null, stages };
}

export function journalRows(journal) {
  const members = new Map(journal.teams.flatMap(team => team.memberIds.map(id => [id, team])));
  return journal.students.map(student => calculateResult(fromJournal(student, journal, members.get(student.id))));
}

export function calculateResult(row) {
  const records = new Map(row.stages.map(record => [record.stageId, record]));
  const stages = STAGES.map(stage => {
    const record = records.get(stage.id);
    return {
      ...stage, record,
      team: teamPoints(record?.criteria),
      personal: stage.kind === 'sprint' ? record?.personalScore ?? null : null,
    };
  });

  const team = stages.filter(stage => stage.kind !== 'defense')
    .reduce((sum, stage) => sum + (stage.team ?? 0), 0);
  const personal = stages.reduce((sum, stage) => sum + (stage.personal ?? 0), 0);
  const defense = stages.at(-1).team;
  const total = team + personal + (defense ?? 0);
  const missing = stages.filter(stage => stage.team === null || (stage.kind === 'sprint' && stage.personal === null));
  return { ...row, stages, team, personal, defense, total, missing,
    ...resultStatus(total, defense, missing.length) };
}

function resultStatus(total, defense, missingCount) {
  if (defense !== null && defense < DEFENSE_MINIMUM) {
    return { status: 'Не пройден порог защиты', tone: 'warning', grade: null };
  }
  if (defense === null && missingCount === 1) {
    return { status: 'Ожидается защита', tone: 'neutral', grade: null };
  }
  if (missingCount > 0) return { status: 'В процессе', tone: 'neutral', grade: null };
  const reached = THRESHOLDS.findLast(threshold => total >= threshold.total);
  return reached
    ? { status: 'Оценка «' + reached.grade + '»', tone: 'success', grade: reached.grade }
    : { status: 'Недостаточно баллов', tone: 'warning', grade: null };
}

const attainable = [...new Set(DEFENSE_CHECKS.reduce(
  (sums, { points }) => [...sums, ...sums.map(sum => sum + points)], [0],
))].sort((a, b) => a - b);

export function defenseTargets(base) {
  return THRESHOLDS.map(({ grade, total }) => {
    const minimum = attainable.find(points => points >= Math.max(DEFENSE_MINIMUM, total - base)) ?? null;
    return { grade, minimum, deficit: minimum === null ? total - base - attainable.at(-1) : 0 };
  });
}

export function defenseScenario(result, checkmarks) {
  const defense = checklistPoints(DEFENSE_CHECKS, checkmarks);
  const total = result.team + result.personal + defense;
  const missingBeforeDefense = result.missing.filter(stage => stage.kind !== 'defense').length;
  return { defense, total, ...resultStatus(total, defense, missingBeforeDefense) };
}

export function stageProgress(card) {
  if (!card) return { label: 'Не проверено', tone: 'neutral', done: false };
  const score = teamPoints(card.criteria);
  const hasPersonal = card.personal.some(entry => entry.score !== null);
  const hasChecks = card.criteria.checks?.some(Boolean);
  if (score !== null && card.personal.every(entry => entry.score !== null)) {
    return { label: 'Готово', tone: 'success', done: true };
  }
  if (score !== null || hasPersonal || hasChecks || card.comment.trim()) {
    return { label: 'Частично', tone: 'warning', done: false };
  }
  return { label: 'Не проверено', tone: 'neutral', done: false };
}

export function explainStage(stage) {
  const criteria = stage.record?.criteria;
  if (!criteria || stage.team === null) return 'Командная оценка ожидается.';
  if (criteria.kind === 'sprint') {
    const conclusion = Number(criteria.responses > 0 && criteria.conclusion);
    const explanation = [
      ['Ответы клиентов', criteria.responses],
      ['Вывод с опорой на ответ', conclusion],
    ].map(([label, points]) => label + ' — ' + points).join('. ') + '.';
    if (criteria.responses === 0) return explanation + ' Для начисления нужен ответ клиента.';
    const remaining = [];
    if (criteria.responses < 5) {
      const count = 5 - criteria.responses;
      remaining.push('получить ещё ' + count + (count === 1 ? ' ответ' : ' ответа'));
    }
    if (!conclusion) remaining.push('обосновать вывод');
    return explanation + (remaining.length ? ' Для максимума нужно ' + remaining.join(' и ') + '.' : '');
  }

  return STAGE_BY_ID[stage.id].checks.map(({ label, group, points }, index) =>
    (group ? group + ' · ' : '') + label + ' — ' + (criteria.checks[index] ? points : 0) + '/' + points,
  ).join('. ') + '.';
}

export function resultText(result) {
  const lines = [
    result.name + ' · ' + result.code,
    'Командные ' + result.team + '/50 · Личные ' + result.personal + '/30 · Защита '
      + (result.defense ?? '—') + '/20',
    'Итого ' + result.total + '/100 · ' + result.status,
    '',
  ];
  for (const stage of result.stages) {
    const header = stage.title + ' · ' + (stage.team ?? '—') + '/' + stage.maximum
      + (stage.kind === 'sprint' ? ', личные ' + (stage.personal ?? '—') + '/5' : '');
    lines.push(header, explainStage(stage));
  }
  if (result.defense === null && result.missing.length === 1) {
    lines.push('', ...defenseTargets(result.team + result.personal).map(target => target.minimum === null
      ? 'На «' + target.grade + '» после максимальной защиты не хватит баллов: ' + target.deficit
      : 'На «' + target.grade + '» на защите нужно ' + target.minimum + '/20'));
  }
  return lines.join('\n');
}

function csvCell(value) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string') return String(value);
  // Keep data from names or team labels inert in spreadsheet software.
  const text = /^[\t\r\n]|^\s*[=+@-]/.test(value) ? "'" + value : value;
  return '"' + text.replaceAll('"', '""') + '"';
}

export function rosterCsv(results) {
  const columns = ['ФИО', 'Код', 'Команда',
    ...SPRINTS.flatMap(stage => [stage.short + ' команда', stage.short + ' лично']),
    'Экватор /14', 'Команда /50', 'Лично /30', 'Защита /20', 'Всего /100', 'Оценка', 'Статус'];
  const rows = results.map(row => [
    row.name, row.code, row.teamName,
    ...row.stages.slice(0, SPRINTS.length).flatMap(stage => [stage.team, stage.personal]),
    row.stages.find(stage => stage.id === 'equator').team, row.team,
    row.personal, row.defense, row.total, row.grade, row.status,
  ]);
  return '\uFEFF' + [columns, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n');
}
