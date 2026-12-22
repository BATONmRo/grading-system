FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HOST=0.0.0.0 PORT=8000 DATABASE_PATH=/app/data/grading.sqlite3
WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt && useradd --uid 10001 --create-home grading
COPY server ./server
COPY src ./src
COPY assets ./assets
COPY deploy/backup.py ./deploy/backup.py
COPY run.py *.html ./
RUN mkdir -p /app/data && chown -R grading:grading /app
USER grading
EXPOSE 8000
CMD ["python", "run.py"]
