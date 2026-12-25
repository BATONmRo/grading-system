"""SITMO-only classroom, linked by immutable dashboard IDs rather than display names."""
import json
import secrets
import time
from urllib.parse import urlsplit

from .course import LESSON_TITLES
from .store import Store, AppError, require, stamp, text, uid


SCHEMA = """
CREATE TABLE IF NOT EXISTS publication (
 stage_id TEXT PRIMARY KEY, published_at TEXT NOT NULL, actor TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS grade_change (
 id INTEGER PRIMARY KEY, stage_id TEXT NOT NULL, team TEXT, actor TEXT NOT NULL,
 changed_at TEXT NOT NULL, reason TEXT NOT NULL, previous TEXT, current TEXT
);
CREATE TABLE IF NOT EXISTS submission (
 team_id TEXT REFERENCES team(id), stage_id TEXT NOT NULL, submitted_at TEXT NOT NULL,
 author TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (team_id, stage_id)
);
"""


def course_id(user):
    return 'sitmo:' + str(user['id'])


def lesson(value):
    require(isinstance(value, str) and value in LESSON_TITLES, 'Выберите этап.')
    return value


def link(value):
    value = text(value, 2048, 0)
    if value:
        try:
            parsed = urlsplit(value)
            require(parsed.scheme == 'https' and parsed.hostname and not parsed.username
                    and not any(ch.isspace() or ch == chr(92) for ch in value),
                    'Проверьте ссылку. Она должна начинаться с https://')
        except ValueError:
            raise AppError(message='Проверьте ссылку.') from None
    return value


def complete(card):
    c = card['criteria']
    if c['kind'] == 'rubric':
        return None not in c['levels'] and all(entry['score'] is not None for entry in card['personal'])
    return c['confirmed']


def actor_label(user):
    return user['name'] + ' · ' + str(user['id'])


