# One image for all backend roles (ARC-02 FR 1): the role is chosen by the start command,
#   docker run <image> --role api|worker|scheduler
# Build from the repository root: docker build -f apps/api/Dockerfile .
# Node 22 runs the TypeScript sources directly (type stripping); there is no build step.
# The base is pinned by tag and multi-arch index digest, the same in both stages; how to change: docs/ops/server-base.md.
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS deps
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY packages/domain-kernel/package.json packages/domain-kernel/
# Workspace manifests only: the synthetic-data tool and the API contract package are dev dependencies and
# are not installed (--prod).
COPY tools/synthetic/package.json tools/synthetic/
COPY packages/api-contract/package.json packages/api-contract/
RUN pnpm install --frozen-lockfile --prod --filter "@willowsum/api..."

# The built web app (release cloud C5): empty unless the build names it as the context `site`,
#   docker buildx build --build-context site=apps/web/dist -f apps/api/Dockerfile .
# A build without it works and holds no site: /opt/willowsum/deploy refuses to release such an image.
# The one file of the default stage gives BuildKit something to key its cache on: a copy from an empty stage was seen to
# reuse the layer of an earlier build that did have the site.
FROM scratch AS site
COPY apps/api/package.json /no-web-app

FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400
ENV NODE_ENV=production
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY --from=deps /app/apps/api/node_modules ./apps/api/node_modules
COPY --from=deps /app/packages/domain-kernel/node_modules ./packages/domain-kernel/node_modules
COPY packages/domain-kernel/package.json packages/domain-kernel/
COPY packages/domain-kernel/src packages/domain-kernel/src
COPY apps/api/package.json apps/api/module-rules.json apps/api/
COPY apps/api/src apps/api/src
# The release steps /opt/willowsum/deploy runs in this image before the switch (CICD-05@cloud FR 2): the restore point
# and the migrations, as the migration role (`docker compose run release scripts/…`), and the smoke test after the
# switch (C5e, `docker compose run smoke scripts/smoke.ts`; needs nothing but the Node runtime).
COPY apps/api/schema-exemptions.json apps/api/
COPY apps/api/scripts/restore-point.ts apps/api/scripts/migrate.ts apps/api/scripts/smoke.ts apps/api/scripts/
# The smoke account of the test space (CICD-05@cloud FR 4; `docker compose run smoke-account`), and the flags the operator
# turns on for it at the first deployment (CICD-06; the same service, docs/ops/server-base.md).
COPY apps/api/scripts/smoke-account.ts apps/api/scripts/flags.ts apps/api/scripts/
COPY apps/api/scripts/lib/flags-cli.ts apps/api/scripts/lib/
# The letter about a stale copy (NFR-16@cloud FR 5): /opt/willowsum/alert-send runs `docker compose run alert` with it.
COPY apps/api/scripts/backup-alert.ts apps/api/scripts/
COPY apps/api/scripts/lib/backup-alert.ts apps/api/scripts/lib/drill-alert.ts apps/api/scripts/lib/log-alert.ts apps/api/scripts/lib/log-scan.ts apps/api/scripts/lib/
# The letter about a failed delivery step (CICD-09@cloud FR 1): infra/server/alert-hook runs it through alert-send.
COPY apps/api/scripts/ops-alert.ts apps/api/scripts/
COPY apps/api/scripts/lib/ops-alert.ts apps/api/scripts/lib/
# The weekly scan of the logs for personal data (CICD-07@cloud FR 7): /opt/willowsum/log-scan runs `docker compose run logscan`.
COPY apps/api/scripts/log-scan.ts apps/api/scripts/
# The owner's erasure script (NFR-16@cloud FR 9; ADR-0013): after a restore, `docker compose run erasure reapply`, by
# hand only (docs/ops/restore-runbook.md).
COPY apps/api/scripts/erasure.ts apps/api/scripts/
COPY apps/api/scripts/lib/erasure-cli.ts apps/api/scripts/lib/
# The static files of the web app; the server copies them out and serves them, the application never reads them.
COPY --from=site / /app/site/
WORKDIR /app/apps/api
# Version and commit of the build (owner decision 2026-12-03), shown by /health/live and checked at start:
#   eval "$(node tools/build-version/index.mjs)"   # WS_VERSION from git describe --tags --match 'wave-*', WS_COMMIT
#   docker build --build-arg WS_VERSION="$WS_VERSION" --build-arg WS_COMMIT="$WS_COMMIT" -f apps/api/Dockerfile .
# Left empty: package.json's version and «dev». The image never reads git.
ARG WS_VERSION=""
ARG WS_COMMIT=""
ENV WS_VERSION=${WS_VERSION} WS_COMMIT=${WS_COMMIT}
# Not root; no secrets in the image — configuration comes from the environment at start (ARC-02 FR 3).
USER node
EXPOSE 8080
ENTRYPOINT ["node", "src/main.ts"]
