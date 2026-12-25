"""Loopback-only fixture. All users and material are synthetic."""
import sys
import tempfile
from pathlib import Path
from wsgiref.simple_server import make_server

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from server.app import Application
from server.classroom import Classroom
from server.store import AppError
from run import ThreadedServer, QuietHandler

PREFIX = '/dashboard/course'
teacher = dict(id=1, role='teacher', name='Илья Котов')
people = [dict(id=i, role='student', name=name) for i, name in enumerate(
    ['Анна Волкова', 'Лев Ким', 'Ирина Белова', 'Вера Юдина', 'Ян Романов', 'Олег Лисов',
     'Дарья Миронова', 'Иван Берёзин', 'Софья Борисова', 'Роман Белый', 'Полина Орлова'], 2)]


class FakeDashboard:
    def identity(self, token):
        if token == 'teacher':
            return teacher
        for person in people:
            if str(person['id']) == token:
                return person
        raise AppError('UNAUTHORIZED')

    def roster(self, token):
        return people


def seed(store):
    members = people[:-1]
    result = store.import_dashboard(dict(ids=[u['id'] for u in members], expectedVersion=0), members)
    ids = {s['name']: s['id'] for s in result['students']}
    for name, group in [('Маяк', members[:3]), ('Искра', members[3:6]), ('Линза', members[6:7]),
                        ('Контур', members[7:8]), ('Спутник', members[8:9]), ('Волна', members[9:10])]:
        result = store.save_team(dict(name=name, memberIds=[ids[u['name']] for u in group], expectedVersion=result['version']))
    for stage in ['s1', 's2']:
        cards = []
        for team in result['teams']:
            maya = team['name'] == 'Маяк'
            levels = [2, 2, 1] if stage == 's2' and maya else [2, 2, 2]
            personal = []
            for sid in team['memberIds']:
                value = 4
                if stage == 's2':
                    if sid == ids['Лев Ким']:
                        value = 3
                    if sid == ids['Ян Романов']:
                        value = 0
                    if sid == ids['Ирина Белова']:
                        value = None
                personal.append(dict(studentId=sid, score=value, absent=False))
            cards.append(dict(stageId=stage, teamId=team['id'], memberIds=team['memberIds'],
                              comment='Только преподавателю', feedback='В списке 12 контактов. Добавьте ещё 8 для проверки спроса.',
                              criteria=dict(kind='rubric', levels=levels), personal=personal))
        result = store.save_stages(dict(expectedVersion=result['version'], stages=cards), teacher)
        if stage == 's1':
            result = store.publish(teacher, dict(expectedVersion=result['version'], stageId=stage))
    store.submit(members[0], dict(stageId='s2', fields=['Владельцы небольших ателье.',
                 'Клиент присылает фото вещи и получает предварительную стоимость ремонта. Запись на примерку.',
                 'Собрали 12 контактов.'], links=['https://t.me/example/123','https://example.org/contacts.xlsx']))
    qr, token = store.attendance_create('s2', 10)
    store.enroll(members[0], dict(token=token))
    store.attendance_manual(qr['id'], ids['Лев Ким'], True)


if __name__ == '__main__':
    with tempfile.TemporaryDirectory() as directory:
        store = Classroom(Path(directory) / 'journal.sqlite3')
        seed(store)
        app = Application(store, dashboard=FakeDashboard())

        def serve(env, respond):
            path = env['PATH_INFO']
            if not path.startswith(PREFIX + '/'):
                respond('404 Not Found', [('Content-Type', 'text/plain')])
                return [b'']
            env['PATH_INFO'] = path[len(PREFIX):]
            return app(env, respond)

        with make_server('127.0.0.1', 0, serve, server_class=ThreadedServer, handler_class=QuietHandler) as server:
            app.public_url = 'http://127.0.0.1:' + str(server.server_port) + PREFIX
            print(app.public_url + '/', flush=True)
            server.serve_forever()
