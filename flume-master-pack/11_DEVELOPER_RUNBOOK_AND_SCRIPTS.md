# 11. Developer Runbook & Troubleshooting Guide — Flume

---

## 1. Day 1 Environment Verification Checklist (Run First!)

```bash
# 1. Verify toolchain versions
rustc --version          # >= 1.79
solana --version         # >= 1.18.x / Agave 2.x
anchor --version         # >= 0.30.1
node -v                  # >= 20.x
pnpm -v                  # >= 9.x

# 2. Generate dedicated keypairs (NEVER commit these files!)
mkdir -p .keys
solana-keygen new -o .keys/admin.json --no-bip39-passphrase
solana-keygen new -o .keys/relayer.json --no-bip39-passphrase
solana-keygen new -o .keys/verifier_ed25519.json --no-bip39-passphrase
solana-keygen new -o .keys/hft_bot.json --no-bip39-passphrase
```

---

## 2. Step-by-Step Bootstrap Commands

```bash
# 1. Initialize workspace & install PREDICT SDK
mkdir -p flume/apps/web flume/workers/hft-arena flume/programs
cd flume
pnpm init
pnpm add @pm-amm/sdk @solana/web3.js@^1.98 @anchor-lang/core@^1.0 @solana/spl-token@^0.4 tweetnacl bs58

# 2. Extract exact PREDICT pm-AMM IDL discriminators, account orders, & struct offsets
node ../starter_configs/extract_predict_idl.cjs

# 3. Fund Devnet wallets (admin, relayer, hft_bot) using PREDICT Faucet (1,000 mUSDC + SOL each)
node ../starter_configs/devnet_bootstrap.cjs <ADMIN_PUBKEY>
node ../starter_configs/devnet_bootstrap.cjs <RELAYER_PUBKEY>
node ../starter_configs/devnet_bootstrap.cjs <HFT_BOT_PUBKEY>

# 4. Download PREDICT's exact fee-aware rescaling helper into frontend
curl -L https://predict-pm-amm.dev/helpers/pm-amm-helpers.ts -o apps/web/lib/pm-amm-helpers.ts
```

---

## 3. Known PREDICT pm-AMM & Solana Pitfalls (Instant Fixes)

| Error / Symptom | Root Cause | Exact Fix |
|---|---|---|
| **`AccountNotInitialized (3012)` on `swap`** | PREDICT `ix.swap` requires BOTH `yesAta` and `noAta` to exist for the user even when only buying YES (and `creatorUsdc` must exist for `authority_signer`). | Always prepend `createAssociatedTokenAccountIdempotentInstruction` for `usdcAta`, `yesAta`, and `noAta` in client tx builder, and init `creator_usdc` in `create_flume_market`. |
| **`SlippageExceeded (6007)` on `swap`** | `reserveYes`/`reserveNo` in `MarketAccount` are stale from `lastAccrualTs`, OR `estimateSwapOutput` ignored the 2% fee. | Rescale reserves by `L_eff(now) / L_eff(lastAccrualTs)` using `quoteSwap()` from `pm-amm-helpers.ts`, then apply 100 bps slippage buffer. |
| **`Exceeded CUs meter`** | Gaussian CDF/PDF math in PREDICT consumes >400k CU. | Always prepend `ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 })`. |
| **`Transfer: 'from' must not carry data`** | Passing a data-bearing PDA (`FlumeConfig`) as `authority` to PREDICT `initialize_market`. | Always pass the **0-byte `authority_signer` PDA** funded temporarily with 0.05 SOL from `admin`. |
| **`SyntaxError: Named export 'BN' not found`** | Running `@pm-amm/sdk` ESM build directly under raw Node.js (`@anchor-lang/core` is CJS). | Always use `.cjs` (`require(...)`) for Node worker scripts (`workers/hft-arena`) or run via `tsx`/Next.js bundler. |
| **`ReferenceError: Buffer is not defined` (Browser)** | Next.js client components missing Node `Buffer` polyfill required by `@solana/web3.js` / `@anchor-lang/core`. | Install `buffer` package and inject `globalThis.Buffer = Buffer` in root `WalletProvider.tsx`. |
| **`Transaction too large (>1232 bytes)`** | Too many raw 32-byte account pubkeys in swap + 3 ATA ixs. | Compile as `VersionedTransaction` (`v0`) referencing your cluster's Address Lookup Table (ALT). |
| **World ID `max_verifications_reached`** | Re-calling World ID verify on every trade. | Only verify World ID ONCE inside `register_flume_pass`; detect returning users via `memcmp` at offset 40 on `FlumePass`. |
| **HTTP `429 Too Many Requests` on Devnet** | Hitting public `api.devnet.solana.com`. | Switch ALL `Connection` instances (frontend, API, worker) to your **OrbitFlare Developer RPC & WS** URLs and batch reads via `getMultipleAccountsInfo`. |
