# 06. API & Client Integration Specification — Flume

All backend endpoints are implemented via **Next.js App Router (`apps/web/app/api/**`)** and the persistent **HFT Arena Worker (`workers/hft-arena`)**.

---

## 1. REST & SSE Endpoints Overview

| Method | Endpoint | Cluster | Rate Limit | Purpose |
|---|---|---|---|---|
| `POST` | `/api/world-verify` | Mainnet / Devnet | 5 req / min / IP | Verify World ID ZK proof & return Ed25519 signed attestation. |
| `POST` | `/api/sandbox-verify` | **Devnet Only** | 10 req / min / IP | Issue Devnet test attestation for Judge Sandbox Mode. |
| `POST` | `/api/relayer/register` | Mainnet / Devnet | 3 req / day / IP | Build & partial-sign gasless `register_flume_pass` tx. |
| `GET` | `/api/markets` | Mainnet / Devnet | 60 req / min / IP | List active Flume pools with rescaled live prices & telemetry. |
| `GET` | `/api/markets/[pda]/quote` | Mainnet / Devnet | 120 req / min / IP | Compute exact `L_eff`-rescaled swap quote, `minOutput`, & lane fee breakdown. |
| `POST` | `/api/bot-arena/start` | **Devnet Only** | 1 run / 60s / IP | Trigger 30-second live adversarial HFT attack session. |
| `GET` | `/api/bot-arena/stream` | **Devnet Only** | Open SSE | Stream real-time attack logs, Explorer links, & dual LP PnL series. |
| `GET` | `/api/stats/onchain` | Mainnet + Devnet | 30 req / min / IP | Reconciled on-chain metrics from `FlumeTelemetry` + Postgres. |

---

## 2. Detailed Endpoint Contracts

### 2.1 `POST /api/world-verify`
Verifies a World ID proof (Device or Orb) via World ID Cloud Verify v2 API and produces a 60-second Ed25519 attestation bound to the user's Solana wallet.

**Request Body:**
```json
{
  "cluster": "mainnet-beta",
  "walletPubkey": "7xK9...3mPq",
  "proof": {
    "merkle_root": "0x1a2b...",
    "nullifier_hash": "0x9f8e...",
    "proof": "0x4c5d...",
    "verification_level": "device"
  }
}
```
**Validation Rules:**
1. Verify `walletPubkey` is a valid Base58 Solana `PublicKey`.
2. Call `POST https://developer.worldcoin.org/api/v2/verify/${NEXT_PUBLIC_WLD_APP_ID}` with `{ ...proof, action: "flume-trade", signal_hash: hashToField(walletPubkey) }`.
3. Construct binary attestation message:
   `Buffer.concat([Buffer.from("FLUME_REG_V1"), wallet.toBuffer(), nullifier32Bytes, expiryLeI64])`.
4. Sign using `tweetnacl.sign.detached(message, VERIFIER_ED25519_SECRET_KEY)`.

**Response (`200 OK`):**
```json
{
  "ok": true,
  "nullifierHashHex": "9f8e...01ab",
  "expiryTs": 1796281260,
  "messageBase64": "RkxVTUVfUkVHX1Yx...",
  "signatureBase64": "k8Lm2..."
}
```
**Error Codes:** `400 INVALID_WALLET`, `401 WORLD_ID_VERIFICATION_FAILED`, `409 NULLIFIER_ALREADY_REGISTERED`, `429 RATE_LIMITED`.

---

### 2.2 `POST /api/relayer/register`
Constructs and partially signs a gasless `register_flume_pass` Versioned Transaction (`v0`) where the backend relayer covers the ~0.0016 SOL `FlumePass` PDA rent and transaction fee.

**Request Body:**
```json
{
  "cluster": "mainnet-beta",
  "walletPubkey": "7xK9...3mPq",
  "flumeConfigPda": "4rT2...9xLk",
  "nullifierHashHex": "9f8e...01ab",
  "expiryTs": 1796281260,
  "messageBase64": "RkxVTUVfUkVHX1Yx...",
  "signatureBase64": "k8Lm2..."
}
```
**Server Security Checks:**
1. Re-verify Ed25519 signature locally against `VERIFIER_PUBKEY` (ensures caller cannot forge payload).
2. Confirm `FlumePass` PDA does not already exist on-chain.
3. Build tx with ONLY two instructions:
   - `Ix 0`: `Ed25519Program.createInstructionWithPublicKey({ publicKey, message, signature })`
   - `Ix 1`: `flumeProgram.methods.registerFlumePass(nullifierBytes, new BN(expiryTs))` with `payer = relayer.publicKey`, `trader = walletPubkey`.
4. Relayer partially signs `tx` and returns serialized Base64 transaction. User signs with Solflare and broadcasts via OrbitFlare RPC.

**Response (`200 OK`):**
```json
{
  "ok": true,
  "serializedTxBase64": "AQAAAA...",
  "flumePassPda": "9mQ1...2vNp",
  "estimatedUserCostSol": 0
}
```

---

### 2.3 `GET /api/markets/[pda]/quote`
Computes exact rescaled swap output using `L_eff(now) / L_eff(lastAccrualTs)` and full fee comparison between Flume and Public Channel.

**Query Params:** `direction=usdcToYes&amountInMicro=50000000&cluster=mainnet-beta&isVerifiedHuman=true`