class Classroom(Store):
    def __init__(self, path):
        super().__init__(path)
        with self.connect() as db:
            db.executescript(SCHEMA)

    @staticmethod
    def _publications(db):
        return {r[0]: r[1] for r in db.execute('SELECT stage_id,published_at FROM publication')}

    @staticmethod
    def _materials(db):
        return [dict(teamId=s['team_id'], stageId=s['stage_id'], at=s['submitted_at'],
                     author=s['author'], **json.loads(s['data'])) for s in db.execute('SELECT * FROM submission')]

    def _journal(self, db):
        result = super()._journal(db)
        result.update(published=self._publications(db), materials=self._materials(db))
        return result

    def _sprint(self, c):
        levels = c.get('levels')
        require(c.get('kind') == 'rubric' and isinstance(levels, list) and len(levels) == 3)
        require(all(n is None or type(n) is int and 0 <= n <= 2 for n in levels))
        return dict(kind='rubric', levels=levels)

    def _initial_members(self, members, team):
        # The teacher may correct historical membership before the first save.
        # Store validates known IDs, capacity and uniqueness across the entire stage.
        require(members)

    def _before_stage_write(self, db, actor, data, existing, batch):
        require(actor and actor['role'] == 'teacher')
        published = self._publications(db)
        reason = text(data.get('reason', ''), 500, 0)
        for raw in data['stages']:
            key = raw['teamId'], raw['stageId']
            card, prior = batch[key], existing.get(key)
            card['feedback'] = text(raw.get('feedback', ''), 3000, 0)
            if key[1] in published:
                require(reason, 'Укажите причину исправления опубликованной оценки.')
                require(prior and prior['memberIds'] == card['memberIds'] and complete(card),
                        'После публикации сохраните состав и заполните все оценки.')
            if prior == card:
                continue
            team = db.execute('SELECT name FROM team WHERE id=?', (key[0],)).fetchone()[0]
            db.execute('INSERT INTO grade_change(stage_id,team,actor,changed_at,reason,previous,current) '
                       'VALUES (?,?,?,?,?,?,?)', (key[1], team, actor_label(actor), stamp(), reason,
                       json.dumps(prior) if prior else None, json.dumps(card) if card['memberIds'] else None))

    def publish(self, user, data):
        stage_id = lesson(data.get('stageId'))
        require(type(data.get('expectedVersion')) is int)
        with self.transaction(data['expectedVersion']) as db:
            journal = self._journal(db)
            require(stage_id not in journal['published'], 'Этап уже закрыт.')
            cards = [s for s in journal['stages'] if s['stageId'] == stage_id]
            members = {sid for s in cards for sid in s['memberIds']}
            require(cards and all(complete(s) for s in cards) and members == {s['id'] for s in journal['students']},
                    'Распределите студентов по командам и заполните все оценки.')
            now, by = stamp(), actor_label(user)
            db.execute('INSERT INTO publication VALUES (?,?,?)', (stage_id, now, by))
            db.execute("INSERT INTO grade_change(stage_id,actor,changed_at,reason) VALUES (?,?,?,?)",
                       (stage_id, by, now, 'Этап опубликован'))
            self._finish(db)
            return self._journal(db)

    def history(self):
        with self.connect() as db:
            return [dict(stageId=r['stage_id'], team=r['team'], actor=r['actor'], at=r['changed_at'],
                         reason=r['reason'], previous=json.loads(r['previous']) if r['previous'] else None,
                         current=json.loads(r['current']) if r['current'] else None)
                    for r in db.execute('SELECT * FROM grade_change ORDER BY id DESC')]

    def import_dashboard(self, data, roster):
        ids = data.get('ids')
        require(isinstance(ids, list) and ids and all(type(i) is int for i in ids))
        require(type(data.get('expectedVersion')) is int)
        users = {u['id']: u for u in roster}
        require(set(ids) <= users.keys(), 'Список SITMO изменился. Обновите страницу.')
        with self.transaction(data['expectedVersion']) as db:
            for i in set(ids):
                user = users[i]
                db.execute('INSERT INTO student(id,external_id,name,code) VALUES (?,?,?,?) '
                           'ON CONFLICT(external_id) DO NOTHING',
                           (uid(), course_id(user), text(user['name'], 240), secrets.token_hex(4).upper()))
            self._finish(db)
            return self._journal(db)

    @staticmethod
    def _student(db, user):
        return db.execute('SELECT s.*, t.name AS team FROM student s LEFT JOIN team t ON t.id=s.team_id '
                          'WHERE external_id=?', (course_id(user),)).fetchone()

    def personal(self, user):
        with self.connect() as db:
            db.execute('BEGIN')
            s = self._student(db, user)
            published = self._publications(db)
            result = dict(name=s['name'] if s else user['name'], teamName=s and s['team'],
                          stages=[], materials=[], closed=list(published))
            if not s or not s['team_id']:
                result['teams'] = [dict(id=t[0], name=t[1], size=t[2]) for t in db.execute(
                    'SELECT t.id,t.name,COUNT(s.id) FROM team t JOIN student s ON s.team_id=t.id '
                    'GROUP BY t.id ORDER BY t.name')]
            if not s:
                return result
            # Only published results belonging to this person, even after a transfer.
            for row in db.execute('SELECT data FROM stage JOIN publication USING(stage_id)'):
                card = json.loads(row[0])
                if s['id'] not in card['memberIds']:
                    continue
                score = next((p['score'] for p in card['personal'] if p['studentId'] == s['id']), None)
                result['stages'].append(dict(stageId=card['stageId'], criteria=card['criteria'],
                                              personalScore=score, feedback=card['feedback']))
            result['materials'] = [dict(stageId=m['stageId'], at=m['at'], fields=m['fields'], links=m['links'])
                                   for m in self._materials(db)
                                   if m['teamId'] == s['team_id'] and m['stageId'] not in published]
            return result

    def enroll(self, user, data):
        with self.transaction() as db:
            attendance = self._active_qr(db, data.get('token'))
            s = self._student(db, user)
            if not s or not s['team_id']:
                team_id = self._registration_team(db, data)
                if not s:
                    db.execute('INSERT INTO student(id,external_id,name,code,team_id) VALUES (?,?,?,?,?)',
                               (uid(), course_id(user), text(user['name'], 240), secrets.token_hex(4).upper(), team_id))
                else:
                    db.execute('UPDATE student SET team_id=? WHERE id=?', (team_id, s['id']))
                self._finish(db)
                s = self._student(db, user)
            params = (attendance['id'], s['id'])
            mark = db.execute('SELECT * FROM attendance_mark WHERE attendance_id=? AND student_id=?', params).fetchone()
            if mark and not mark['present']:
                raise AppError('FORBIDDEN', 'Отметку снял преподаватель. Обратитесь к нему.')
            now = time.time()
            db.execute("INSERT OR IGNORE INTO attendance_mark VALUES (?,?,1,'qr',?)", (*params, now))
            return dict(name=s['name'], teamName=s['team'], lessonId=attendance['lesson_id'],
                        markedAt=stamp(mark['marked'] if mark else now), alreadyMarked=bool(mark))

    def submit(self, user, data):
        stage_id = lesson(data.get('stageId'))
        fields, links = data.get('fields'), data.get('links')
        require(isinstance(fields, list) and len(fields) == 3 and isinstance(links, list) and len(links) <= 3)
        fields = [text(v, 1200, 0) for v in fields]
        links = [link(v) for v in links if v]
        require(any(fields) or links, 'Добавьте описание работы или ссылку.')
        with self.transaction() as db:
            s = self._student(db, user)
            require(s and s['team_id'], 'Сначала выберите команду.')
            require(stage_id not in self._publications(db), 'Этот этап уже закрыт.')
            previous = db.execute('SELECT submitted_at FROM submission WHERE team_id=? AND stage_id=?',
                                  (s['team_id'], stage_id)).fetchone()
            if data.get('previous') != (previous and previous[0]):
                raise AppError('CONFLICT', 'Команда уже обновила работу. Сверьте изменения перед отправкой.')
            db.execute('INSERT OR REPLACE INTO submission VALUES (?,?,?,?,?)', (s['team_id'], stage_id,
                       stamp(), s['name'], json.dumps(dict(fields=fields, links=links))))
            self._finish(db)
            return dict(ok=True)
