#!/usr/bin/env bash
#
# Run the supported builds on this machine, in the pinned builder
# container:
#
#   make all
#
# This runs the test suite and Linux/macOS node targets. Artifacts land in
# bin/.
#
# Publishing is handled by the GitHub tag workflow, never by this script.
#
# A fresh checkout is assumed, like a CI runner. `make all` reconfigures
# build-linux-amd64 for the static release build; the test job uses
# build-test-linux-amd64 so the two native builds do not fight.
set -euo pipefail

cd "$(dirname "$0")/.."
REPO="$PWD"
TEST_BUILDDIR="${TEST_BUILDDIR:-build-test-linux-amd64}"

step() {
  printf '\n==> %s\n' "$*"
}

if [ "$(uname -s)" != "Linux" ]; then
  echo "make all runs the Linux pipeline; run it on Linux (or in the builder container)." >&2
  exit 1
fi

. hack/lib/container.sh

# ---------------------------------------------------------------------------
# test job
# ---------------------------------------------------------------------------
step "version and frontends"
run make version
# Build the embedded bundles from the current source; `make dev` would reuse a
# stale dist directory left by a previous branch.
run make app

step "test (dev build and Go tests)"
# Separate build directory: the release target below wants a static
# build-linux-amd64, while dev/tests want a shared one.
run make dev BUILDDIR="$TEST_BUILDDIR"
run env STREAMPLACE_TEST_COUNT=1 make dev-test BUILDDIR="$TEST_BUILDDIR"

step "lexicons are up to date"
# `make ci-lexicons` compares the whole tree with git, which fails on any
# unrelated local edit. Check instead that running the generator does not
# change the tree, which is the invariant CI is protecting.
tree_state() {
  { git diff --binary; git status --porcelain; } | git hash-object --stdin
}
LEXICON_STATE="$(tree_state)"
run make lexicons
if [ "$(tree_state)" != "$LEXICON_STATE" ]; then
  echo "lexicons are out of date; run make lexicons and commit the generated files" >&2
  git diff
  exit 1
fi

# ---------------------------------------------------------------------------
# node jobs: build the target, then its distro package
# ---------------------------------------------------------------------------
target() {
  local target="$1"
  step "$target"
  run make "$target"
  # test-vod only runs on the build host, so in CI it is a no-op for the
  # cross-compiled jobs. Here the linux-amd64 binary exists, so run it once.
  if [ "$target" = "linux-amd64" ]; then
    run make test-vod
  fi
  if [[ "$target" == linux-* ]]; then
    run make "pkg-$target"
  fi
}

target linux-amd64
target linux-arm64
target darwin-arm64

printf '\n'
echo "make all: done"
