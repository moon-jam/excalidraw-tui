#!/usr/bin/env bash
# Run the checks that the Tests workflow runs.
#   scripts/check.sh        build, lint and test the working tree
#   scripts/check.sh BASE   also check commit messages and diagram exports in
#                           BASE..HEAD
# The last line names the failed checks. Agent hooks read it.
set -o pipefail
cd "$(git rev-parse --show-toplevel)" || exit 1
PATH="$PWD/node_modules/.bin:$PATH"

if [[ ! -d node_modules ]]; then
  echo "Run npm ci first."
  echo "failed gates: setup"
  exit 1
fi

base=$1
# After a force-push, the push's previous head is not in this clone, so check every commit.
if [[ -n $base ]] && ! git cat-file -e "$base^{commit}" 2>/dev/null; then
  echo "$base is not in this clone, so every commit is checked."
  base=$(git rev-list --max-parents=0 HEAD | tail -1)
fi
failed=()
gate() {
  local name=$1
  shift
  echo "== $name"
  "$@" || failed+=("$name")
}

code=yes
if [[ -n $base ]] && [[ -z $(git diff --name-only --no-renames "$base" HEAD -- . ':(exclude,glob)**/*.md' ':(exclude)docs/diagrams') ]]; then
  code=
  echo "Documentation only. Skipping build, lint and tests."
fi
if [[ -n $code ]]; then
  gate biome biome ci
  gate typecheck tsc --noEmit
  gate build node scripts/build.ts
  gate test vitest run
fi

# Fail when only one file of a pair changed in BASE..HEAD.
together() {
  local a b
  a=$(git diff --name-only "$base" HEAD -- "$1")
  b=$(git diff --name-only "$base" HEAD -- "$2")
  if [[ -n $a$b && ( -z $a || -z $b ) ]]; then
    echo "$1 and $2 must change together. $3"
    return 1
  fi
}

diagrams_sync() {
  local stem status=0
  for stem in $(git diff --name-only "$base" HEAD -- docs/diagrams | sed -E 's/\.(excalidraw|png)$//' | sort -u); do
    together "$stem.excalidraw" "$stem.png" "Run: npm run build && npm run diagrams" || status=1
  done
  return $status
}

if [[ -n $base ]]; then
  gate commits node scripts/check-commits.ts "$base"
  gate diagrams diagrams_sync
fi

echo "failed gates: ${failed[*]:-none}"
[[ ${#failed[@]} -eq 0 ]]
