# The image a bundle's `main` service starts from: Node 24, this checkout of Pivot with its dependencies, and the
# few tools the run needs (socat forwards the model proxy, git for npm). Built by bench/harbor/build-main-image.sh.
FROM node:24-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends socat ca-certificates git \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/pivot
COPY . .
RUN npm ci --no-audit --no-fund
# The host names a facet after its entry's package, and a facet name must be a package name, not a path: the bench's
# bash entry and the D-forced arm's gate are linked in as packages.
RUN mkdir -p node_modules/@pivot-bench && ln -s ../../bench/runner node_modules/@pivot-bench/bash-entry \
 && ln -s ../../bench/dag-required node_modules/@pivot-bench/dag-required
# Pi reads its providers from here; only the opencodex provider, whose key is the proxy's loopback placeholder.
ENV PI_CODING_AGENT_DIR=/pi
RUN mkdir -p /pi && mv bench/harbor/.stage/pi-models.json /pi/models.json && rm -rf bench/harbor/.stage
