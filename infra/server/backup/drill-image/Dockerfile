# The image of the weekly restore drill (release cloud C7a part 2; NFR-16@cloud FR 6): the same PostgreSQL major version as
# production (16) and pgBackRest, nothing else — no application code, no secret, no network tool beyond the base image.
# The base is given at build time and pinned by digest, never a tag: `docker build --build-arg PG_IMAGE=<postgres:16 image pinned
# by digest> .` (no default, so a build without it fails). The user is the `postgres` user of the base image (uid 999, the
# `WS_DRILL_UID` of restore-drill): the container runs as it, read-only root, no capabilities, no network.
# The pipeline builds it: .github/workflows/drill-image.yml (off until DRILL_IMAGE_BUILD_ENABLED).
# Then the owner pins the built image by its repository digest in WS_DRILL_IMAGE (README.md «Drill image»).
ARG PG_IMAGE
FROM ${PG_IMAGE}
USER root
RUN apt-get update \
 && apt-get install -y --no-install-recommends pgbackrest \
 && rm -rf /var/lib/apt/lists/*
# The build fails unless the base is PostgreSQL 16 and pgBackRest is installed (restore-drill-inside checks the same before a restore).
RUN postgres --version | grep -q ' 16\.' && pgbackrest version | grep -q '^pgBackRest [0-9]'
USER postgres
