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
COPY --from=build /repo/web/dist /usr/share/nginx/html
COPY web/errors /usr/share/nginx/errors
COPY web/nginx.conf.template /etc/nginx/templates/default.conf.template
COPY web/docker-entrypoint.d/10-limits.envsh /docker-entrypoint.d/10-limits.envsh
RUN chmod +x /docker-entrypoint.d/10-limits.envsh
EXPOSE 80
