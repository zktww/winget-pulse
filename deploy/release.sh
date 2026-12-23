#!/usr/bin/env bash
# Build locally, upload a release to the server and switch the container.
#   deploy/release.sh [ssh-host]   (default: tjtool)
set -euo pipefail
cd "$(dirname "$0")/.."
HOST="${1:-tjtool}"
TAG="$(date +%Y%m%d-%H%M)-$(git rev-parse --short HEAD)"
REMOTE=/opt/winget-pulse

VITE_GA_MEASUREMENT_ID="${VITE_GA_MEASUREMENT_ID:-G-W8HB0516C6}" pnpm build
pnpm build:server

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
mkdir -p "$STAGE/build"
cp build/server.mjs "$STAGE/build/"
cp -R dist data vercel.json deploy/Dockerfile deploy/compose.yaml "$STAGE/"
COPYFILE_DISABLE=1 tar --no-xattrs -C "$STAGE" -czf "$STAGE.tgz" .

scp -q "$STAGE.tgz" "$HOST:/tmp/winget-pulse-$TAG.tgz"
rm -f "$STAGE.tgz"
ssh "$HOST" "sudo -n bash -s" <<EOF
set -euo pipefail
mkdir -p $REMOTE/releases/$TAG
tar -xzf /tmp/winget-pulse-$TAG.tgz -C $REMOTE/releases/$TAG
rm -f /tmp/winget-pulse-$TAG.tgz
docker build -q -f $REMOTE/releases/$TAG/Dockerfile -t winget-pulse:$TAG $REMOTE/releases/$TAG
cp $REMOTE/releases/$TAG/compose.yaml $REMOTE/compose.yaml
cd $REMOTE
echo "WINGET_PULSE_TAG=$TAG" > $REMOTE/.tag
WINGET_PULSE_TAG=$TAG docker compose -p winget-pulse up -d --remove-orphans
for i in \$(seq 1 30); do
  if curl -fsS -m 5 http://127.0.0.1:3100/api/health >/dev/null; then echo "healthy: $TAG"; exit 0; fi
  sleep 2
done
echo "health check failed: $TAG" >&2
docker compose -p winget-pulse logs --tail 50 >&2
exit 1
EOF
