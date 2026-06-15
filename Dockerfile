# ---- builder: ZScaler 配下で依存をインストール（証明書はこのステージのみ） ----
FROM python:3.11-slim AS builder

WORKDIR /app

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY ZscalerRootCertificate-2048-SHA256.crt /tmp/zscaler.crt
COPY requirements.txt .
RUN PIP_CERT=/tmp/zscaler.crt pip install --no-cache-dir -r requirements.txt

# ---- final: ZScaler 設定を一切含まないランタイムイメージ ----
FROM python:3.11-slim

WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY . .

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

EXPOSE 5002

HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://localhost:5002/healthz')"

CMD ["python", "app.py"]
