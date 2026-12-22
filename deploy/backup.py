"""Online SQLite backup: python deploy/backup.py backup.sqlite3 [source.sqlite3]."""
import os
import sqlite3
import sys
from pathlib import Path

if len(sys.argv) not in (2, 3):
    raise SystemExit('Usage: python deploy/backup.py destination.sqlite3 [source.sqlite3]')
source = Path(sys.argv[2] if len(sys.argv) == 3 else os.getenv('DATABASE_PATH', 'data/grading.sqlite3')).resolve()
destination = Path(sys.argv[1]).resolve()
if not source.is_file() or source == destination or destination.exists():
    raise SystemExit('Source must exist; destination must be a new, different file.')
destination.parent.mkdir(parents=True, exist_ok=True)
try:
    reader = sqlite3.connect(source.as_uri() + '?mode=ro', uri=True)
    writer = sqlite3.connect(destination)
    try:
        reader.backup(writer)
    finally:
        reader.close()
        writer.close()
except sqlite3.Error as error:
    raise SystemExit(str(error)) from None
print('Backup saved:', destination)
