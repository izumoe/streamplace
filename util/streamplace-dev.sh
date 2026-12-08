#!/bin/bash

# script that gets copied into the build directory to run libstreamplace
# with the correct environment variables

set -euo pipefail

SCRIPT_DIR=$( cd -- "$( dirname -- "${BASH_SOURCE[0]}" )" &> /dev/null && pwd )
STREAMPLACE_DEV_VERSION=$(go run ./pkg/config/git/git.go -v) \
LD_LIBRARY_PATH="$SCRIPT_DIR/lib" \
DYLD_LIBRARY_PATH="$SCRIPT_DIR/lib" \
SP_DEV_FRONTEND_PROXY="${SP_DEV_FRONTEND_PROXY:-http://127.0.0.1:5173}" \
SP_DEV_PUBLIC_OAUTH="${SP_DEV_PUBLIC_OAUTH:-true}" \
SP_INDEX_DEPTH="${SP_INDEX_DEPTH:-1}" \
  exec "$SCRIPT_DIR/libstreamplace" "$@"
