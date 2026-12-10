#!/usr/bin/env bash
# CICD-03 FR3: the OCI CLI lock must be complete. Resolves it as `infra.yml` installs it (CPython 3.12,
# Linux x86_64, wheels only, hashes required). Installs nothing (dry run); wheels are downloaded to check hashes.
set -euo pipefail
cd "$(dirname "$0")/../.."
target="${RUNNER_TEMP:-$(mktemp -d)}/cli-lock-check"
python3 -m pip install --disable-pip-version-check --no-cache-dir --dry-run --ignore-installed \
  --require-hashes --only-binary=:all: --python-version 3.12 \
  --platform manylinux2014_x86_64 --platform manylinux_2_17_x86_64 --platform manylinux_2_28_x86_64 \
  --target "$target" -r infra/start/ci/oci-cli.requirements.txt
