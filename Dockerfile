# Drawesome realtime server + built SPA (single Node process on one port).
# PocketBase runs as a separate service (see docker-compose.yml).
#
# Base images are pinned by digest: a floating tag means tomorrow's build can
# ship a different OS + Node than the one that was tested. Bump deliberately:
#   docker pull node:24-alpine && docker image inspect node:24-alpine --format '{{index .RepoDigests 0}}'

# ---- build the Vite SPA ----
FROM node:24-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# The public PocketBase URL is inlined into the SPA at build time (Vite). Passed
# as a build arg from compose; written to .env so Vite reliably picks it up.
ARG VITE_PB_URL=
ARG VITE_GAM_AD_UNIT_CHAT=
ARG VITE_GAM_AD_UNIT_INTERSTITIAL=
ARG VITE_AD_BREAK_MINUTES=10
ARG VITE_ADSENSE_CLIENT=
ARG VITE_ADSENSE_SLOT_ROOM=
ARG VITE_ADSENSE_SLOT_SITE=
RUN printf "VITE_PB_URL=%s\nVITE_GAM_AD_UNIT_CHAT=%s\nVITE_GAM_AD_UNIT_INTERSTITIAL=%s\nVITE_AD_BREAK_MINUTES=%s\nVITE_ADSENSE_CLIENT=%s\nVITE_ADSENSE_SLOT_ROOM=%s\nVITE_ADSENSE_SLOT_SITE=%s\n" \
  "$VITE_PB_URL" "$VITE_GAM_AD_UNIT_CHAT" "$VITE_GAM_AD_UNIT_INTERSTITIAL" "$VITE_AD_BREAK_MINUTES" \
  "$VITE_ADSENSE_CLIENT" "$VITE_ADSENSE_SLOT_ROOM" "$VITE_ADSENSE_SLOT_SITE" > .env
RUN npm run build

# ---- runtime ----
FROM node:24-alpine@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53 AS runtime
RUN apk add --no-cache su-exec
WORKDIR /app
ENV NODE_ENV=production
# All persistent state lives here (mounted as a volume in compose).
ENV DATA_DIR=/data
# server.js binds loopback by default; inside a container the published port
# needs every interface.
ENV HOST=0.0.0.0
COPY package.json package-lock.json ./
# Runtime starts Node directly; do not ship npm's unused advisory-prone toolchain.
RUN npm ci --omit=dev \
  && rm -rf /usr/local/lib/node_modules/npm /opt/yarn-* \
  && rm -f /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/yarn /usr/local/bin/yarnpkg
COPY --from=build /app/dist ./dist
COPY server.js ./server.js
COPY server ./server
# The server and the gallery use the same verified seasonal prompt list.
COPY src/data ./src/data
# Replay source is fingerprinted and reused by the optional trusted worker.
COPY src/utils ./src/utils
# The Advent Calendar page generator, run by hand inside the container as the node user
# (docker compose exec -u node app node scripts/advent-generate.mjs). Imports server/ and src/ only.
COPY scripts/advent-generate.mjs ./scripts/advent-generate.mjs
EXPOSE 8787
# The server runs as the unprivileged `node` user. The container still STARTS as
# root, for one job: a bind-mounted ./app_data arrives owned by whoever made it
# on the host, so make it writable, then drop privileges for good (exec, node
# stays PID 1 and gets SIGTERM for the graceful-shutdown path). Inline rather
# than a .sh file so a CRLF checkout on Windows can't break the shebang.
ENTRYPOINT ["/bin/sh", "-c", "if [ \"$(id -u)\" = 0 ]; then mkdir -p \"$DATA_DIR\"; su-exec node test -w \"$DATA_DIR\" || chown -R node:node \"$DATA_DIR\" || true; exec su-exec node \"$@\"; fi; exec \"$@\"", "--"]
CMD ["node", "server.js"]

# Explicit opt-in target; the normal image does not install or launch a browser.
FROM runtime AS checkpoint-runtime
RUN apk add --no-cache chromium font-noto
ENV CHECKPOINT_CHROME_PATH=/usr/bin/chromium-browser

# Keep plain `docker build .` equivalent to the original lightweight runtime.
FROM runtime AS default
