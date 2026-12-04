#!/usr/bin/env bash
# Runs on the server as root. deploy/deploy.sh copies it there with the config
# files and starts it; it deletes those copies when it ends.
set -euo pipefail
DOMAIN=$1 BRANCH=$2
STAGE=$(dirname "$(readlink -f "$0")")
APP=/opt/flume
REPO=https://github.com/moudybk1/flumesol.git
trap 'rm -rf "$STAGE"' EXIT
export DEBIAN_FRONTEND=noninteractive
[ "$(id -u)" = 0 ] || { echo "Run as root."; exit 1; }

echo "== packages"
apt-get update -q
# Node 22.18+ runs the arena worker's TypeScript directly.
if ! node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>22||(a===22&&b>=18)?0:1)' 2>/dev/null; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
if ! command -v caddy >/dev/null; then
  apt-get install -y debian-keyring debian-archive-keyring apt-transport-https curl gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/gpg.key | gpg --dearmor --yes -o /usr/share/keyrings/caddy-stable-archive-keyring.gpg
  curl -1sLf https://dl.cloudsmith.io/public/caddy/stable/debian.deb.txt > /etc/apt/sources.list.d/caddy-stable.list
  apt-get update
  apt-get install -y caddy
fi
command -v git >/dev/null && command -v ufw >/dev/null || apt-get install -y git ufw

# The Next.js build needs about 2 GB; small servers get swap.
if [ -z "$(swapon --show)" ] && [ "$(free -m | awk '/^Mem:/{print $2}')" -lt 3000 ]; then
  fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap -q /swapfile && swapon /swapfile
  echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi

echo "== firewall: SSH, 80 and 443 only"
SSH_PORT=$(echo "${SSH_CONNECTION:-x x x 22}" | awk '{print $4}')
ufw allow "$SSH_PORT/tcp" >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw --force enable >/dev/null

echo "== code: $BRANCH"
id flume >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/flume --shell /usr/sbin/nologin flume
[ -d "$APP/.git" ] || git clone -q "$REPO" "$APP"
git -C "$APP" fetch -q origin "$BRANCH"
git -C "$APP" checkout -q -f -B "$BRANCH" FETCH_HEAD
git -C "$APP" log --oneline -1

echo "== config"
install -d -m 700 -o flume -g flume "$APP/.keys"
install -m 600 -o flume -g flume "$STAGE/.env.local" "$APP/apps/web/.env.local"
for f in arena.env arena-bot-live.json arena-human-live.json; do
  install -m 600 -o flume -g flume "$STAGE/$f" "$APP/.keys/$f"
done

echo "== build"
# Stopped first, so a failed build leaves the services down instead of half-updated.
systemctl stop flume-web flume-arena 2>/dev/null || true
cd "$APP/apps/web"
npm ci --no-audit --no-fund
npm run build
chown -R flume:flume .next

echo "== services"
install -m 644 "$STAGE/flume-web.service" "$STAGE/flume-arena.service" /etc/systemd/system/
systemctl daemon-reload
systemctl enable -q flume-web flume-arena
systemctl restart flume-web flume-arena
sed "s/flume.example.com/$DOMAIN/" "$STAGE/Caddyfile" > /etc/caddy/Caddyfile
systemctl reload caddy 2>/dev/null || systemctl restart caddy

for _ in $(seq 30); do curl -fsS -o /dev/null http://127.0.0.1:3000/ && break; sleep 1; done
curl -fsS -o /dev/null http://127.0.0.1:3000/ || { journalctl -u flume-web -n 40 --no-pager; exit 1; }
sleep 2
systemctl is-active -q flume-arena || { journalctl -u flume-arena -n 40 --no-pager; exit 1; }
echo "Live: https://$DOMAIN (the first HTTPS certificate can take a minute)."
echo "Logs: journalctl -u flume-web -f   journalctl -u flume-arena -f"
