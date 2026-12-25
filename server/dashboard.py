"""Small, server-to-server adapter. Only the dashboard validates its own cookie."""
import json
import re
from http.client import HTTPConnection, HTTPException, HTTPSConnection
from urllib.parse import urlsplit

from .store import AppError


class Dashboard:
    def __init__(self, base):
        url = urlsplit(base)
        if url.scheme not in ('http', 'https') or not url.hostname or url.username or url.query or url.fragment:
            raise ValueError('Некорректный адрес SITMO_DASHBOARD')
        self.url = url

    def _read(self, token, endpoint):
        if not token or not re.fullmatch(r'[A-Za-z0-9._-]{1,2048}', token):
            raise AppError('UNAUTHORIZED')
        transport = HTTPSConnection if self.url.scheme == 'https' else HTTPConnection
        conn = transport(self.url.hostname, self.url.port, timeout=10)
        try:
            conn.request('GET', self.url.path.rstrip('/') + '/api/' + endpoint,
                         headers={'Cookie': 'sitmo_dash_session=' + token})
            response = conn.getresponse()
            if response.status == 401:
                raise AppError('UNAUTHORIZED')
            if response.status == 403:
                raise AppError('FORBIDDEN', 'Доступ к курсу закрыт. Проверьте участие в учебной группе.')
            if response.status != 200:
                raise HTTPException()
            return json.loads(response.read(256 * 1024))
        except (OSError, ValueError, HTTPException):
            raise AppError('UNAVAILABLE') from None
        finally:
            conn.close()

    def identity(self, token):
        user = self._read(token, 'course-identity')
        if not isinstance(user, dict) or user.get('role') not in ('teacher', 'student') \
                or type(user.get('id')) is not int or user['id'] <= 0 or not isinstance(user.get('name'), str):
            raise AppError('UNAVAILABLE')
        return dict(role=user['role'], name=user['name'].strip()[:240], id=user['id'])

    def roster(self, token):
        return self._read(token, 'admin/course-roster')
