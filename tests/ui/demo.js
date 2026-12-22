import { mountStudent } from '../../src/ui/student.js';
import { mountTeacher } from '../../src/ui/teacher.js';
import { element as el, button } from '../../src/ui/dom.js';

let journal = {
  version: 1,
  students: [
    { id: 'u2', externalId: '002', name: 'Илья Миронов', code: 'K7FR' },
    { id: 'u3', externalId: '003', name: 'Дарья Лебедева', code: 'P2LN' },
  ],
  teams: [{ id: 't1', name: 'Маяк', memberIds: ['u2', 'u3'] }],
  stages: [{
    teamId: 't1', stageId: 's1', memberIds: ['u2', 'u3'],
    criteria: { kind: 'sprint', responses: 3, conclusion: true },
    personal: [
      { studentId: 'u2', score: 5, absent: false },
      { studentId: 'u3', score: 3, absent: false },
    ],
    comment: 'Закрытый тестовый комментарий',
  }],
};
let role = 'teacher';
let failNext = null;

const api = {
  getSession: async () => ({ role }),
  signIn: async () => { role = 'teacher'; showTeacher(); },
  signOut: async () => { role = 'guest'; },
  loadJournal: async () => structuredClone(journal),
  saveStages: async ({ expectedVersion, stages }) => {
    const failure = failNext ?? (expectedVersion !== journal.version ? 'CONFLICT' : null);
    failNext = null;
    if (failure) throw Object.assign(new Error(failure === 'CONFLICT'
      ? 'Журнал уже изменился.' : 'Тестовый сбой записи.'), { code: failure });
    for (const stage of stages) {
      journal.stages = journal.stages.filter(saved => saved.teamId !== stage.teamId || saved.stageId !== stage.stageId);
      if (stage.memberIds.length) journal.stages.push(structuredClone(stage));
    }
    journal.version += 1;
    return structuredClone(journal);
  },
  loadProgress: async () => ({
    updatedAt: new Date().toISOString(),
    rows: journal.students.map(student => ({
      code: student.code,
      name: student.name,
      teamKey: journal.teams.find(team => team.memberIds.includes(student.id))?.id ?? null,
      teamName: journal.teams.find(team => team.memberIds.includes(student.id))?.name ?? null,
      stages: journal.stages.filter(stage =>
        stage.memberIds.includes(student.id) && (stage.criteria.kind === 'sprint' || stage.criteria.confirmed),
      ).map(stage => ({
        stageId: stage.stageId, criteria: structuredClone(stage.criteria),
        personalScore: stage.personal.find(person => person.studentId === student.id)?.score ?? null,
      })),
    })),
  }),
  mountRoster: container => {
    container.append(el('div', { class: 'panel empty' }, 'Тестовая заглушка вкладки команд.'));
    return () => container.replaceChildren();
  },
};

let closeTeacher;
const app = document.getElementById('app');
const workspace = el('div', {});
const demoHome = './demo.html?mode=student';
const demoTeacher = './demo.html?mode=teacher';
const toolbar = el('div', { class: 'wrap actions' }, el('strong', {}, 'Тестовый стенд'),
  button('Экран студента', showStudent), button('Экран преподавателя', showTeacher),
  button('Сбой следующей записи', () => { failNext = 'NETWORK'; }),
  button('Конфликт следующей записи', () => { failNext = 'CONFLICT'; }));
app.append(toolbar, workspace);

function showStudent() {
  closeTeacher?.();
  closeTeacher = undefined;
  mountStudent(workspace, api, { home: demoHome, teacher: demoTeacher });
}
function showTeacher() {
  closeTeacher?.();
  closeTeacher = mountTeacher(workspace, api, { home: demoHome });
}

if (new URL(location.href).searchParams.get('mode') === 'student') showStudent();
else showTeacher();
