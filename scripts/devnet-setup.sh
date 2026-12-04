#!/usr/bin/env bash
# Deploy flume_router to devnet and set up everything the app and the arena need.
#
#   scripts/devnet-setup.sh
#
# Needs: the Solana CLI, Node 22.18+, `npm install` in apps/web, `anchor build`
# already run, and about 5 devnet SOL in .keys/admin.json (it becomes the program's
# upgrade authority and every market's admin). Test USDC comes from PREDICT's devnet
# faucet (1,000 a wallet a day; the markets take 985 of the admin's). Updates the keys
# it owns in apps/web/.env.local and writes .keys/arena.env. Safe to re-run: the
# deploy upgrades in place and each run creates markets with fresh ids.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"

RPC="${RPC_URL:-https://api.devnet.solana.com}"
MINT=3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ # PREDICT's devnet USDC
PROGRAM=$(solana-keygen pubkey target/deploy/flume_router-keypair.json)
ADMIN=.keys/admin.json
[ -d apps/web/node_modules ] || { echo "Run npm install in apps/web first."; exit 1; }
pk() { solana-keygen pubkey ".keys/$1.json"; }
key() { [ -f ".keys/$1.json" ] || solana-keygen new --no-bip39-passphrase --silent -o ".keys/$1.json" >/dev/null; }

# A deploy that failed halfway leaves its rent in a buffer; take it back first.
solana program close --buffers --keypair "$ADMIN" -u "$RPC" >/dev/null 2>&1 || true
need=4.5
have=$(solana balance "$(pk admin)" -u "$RPC" | awk '{print $1}')
awk "BEGIN{exit !($have < $need)}" && { echo "Admin $(pk admin) has $have SOL; send at least $need devnet SOL first (https://faucet.solana.com)."; exit 1; }

# Devnet-only keys. The sandbox verifier must never be the mainnet verifier.
for k in devnet-verifier-live devnet-relayer-live arena-bot-live arena-human-live lp; do key "$k"; done

echo "== deploy $PROGRAM"
solana program deploy target/deploy/flume_router.so --program-id target/deploy/flume_router-keypair.json \
  --upgrade-authority "$ADMIN" --keypair "$ADMIN" -u "$RPC" --with-compute-unit-price 10000

echo "== fund wallets: SOL from admin, USDC from PREDICT's faucet"
for k in devnet-relayer-live:0.3 arena-bot-live:0.15 arena-human-live:0.15 lp:0.1; do
  solana transfer "$(pk "${k%%:*}")" "${k##*:}" --allow-unfunded-recipient --keypair "$ADMIN" -u "$RPC" >/dev/null
done
for k in admin arena-bot-live arena-human-live lp; do
  node flume-master-pack/starter_configs/devnet_bootstrap.cjs "$(pk "$k")" >/dev/null || echo "faucet refused $k; top it up later"
done

usdc=$(spl-token balance $MINT --owner "$(pk admin)" -u "$RPC" 2>/dev/null || echo 0)
awk "BEGIN{exit !($usdc < 985)}" && { echo "Admin has $usdc test USDC; the markets need 985. The faucet refills daily: re-run then."; exit 1; }

echo "== markets"
export RPC_URL="$RPC" ADMIN_KEYPAIR="$ADMIN"
V=$(pk devnet-verifier-live)
NOW=$(date +%s)
BASE=$((7000000000 + NOW % 1000000 * 100)) # PREDICT market ids are global on a cluster
# Stops the whole setup on the first failed step, so the env files never point at a broken market.
admin() {
  local out
  out=$(node scripts/admin.ts "$@" 2>&1) || { echo "$out" | tail -8; echo "admin.ts $1 failed; fix it and re-run (new market ids)."; exit 1; }
  echo "$out" | grep -E "^sent" || true
}
day() { node -e 'console.log(new Date(process.argv[1] * 1000).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }))' "$1"; }
E1=$((NOW + 5 * 86400)) E2=$((NOW + 3 * 86400)) E3=$((NOW + 86400)) EA=$((NOW + 180 * 86400)) # arena pools: liquidity decays toward the end
admin create-market --market-id $((BASE + 1)) --end-ts $E1 --name "SOL closes above \$250 on $(day $E1)" --verifier "$V" --mint $MINT --initial-price-bps 4200
admin create-market --market-id $((BASE + 2)) --end-ts $E2 --name "BTC touches \$110,000 by $(day $E2)" --verifier "$V" --mint $MINT --initial-price-bps 3500
admin create-market --market-id $((BASE + 3)) --end-ts $E3 --name "ETH above \$4,000 on $(day $E3)" --verifier "$V" --mint $MINT --initial-price-bps 6100
admin create-market --market-id $((BASE + 11)) --end-ts $EA --name "Arena: Flume pool" --verifier "$V" --mint $MINT
admin create-control --market-id $((BASE + 10)) --end-ts $EA --name "Arena: control pool" --mint $MINT
for i in 1 2 3; do admin deposit --market-id $((BASE + i)) --amount 150; admin fund-surplus --market-id $((BASE + i)) --amount 10; done
admin deposit --market-id $((BASE + 10)) --amount 250
admin deposit --market-id $((BASE + 11)) --amount 250
admin fund-surplus --market-id $((BASE + 11)) --amount 5

