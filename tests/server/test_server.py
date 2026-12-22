import copy
import io
import json
import tempfile
import time
import unittest
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from server.app import Application
from server.store import AppError, Store, SCHEMA, digest

PASSWORD = 'Local-testing-password-2026'


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.path = Path(self.temp.name) / 'grading.sqlite3'
        self.store = Store(self.path)

    def tearDown(self):
        self.temp.cleanup()

    def lesson(self, lesson_id='s1'):
        return self.store.attendance_create(lesson_id, 15)

    def qr_data(self, token, **extra):
        data = dict(token=token, firstName='Анна', lastName='Соколова', nickname='@anna_test', newTeamName='Старт')
        data.update(extra)
        if data.get('teamId'):
            data.pop('newTeamName', None)
        return data

    def roster(self):
        return self.store.import_students(dict(expectedVersion=0, students=[
            dict(externalId='001', name='Анна Соколова'), dict(externalId='002', name='Илья Миронов'),
            dict(externalId='003', name='Дарья Лебедева')]))

    def team(self):
        journal = self.roster()
        ids = [s['id'] for s in journal['students'] if s['externalId'] in ('002', '003')]
        return self.store.save_team(dict(expectedVersion=journal['version'], teamId=None, name='Маяк', memberIds=ids))

    def stage(self, journal):
        team = journal['teams'][0]
        return dict(teamId=team['id'], stageId='s1', memberIds=team['memberIds'],
            criteria=dict(kind='sprint', responses=3, conclusion=True), comment='Закрытый комментарий',
            personal=[dict(studentId=i, score=5 if index == 0 else 3, absent=False)
                      for index, i in enumerate(team['memberIds'])])

    def test_new_nickname_needs_explicit_confirmation(self):
        _, token = self.lesson()
        self.assertTrue(self.store.qr_preview(token, '@ANNA_test')['isNew'])
        with self.assertRaisesRegex(AppError, 'Подтвердите'):
            self.store.qr_register(self.qr_data(token))
        self.assertEqual(self.store.journal()['students'], [])
        result = self.store.qr_register(self.qr_data(token, confirmNew=True))
        self.assertTrue(result['created'])
        self.assertEqual(self.store.journal()['students'][0]['name'], 'Анна Соколова')
        self.assertFalse(self.store.qr_preview(token, 'ANNA_TEST')['isNew'])

    def test_repeat_and_different_lesson_reuse_student(self):
        a, token = self.lesson()
        self.store.qr_register(self.qr_data(token, confirmNew=True))
        result = self.store.qr_register(self.qr_data(token))
        self.assertTrue(result['alreadyMarked'])
        self.assertFalse(result['created'])
        second, token2 = self.lesson('s2')
        self.assertFalse(self.store.qr_register(self.qr_data(token2))['alreadyMarked'])
        self.assertEqual(len(self.store.journal()['students']), 1)
        self.assertTrue(self.store.attendance_records(a['id'])['students'][0]['present'])
        self.assertTrue(self.store.attendance_records(second['id'])['students'][0]['present'])

    def test_concurrent_registration_is_atomic(self):
        lesson, token = self.lesson()
        with ThreadPoolExecutor(max_workers=8) as pool:
            results = list(pool.map(lambda _: self.store.qr_register(self.qr_data(token, confirmNew=True)), range(12)))
        self.assertEqual(sum(r['created'] for r in results), 1)
        self.assertEqual(len(self.store.attendance_records(lesson['id'])['students']), 1)

    def test_registration_requires_team_and_rolls_back(self):
        _, token = self.lesson()
        data = self.qr_data(token, confirmNew=True)
        del data['newTeamName']
        with self.assertRaisesRegex(AppError, 'Выберите команду'):
            self.store.qr_register(data)
        self.assertEqual(self.store.journal()['students'], [])
        self.assertEqual(self.store.journal()['teams'], [])
        result = self.store.qr_register(self.qr_data(token, confirmNew=True))
        self.assertNotIn('_sessionToken', result)
        self.assertEqual(self.store.journal()['teams'][0]['name'], 'Старт')

    def test_join_existing_team_and_prevent_public_transfers(self):
        _, token = self.lesson()
        self.store.qr_register(self.qr_data(token, confirmNew=True))
        team = self.store.journal()['teams'][0]
        second = self.qr_data(token, confirmNew=True, nickname='@daria_test', firstName='Дарья', lastName='Лебедева', teamId=team['id'])
        self.store.qr_register(second)
        journal = self.store.journal()
        self.assertEqual(len(journal['teams']), 1)
        self.assertEqual(len(journal['teams'][0]['memberIds']), 2)
        second['newTeamName'] = 'Другая команда'
        second.pop('teamId')
        self.store.qr_register(second)
        self.assertEqual(self.store.journal(), journal)
        preview = self.store.qr_preview(token, 'daria_test')
        self.assertFalse(preview['needsTeam'])
        self.assertEqual(set(preview['teams'][0]), {'id', 'name', 'memberCount', 'capacity'})

    def test_last_team_seat_is_atomic(self):
        _, token = self.lesson()
        self.store.qr_register(self.qr_data(token, confirmNew=True))
        team = self.store.journal()['teams'][0]
        self.store.qr_register(self.qr_data(token, confirmNew=True, nickname='@second_test', teamId=team['id']))
        def join(index):
            try:
                self.store.qr_register(self.qr_data(token, confirmNew=True, nickname=f'@user_{index:03}', teamId=team['id']))
                return True
            except AppError:
                return False
        with ThreadPoolExecutor(max_workers=5) as pool:
            results = list(pool.map(join, range(5)))
        self.assertEqual(sum(results), 1)
        self.assertEqual(len(self.store.journal()['students']), 3)
        self.assertEqual(len(self.store.journal()['teams'][0]['memberIds']), 3)

    def test_duplicate_team_name_does_not_create_student(self):
        _, token = self.lesson()
        self.store.qr_register(self.qr_data(token, confirmNew=True))
        with self.assertRaisesRegex(AppError, 'уже существует'):
            self.store.qr_register(self.qr_data(token, confirmNew=True, nickname='@second_test', newTeamName='  СТАРТ  '))
        self.assertEqual(len(self.store.journal()['students']), 1)

    def test_lesson_catalogue_and_reopening_preserve_marks(self):
        lesson, token = self.lesson()
        self.store.qr_register(self.qr_data(token, confirmNew=True))
        self.store.attendance_close(lesson['id'])
        reopened, new_token = self.lesson()
        self.assertEqual(reopened['id'], lesson['id'])
        self.assertEqual(reopened['lessonId'], 's1')
        self.assertEqual(len(self.store.attendance_list()), 1)
        self.assertTrue(self.store.attendance_records(lesson['id'])['students'][0]['present'])
        with self.assertRaises(AppError):
            self.store.qr_preview(token)
        self.store.qr_preview(new_token)
        with self.assertRaises(AppError):
            self.lesson('Произвольное название')

    def test_existing_database_is_upgraded_without_losing_records(self):
        path = Path(self.temp.name) / 'legacy.sqlite3'
        db = sqlite3.connect(path)
        try:
            db.executescript(SCHEMA)
            db.execute('INSERT INTO student (id,external_id,name,code) VALUES (?,?,?,?)',
                       ('old-student', '001', 'Прежний Студент', 'OLD-CODE'))
            db.execute('INSERT INTO attendance VALUES (?,?,?,?,0,?)',
                       ('old-attendance', 'Прежнее занятие', time.time(), time.time() + 600, digest('old-qr')))
            db.execute('INSERT INTO attendance_mark VALUES (?,?,1,?,?)',
                       ('old-attendance', 'old-student', 'qr', time.time()))
            db.commit()
        finally:
            db.close()
        upgraded = Store(path)
        self.assertEqual(upgraded.journal()['students'][0]['code'], 'OLD-CODE')
        self.assertEqual(upgraded.attendance_list()[0]['title'], 'Прежнее занятие')
        self.assertIsNone(upgraded.attendance_list()[0]['lessonId'])
        self.assertTrue(upgraded.attendance_records('old-attendance')['students'][0]['present'])

    def test_unknown_nickname_cannot_overwrite_existing_name(self):
        _, token = self.lesson()
        self.store.qr_register(self.qr_data(token, confirmNew=True))
        data = self.qr_data(token)
        data['firstName'] = 'Другой'
        with self.assertRaises(AppError):
            self.store.qr_register(data)
        self.assertEqual(self.store.journal()['students'][0]['name'], 'Анна Соколова')

    def test_imported_student_can_have_nickname_before_first_qr(self):
        journal = self.roster()
        anna = next(s for s in journal['students'] if s['externalId'] == '001')
        self.store.update_student(dict(expectedVersion=journal['version'], studentId=anna['id'], name=anna['name'], nickname='@anna_test'))
        _, token = self.lesson()
        result = self.store.qr_register(self.qr_data(token))
        self.assertFalse(result['created'])
        self.assertEqual(len(self.store.journal()['students']), 3)

    def test_imported_surname_first_and_patronymic(self):
        journal = self.store.import_students(dict(expectedVersion=0, students=[
            dict(externalId='001', name='Соколова Анна Петровна')]))
        self.store.update_student(dict(expectedVersion=journal['version'], studentId=journal['students'][0]['id'], name=journal['students'][0]['name'], nickname='anna_test'))
        _, token = self.lesson()
        result = self.store.qr_register(self.qr_data(token))
        self.assertFalse(result['created'])
        self.assertEqual(result['name'], 'Соколова Анна Петровна')

    def test_closed_expired_rotated_and_bad_qr(self):
        lesson, token = self.lesson()
        _, new_token = self.store.attendance_rotate(lesson['id'], 5)
        for value in (token, 'invalid'):
            with self.assertRaises(AppError):
                self.store.qr_register(self.qr_data(value, confirmNew=True))
        self.store.qr_preview(new_token)
        with self.store.transaction() as db:
            db.execute('UPDATE attendance SET expires=?', (time.time() - 1,))
        with self.assertRaises(AppError):
            self.store.qr_preview(new_token)
        _, fresh = self.store.attendance_rotate(lesson['id'], 5)
        self.store.attendance_close(lesson['id'])
        with self.assertRaises(AppError):
            self.store.qr_preview(fresh)

    def test_manual_removal_cannot_be_undone_by_scanning_again(self):
        lesson, token = self.lesson()
        self.store.qr_register(self.qr_data(token, confirmNew=True))
        student = self.store.journal()['students'][0]
        self.store.attendance_manual(lesson['id'], student['id'], False)
        with self.assertRaises(AppError):
            self.store.qr_register(self.qr_data(token))
        self.store.attendance_manual(lesson['id'], student['id'], True)
        self.assertTrue(self.store.qr_register(self.qr_data(token))['alreadyMarked'])

    def test_journal_persistence_projection_and_reimport(self):
        journal = self.team()
        stage = self.stage(journal)
        saved = self.store.save_stages(dict(expectedVersion=journal['version'], stages=[stage]))
        self.assertEqual(Store(self.path).journal(), saved)
        progress = self.store.progress()
        raw = json.dumps(progress, ensure_ascii=False)
        self.assertEqual({row['name'] for row in progress['rows']}, {'Анна Соколова', 'Илья Миронов', 'Дарья Лебедева'})
        team_rows = [row for row in progress['rows'] if row['teamName'] == 'Маяк']
        self.assertEqual(len({row['teamKey'] for row in team_rows}), 1)
        self.assertNotEqual(team_rows[0]['teamKey'], saved['teams'][0]['id'])
        for private in ('studentId', 'teamId', 'externalId', 'nickname', 'comment', 'absent', 'telegram'):
            self.assertNotIn(private, raw)
        scores = sorted(r['stages'][0]['personalScore'] + 4 for r in progress['rows'] if r['stages'])
        self.assertEqual(scores, [7, 9])
        stage['criteria']['responses'] = 5
        saved = self.store.save_stages(dict(expectedVersion=saved['version'], stages=[stage]))
        scores = sorted(r['stages'][0]['personalScore'] + 6 for r in self.store.progress()['rows'] if r['stages'])
        self.assertEqual(scores, [9, 11])
        old = saved['students'][0]
        again = self.store.import_students(dict(expectedVersion=saved['version'], students=[
            dict(externalId=old['externalId'], name='Исправленное имя')]))
        same = next(s for s in again['students'] if s['id'] == old['id'])
        self.assertEqual(same['code'], old['code'])
        self.assertEqual(again['stages'], saved['stages'])
        with self.assertRaisesRegex(AppError, 'изменился'):
            self.store.save_stages(dict(expectedVersion=0, stages=[stage]))

    def test_attendance_never_changes_original_grading(self):
        journal = self.team()
        stage = self.stage(journal)
        journal = self.store.save_stages(dict(expectedVersion=journal['version'], stages=[stage]))
        ilya = next(s for s in journal['students'] if s['externalId'] == '002')
        self.store.update_student(dict(expectedVersion=journal['version'], studentId=ilya['id'], name=ilya['name'], nickname='ilya_test'))
        before = self.store.progress()['rows']
        lesson, token = self.lesson()
        self.store.qr_register(dict(token=token, firstName='Илья', lastName='Миронов', nickname='ilya_test'))
        self.assertEqual(self.store.progress()['rows'], before)
        self.store.attendance_manual(lesson['id'], ilya['id'], False)
        self.assertEqual(self.store.progress()['rows'], before)

    def test_journal_includes_private_attendance_for_each_lesson(self):
        journal = self.roster()
        anna = next(s for s in journal['students'] if s['externalId'] == '001')
        self.store.update_student(dict(expectedVersion=journal['version'], studentId=anna['id'], name=anna['name'], nickname='anna_test'))
        lesson, token = self.lesson()
        self.store.qr_register(self.qr_data(token))
        second, _ = self.lesson('s2')
        self.store.attendance_manual(second['id'], anna['id'], True)
        marks = self.store.attendance_marks()
        self.assertEqual([(m['lessonId'],m['source'],m['present']) for m in marks], [('s1','qr',True), ('s2','manual',True)])
        self.assertEqual(self.store.journal()['attendance'], marks)
        self.store.attendance_manual(lesson['id'], anna['id'], False)
        self.assertFalse(self.store.attendance_marks()[0]['present'])
        public = json.dumps(self.store.progress())
        for field in ('attendance', 'markedAt', 'source', 'studentId'):
            self.assertNotIn(field, public)

    def test_team_transfer_preserves_stage_roster(self):
        journal = self.team()
        stage = self.stage(journal)
        journal = self.store.save_stages(dict(expectedVersion=journal['version'], stages=[stage]))
        journal = self.store.save_team(dict(expectedVersion=journal['version'], teamId=None,
            name='Луч', memberIds=[stage['memberIds'][0]]))
        self.assertEqual(journal['stages'][0]['memberIds'], stage['memberIds'])
        other = next(t for t in journal['teams'] if t['name'] == 'Луч')
        duplicate = copy.deepcopy(stage)
        duplicate.update(teamId=other['id'], memberIds=other['memberIds'], personal=[stage['personal'][0]])
        with self.assertRaises(AppError):
            self.store.save_stages(dict(expectedVersion=journal['version'], stages=[duplicate]))

    def test_validation_and_rollback(self):
        journal = self.team()
        for score in (-1, 6, True, '3'):
            stage = self.stage(journal)
            stage['personal'][0]['score'] = score
            with self.assertRaises(AppError):
                self.store.save_stages(dict(expectedVersion=journal['version'], stages=[stage]))
        self.assertEqual(self.store.journal(), journal)
        with self.assertRaises(AppError):
            self.store.import_students(dict(expectedVersion=journal['version'], students=[
                dict(externalId='001', name='A'), dict(externalId='001', name='B')]))
        self.assertEqual(self.store.journal(), journal)

    def test_drafts_do_not_leak_and_zero_is_preserved(self):
        journal = self.team()
        stage = self.stage(journal)
        stage.update(stageId='defense', personal=[], criteria=dict(kind='defense', checks=[True] * 8, confirmed=False))
        journal = self.store.save_stages(dict(expectedVersion=journal['version'], stages=[stage]))
        self.assertTrue(all(not r['stages'] for r in self.store.progress()['rows']))
        stage['criteria'].update(confirmed=True, checks=[False] * 8)
        self.store.save_stages(dict(expectedVersion=journal['version'], stages=[stage]))
        rows = [r for r in self.store.progress()['rows'] if r['stages']]
        self.assertEqual(rows[0]['stages'][0]['criteria']['checks'], [False] * 8)




class HttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.store = Store(Path(cls.temp.name) / 'db.sqlite3')
        cls.store.set_admin('admin', PASSWORD)
        cls.app = Application(cls.store)

    @classmethod
    def tearDownClass(cls):
        cls.temp.cleanup()

    def call(self, path, data=None, cookie='', origin='http://localhost:8000', custom='1'):
        payload = json.dumps(data).encode() if data is not None else b''
        env = dict(PATH_INFO=path, REQUEST_METHOD='POST' if data is not None else 'GET',
            CONTENT_TYPE='application/json', CONTENT_LENGTH=str(len(payload)), HTTP_COOKIE=cookie,
            HTTP_ORIGIN=origin, HTTP_X_GRADING_REQUEST=custom, REMOTE_ADDR='test', **{'wsgi.input': io.BytesIO(payload)})
        result = {}
        def start(status, headers):
            result.update(status=int(status.split()[0]), headers=headers)
        result['body'] = b''.join(self.app(env, start))
        return result

    def admin(self):
        result = self.call('/api/login', dict(login='admin', password=PASSWORD))
        return next(v.split(';')[0] for k, v in result['headers'] if k == 'Set-Cookie')

    def test_access_csrf_static_boundaries_and_session(self):
        self.assertEqual(self.call('/api/admin/journal')['status'], 401)
        self.assertEqual(self.call('/api/admin/attendance-marks')['status'], 401)
        cookie = self.admin()
        self.assertEqual(self.call('/api/admin/journal', cookie=cookie)['status'], 200)
        self.assertEqual(self.call('/api/admin/attendance-marks', cookie=cookie)['status'], 200)
        for path in ('/.env', '/data/grading.sqlite3', '/server/store.py', '/assets/../run.py', '/src/../../run.py'):
            self.assertEqual(self.call(path)['status'], 404)
        self.assertEqual(self.call('/api/logout', {}, cookie, origin='https://evil.example')['status'], 403)
        self.assertEqual(self.call('/api/logout', {}, cookie, custom='')['status'], 403)
        self.call('/api/logout', {}, cookie)
        self.assertEqual(self.call('/api/admin/journal', cookie=cookie)['status'], 401)

    def test_http_qr_records_and_no_student_account(self):
        cookie = self.admin()
        result = self.call('/api/admin/attendance', dict(lessonId='s1', minutes=10), cookie)
        self.assertEqual(result['status'], 200)
        lesson = json.loads(result['body'])
        self.assertIn('<svg', lesson['qrSvg'])
        token = lesson['url'].split('=')[-1]
        data = dict(token=token, firstName='Http', lastName='Student', nickname='http_test', confirmNew=True, newTeamName='HTTP команда')
        self.assertEqual(self.call('/api/qr/register', data)['status'], 200)
        records = self.call('/api/admin/attendance/' + lesson['id'], cookie=cookie)
        self.assertTrue(json.loads(records['body'])['students'][0]['present'])
        self.assertEqual(json.loads(self.call('/api/progress')['body'])['rows'][0]['stages'], [])
        self.assertFalse(any(k == 'Set-Cookie' for k, _ in self.call('/api/qr/register', data)['headers']))
        for path in ('/account.html', '/api/student/profile'):
            self.assertEqual(self.call(path)['status'], 404)
        self.assertEqual(self.call('/api/telegram/login', {})['status'], 404)



if __name__ == '__main__':
    unittest.main()
