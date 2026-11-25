# The `main` image of the U arm: Ultimate as released at one commit, unchanged, on the Node it requires, plus what a run
# needs around it (socat forwards the model proxy, git for Ultimate's own git work, the bash that routes item commands).
# Built by bench/ultimate/build-image.sh.
FROM node:26-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends socat ca-certificates git \
 && rm -rf /var/lib/apt/lists/*
RUN npm install -g pnpm@11.8.0 --no-audit --no-fund
WORKDIR /opt/ultimate
COPY ultimate/ .
RUN pnpm install --frozen-lockfile
COPY ubench/ /opt/ubench/
# Ultimate's bash tool runs /bin/bash -c; the wrapper sends a command whose cwd is an item's to that item's container.
RUN mv /usr/bin/bash /usr/bin/bash.real \
 && install -m 0755 /opt/ubench/bash-route /usr/bin/bash
# Pi reads its providers from here; only the opencodex provider, whose key is the proxy's loopback placeholder, as in
# Pivot's image. The user config is empty but for the model families (every agent on the measured model).
ENV PI_CODING_AGENT_DIR=/pi ULTIMATE_HOME=/uhome ULTIMATE_USER_HOME=/opt/ubench/user
RUN mkdir -p /pi /opt/ubench/user/.ultimate \
 && mv /opt/ubench/pi-models.json /pi/models.json \
 && mv /opt/ubench/user-settings.json /opt/ubench/user/.ultimate/settings.json
