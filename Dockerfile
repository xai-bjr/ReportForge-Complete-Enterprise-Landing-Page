FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    REPORTFORGE_ENV=production \
    REPORTFORGE_DATABASE=/data/reportforge.sqlite3 \
    PORT=8000

WORKDIR /app

RUN groupadd --system reportforge && useradd --system --gid reportforge --home-dir /app reportforge

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY --chown=reportforge:reportforge . .

RUN mkdir -p /data && chown reportforge:reportforge /data

USER reportforge

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/health', timeout=3)"

CMD ["gunicorn", "--bind", "0.0.0.0:8000", "--workers", "2", "--threads", "4", "--timeout", "60", "server:app"]
