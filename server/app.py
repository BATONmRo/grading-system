"""Same-origin JSON API and a restricted static-file server."""
import json
import logging
import mimetypes
import re
from http.cookies import SimpleCookie
from pathlib import Path
from urllib.parse import urlsplit

import qrcode
import qrcode.image.svg

from .store import AppError, require
from .course import LESSONS

log = logging.getLogger(__name__)
ROOT = Path(__file__).resolve().parents[1]
STATIC_HTML = {'index.html', 'teacher.html', 'login.html', 'checkin.html'}


def qr_svg(value):
    code = qrcode.QRCode(box_size=8, border=4)
    code.add_data(value)
    code.make(fit=True)
    image = code.make_image(image_factory=qrcode.image.svg.SvgPathImage)
    return image.to_string(encoding='unicode')


class Application:
    def __init__(self, store, public_url='http://localhost:8000', dashboard=None):
        self.dashboard = dashboard
        self.store = store
        self.public_url = public_url.rstrip('/')
        self.secure = self.public_url.startswith('https://')

    @property
    def origin(self):
        url = urlsplit(self.public_url)
        return f'{url.scheme}://{url.netloc}'

    def cookie(self, name, value, max_age=7 * 86400):
        return ('Set-Cookie', f'{name}={value}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}'
                + ('; Secure' if self.secure else ''))

    def __call__(self, environ, start_response):
        headers = [('X-Content-Type-Options', 'nosniff'), ('Referrer-Policy', 'no-referrer'),
                   ('X-Frame-Options', 'DENY'),
                   ('Content-Security-Policy', "default-src 'self'; img-src 'self' blob: data:; "
                    "style-src 'self'; script-src 'self'; connect-src 'self'; "
                    "frame-ancestors 'none'; base-uri 'self'; form-action 'self'")]
        try:
            path = environ.get('PATH_INFO', '/')
            if path.startswith('/api/'):
                headers.append(('Cache-Control', 'no-store'))
                status, content_type, body, extra = self.api(environ)
                headers.extend(extra)
                if content_type == 'application/json':
                    body = json.dumps(body, ensure_ascii=False).encode()
            else:
                status, content_type, body = self.static(path, environ['REQUEST_METHOD'])
                headers.append(('Cache-Control', 'no-cache'))
        except AppError as error:
            status, content_type = error.status, 'application/json'
            body = json.dumps(dict(code=error.code, message=str(error)), ensure_ascii=False).encode()
            headers.append(('Cache-Control', 'no-store'))
        except Exception:
            log.exception('Internal service error')
            status, content_type = 500, 'application/json'
            body = json.dumps(dict(code='NETWORK', message='Ошибка сервера. Повторите попытку.')).encode()
        headers.extend([('Content-Type', content_type + ('; charset=utf-8' if content_type != 'image/svg+xml' else '')),
                        ('Content-Length', str(len(body)))])
        labels = {200: 'OK', 201: 'Created', 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden',
                  404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict', 410: 'Gone',
                  413: 'Payload Too Large', 500: 'Internal Server Error', 503: 'Service Unavailable'}
        start_response(f'{status} {labels.get(status, "Error")}', headers)
        return [body if environ['REQUEST_METHOD'] != 'HEAD' else b'']

    def static(self, path, method):
        if method not in ('GET', 'HEAD'):
            return 405, 'text/plain', b'Method not allowed'
        relative = path.lstrip('/') or 'index.html'
        if self.dashboard and relative in STATIC_HTML:
            return 200, 'text/html', (ROOT / 'course.html').read_bytes()
        target = (ROOT / relative).resolve()
        allowed = (relative in STATIC_HTML or
                   (target.is_relative_to(ROOT / 'assets') and target.suffix in ('.css', '.svg', '.png')) or
                   (target.is_relative_to(ROOT / 'src') and target.suffix in ('.js', '.css')))
        if not allowed or not target.is_relative_to(ROOT) or not target.is_file():
            raise AppError('NOT_FOUND')
        mime = {'.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html'}.get(target.suffix)
        return 200, mime or mimetypes.guess_type(str(target))[0] or 'application/octet-stream', target.read_bytes()

    def api(self, env):
        method, path = env['REQUEST_METHOD'], env['PATH_INFO']
        if method not in ('GET', 'POST'):
            raise AppError('VALIDATION', 'Метод не поддерживается.')
        cookies = SimpleCookie()
        try:
            cookies.load(env.get('HTTP_COOKIE', ''))
        except Exception:
            pass
        key = (method, path)
        if key == ('GET', '/api/health'):
            return 200, 'application/json', dict(ok=True), []
        session_token = cookies['grading_session'].value if 'grading_session' in cookies else None
        if self.dashboard:
            token = cookies['sitmo_dash_session'].value if 'sitmo_dash_session' in cookies else None
            session = self.dashboard.identity(token)
        else:
            session = self.store.session(session_token)
        data, extra = {}, []
        if method == 'POST':
            if env.get('HTTP_X_GRADING_REQUEST') != '1' or env.get('CONTENT_TYPE', '').split(';')[0] != 'application/json':
                raise AppError('FORBIDDEN')
            if env.get('HTTP_ORIGIN') and env['HTTP_ORIGIN'] != self.origin:
                raise AppError('FORBIDDEN', 'Адрес страницы не совпадает с PUBLIC_URL сервера.')
            try:
                length = int(env.get('CONTENT_LENGTH') or 0)
                require(0 < length <= 2_000_000)
                data = json.loads(env['wsgi.input'].read(length))
                require(isinstance(data, dict))
            except (ValueError, UnicodeError):
                raise AppError() from None

        if self.dashboard and not path.startswith('/api/admin/'):
            if key == ('GET', '/api/session'):
                result = dict(role=session['role'], name=session['name'])
            elif session['role'] != 'student':
                raise AppError('FORBIDDEN')
            elif key == ('GET', '/api/progress'):
                result = self.store.personal(session)
            elif key == ('POST', '/api/qr/preview'):
                preview = self.store.qr_preview(data.get('token'))
                result = dict(lessonId=preview['lessonId'], expiresAt=preview['expiresAt'])
            elif key == ('POST', '/api/qr/register'):
                result = self.store.enroll(session, data)
            elif key == ('POST', '/api/submit'):
                result = self.store.submit(session, data)
            else:
                raise AppError('NOT_FOUND')
        elif key == ('GET', '/api/session'):
            result = session
        elif key == ('GET', '/api/progress'):
            result = self.store.progress()
        elif key == ('POST', '/api/login'):
            self.store.rate_limit('login:' + env.get('REMOTE_ADDR', 'local'))
            token = self.store.login(data.get('login'), data.get('password'))
            self.store.logout(session_token)
            extra.append(self.cookie('grading_session', token))
            result = dict(ok=True)
        elif key == ('POST', '/api/logout'):
            self.store.logout(session_token)
            extra.append(self.cookie('grading_session', '', 0))
            result = dict(ok=True)
        elif key == ('POST', '/api/qr/preview'):
            self.store.rate_limit('qr-preview:' + env.get('REMOTE_ADDR', ''), 3000, 300)
            result = self.store.qr_preview(data.get('token'), data.get('nickname'))
        elif key == ('POST', '/api/qr/register'):
            self.store.rate_limit('qr-register:' + env.get('REMOTE_ADDR', ''), 1000, 300)
            result = self.store.qr_register(data)
        elif path.startswith('/api/admin/'):
            if session['role'] != 'teacher':
                raise AppError('UNAUTHORIZED')
            if key == ('GET', '/api/admin/journal'):
                result = self.store.journal()
            elif key == ('GET', '/api/admin/lessons'):
                result = LESSONS
            elif key == ('GET', '/api/admin/attendance-marks'):
                result = self.store.attendance_marks()
            elif key == ('POST', '/api/admin/students'):
                if self.dashboard:
                    result = self.store.import_dashboard(data, self.dashboard.roster(token))
                else:
                    result = self.store.import_students(data)
            elif self.dashboard and key == ('GET', '/api/admin/roster'):
                result = self.dashboard.roster(token)
            elif self.dashboard and key == ('GET', '/api/admin/history'):
                result = self.store.history()
            elif self.dashboard and key == ('POST', '/api/admin/publish'):
                result = self.store.publish(session, data)
            elif key == ('POST', '/api/admin/student'):
                result = self.store.update_student(data)
            elif key == ('POST', '/api/admin/team'):
                result = self.store.save_team(data)
            elif key == ('POST', '/api/admin/stages'):
                result = self.store.save_stages(data, session)
            elif key == ('GET', '/api/admin/attendance'):
                result = self.store.attendance_list()
            elif key == ('POST', '/api/admin/attendance'):
                record, token = self.store.attendance_create(data.get('lessonId'), data.get('minutes'))
                result = self.attendance_qr(record, token)
            else:
                match = re.fullmatch(r'/api/admin/attendance/([a-f0-9-]+)(?:/(rotate|close|mark))?', path)
                if not match:
                    raise AppError('NOT_FOUND')
                attendance_id, action = match.groups()
                if method == 'GET' and action is None:
                    result = self.store.attendance_records(attendance_id)
                elif method == 'POST' and action == 'rotate':
                    record, token = self.store.attendance_rotate(attendance_id, data.get('minutes'))
                    result = self.attendance_qr(record, token)
                elif method == 'POST' and action == 'close':
                    self.store.attendance_close(attendance_id)
                    result = dict(ok=True)
                elif method == 'POST' and action == 'mark':
                    self.store.attendance_manual(attendance_id, data.get('studentId'), data.get('present'))
                    result = dict(ok=True)
                else:
                    raise AppError('NOT_FOUND')
        else:
            raise AppError('NOT_FOUND')
        return 200, 'application/json', result, extra

    def attendance_qr(self, record, token):
        url = self.public_url + '/checkin.html#checkin=' + token
        return dict(**record, url=url, qrSvg=qr_svg(url))
