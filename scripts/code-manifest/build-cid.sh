#!/usr/bin/env bash
#
# Build ONE commit of a Magi contract repo and print the code CID the chain
# would store for it.
#
#   build-cid.sh <repo-dir-or-url> <commit-ish> [package-dir]
#
# Output (one tab-separated line):
#   <full-sha>  <cid>  <stripped-size>  <sha256>
#
# The toolchain pin below MUST match okinoko/magi-deployer's
# deployer/builder.go (BuildTinyGoImage / BuildGoToolchain / BuildGoDirective)
# and the wabt version in its Dockerfile. The deployer is what actually built
# every contract on chain; if these drift, the CIDs this prints are not the
# CIDs the chain has and the manifest becomes fiction.
set -euo pipefail

TINYGO_IMAGE=${TINYGO_IMAGE:-tinygo/tinygo:0.39.0}   # go1.25.0 + LLVM 19.1.2
GO_TOOLCHAIN=${GO_TOOLCHAIN:-go1.25.0}
GO_DIRECTIVE=${GO_DIRECTIVE:-1.25.0}

SRC=${1:?usage: build-cid.sh <repo-dir-or-url> <commit-ish> [package-dir]}
REF=${2:?usage: build-cid.sh <repo-dir-or-url> <commit-ish> [package-dir]}
PKG=${3:-./contract}

WORK=$(mktemp -d "${BUILD_ROOT:-/tmp}/magi-cid-XXXXXX")
trap 'rm -rf "$WORK"' EXIT

git clone --quiet --no-hardlinks "$SRC" "$WORK/repo" >/dev/null 2>&1
git -C "$WORK/repo" -c advice.detachedHead=false checkout --quiet "$REF"
SHA=$(git -C "$WORK/repo" rev-parse HEAD)

# tinygo runs as a non-root user in the image and writes here.
mkdir -p -m 0777 "$WORK/repo/artifacts"

# Mirror deployer/builder.go floorGoDirective(): pin the go directive and drop
# any toolchain line, so the pinned Go is used no matter what go.mod asks for.
if [ -f "$WORK/repo/go.mod" ]; then
	sed -i -E "s/^go [0-9][0-9.]*[ \t]*$/go ${GO_DIRECTIVE}/" "$WORK/repo/go.mod"
	sed -i -E "/^toolchain /d" "$WORK/repo/go.mod"
fi

docker run --rm \
	-v "$WORK/repo:/src" -w /src \
	-e GOFLAGS=-buildvcs=false \
	-e "GOTOOLCHAIN=${GO_TOOLCHAIN}" \
	"$TINYGO_IMAGE" \
	tinygo build -gc=custom -scheduler=none -panic=trap -no-debug \
	-target=wasm-unknown -o artifacts/main.wasm "$PKG" \
	>"$WORK/build.log" 2>&1 || {
	echo "build-cid: tinygo build failed for $REF" >&2
	tail -20 "$WORK/build.log" >&2
	exit 1
}

# wabt 1.0.36, same as the deployer image.
wasm-strip -o "$WORK/main-striped.wasm" "$WORK/repo/artifacts/main.wasm"

# CIDv1, raw codec, sha2-256 — the form vsc.create_contract / update_contract
# carry in their `code` field (0x01 0x55 0x12 0x20 + digest, base32, "b" prefix).
python3 -I - "$WORK/main-striped.wasm" "$SHA" <<'PY'
import hashlib, sys

data = open(sys.argv[1], "rb").read()
digest = hashlib.sha256(data).digest()
raw = bytes([0x01, 0x55, 0x12, 0x20]) + digest

ALPHABET = "abcdefghijklmnopqrstuvwxyz234567"
bits = acc = 0
out = []
for byte in raw:
    acc = (acc << 8) | byte
    bits += 8
    while bits >= 5:
        bits -= 5
        out.append(ALPHABET[(acc >> bits) & 31])
if bits:
    out.append(ALPHABET[(acc << (5 - bits)) & 31])

print(f"{sys.argv[2]}\tb{''.join(out)}\t{len(data)}\t{digest.hex()}")
PY