**Response (`200 OK`):**
```json
{
  "marketPda": "3kP8...7wMz",
  "yesPriceBps": 5420,
  "lEffNow": 1824.51,
  "amountInMicro": "50000000",
  "flumeVerified": {
    "eligible": true,
    "effectiveFeeBps": 0,
    "baseRebateMicro": "500000",
    "boostRebateMicro": "500000",
    "expectedOutMicro": "90412000",
    "minOutputMicro": "89507880",
    "surplusAvailable": true
  },
  "publicChannel": {
    "predictFeeBps": 200,
    "routerSurchargeBps": 65,
    "totalFeeBps": 265,
    "worsensSkew": false,
    "expectedOutMicro": "88015000",
    "minOutputMicro": "87134850"
  },
  "humanSavingsUsdc": 1.325
}
```

---

### 2.4 `POST /api/bot-arena/start` & `GET /api/bot-arena/stream?runId=<uuid>`
Triggers and streams a live 30-second adversarial HFT attack on Solana Devnet.

**Start Response (`202 Accepted`):**
```json
{
  "runId": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
  "cluster": "devnet",
  "controlPoolPda": "A1b2...C3d4",
  "protectedPoolPda": "E5f6...G7h8",
  "durationSecs": 30
}
```

**SSE Stream Events (`text/event-stream`):**
```json
// event: tick
{
  "ts": 1796281305000,
  "step": 4,
  "action": "BYPASS_BOT_CAPTURED",
  "pool": "PROTECTED",
  "txSignature": "5xYz...9aBc",
  "solscanUrl": "https://solscan.io/tx/5xYz...9aBc?cluster=devnet",
  "controlLpPnlUsdc": -8.42,
  "protectedLpPnlUsdc": +2.15,
  "lpShieldUsdc": 11.40,
  "message": "[CAPTURED] Direct bypass bot taxed 2.00% -> $3.20 routed to LP Shield"
}

// event: tick (Sybil rejection example)
{
  "ts": 1796281312000,
  "step": 6,
  "action": "SYBIL_BLOCKED",
  "pool": "PROTECTED",
  "errorCode": 6003,
  "errorName": "NullifierCooldownActive",
  "message": "[BLOCKED] Multi-wallet Sybil Wallet #2 rejected on-chain (Error 6003: NullifierCooldownActive)"
}
```

---

## 3. Critical Client-Side Solana Helpers (`apps/web/lib/solana.ts`)

### 3.1 Instant Human Auto-Detection on Wallet Connect (`memcmp` at Offset 40)
```typescript
import { Connection, PublicKey } from "@solana/web3.js";

export async function findFlumePassForWallet(
  connection: Connection,
  flumeProgramId: PublicKey,
  walletPubkey: PublicKey
): Promise<{ pda: PublicKey; data: Buffer } | null> {
  const accounts = await connection.getProgramAccounts(flumeProgramId, {
    filters: [
      { dataSize: 165 }, // Exact FlumePass size (8 + 157)
      { memcmp: { offset: 40, bytes: walletPubkey.toBase58() } },
    ],
  });
  if (accounts.length === 0) return null;
  return { pda: accounts[0].pubkey, data: accounts[0].account.data };
}
```

### 3.2 Mandatory Versioned Transaction (`v0`) + ALT + `1.4M CU` + 3 Idempotent ATAs
```typescript
import {
  ComputeBudgetProgram,
  Connection,
  PublicKey,
  TransactionInstruction,
  TransactionMessage,
  VersionedTransaction,
} from "@solana/web3.js";
import {
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";

export async function buildSwapVersionedTx(params: {
  connection: Connection;
  payer: PublicKey;
  usdcMint: PublicKey;
  yesMint: PublicKey;
  noMint: PublicKey;
  swapIx: TransactionInstruction;
  altAddress: PublicKey;
  priorityMicroLamports?: number;
}): Promise<VersionedTransaction> {
  const { connection, payer, usdcMint, yesMint, noMint, swapIx, altAddress } = params;

  // 1. Heavy CU Budget (MANDATORY for PREDICT Gaussian math)
  const cuLimitIx = ComputeBudgetProgram.setComputeUnitLimit({ units: 1_400_000 });
  const cuPriceIx = ComputeBudgetProgram.setComputeUnitPrice({
    microLamports: params.priorityMicroLamports ?? 50_000,
  });

  // 2. Ensure ALL 3 user ATAs exist (prevents PREDICT AccountNotInitialized 3012)
  const usdcAta = getAssociatedTokenAddressSync(usdcMint, payer);
  const yesAta = getAssociatedTokenAddressSync(yesMint, payer);
  const noAta = getAssociatedTokenAddressSync(noMint, payer);

  const ataIxs = [
    createAssociatedTokenAccountIdempotentInstruction(payer, usdcAta, payer, usdcMint),
    createAssociatedTokenAccountIdempotentInstruction(payer, yesAta, payer, yesMint),
    createAssociatedTokenAccountIdempotentInstruction(payer, noAta, payer, noMint),
  ];

  // 3. Compile Versioned Tx v0 with ALT (stays well under 1,232-byte cap)
  const [{ blockhash }, altResult] = await Promise.all([
    connection.getLatestBlockhash("confirmed"),
    connection.getAddressLookupTable(altAddress),
  ]);
  if (!altResult.value) throw new Error("Address Lookup Table not found");

  const msgV0 = new TransactionMessage({
    payerKey: payer,
    recentBlockhash: blockhash,
    instructions: [cuLimitIx, cuPriceIx, ...ataIxs, swapIx],
  }).compileToV0Message([altResult.value]);

  return new VersionedTransaction(msgV0);
}
```
