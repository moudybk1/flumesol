#!/usr/bin/env bash
# Put Flume on a fresh Ubuntu VPS, or update it there.
#
#   deploy/deploy.sh root@<server ip> <domain> [branch]
#
# Before the first run: point the domain's A record at the server, and check that
# `ssh root@<server ip>` works. Run it from your machine after scripts/devnet-setup.sh:
# it copies the devnet config that script wrote (apps/web/.env.local, .keys/arena.env
# and the arena's two wallets), never the admin key. The server builds the branch
# (default main) from GitHub. Safe to re-run: each run pulls, rebuilds and restarts,
# with a minute or two of downtime while it builds.
set -euo pipefail
cd "$(dirname "$0")/.."
usage="usage: deploy/deploy.sh root@<server ip> <domain> [branch]"
HOST=${1:?$usage}
DOMAIN=${2:?$usage}
BRANCH=${3:-main}
[[ $DOMAIN =~ ^[A-Za-z0-9.-]+$ && $BRANCH =~ ^[A-Za-z0-9._/-]+$ ]] || { echo "$usage"; exit 1; }

FILES=(apps/web/.env.local .keys/arena.env .keys/arena-bot-live.json .keys/arena-human-live.json)
for f in "${FILES[@]}"; do [ -f "$f" ] || { echo "Missing $f: run scripts/devnet-setup.sh first."; exit 1; }; done

STAGE=/root/flume-deploy
ssh "$HOST" "rm -rf $STAGE && install -d -m 700 $STAGE"
scp -q deploy/Caddyfile deploy/flume-web.service deploy/flume-arena.service deploy/remote.sh "${FILES[@]}" "$HOST:$STAGE/"
ssh "$HOST" "bash $STAGE/remote.sh $DOMAIN $BRANCH"
