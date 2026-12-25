"""SQLite persistence and the existing journal contract. No external services."""
import copy
import hashlib
import hmac
import json
import re
import secrets
import sqlite3
import time
import uuid
from collections import Counter
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from .course import LESSON_TITLES


PASSWORD_MIN_LENGTH = 5


MESSAGES = {
    'VALIDATION': 'Проверьте заполненные поля.',
    'UNAUTHORIZED': 'Войдите в кабинет.',
    'FORBIDDEN': 'Недостаточно прав для этой операции.',
    'CONFLICT': 'Журнал уже изменился. Обновите данные и повторите правку.',
    'EXPIRED': 'Ссылка истекла или уже использована. Запросите новую.',
    'UNAVAILABLE': 'Не удалось проверить доступ в SITMO. Попробуйте ещё раз.',
    'NOT_FOUND': 'Запись не найдена.',
}


class AppError(Exception):
    def __init__(self, code='VALIDATION', message=None):
        super().__init__(message or MESSAGES[code])
        self.code = code
        self.status = {'UNAUTHORIZED': 401, 'FORBIDDEN': 403, 'NOT_FOUND': 404,
                       'CONFLICT': 409, 'EXPIRED': 410, 'UNAVAILABLE': 503}.get(code, 400)


def require(value, message=None):
    if not value:
        raise AppError(message=message)


def text(value, maximum, minimum=1):
    require(isinstance(value, str))
    value = value.strip()
    require(minimum <= len(value) <= maximum)
    return value


def uid():
    return str(uuid.uuid4())


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


def stamp(value=None):
    return datetime.fromtimestamp(time.time() if value is None else value, timezone.utc).isoformat()


def password_hash(password, salt=None):
    require(isinstance(password, str) and PASSWORD_MIN_LENGTH <= len(password) <= 256,
            f'Пароль должен содержать от {PASSWORD_MIN_LENGTH} до 256 символов.')
    salt = salt or secrets.token_hex(16)
    result = hashlib.pbkdf2_hmac('sha256', password.encode(), bytes.fromhex(salt), 600_000)
    return salt + ':' + result.hex()


def password_matches(password, saved):
    if not isinstance(password, str) or not PASSWORD_MIN_LENGTH <= len(password) <= 256:
        return False
    return hmac.compare_digest(password_hash(password, saved.split(':')[0]), saved)


SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT OR IGNORE INTO meta VALUES ('version', '0');
INSERT OR IGNORE INTO meta VALUES ('updatedAt', '');
CREATE TABLE IF NOT EXISTS admin (login TEXT PRIMARY KEY, password TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS team (id TEXT PRIMARY KEY, name TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS student (
 id TEXT PRIMARY KEY, external_id TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
 code TEXT UNIQUE NOT NULL, team_id TEXT REFERENCES team(id)
);
CREATE TABLE IF NOT EXISTS session (
 token TEXT PRIMARY KEY, role TEXT NOT NULL, student_id TEXT REFERENCES student(id), expires REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS attendance (
 id TEXT PRIMARY KEY, title TEXT NOT NULL, created REAL NOT NULL,
 expires REAL NOT NULL, closed INTEGER NOT NULL DEFAULT 0, token TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS attendance_mark (
 attendance_id TEXT REFERENCES attendance(id), student_id TEXT REFERENCES student(id),
 present INTEGER NOT NULL, source TEXT NOT NULL, marked REAL NOT NULL,
 PRIMARY KEY (attendance_id, student_id)
);
CREATE TABLE IF NOT EXISTS stage (
 team_id TEXT REFERENCES team(id), stage_id TEXT NOT NULL, data TEXT NOT NULL,
 PRIMARY KEY (team_id, stage_id)
);
CREATE TABLE IF NOT EXISTS rate_limit (
 key TEXT PRIMARY KEY, started REAL NOT NULL, attempts INTEGER NOT NULL
);
"""


class ClosingConnection(sqlite3.Connection):
    def __exit__(self, *args):
        try:
            return super().__exit__(*args)
        finally:
            self.close()


class Store:
    def __init__(self, path):
        self.path = str(path)
        Path(path).parent.mkdir(parents=True, exist_ok=True)
        with self.connect() as db:
            db.execute('PRAGMA journal_mode=WAL')
            db.executescript(SCHEMA)
            if 'declared_telegram' not in {r[1] for r in db.execute('PRAGMA table_info(student)')}:
                db.execute('ALTER TABLE student ADD COLUMN declared_telegram TEXT COLLATE NOCASE')
            db.execute('CREATE UNIQUE INDEX IF NOT EXISTS student_nickname ON student(declared_telegram)')
            student_columns = {r[1] for r in db.execute('PRAGMA table_info(student)')}
            for column in ('first_name', 'last_name'):
                if column not in student_columns:
                    db.execute(f'ALTER TABLE student ADD COLUMN {column} TEXT')
            if 'lesson_id' not in {r[1] for r in db.execute('PRAGMA table_info(attendance)')}:
                db.execute('ALTER TABLE attendance ADD COLUMN lesson_id TEXT')
            db.execute('CREATE UNIQUE INDEX IF NOT EXISTS attendance_lesson '
                       'ON attendance(lesson_id) WHERE lesson_id IS NOT NULL')

    def connect(self):
        db = sqlite3.connect(self.path, timeout=15, factory=ClosingConnection)
        db.row_factory = sqlite3.Row
        db.execute('PRAGMA foreign_keys=ON')
        return db


    @contextmanager
    def transaction(self, expected=None):
        db = self.connect()
        try:
            db.execute('BEGIN IMMEDIATE')
            if expected is not None:
                require(type(expected) is int)
                if expected != int(db.execute("SELECT value FROM meta WHERE key='version'").fetchone()[0]):
                    raise AppError('CONFLICT')
            yield db
            db.commit()
        except Exception:
            db.rollback()
            raise
        finally:
            db.close()


    def has_admin(self):
        with self.connect() as db:
            return bool(db.execute('SELECT 1 FROM admin LIMIT 1').fetchone())


    def set_admin(self, login, password):
        login = text(login, 120)
        saved = password_hash(password)
        with self.transaction() as db:
            db.execute('INSERT INTO admin VALUES (?,?) ON CONFLICT(login) DO UPDATE SET password=excluded.password',
                       (login, saved))
            db.execute("DELETE FROM session WHERE role='teacher'")


    def rate_limit(self, key, limit=20, window=300):
        now = time.time()
        with self.transaction() as db:
            db.execute('DELETE FROM rate_limit WHERE started < ?', (now - window,))
            row = db.execute('SELECT * FROM rate_limit WHERE key=?', (key,)).fetchone()
            if row and row['attempts'] >= limit:
                raise AppError('FORBIDDEN', 'Слишком много попыток. Подождите несколько минут.')
            db.execute('INSERT INTO rate_limit VALUES (?,?,1) ON CONFLICT(key) DO UPDATE SET attempts=attempts+1',
                       (key, now))


    def _session(self, db, role, student_id=None):
        token = secrets.token_urlsafe(32)
        now = time.time()
        db.execute('DELETE FROM session WHERE expires < ?', (now,))
        db.execute('INSERT INTO session VALUES (?,?,?,?)',
                   (digest(token), role, student_id, now + 7 * 86400))
        return token


    def login(self, login, password):
        with self.transaction() as db:
            row = db.execute('SELECT password FROM admin WHERE login=?',
                             (text(login, 120),)).fetchone()
            # Use a fixed dummy salt to make unknown accounts perform the same password work.
            saved = row[0] if row else '0' * 32 + ':' + '0' * 64
            if not password_matches(password, saved) or not row:
                raise AppError('UNAUTHORIZED', 'Неверный логин или пароль.')
            return self._session(db, 'teacher')


    def session(self, token):
        if not token:
            return {'role': 'guest'}
        with self.connect() as db:
            row = db.execute('SELECT role, student_id FROM session WHERE token=? AND expires>?',
                             (digest(token), time.time())).fetchone()
            return {'role': 'teacher'} if row and row['role'] == 'teacher' else {'role': 'guest'}


    def logout(self, token):
        with self.transaction() as db:
            db.execute('DELETE FROM session WHERE token=?', (digest(token or ''),))


    def _finish(self, db):
        db.execute("UPDATE meta SET value=CAST(value AS INTEGER)+1 WHERE key='version'")
        db.execute("UPDATE meta SET value=? WHERE key='updatedAt'", (stamp(),))


    def _journal(self, db):
        students = [dict(id=s['id'], externalId=s['external_id'], name=s['name'], code=s['code'], nickname=s['declared_telegram'])
                    for s in db.execute('SELECT * FROM student ORDER BY name,id')]
        teams = [dict(id=t['id'], name=t['name'], memberIds=[s[0] for s in db.execute(
            'SELECT id FROM student WHERE team_id=? ORDER BY name,id', (t['id'],))])
            for t in db.execute('SELECT * FROM team ORDER BY name,id')]
        stages = [json.loads(s[0]) for s in db.execute('SELECT data FROM stage ORDER BY stage_id,team_id')]
        teams = [t for t in teams if t['memberIds'] or any(s['teamId'] == t['id'] for s in stages)]
        return dict(version=int(db.execute("SELECT value FROM meta WHERE key='version'").fetchone()[0]),
                    students=students, teams=teams, stages=stages, attendance=self._attendance_marks(db))

    def _attendance_marks(self, db):
        return [dict(studentId=row['student_id'], lessonId=row['lesson_id'], present=bool(row['present']),
                     source=row['source'], markedAt=stamp(row['marked']))
                for row in db.execute('SELECT m.student_id,a.lesson_id,m.present,m.source,m.marked '
                                      'FROM attendance_mark m JOIN attendance a ON a.id=m.attendance_id '
                                      'WHERE a.lesson_id IS NOT NULL ORDER BY a.lesson_id,m.student_id')]

    def attendance_marks(self):
        with self.connect() as db:
            return self._attendance_marks(db)

    def journal(self):
        with self.connect() as db:
            db.execute('BEGIN')
            return self._journal(db)

    def progress(self):
        with self.connect() as db:
            db.execute('BEGIN')
            journal = self._journal(db)
            updated = db.execute("SELECT value FROM meta WHERE key='updatedAt'").fetchone()[0] or None
        rows = []
        for s in journal['students']:
            team = next((t for t in journal['teams'] if s['id'] in t['memberIds']), None)
            stages = []
            for stage in journal['stages']:
                if s['id'] not in stage['memberIds']:
                    continue
                if stage['stageId'] in ('equator', 'defense') and not stage['criteria']['confirmed']:
                    continue
                personal = next((p['score'] for p in stage['personal'] if p['studentId'] == s['id']), None)
                stages.append(dict(stageId=stage['stageId'], criteria=stage['criteria'], personalScore=personal))
            rows.append(dict(code=s['code'], name=s['name'], teamName=team['name'] if team else None,
                             teamKey=digest(team['id']) if team else None, stages=stages))
        return dict(updatedAt=updated, rows=rows)

    def _sprint(self, c):
        r, conclusion = c.get('responses'), c.get('conclusion')
        require('responses' in c and c.get('kind') == 'sprint')
        require(r is None or (type(r) is int and 0 <= r <= 5))
        require(type(conclusion) is bool and not (not r and conclusion))
        return dict(kind='sprint', responses=r, conclusion=conclusion)

    def _initial_members(self, members, team):
        require(members and set(members) == set(team['memberIds']))

    def _before_stage_write(self, db, actor, data, existing, batch):
        """Course deployments validate publications and record changes in this transaction."""

    def save_stages(self, data, actor=None):
        require(type(data.get('expectedVersion')) is int)
        changes = data.get('stages')
        require(isinstance(changes, list) and 1 <= len(changes) <= 1000)
        with self.transaction(data['expectedVersion']) as db:
            journal = self._journal(db)
            existing = {(s['teamId'], s['stageId']): s for s in journal['stages']}
            teams = {t['id']: t for t in journal['teams']}
            known = {s['id'] for s in journal['students']}
            batch = {}
            for raw in changes:
                require(isinstance(raw, dict))
                s = copy.deepcopy(raw)
                key = (s.get('teamId'), s.get('stageId'))
                require(all(isinstance(k, str) for k in key))
                require(key not in batch and key[0] in teams and key[1] in LESSON_TITLES)
                ids = s.get('memberIds')
                require(isinstance(ids, list) and len(ids) <= 3 and all(isinstance(i, str) for i in ids))
                require(len(set(ids)) == len(ids) and set(ids) <= known)
                if key not in existing:
                    self._initial_members(ids, teams[key[0]])
                c, p = s.get('criteria'), s.get('personal')
                require(isinstance(c, dict) and isinstance(p, list))
                if key[1].startswith('s'):
                    c = self._sprint(c)
                    require(len(p) == len(ids) and all(isinstance(v, dict) for v in p))
                    require(all(isinstance(v.get('studentId'), str) for v in p))
                    require({v['studentId'] for v in p} == set(ids))
                    for v in p:
                        score = v.get('score')
                        require('score' in v and (score is None or (type(score) is int and 0 <= score <= 5)))
                        require(type(v.get('absent')) is bool and (not v['absent'] or score == 0))
                    p = [dict(studentId=v['studentId'], score=v['score'], absent=v['absent']) for v in p]
                else:
                    checks = c.get('checks')
                    require(c.get('kind') == key[1] and type(c.get('confirmed')) is bool and not p)
                    require(isinstance(checks, list) and len(checks) == (7 if key[1] == 'equator' else 8))
                    require(all(type(v) is bool for v in checks))
                    c = dict(kind=key[1], checks=checks, confirmed=c['confirmed'])
                batch[key] = dict(teamId=key[0], stageId=key[1], memberIds=ids, criteria=c,
                                  personal=p, comment=text(s.get('comment'), 5000, 0))
            seen = set()
            for s in {**existing, **batch}.values():
                for student_id in s['memberIds']:
                    key = (s['stageId'], student_id)
                    require(key not in seen, 'Студент уже оценён в другой команде на этом этапе.')
                    seen.add(key)
            self._before_stage_write(db, actor, data, existing, batch)
            for key, s in batch.items():
                db.execute('DELETE FROM stage WHERE team_id=? AND stage_id=?', key)
                if s['memberIds']:
                    db.execute('INSERT INTO stage VALUES (?,?,?)', (*key, json.dumps(s, ensure_ascii=False)))
            self._finish(db)
            return self._journal(db)

    def update_student(self, data):
        require(type(data.get('expectedVersion')) is int)
        student_id = text(data.get('studentId'), 100)
        name = text(data.get('name'), 240)
        nickname = self.nickname(data.get('nickname')) if data.get('nickname') else None
        with self.transaction(data['expectedVersion']) as db:
            require(db.execute('SELECT 1 FROM student WHERE id=?', (student_id,)).fetchone())
            other = db.execute('SELECT id FROM student WHERE declared_telegram=?', (nickname,)).fetchone()
            require(not other or other[0] == student_id, 'Этот ник уже указан у другого студента.')
            db.execute('UPDATE student SET name=?,declared_telegram=?,first_name=NULL,last_name=NULL WHERE id=?',
                       (name, nickname, student_id))
            self._finish(db)
            return self._journal(db)


    def import_students(self, data):
        require(type(data.get('expectedVersion')) is int)
        rows = data.get('students')
        require(isinstance(rows, list) and 1 <= len(rows) <= 10000)
        clean = [(text(r.get('externalId'), 160), text(r.get('name'), 240)) for r in rows if isinstance(r, dict)]
        require(len(clean) == len(rows) and len({r[0] for r in clean}) == len(rows))
        with self.transaction(data['expectedVersion']) as db:
            for external, name in clean:
                db.execute('INSERT INTO student (id,external_id,name,code) VALUES (?,?,?,?) '
                           'ON CONFLICT(external_id) DO UPDATE SET name=excluded.name,first_name=NULL,last_name=NULL',
                           (uid(), external, name, secrets.token_hex(4).upper()))
            self._finish(db)
            return self._journal(db)


    def save_team(self, data):
        require(type(data.get('expectedVersion')) is int)
        name, ids = text(data.get('name'), 120), data.get('memberIds')
        require(isinstance(ids, list) and 1 <= len(ids) <= 3 and all(isinstance(i, str) for i in ids))
        require(len(set(ids)) == len(ids))
        with self.transaction(data['expectedVersion']) as db:
            known = {s[0] for s in db.execute('SELECT id FROM student')}
            require(set(ids) <= known)
            team_id = data.get('teamId')
            require(team_id is None or isinstance(team_id, str))
            if team_id:
                require(db.execute('SELECT 1 FROM team WHERE id=?', (team_id,)).fetchone())
                db.execute('UPDATE team SET name=? WHERE id=?', (name, team_id))
            else:
                team_id = uid()
                db.execute('INSERT INTO team VALUES (?,?)', (team_id, name))
            db.execute('UPDATE student SET team_id=NULL WHERE team_id=?', (team_id,))
            db.executemany('UPDATE student SET team_id=? WHERE id=?', [(team_id, i) for i in ids])
            self._finish(db)
            return self._journal(db)


    @staticmethod
    def nickname(value):
        value = text(value, 33).removeprefix('@').lower()
        require(re.fullmatch(r'[a-z][a-z0-9_]{4,31}', value),
                'Введите Telegram-ник: 5–32 латинских символа, цифры и подчёркивание.')
        return value


    def _active_qr(self, db, token):
        a = db.execute('SELECT * FROM attendance WHERE token=?', (digest(text(token, 100)),)).fetchone()
        if not a or a['closed'] or a['expires'] <= time.time():
            raise AppError('EXPIRED', 'QR больше не действует. Попросите преподавателя показать новый.')
        return a


    def qr_preview(self, token, nickname=None):
        with self.connect() as db:
            a = self._active_qr(db, token)
            result = dict(title=a['title'], lessonId=a['lesson_id'], expiresAt=stamp(a['expires']),
                          teams=[dict(id=t['id'], name=t['name'], memberCount=t['members'], capacity=3)
                                 for t in db.execute('SELECT t.id,t.name,COUNT(s.id) AS members FROM team t '
                                     'LEFT JOIN student s ON s.team_id=t.id GROUP BY t.id ORDER BY t.name,t.id')
                                 if t['members']])
            if nickname is not None:
                s = db.execute('SELECT team_id FROM student WHERE declared_telegram=?',
                               (self.nickname(nickname),)).fetchone()
                result.update(isNew=not bool(s), needsTeam=not s or not s['team_id'])
            return result


    def _registration_team(self, db, data):
        team_id = data.get('teamId')
        new_name = data.get('newTeamName')
        require(bool(team_id) != bool(new_name), 'Выберите команду или создайте новую.')
        if team_id:
            team_id = text(team_id, 100)
            require(db.execute('SELECT 1 FROM team WHERE id=?', (team_id,)).fetchone(),
                    'Команда больше не доступна. Обновите список.')
            count = db.execute('SELECT COUNT(*) FROM student WHERE team_id=?', (team_id,)).fetchone()[0]
            require(count < 3, 'В команде уже 3 студента. Выберите другую или создайте новую.')
        else:
            new_name = text(new_name, 120)
            require(not any(t[0].casefold() == new_name.casefold() for t in db.execute('SELECT name FROM team')),
                    'Команда с таким названием уже существует. Выберите её из списка.')
            team_id = uid()
            db.execute('INSERT INTO team VALUES (?,?)', (team_id, new_name))
        return team_id


    def qr_register(self, data):
        first = text(data.get('firstName'), 100)
        last = text(data.get('lastName'), 100)
        nickname = self.nickname(data.get('nickname'))
        name = first + ' ' + last
        with self.transaction() as db:
            a = self._active_qr(db, data.get('token'))
            s = db.execute('SELECT * FROM student WHERE declared_telegram=?', (nickname,)).fetchone()
            created = not bool(s)
            if not s:
                require(data.get('confirmNew') is True,
                        'Ник новый. Подтвердите создание нового студента.')
                team_id = self._registration_team(db, data)
                student_id = uid()
                db.execute('INSERT INTO student (id,external_id,name,code,declared_telegram,team_id,first_name,last_name) '
                           'VALUES (?,?,?,?,?,?,?,?)',
                           (student_id, 'qr-' + student_id, name, secrets.token_hex(4).upper(), nickname,
                            team_id, first, last))
                self._finish(db)
            else:
                # Imported rosters often use surname-first order and include a patronymic.
                require(Counter(name.casefold().split()) <= Counter(s['name'].casefold().split()),
                        'Этот ник уже записан с другим именем. Проверьте данные или обратитесь к преподавателю.')
                student_id = s['id']
                name = s['name']
                if not s['team_id']:
                    team_id = self._registration_team(db, data)
                    db.execute('UPDATE student SET team_id=? WHERE id=?', (team_id, student_id))
                    self._finish(db)
            mark = db.execute('SELECT * FROM attendance_mark WHERE attendance_id=? AND student_id=?',
                              (a['id'], student_id)).fetchone()
            if mark and not mark['present'] and mark['source'] == 'manual':
                raise AppError('FORBIDDEN', 'Отметка исправлена преподавателем. Обратитесь к нему.')
            db.execute('INSERT OR IGNORE INTO attendance_mark VALUES (?,?,1,?,?)',
                       (a['id'], student_id, 'qr', time.time()))
            return dict(title=a['title'], name=name, nickname=nickname, created=created,
                        alreadyMarked=bool(mark), present=True,
                        code=db.execute(
                            'SELECT code FROM student WHERE id=?', (student_id,)).fetchone()[0])


    def _attendance(self, db, attendance_id):
        a = db.execute('SELECT * FROM attendance WHERE id=?', (attendance_id,)).fetchone()
        if not a:
            raise AppError('NOT_FOUND')
        return dict(id=a['id'], title=a['title'], lessonId=a['lesson_id'],
                    createdAt=stamp(a['created']), expiresAt=stamp(a['expires']),
                    closed=bool(a['closed']), active=not a['closed'] and a['expires'] > time.time())


    def attendance_list(self):
        with self.connect() as db:
            return [self._attendance(db, r[0]) for r in db.execute('SELECT id FROM attendance ORDER BY created DESC')]


    def attendance_create(self, lesson_id, minutes):
        require(isinstance(lesson_id, str) and lesson_id in LESSON_TITLES, 'Выберите занятие курса.')
        title = LESSON_TITLES[lesson_id]
        require(type(minutes) is int and 1 <= minutes <= 240)
        token, attendance_id = secrets.token_urlsafe(24), uid()
        with self.transaction() as db:
            now = time.time()
            existing = db.execute('SELECT id FROM attendance WHERE lesson_id=?', (lesson_id,)).fetchone()
            if existing:
                attendance_id = existing[0]
                db.execute('UPDATE attendance SET token=?,expires=?,closed=0 WHERE id=?',
                           (digest(token), now + minutes * 60, attendance_id))
            else:
                db.execute('INSERT INTO attendance (id,title,created,expires,closed,token,lesson_id) '
                           'VALUES (?,?,?,?,0,?,?)',
                           (attendance_id, title, now, now + minutes * 60, digest(token), lesson_id))
            return self._attendance(db, attendance_id), token


    def attendance_rotate(self, attendance_id, minutes):
        require(type(minutes) is int and 1 <= minutes <= 240)
        token = secrets.token_urlsafe(24)
        with self.transaction() as db:
            self._attendance(db, attendance_id)
            db.execute('UPDATE attendance SET token=?,expires=?,closed=0 WHERE id=?',
                       (digest(token), time.time() + minutes * 60, attendance_id))
            return self._attendance(db, attendance_id), token


    def attendance_close(self, attendance_id):
        with self.transaction() as db:
            self._attendance(db, attendance_id)
            db.execute('UPDATE attendance SET closed=1 WHERE id=?', (attendance_id,))


    def attendance_records(self, attendance_id):
        with self.connect() as db:
            result = self._attendance(db, attendance_id)
            result['students'] = [dict(id=r['id'], name=r['name'], code=r['code'],
                present=bool(r['present']), source=r['source'], markedAt=stamp(r['marked']) if r['marked'] else None)
                for r in db.execute('SELECT s.id,s.name,s.code,m.present,m.source,m.marked FROM student s '
                    'LEFT JOIN attendance_mark m ON m.student_id=s.id AND m.attendance_id=? ORDER BY s.name,s.id',
                    (attendance_id,))]
            return result


    def attendance_manual(self, attendance_id, student_id, present):
        require(type(present) is bool)
        with self.transaction() as db:
            self._attendance(db, attendance_id)
            require(db.execute('SELECT 1 FROM student WHERE id=?', (student_id,)).fetchone())
            db.execute('INSERT INTO attendance_mark VALUES (?,?,?,?,?) ON CONFLICT(attendance_id,student_id) '
                       'DO UPDATE SET present=excluded.present,source=excluded.source,marked=excluded.marked',
                       (attendance_id, student_id, int(present), 'manual', time.time()))
            self._finish(db)
