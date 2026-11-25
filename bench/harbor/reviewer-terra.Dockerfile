# The R-terra arm's `main` image: a built `main` image (bench/harbor/build-main-image.sh) with one more model in Pi's
# opencodex provider, so pivot-config.r-terra.json's reviewerModel resolves. Nothing else changes: same Pivot, same
# bench files, same proxy placeholder key.
#
#   docker build -f bench/harbor/reviewer-terra.Dockerfile --build-arg BASE=<main image> -t <main image>-terra bench/harbor
ARG BASE
FROM ${BASE}
RUN node -e ' \
  const fs = require("fs"); \
  const path = "/pi/models.json"; \
  const doc = JSON.parse(fs.readFileSync(path, "utf8")); \
  const provider = (doc.providers ?? doc).opencodex; \
  const id = "openai-apikey/gpt-6.1-terra"; \
  if (provider.models.some((m) => m.id === id)) process.exit(0); \
  provider.models.push({ id, name: "gpt-6.1-terra (openai-apikey)", input: ["text", "image"], reasoning: true, contextWindow: 1050000, maxTokens: 128000 }); \
  fs.writeFileSync(path, JSON.stringify(doc, null, 1)); \
'