echo "== apps/web/.env.local and .keys/arena.env"
SECRET=$(openssl rand -hex 32)
node -e '
const fs = require("fs");
const bs58 = require("./apps/web/node_modules/bs58").default ?? require("./apps/web/node_modules/bs58");
const k = (n) => bs58.encode(Uint8Array.from(JSON.parse(fs.readFileSync(`.keys/${n}.json`))));
const [rpc, program, mint, secret, control, flume] = process.argv.slice(1);
// Only these keys belong to this script; anything else already in .env.local (World ID, mainnet) stays.
const owned = {
  NEXT_PUBLIC_ORBITFLARE_DEVNET_RPC: rpc,
  NEXT_PUBLIC_FLUME_DEVNET_PROGRAM_ID: program,
  NEXT_PUBLIC_DEVNET_USDC_MINT: mint,
  NEXT_PUBLIC_PREDICT_PROGRAM_ID: "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y",
  DEVNET_SANDBOX_VERIFIER_SECRET_KEY: k("devnet-verifier-live"),
  DEVNET_RELAYER_SECRET_KEY: k("devnet-relayer-live"),
  ARENA_WORKER_URL: "http://127.0.0.1:8787",
  ARENA_INTERNAL_API_SECRET: secret,
};
const path = "apps/web/.env.local";
const kept = (fs.existsSync(path) ? fs.readFileSync(path, "utf8").split("\n") : ["# Mainnet stays a simulation until its values are set."])
  .filter((l) => l && !(l.split("=")[0] in owned));
const web = [...kept, ...Object.entries(owned).map(([key, v]) => `${key}=${v}`), ""];
const arena = [
  `RPC_URL=${rpc}`,
  `ARENA_INTERNAL_API_SECRET=${secret}`,
  "ARENA_BOT_KEYPAIR=.keys/arena-bot-live.json",
  "ARENA_HUMAN_KEYPAIR=.keys/arena-human-live.json",
  `DEVNET_SANDBOX_VERIFIER_SECRET_KEY=${k("devnet-verifier-live")}`,
  `DEVNET_CONTROL_MARKET_ID=${control}`,
  `DEVNET_PROTECTED_MARKET_ID=${flume}`,
  `FLUME_PROGRAM_ID=${program}`,
  "",
];
fs.writeFileSync(path, web.join("\n"), { mode: 0o600 });
fs.writeFileSync(".keys/arena.env", arena.join("\n"), { mode: 0o600 });
' "$RPC" "$PROGRAM" "$MINT" "$SECRET" $((BASE + 10)) $((BASE + 11))

cat <<EOF
Done. Program $PROGRAM on devnet; markets $((BASE + 1))-$((BASE + 3)), arena $((BASE + 10)) (control) and $((BASE + 11)) (Flume).
Run the arena worker:  set -a; . .keys/arena.env; set +a; node workers/hft-arena/worker.ts
Run the app:           cd apps/web && npm run dev
Check it end to end:   KEYS=live MINT=$MINT RPC_URL=$RPC node scripts/e2e-lifecycle.ts
For a faster RPC, put your OrbitFlare devnet URL in NEXT_PUBLIC_ORBITFLARE_DEVNET_RPC and RPC_URL.
EOF
