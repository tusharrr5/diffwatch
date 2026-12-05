#!/usr/bin/env bash
# Builds the fixture git repo into an empty directory.
#
#   fixtures/build-fixture.sh <output-dir>
#
# Result: a repo with a `base` tag, plus one tag per folder in fixtures/sample/changes/.
# Each change tag is ONE commit directly on top of `base` (not stacked on other changes),
# so each expected report describes exactly one change.
#
# Scenarios (fixtures/sample/scenarios/<tag>/) need extra code that must exist BEFORE the
# change (e.g. a test file in a new folder). They get two commits on top of `base`:
# `before/` tagged `<tag>-before`, then `after/` tagged `<tag>`. The shared `base` (and so
# every other expected report) stays untouched.
#
# Commit SHAs are identical on every run and every machine: the author, committer and
# dates are fixed, and the user's own git config is ignored (it could add signing,
# hooks or line-ending conversion, any of which would change the commits).
set -euo pipefail

OUT="${1:?usage: build-fixture.sh <output-dir>}"
HERE="$(cd "$(dirname "$0")" && pwd)"
SAMPLE="$HERE/sample"

export LC_ALL=C                   # stable glob order for the changes loop
export GIT_CONFIG_GLOBAL=/dev/null
export GIT_CONFIG_NOSYSTEM=1
export GIT_AUTHOR_NAME="DiffWatch Fixture"
export GIT_AUTHOR_EMAIL="fixture@diffwatch.invalid"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME"
export GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
export GIT_AUTHOR_DATE="2025-01-01T00:00:00Z"
export GIT_COMMITTER_DATE="$GIT_AUTHOR_DATE"

mkdir -p "$OUT"
cd "$OUT"
git init --quiet --initial-branch=main

# Copies a folder's files into the repo, skipping macOS Finder metadata.
copy_files() {
  (cd "$1" && find . -type f ! -name .DS_Store -print0) |
    while IFS= read -r -d '' file; do
      mkdir -p "$(dirname "$file")"
      cp "$1/$file" "$file"
    done
}

copy_files "$SAMPLE/base"
git add --all
git commit --quiet --message "base"
git tag base

for dir in "$SAMPLE/changes"/*/; do
  tag="$(basename "$dir")"
  git checkout --quiet --detach base
  copy_files "$dir"
  git add --all
  git commit --quiet --message "change: $tag"
  git tag "$tag"
done

for dir in "$SAMPLE/scenarios"/*/; do
  [ -d "$dir" ] || continue
  tag="$(basename "$dir")"
  git checkout --quiet --detach base
  copy_files "$dir/before"
  git add --all
  git commit --quiet --message "setup: $tag"
  git tag "$tag-before"
  copy_files "$dir/after"
  git add --all
  git commit --quiet --message "change: $tag"
  git tag "$tag"
done

git checkout --quiet --detach base
