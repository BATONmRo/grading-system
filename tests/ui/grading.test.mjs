import assert from 'node:assert/strict';
import test from 'node:test';
import { newCriteria, STAGES } from '../../src/grading/rules.js';
import { calculateResult, defenseScenario, defenseTargets, journalRows, rosterCsv, stageProgress,
  teamPoints } from '../../src/grading/results.js';
import { makeStage, setStageMembers, stageBatch, teamsForStage } from '../../src/ui/editor.js';
import { groupByTeam } from '../../src/ui/grade-groups.js';
import { attendanceStatus } from '../../src/ui/attendance-status.js';

test('посещаемость различает QR, ручную и снятую отметку для выбранного занятия', () => {
  const marks = [
    { studentId: 'qr', lessonId: 's1', present: true, source: 'qr' },
    { studentId: 'manual', lessonId: 's1', present: true, source: 'manual' },
    { studentId: 'removed', lessonId: 's1', present: false, source: 'manual' },
  ];
  assert.equal(attendanceStatus(marks, 'qr', 's1').state, 'qr');
  assert.equal(attendanceStatus(marks, 'manual', 's1').label, 'Отмечен вручную');
  assert.equal(attendanceStatus(marks, 'removed', 's1').state, 'removed');
  assert.equal(attendanceStatus(marks, 'qr', 's2').state, 'missing');
  assert.equal(attendanceStatus(marks, 'unknown', 's1').label, 'Нет отметки по QR');
});

test('студенты сгруппированы по своей команде, нераспределённые идут отдельно', () => {
  const groups = groupByTeam([
    { name: 'Яна Орлова', teamName: 'Маяк', teamKey: 'first' },
    { name: 'Анна Соколова', teamName: 'Маяк', teamKey: 'first' },
    { name: 'Илья Миронов', teamName: 'Маяк', teamKey: 'second' },
    { name: 'Дарья Лебедева', teamName: null },
  ]);
  assert.equal(groups.length, 3);
  assert.deepEqual(groups.find(group => group.key === 'first').rows.map(row => row.name), ['Анна Соколова', 'Яна Орлова']);
  assert.equal(groups.find(group => group.key === 'second').rows.length, 1);
  assert.equal(groups.at(-1).name, 'Без команды');
});

function marksFor(total, weights) {
  return Array.from({ length: 1 << weights.length }, (_, pattern) =>
    weights.map((_, index) => Boolean(pattern & (1 << index))))
    .find(checks => weights.reduce((sum, weight, index) => sum + (checks[index] ? weight : 0), 0) === total);
}

function sample(base, defense) {
  const midpoint = Math.max(0, Math.ceil((base - 66) / 2) * 2);
  let remaining = base - midpoint;
  const stages = STAGES.map(stage => {
    const criteria = newCriteria(stage);
    let personalScore = null;
    if (stage.kind === 'sprint') {
      const team = Math.min(remaining, 6);
      criteria.responses = Math.min(5, team);
      criteria.conclusion = team === 6;
      remaining -= team;
      personalScore = Math.min(remaining, 5);
      remaining -= personalScore;
    } else if (stage.id === 'equator') {
      criteria.checks = marksFor(midpoint, stage.checks.map(check => check.points));
      criteria.confirmed = true;
    } else if (defense !== null) {
      criteria.checks = marksFor(defense, stage.checks.map(check => check.points));
      criteria.confirmed = true;
    }
    return { stageId: stage.id, criteria, personalScore };
  });
  return calculateResult({ code: 'CODE', stages });
}

