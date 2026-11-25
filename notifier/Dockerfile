# syntax=docker/dockerfile:1
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_DEFAULT_TIMEOUT=120 \
    PIP_RETRIES=10

RUN groupadd --system --gid 10002 notifier \
 && useradd --system --uid 10002 --gid notifier --no-create-home --shell /usr/sbin/nologin notifier \
 && mkdir -p /srv/data && chown 10002:10002 /srv/data && chmod 0700 /srv/data

WORKDIR /srv
COPY requirements.txt .
RUN pip install -r requirements.txt
COPY notifier ./notifier

USER 10002:10002
EXPOSE 8080
CMD ["uvicorn", "notifier.app:app", "--host", "0.0.0.0", "--port", "8080", "--no-server-header", "--no-access-log"]
