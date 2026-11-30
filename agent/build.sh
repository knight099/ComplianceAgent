#!/usr/bin/env bash
# Build complyos-relay for every supported platform into dist/.
#   UPDATE_KEY=<base64 Ed25519 public key> VERSION=1.0.0 agent/build.sh
# UPDATE_KEY is the vendor key that update manifests must be signed with; without it the
# binaries never self-update.
set -euo pipefail
cd "$(dirname "$0")"
version=${VERSION:-$(git describe --tags --always 2>/dev/null || echo dev)}
flags="-s -w -X main.version=$version -X main.updateKey=${UPDATE_KEY:-}"
mkdir -p dist
for target in linux/amd64 linux/arm64 darwin/amd64 darwin/arm64 windows/amd64; do
  os=${target%/*}; arch=${target#*/}
  ext=""
  if [ "$os" = windows ]; then ext=".exe"; fi
  out="dist/complyos-relay-$os-$arch$ext"
  CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -trimpath -ldflags "$flags" -o "$out" .
  echo "$out"
done
(cd dist && sha256sum complyos-relay-* > SHA256SUMS)