test('точные пороги, обязательная защита и разница между нулём и пустым полем', () => {
  for (const [base, defense, total, grade] of [
    [69, null, 69, null], [69, 11, 80, null], [69, 12, 81, 4], [69, 15, 84, 5],
    [47, 12, 59, null], [48, 12, 60, 3], [55, 12, 67, 3], [56, 12, 68, 4],
    [71, 12, 83, 4], [72, 12, 84, 5], [80, 20, 100, 5],
  ]) {
    const result = sample(base, defense);
    assert.deepEqual([result.total, result.grade], [total, grade]);
  }
  assert.equal(sample(69, 11).status, 'Не пройден порог защиты');
  assert.equal(sample(69, null).status, 'Ожидается защита');
  assert.equal(teamPoints({ kind: 'sprint', responses: 0, conclusion: true }), 0);
  assert.equal(teamPoints(newCriteria(STAGES[0])), null);
  const draft = { criteria: { kind: 'equator', checks: Array(7).fill(false), confirmed: false },
    comment: '', personal: [] };
  assert.equal(stageProgress(draft).label, 'Не проверено');
  draft.criteria.confirmed = true;
  assert.equal(teamPoints(draft.criteria), 0);
  assert.equal(stageProgress(draft).label, 'Готово');
});

test('прогноз использует только достижимые баллы и не изменяет фактические данные', () => {
  assert.deepEqual(defenseTargets(69).map(row => row.minimum), [12, 12, 15]);
  assert.deepEqual(defenseTargets(65).at(-1), { grade: 5, minimum: 20, deficit: 0 });
  assert.deepEqual(defenseTargets(63).at(-1), { grade: 5, minimum: null, deficit: 1 });
  const result = sample(69, null);
  const forecast = defenseScenario(result, Array(8).fill(true));
  assert.deepEqual([forecast.total, forecast.defense, forecast.grade], [89, 20, 5]);
  assert.equal(result.defense, null);
});

test('ведомость и CSV используют состав этапа, личные оценки, пустые поля и BOM', () => {
  const criteria = { kind: 'sprint', responses: 3, conclusion: true };
  const state = {
    students: [
      { id: 'u2', name: 'Илья "Тест"', code: 'K7FR' },
      { id: 'u3', name: '=2+2', code: 'P2LN' },
    ],
    teams: [{ id: 't1', name: 'Маяк', memberIds: ['u2'] }, { id: 't2', name: 'Луч', memberIds: ['u3'] }],
    stages: [{
      stageId: 's1', teamId: 't1', memberIds: ['u2', 'u3'], criteria,
      personal: [{ studentId: 'u2', score: 5 }, { studentId: 'u3', score: 3 }], comment: 'Закрыто',
    }],
  };
  assert.deepEqual(journalRows(state).map(row => row.total), [9, 7]);
  state.stages[0].criteria.responses = 5;
  assert.deepEqual(journalRows(state).map(row => row.total), [11, 9]);
  state.stages[0].personal[1].score = 0;
  const report = rosterCsv(journalRows(state));
  assert.equal(report.charCodeAt(0), 0xfeff);
  assert.match(report, /"Илья ""Тест""","K7FR","Маяк",6,5,,,,/);
  assert.match(report, /"'=2\+2","P2LN","Луч",6,0,,,,/);
  assert.doesNotMatch(report, /Закрыто/);
});

test('исправление старого состава переносит личную оценку одной пачкой', () => {
  const criteria = { kind: 'sprint', responses: 2, conclusion: true };
  const journal = {
    teams: [{ id: 'a', memberIds: [] }, { id: 'b', memberIds: ['student'] }],
    stages: [
      { teamId: 'a', stageId: 's1', memberIds: ['friend'], criteria, personal: [] },
      { teamId: 'b', stageId: 's1', memberIds: ['student'], criteria,
        personal: [{ studentId: 'student', score: 5, absent: false }] },
    ],
  };
  const draft = setStageMembers(makeStage(journal, 'a', 's1'), ['friend', 'student'], journal);
  assert.deepEqual(draft.personal.map(person => person.score), [null, 5]);
  assert.deepEqual(stageBatch(draft, journal).map(stage => [stage.teamId, stage.memberIds]), [
    ['a', ['friend', 'student']], ['b', []],
  ]);
  assert.deepEqual(teamsForStage(journal, 's2').map(team => team.id), ['b']);
});
