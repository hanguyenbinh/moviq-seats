# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npx tsc -p tsconfig.build.json

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production UV_THREADPOOL_SIZE=8
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY --from=build /app/dist ./dist
# Mount point of the k6 token volume (docker-compose.load.yml): a named volume takes this owner on first use.
RUN mkdir /load-data && chown node:node /load-data
USER node
EXPOSE 3000
HEALTHCHECK --interval=5s --timeout=3s --start-period=20s --retries=10 CMD ["node", "dist/healthcheck.js"]
CMD ["node", "dist/main.js"]
