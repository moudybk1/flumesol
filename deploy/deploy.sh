#!/usr/bin/env bash
# Put Flume on a fresh Ubuntu VPS, or update it there.
#
#   deploy/deploy.sh root@<server ip> <domain> [branch]
#
# Before the first run: point the domain's A record at the server, and check that
# `ssh root@<server ip>` works. Run it from your machine after scripts/devnet-setup.sh:
# it copies the devnet config that script wrote (apps/web/.env.local, .keys/arena.env
# and the arena's two wallets), never the admin key. The server builds the branch
# (default: the one checked out here) from GitHub, so the repo must be public and the
# branch pushed; the script refuses otherwise. Safe to re-run: each run pulls,
# rebuilds and restarts, with a minute or two of downtime while it builds.
set -euo pipefail
cd "$(dirname "$0")/.."
usage="usage: deploy/deploy.sh root@<server ip> <domain> [branch]"
HOST=${1:?$usage}
DOMAIN=${2:?$usage}
BRANCH=${3:-$(git rev-parse --abbrev-ref HEAD)}
[[ $DOMAIN =~ ^[A-Za-z0-9.-]+$ && $BRANCH =~ ^[A-Za-z0-9._/-]+$ ]] || { echo "$usage"; exit 1; }

[ -z "$(git status --porcelain)" ] || { echo "Commit and push your changes first: the server builds from GitHub."; exit 1; }
[ "$(git ls-remote origin "refs/heads/$BRANCH" | cut -f1)" = "$(git rev-parse HEAD)" ] || {
  echo "origin/$BRANCH is not this commit. Push it (or check out the branch you mean) first."
  exit 1
}

FILES=(apps/web/.env.local .keys/arena.env .keys/arena-bot-live.json .keys/arena-human-live.json)
for f in "${FILES[@]}"; do [ -f "$f" ] || { echo "Missing $f: run scripts/devnet-setup.sh first."; exit 1; }; done

STAGE=/root/flume-deploy
ssh "$HOST" "rm -rf $STAGE && install -d -m 700 $STAGE"
scp -q deploy/Caddyfile deploy/flume-web.service deploy/flume-arena.service deploy/remote.sh "${FILES[@]}" "$HOST:$STAGE/"
ssh "$HOST" "bash $STAGE/remote.sh $DOMAIN $BRANCH"
