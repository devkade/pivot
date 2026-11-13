# The image every AppWorld item starts from: AppWorld at a pinned commit with its data, the dependency set it was
# verified with (requirements.lock: AppWorld's own floors let pip pick a FastAPI whose Path() rejects AppWorld's
# arguments), and the `aw` tools. Built by bench/appworld/build-image.sh; an item adds only its task id.
FROM python:3.11-slim
ARG APPWORLD_COMMIT=42b5bcf3cd334fee33f0c37c02070a9f5807add5
RUN apt-get update && apt-get install -y --no-install-recommends git git-lfs ca-certificates && rm -rf /var/lib/apt/lists/*
COPY requirements.lock /opt/bench-aw/requirements.lock
# The task bundles are Git LFS objects: a plain pip install from the repository URL gets pointer files.
RUN git lfs install \
 && git clone https://github.com/StonyBrookNLP/appworld.git /src/appworld \
 && cd /src/appworld && git checkout "$APPWORLD_COMMIT" && git lfs pull \
 && pip install --no-cache-dir -r /opt/bench-aw/requirements.lock \
 && pip install --no-cache-dir --no-deps /src/appworld
ENV APPWORLD_ROOT=/opt/appworld
RUN mkdir -p /opt/appworld && cd /opt/appworld && appworld install && appworld download data
COPY aw aw_daemon.py aw_replay.py /opt/bench-aw/
RUN chmod +x /opt/bench-aw/aw && ln -s /opt/bench-aw/aw /usr/local/bin/aw
WORKDIR /app
