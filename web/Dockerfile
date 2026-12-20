# syntax=docker/dockerfile:1
# Build context: the repo root (docker-compose.yml), so the build can copy the shared enums from api/.
FROM node:22-bookworm-slim AS build
WORKDIR /repo
COPY api/src/shared/domain ./api/src/shared/domain
COPY web/package.json web/package-lock.json ./web/
RUN cd web && npm ci --no-audit --no-fund
COPY web ./web
RUN cd web && npm run build

FROM nginx:1.27-alpine
# The image default (1,024 connections per worker) runs out under load: each proxied request holds 2 (client + api),
# and nginx then answers 500 (L10, 2026-12-20). Raise it, with an open-file limit to match; the build fails if not applied.
RUN sed -i -E 's/worker_connections[[:space:]]+[0-9]+;/worker_connections 8192;/' /etc/nginx/nginx.conf \
 && sed -i '1i worker_rlimit_nofile 20000;' /etc/nginx/nginx.conf \
 && grep -q 'worker_connections 8192;' /etc/nginx/nginx.conf
COPY --from=build /repo/web/dist /usr/share/nginx/html
COPY web/errors /usr/share/nginx/errors
COPY web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY web/docker-entrypoint.d/10-limits.envsh /docker-entrypoint.d/10-limits.envsh
RUN chmod +x /docker-entrypoint.d/10-limits.envsh
EXPOSE 80
