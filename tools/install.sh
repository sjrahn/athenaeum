#!/bin/sh
# install.sh — put `ath` and `corpus` on PATH at the versions uv.lock names.
#
# `uv tool install` resolves afresh and does not read uv.lock, so two hosts
# installed on different days run different library versions, none of them the
# versions the test suite ran. This exports the lock as constraints and installs
# against them: every host gets the lock's versions, whatever the day.
#
#   tools/install.sh                       # the default extras
#   tools/install.sh capture,media,office  # a chosen set
#
# The install is editable: a `src/` edit is live without reinstalling. A changed
# dependency (pyproject.toml or uv.lock) needs this script run again.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
extras=${1:-capture,media,fingerprint,crypto}
python=3.14

constraints=$(mktemp)
trap 'rm -f "$constraints"' EXIT

uv export --project "$here" --frozen --all-extras --no-dev --no-emit-project --no-hashes \
  --python "$python" --output-file "$constraints" >/dev/null

uv tool install --reinstall --python "$python" --constraints "$constraints" \
  --editable "$here[$extras]"
