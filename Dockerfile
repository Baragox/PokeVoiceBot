FROM node:24-trixie-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates python3 python3-venv \
    && rm -rf /var/lib/apt/lists/* \
    && python3 -m venv /opt/venv
WORKDIR /app
COPY requirements.txt package.json package-lock.json /app/
RUN /opt/venv/bin/python -m pip install --no-cache-dir -r requirements.txt \
    && npm ci --omit=dev
COPY src /app/src
COPY worker /app/worker
COPY viewer /app/viewer
RUN mkdir /data && chown node:node /data
USER node
ENV PYTHON_BIN=/opt/venv/bin/python WATCH_BIND=0.0.0.0 DATA_DIR=/data
EXPOSE 8787
CMD ["node", "src/index.js"]
