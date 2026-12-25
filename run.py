"""python run.py --init, then python run.py. See README.md."""
import argparse
import getpass
import logging
import os
from pathlib import Path
from socketserver import ThreadingMixIn
from urllib.parse import urlsplit
from wsgiref.simple_server import WSGIServer, WSGIRequestHandler, make_server

ROOT = Path(__file__).resolve().parent


def load_env():
    path = ROOT / '.env'
    if path.exists():
        for line in path.read_text(encoding='utf-8-sig').splitlines():
            if line.strip() and not line.lstrip().startswith('#'):
                key, sep, value = line.partition('=')
                if sep:
                    os.environ.setdefault(key.strip(), value.strip().strip('"').strip("'"))


class ThreadedServer(ThreadingMixIn, WSGIServer):
    daemon_threads = True


class QuietHandler(WSGIRequestHandler):
    def log_message(self, fmt, *args):
        # URL fragments never reach the server; do not log query strings either.
        logging.info('%s %s', self.command, self.path.split('?')[0])


def main():
    load_env()
    parser = argparse.ArgumentParser(description='Локальный журнал и QR-посещаемость')
    parser.add_argument('--init', action='store_true', help='создать или сменить пароль преподавателя')
    parser.add_argument('--host', default=os.getenv('HOST', '127.0.0.1'))
    parser.add_argument('--port', type=int, default=int(os.getenv('PORT', '8000')))
    args = parser.parse_args()
    from server.store import Store, AppError, PASSWORD_MIN_LENGTH
    from server.classroom import Classroom
    from server.dashboard import Dashboard
    base = os.getenv('SITMO_DASHBOARD')
    dashboard = Dashboard(base) if base else None
    if dashboard and args.init:
        parser.error('В режиме SITMO доступом управляет дашборд.')
    storage = Classroom if dashboard else Store
    store = storage(os.getenv('DATABASE_PATH', str(ROOT / 'data' / ('course.sqlite3' if dashboard else 'grading.sqlite3'))))
    if not dashboard and (args.init or not store.has_admin()):
        if not args.init and not os.isatty(0):
            parser.error('Сначала создайте преподавателя: python run.py --init')
        login = input('Логин преподавателя [admin]: ').strip() or 'admin'
        password = getpass.getpass(f'Пароль (минимум {PASSWORD_MIN_LENGTH} символов): ')
        if password != getpass.getpass('Повторите пароль: '):
            parser.error('Пароли не совпадают.')
        try:
            store.set_admin(login, password)
        except AppError as error:
            parser.error(str(error))
        print('Учётная запись преподавателя сохранена.')
        if args.init:
            return
    from server.app import Application
    public = os.getenv('PUBLIC_URL', f'http://localhost:{args.port}').rstrip('/')
    url = urlsplit(public)
    if url.scheme not in ('http', 'https') or not url.netloc or (url.path and not dashboard) or url.query or url.fragment or url.username:
        parser.error('PUBLIC_URL должен иметь вид http://localhost:8000 или https://course.example.org без пути.')
    logging.basicConfig(level=logging.INFO, format='%(asctime)s %(message)s')
    app = Application(store, public, dashboard=dashboard)
    with make_server(args.host, args.port, app, server_class=ThreadedServer, handler_class=QuietHandler) as server:
        pid_path = Path(store.path).resolve().parent / 'server.pid'
        pid_path.write_text(str(os.getpid()), encoding='ascii')
        print(f'Страница курса: {public}/\nАдминка: {public}/teacher.html', flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            print('\nСервер остановлен.')
        finally:
            if pid_path.exists() and pid_path.read_text(encoding='ascii').strip() == str(os.getpid()):
                pid_path.unlink()


if __name__ == '__main__':
    main()
