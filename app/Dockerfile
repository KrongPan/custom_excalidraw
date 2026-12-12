# ---- build the SPA -----------------------------------------------------------
# The build context is the repository root (see docker-compose.yml) so the image
# can also carry gallery/build.mjs and scripts/migrate-scenes.mjs — the two
# tools the entrypoint runs at boot so a bare `docker compose up` is enough.
FROM node:24-bookworm-slim AS build

# Same OpenSSL as the runtime stage: Prisma downloads the query engine that
# matches the build machine, so a mismatch would send the runtime looking for
# an engine the image does not carry.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# NODE_ENV=production is sometimes inherited from the shell; vite lives in
# devDependencies, so ask for them explicitly.
ENV NODE_ENV=development

COPY app/package.json app/package-lock.json ./
RUN npm ci --include=dev --no-audit --no-fund

# the Prisma schema and its generated client: the server's storage module
# imports @prisma/client, and `prisma migrate deploy` at boot needs prisma/.
COPY app/prisma ./prisma
RUN npx prisma generate

COPY app/index.html app/vite.config.mjs ./
COPY app/public ./public
COPY app/src ./src
RUN npm run build

# write .br/.gz next to every text asset now, so the runtime never brotli-
# compresses the 1.5MB entry bundle on a request. The precompress boots the
# server, which imports ./identity.mjs and ./oidc.mjs — both modules have to
# travel with it.
COPY app/server.mjs app/identity.mjs app/oidc.mjs app/db.mjs app/drawdbBoards.mjs app/drawdbShell.mjs ./
RUN node server.mjs --precompress dist

# ---- drawDB (AGPL-3.0, vendored fork) ---------------------------------------
# Built from the vendored source in this image, not downloaded as a binary, so
# the corresponding source travels with the build and the licence stays honest.
FROM node:24-bookworm-slim AS drawdb-build

WORKDIR /drawdb
COPY vendor/drawdb/package.json vendor/drawdb/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY vendor/drawdb ./
RUN npm run build

# Runtime dependencies only. `prisma` is a production dependency because the
# container applies migrations before it serves; pruning here keeps vite/react
# build tooling out of the image.
FROM build AS runtime-deps
RUN npm prune --omit=dev --no-audit --no-fund

# ---- runtime -----------------------------------------------------------------
FROM node:24-bookworm-slim

# Prisma's query engine looks for libssl; without it the client logs
# "failed to detect the libssl/openssl version" on every boot.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl \
  && rm -rf /var/lib/apt/lists/*

# stamped by `docker compose build --build-arg BUILD_COMMIT=$(git rev-parse
# --short HEAD) --build-arg BUILD_DATE=$(date -u +%F)`; /api/health reports them
# so a container serving an old build is visible instead of guessed at
ARG BUILD_COMMIT=dev
ARG BUILD_DATE=dev

ENV NODE_ENV=production \
    PORT=5002 \
    APP_DIR=/srv/dist \
    DATA_DIR=/data \
    GALLERY_DIR=/gallery \
    GALLERY_BUILD=/srv/tools/build.mjs \
    DRAWDB_DIR=/srv/dist/drawdb \
    LOGO_DIR=/srv/assets/logo \
    BUILD_COMMIT=${BUILD_COMMIT} \
    BUILD_DATE=${BUILD_DATE}

WORKDIR /srv
# the same modules as the build stage: server.mjs imports ./identity.mjs,
# ./oidc.mjs and the shared scene merge module it uses for every live save
COPY app/server.mjs app/identity.mjs app/oidc.mjs app/db.mjs app/drawdbBoards.mjs app/drawdbShell.mjs ./
COPY app/src/sceneMerge.js ./src/sceneMerge.js
COPY --from=build /app/dist ./dist
# the drawDB editor is a second, self-contained SPA under /drawdb/
COPY --from=drawdb-build /drawdb/dist ./dist/drawdb
COPY vendor/drawdb/LICENSE ./dist/drawdb/LICENSE
# ws for live sync, openid-client/jose for SSO, @prisma/client plus the
# generated engine and the prisma CLI for `migrate deploy`
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY app/prisma ./prisma

# boot-time helpers: migrate legacy boards, then write the catalogue
COPY docker/entrypoint.sh /srv/entrypoint.sh
COPY gallery/build.mjs /srv/tools/build.mjs
# the catalogue template: build.mjs writes from it and server.mjs renders every
# room's page from it, so it has to sit next to the build path the server knows
COPY gallery/page.mjs /srv/tools/page.mjs
# the page's behaviour, served at /gallery/boot.js: it sits beside the template
# because the server resolves both from the same directory
COPY gallery/boot.js /srv/tools/boot.js
COPY scripts/migrate-scenes.mjs /srv/tools/migrate-scenes.mjs
COPY assets/logo /srv/assets/logo

# files written by tools that default to 0600 would not be readable by an
# unprivileged runtime user, which is how the container is normally started
RUN mkdir -p /data /gallery && chmod -R a+rX /srv && chmod +x /srv/entrypoint.sh

EXPOSE 5002

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||5002)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/srv/entrypoint.sh"]
CMD ["node", "server.mjs"]
