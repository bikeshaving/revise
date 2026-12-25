#!/bin/sh
# Builds the commit which is checked out and pushes the result to the `builds`
# branch, for projects which follow this one between releases:
#
#   npm run push-build
#   bun add github:bikeshaving/revise#<the hash it prints>
#
# The source cannot be installed from git, as dist/ is not checked in. Each
# commit on the branch holds what would go to npm, and names its source.
set -eu
cd "$(dirname "$0")/.."

if [ -n "$(git status --porcelain)" ]; then
	echo "Commit your changes first: a build has to match its source." >&2
	exit 1
fi

source=$(git rev-parse HEAD)
rm -rf dist
npx libuild build >&2

index=$(mktemp -d)
trap 'rm -rf "$index"' EXIT
tree=$(
	export GIT_INDEX_FILE="$index/index"
	git --work-tree=dist add --all --force .
	git write-tree
)

git fetch --quiet origin builds 2>/dev/null || true
parent=$(git rev-parse --quiet --verify refs/remotes/origin/builds || true)
commit=$(
	git commit-tree "$tree" ${parent:+-p "$parent"} -m "Build $source"
)
git push --quiet origin "$commit:refs/heads/builds"
echo "$commit"
