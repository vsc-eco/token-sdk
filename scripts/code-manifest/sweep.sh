#!/usr/bin/env bash
#
# Build every commit on a branch of a Magi contract repo and record the code
# CID each one produces.
#
#   sweep.sh <repo-dir> <tag> [branch] [out-file]
#
# `tag` is `token` or `nft` — which contract this repo is, as the SDK's
# manifest labels it. `repo-dir` is a local clone; its `origin` remote names
# the published repo the manifest will cite, so fetch it first.
#
# Writes a TSV with a header line of build metadata, newest commit first.
# Feed the result to write-manifest.py. Expect ~15-25s per commit; the output
# is append-only, so a re-run after a few new commits is cheap if you trim the
# file to the commits you still need.
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)

REPO=${1:?usage: sweep.sh <repo-dir> <tag> [branch] [out-file]}
TAG=${2:?usage: sweep.sh <repo-dir> <tag> [branch] [out-file]}
BRANCH=${3:-origin/main}
OUT=${4:-$HERE/cache/$TAG.tsv}

REPO_URL=$(git -C "$REPO" remote get-url origin)
# git@github.com:owner/name.git | https://github.com/owner/name.git -> owner/name
REPO_SLUG=$(printf '%s' "$REPO_URL" | sed -E 's#^.*[:/]([^/]+/[^/]+?)(\.git)?$#\1#')
BRANCH_NAME=${BRANCH##*/}

mkdir -p "$(dirname "$OUT")"
printf '#repo=%s\tbranch=%s\ttag=%s\ttoolchain=%s\n' \
	"$REPO_SLUG" "$BRANCH_NAME" "$TAG" "tinygo-0.39.0/go1.25.0/wabt-1.0.36" > "$OUT"

while read -r sha date subject; do
	if line=$("$HERE/build-cid.sh" "$REPO" "$sha" 2>/dev/null); then
		printf '%s\t%s\t%s\n' "$line" "$date" "$subject" >> "$OUT"
		printf 'ok   %s %s\n' "${sha:0:8}" "$date" >&2
	else
		# A commit that does not build is not a commit anything was deployed
		# from, so it is recorded and skipped rather than failing the sweep.
		printf '%s\tBUILD_FAILED\t-\t-\t%s\t%s\n' "$sha" "$date" "$subject" >> "$OUT"
		printf 'FAIL %s %s\n' "${sha:0:8}" "$date" >&2
	fi
done < <(git -C "$REPO" log --format='%H %ad %s' --date=short "$BRANCH")

printf 'swept %s@%s -> %s\n' "$REPO_SLUG" "$BRANCH_NAME" "$OUT" >&2
