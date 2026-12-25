"""Contract tests for the authenticated deployment and publication boundaries."""
import io
import json
from pathlib import Path
from unittest.mock import patch

import pytest

from server.app import Application
from server.classroom import Classroom
from server.dashboard import Dashboard
from server.store import AppError

BASE = 'https://course.example/dashboard/course'
ALICE = dict(id=73, name='Аня', role='student')
BOB = dict(id=74, name='Борис', role='student')
TEACHER = dict(id=91, name='Преподаватель', role='teacher')


class Identities:
    def identity(self, token):
        if token not in ('a', 'b', 't'):
            raise AppError('UNAUTHORIZED')
        return dict(a=ALICE, b=BOB, t=TEACHER)[token]

    def roster(self, token):
        assert token == 't'
        return [ALICE, BOB]


@pytest.fixture
def app(tmp_path: Path):
    return Application(Classroom(tmp_path / 'course.db'), BASE, dashboard=Identities())


def call(app, actor, path, body=None, origin='https://course.example'):
    raw = json.dumps(body).encode()
    env = dict(PATH_INFO='/api/' + path, REQUEST_METHOD='GET' if body is None else 'POST',
               HTTP_COOKIE='sitmo_dash_session=' + actor, HTTP_ORIGIN=origin, HTTP_X_GRADING_REQUEST='1',
               CONTENT_TYPE='application/json', CONTENT_LENGTH=str(len(raw)))
    env['wsgi.input'] = io.BytesIO(raw)
    status = []
    output = app(env, lambda code, headers: status.append(int(code[:3])))
    return status[0], json.loads(output[0])


def register(app, actor='a', team='Команда'):
    status, qr = call(app, 't', 'admin/attendance', dict(lessonId='s2', minutes=15))
    assert status == 200 and qr['url'].startswith(BASE + '/checkin.html#checkin=')
    token = qr['url'].split('=')[-1]
    result = call(app, actor, 'qr/register', dict(token=token, newTeamName=team, id=999, name='Подмена', nickname='other'))
    assert result[0] == 200 and 'code' not in result[1]
    return qr['id'], token


def draft(app):
    j = app.store.journal()
    team = j['teams'][0]
    return dict(expectedVersion=j['version'], stages=[dict(teamId=team['id'], stageId='s2',
        memberIds=team['memberIds'], criteria=dict(kind='rubric', levels=[2, 1, 2]),
        personal=[dict(studentId=i, score=4, absent=False) for i in team['memberIds']],
        comment='Личная заметка', feedback='Для команды')])


def test_authenticated_routes_and_session_scope(app):
    for path in ('session', 'progress', 'admin/journal', 'admin/history', 'admin/roster'):
        assert call(app, 'guest', path)[0] == 401
    assert call(app, 'a', 'session')[1] == dict(name='Аня', role='student')
    assert call(app, 'a', 'admin/journal')[0] == 401
    assert call(app, 'a', 'admin/publish', {})[0] == 401
    assert call(app, 'a', 'login', {})[0] == 404
    assert call(app, 't', 'admin/attendance', {}, 'https://another.example')[0] == 403
    assert app.static('/teacher.html', 'GET')[2] == app.static('/checkin.html', 'GET')[2] == app.static('/', 'GET')[2]
    assert b'classroom/main.js' in app.static('/', 'GET')[2]


def test_import_and_signed_checkin(app):
    assert call(app, 't', 'admin/students', dict(ids=[9000], expectedVersion=0))[0] == 400
    assert call(app, 't', 'admin/students', dict(ids=[73], expectedVersion=0))[0] == 200
    attendance_id, token = register(app)
    journal = app.store.journal()
    assert [s['name'] for s in journal['students']] == ['Аня']
    assert call(app, 'a', 'qr/register', dict(token=token))[1]['alreadyMarked']
    app.store.attendance_manual(attendance_id, journal['students'][0]['id'], False)
    assert call(app, 'a', 'qr/register', dict(token=token))[0] == 403
    assert call(app, 'b', 'progress')[1]['stages'] == []
    app.store.attendance_close(attendance_id)
    assert call(app, 'b', 'qr/register', dict(token=token, newTeamName='T'))[0] == 410


