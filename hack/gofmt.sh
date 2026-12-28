#!/usr/bin/env bash
set -euo pipefail

# Format project-owned Go sources, including new ones not staged yet, but not
# fetched subprojects (ignored). A tracked file may be deleted but not staged
# yet while a separate checkpoint is committed.
if [[ -z "${GOTOOLCHAIN:-}" && -f go.mod ]]; then
  go_ver=$(awk '/^go[[:space:]]+[0-9]/ { print $2; exit }' go.mod)
  if [[ -n "$go_ver" ]]; then
    export GOTOOLCHAIN="go${go_ver}"
  fi
fi

files=()
while IFS= read -r -d '' path; do
  if [[ -f "$path" ]]; then files+=("$path"); fi
done < <(git ls-files -z --cached --others --exclude-standard -- '*.go')
if ((${#files[@]})); then
  "$(go env GOROOT)/bin/gofmt" "$@" "${files[@]}"
fi
