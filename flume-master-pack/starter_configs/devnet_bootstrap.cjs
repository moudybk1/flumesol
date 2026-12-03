/**
 * Requests free Devnet test funds (1,000 mUSDC + Devnet SOL drip) from
 * PREDICT pm-AMM's official Devnet faucet.
 *
 * Usage: node devnet_bootstrap.cjs <BASE58_WALLET_PUBKEY>
 */
const wallet = process.argv[2];

if (!wallet) {
  console.error("Usage: node devnet_bootstrap.cjs <BASE58_WALLET_PUBKEY>");
  process.exit(1);
}

async function main() {
  console.log(`Requesting PREDICT Devnet Faucet for wallet: ${wallet}...`);
  const res = await fetch("https://pm-amm-devnet.vercel.app/api/faucet", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ wallet }),
  });

  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.error(`Faucet failed (${res.status}):`, body);
    process.exit(1);
  }

  console.log("Success! Devnet funds received:", body);
  if (body.signature) {
    console.log(`Explorer: https://solscan.io/tx/${body.signature}?cluster=devnet`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
