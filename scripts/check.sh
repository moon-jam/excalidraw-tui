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

# Code on the path from input to frame changes the numbers in docs/benchmarks.md, and so does a
# new version of a dependency, which changes its resolved URL and integrity in package-lock.json;
# a release's version bump does not. Such a range either updates the numbers or says in a commit
# message why they still hold.
benchmarks_sync() {
  [[ -z $(git diff --name-only "$base" HEAD -- src scripts/build.ts) ]] &&
    [[ -z $(git diff --name-only -G'"(resolved|integrity)"' "$base" HEAD -- package-lock.json) ]] &&
    return 0
  [[ -n $(git diff --name-only "$base" HEAD -- docs/benchmarks.md) ]] && return 0
  git log --format=%B "$base..HEAD" | grep -q '^Benchmarks: ' && return 0
  echo "src/, scripts/build.ts, or a dependency changed and docs/benchmarks.md did not."
  echo "Rerun the scripts it names and update it, or add a trailer such as"
  echo "'Benchmarks: unchanged, only the help text moved' to a commit message."
  return 1
}

if [[ -n $base ]]; then
  gate commits node scripts/check-commits.ts "$base"
  gate diagrams diagrams_sync
  gate benchmarks benchmarks_sync
fi

echo "failed gates: ${failed[*]:-none}"
[[ ${#failed[@]} -eq 0 ]]
