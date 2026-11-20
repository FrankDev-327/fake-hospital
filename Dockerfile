# syntax=docker/dockerfile:1
# One Dockerfile for every service: docker build --build-arg APP=identity --target api .

# ---- base: node + pnpm (version comes from "packageManager" in package.json) ----
FROM node:24-alpine AS base
WORKDIR /repo
RUN corepack enable

# ---- build: install the workspace, build the app + the libs it uses, bundle it with prod deps ----
FROM base AS build
ARG APP
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml tsconfig.base.json ./
COPY libs ./libs
COPY apps ./apps
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
# "...": also build the workspace packages this app depends on (libs/*)
RUN pnpm --filter "@hospital/${APP}..." build
# Copies the app (its "files": dist) + production node_modules, libs included, into /out
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm --filter "@hospital/${APP}" deploy --legacy --prod /out

# ---- runtime: shared base for the final stages ----
FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /out ./
USER node

# ---- migrate: runs the service's pending migrations and exits ----
FROM runtime AS migrate
CMD ["node", "node_modules/typeorm/cli.js", "migration:run", "-d", "dist/orm.js"]

# ---- api: the NestJS app ----
FROM runtime AS api
EXPOSE 3000
# tracing is preloaded so OpenTelemetry patches http, express, pg and Nest before they load
CMD ["node", "--import", "@hospital/telemetry", "dist/src/main.js"]

# ---- worker: the documents OCR worker (APP=documents), same code + OCR tools ----
# hrv + eng language data: Croatian reports with English lab terms
FROM runtime AS worker
USER root
RUN apk add --no-cache tesseract-ocr tesseract-ocr-data-hrv tesseract-ocr-data-eng poppler-utils
USER node
ENV OCR_LANGS=hrv+eng
CMD ["node", "--import", "@hospital/telemetry", "dist/src/worker.js"]