def test_grades_are_private_until_publication_and_revisions_audited(app):
    register(app)
    body = draft(app)
    for bad in ([2, 1, 3], [2, False, 2], [1, 0]):
        body['stages'][0]['criteria']['levels'] = bad
        assert call(app, 't', 'admin/stages', body)[0] == 400
    body = draft(app)
    body['stages'][0]['personal'][0]['score'] = None
    status, j = call(app, 't', 'admin/stages', body)
    assert status == 200
    assert call(app, 't', 'admin/publish', dict(expectedVersion=j['version'], stageId='s2'))[0] == 400
    assert call(app, 't', 'admin/stages', body)[0] == 409
    body['expectedVersion'] = j['version']
    body['stages'][0]['personal'][0]['score'] = 0
    j = call(app, 't', 'admin/stages', body)[1]
    assert call(app, 'a', 'progress')[1]['stages'] == []
    status, j = call(app, 't', 'admin/publish', dict(expectedVersion=j['version'], stageId='s2'))
    assert status == 200
    result = call(app, 'a', 'progress')[1]
    assert result['stages'][0]['personalScore'] == 0 and result['stages'][0]['feedback'] == 'Для команды'
    assert 'Личная заметка' not in str(result) and 'code' not in result and 'externalId' not in result
    assert call(app, 'b', 'progress')[1]['stages'] == []
    body['expectedVersion'] = j['version']
    body['stages'][0]['personal'][0]['score'] = 2
    assert call(app, 't', 'admin/stages', body)[0] == 400
    body['reason'] = 'После повторной проверки'
    assert call(app, 't', 'admin/stages', body)[0] == 200
    event = call(app, 't', 'admin/history')[1][0]
    assert event['reason'] == body['reason'] and event['actor'].startswith('Преподаватель')
    assert event['previous']['personal'][0]['score'] == 0 and event['current']['personal'][0]['score'] == 2
    assert call(app, 'a', 'submit', dict(stageId='s2', fields=['A', '', ''], links=[]))[0] == 400


def test_submission_links_are_scoped_and_versioned(app):
    register(app)
    data = dict(stageId='s2', fields=['Наше предложение', '', ''], links=['javascript:alert(1)'])
    assert call(app, 'a', 'submit', data)[0] == 400
    data['links'] = ['https://t.me/example/23']
    assert call(app, 'a', 'submit', data)[0] == 200
    assert call(app, 'a', 'submit', data)[0] == 409
    assert call(app, 'b', 'submit', data)[0] == 400
    assert not call(app, 'b', 'progress')[1]['materials']
    material = call(app, 'a', 'progress')[1]['materials'][0]
    assert call(app, 'a', 'submit', dict(data, previous=material['at']))[0] == 200
    assert call(app, 't', 'admin/journal')[1]['materials'][0]['links'] == data['links']


def test_dashboard_adapter_fails_closed():
    dashboard = Dashboard('http://bot:3090/dashboard')
    with patch('server.dashboard.HTTPConnection') as transport:
        response = transport.return_value.getresponse.return_value
        response.status = 200
        response.read.return_value = json.dumps(dict(ALICE, extra='ignored')).encode()
        assert dashboard.identity('test-session') == ALICE
        transport.return_value.request.assert_called_once_with('GET', '/dashboard/api/course-identity',
            headers={'Cookie': 'sitmo_dash_session=test-session'})
        for status, expected in [(401, 401), (403, 403), (500, 503), (302, 503)]:
            response.status = status
            with pytest.raises(AppError) as err:
                dashboard.identity('test-session')
            assert err.value.status == expected


def test_real_ownership_and_manual_membership_are_distinct(app):
    register(app, 'a', 'Первая')
    register(app, 'b', 'Вторая')
    body = draft(app)
    assert call(app, 't', 'admin/stages', body)[0] == 200
    j = app.store.journal()
    first = j['stages'][0]
    other = next(s for s in j['students'] if s['id'] not in first['memberIds'])
    first['memberIds'].append(other['id'])
    first['personal'].append(dict(studentId=other['id'], score=2, absent=False))
    j = call(app, 't', 'admin/stages', dict(expectedVersion=j['version'], stages=[first]))[1]
    assert call(app, 't', 'admin/publish', dict(expectedVersion=j['version'], stageId='s2'))[0] == 200
    results = [call(app, u, 'progress')[1] for u in ['a','b']]
    assert results[0]['teamName'] != results[1]['teamName']
    assert {r['stages'][0]['personalScore'] for r in results} == {2, 4}
