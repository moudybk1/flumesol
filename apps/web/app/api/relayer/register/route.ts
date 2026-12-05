/**
 * POST /api/relayer/register
 * Builds the gasless `register_flume_pass` transaction: the relayer is the fee
 * payer and funds the pass's rent, so a first-time trader pays 0 SOL. The
 * relayer signs exactly two instructions, the Ed25519 check and the
 * registration, and only for an attestation our own verifier issued.
 */
import { Ed25519Program, LAMPORTS_PER_SOL, TransactionMessage, VersionedTransaction } from "@solana/web3.js";
import nacl from "tweetnacl";
import { isCluster } from "@/lib/config";
import { FLUME_CONFIG_SIZE, decodeFlumeConfig, flumePassPda } from "@/lib/flume/accounts";
import { registerFlumePassIx, registrationMessage } from "@/lib/flume/program";
import { NotConfigured, connectionFor, flumeProgramFor } from "@/lib/server/chain";
import { clientIp, fail, limited, ok, rateLimit, readJson, recall, remember } from "@/lib/server/http";
import { hexToBytes32, parsePubkey, relayerFor, verifierFor } from "@/lib/server/keys";

/** Below this the relayer stops signing and the client offers self-pay. */
const MIN_RELAYER_LAMPORTS = 0.01 * LAMPORTS_PER_SOL;

const paused = (why: string) => fail(503, "RELAYER_PAUSED", why);

const DAY_MS = 86_400_000;

export async function POST(req: Request) {
  // Checked here, counted only once a transaction is signed: a request that
  // fails validation or hits an RPC error does not use up one of the three.
  const ipLimitKey = `relayer:${clientIp(req)}`;
  const wait = rateLimit(ipLimitKey, 3, DAY_MS, false);
  if (wait) return limited(wait);

  const body = await readJson(req);
  const cluster = body?.cluster;
  if (!isCluster(cluster)) return fail(400, "INVALID_CLUSTER", "cluster must be mainnet-beta or devnet.");
  const wallet = parsePubkey(body?.walletPubkey);
  const flumeConfig = parsePubkey(body?.flumeConfigPda);
  const nullifier = hexToBytes32(body?.nullifierHashHex);
  const expiryTs = Number(body?.expiryTs);
  if (!wallet) return fail(400, "INVALID_WALLET", "walletPubkey is not a valid Solana address.");
  if (!flumeConfig) return fail(400, "INVALID_CONFIG", "flumeConfigPda is not a valid address.");
  if (!nullifier || !Number.isSafeInteger(expiryTs)) {
    return fail(400, "INVALID_ATTESTATION", "nullifierHashHex or expiryTs is malformed.");
  }
  if (typeof body?.messageBase64 !== "string" || typeof body?.signatureBase64 !== "string") {
    return fail(400, "INVALID_ATTESTATION", "messageBase64 and signatureBase64 are required.");
  }

  const verifier = verifierFor(cluster);
  const relayer = relayerFor(cluster);
  if (!verifier) return fail(503, "NOT_CONFIGURED", "The verifier key is not set on this deployment.");
  if (!relayer) return paused("No relayer key is configured for this cluster.");

  // Rebuild the message ourselves: the caller's copy only has to match it.
  const message = registrationMessage(wallet, nullifier, expiryTs);
  const signature = Buffer.from(body.signatureBase64, "base64");
  const claimed = Buffer.from(body.messageBase64, "base64");
  if (
    signature.length !== 64 ||
    !claimed.equals(message) ||
    !nacl.sign.detached.verify(message, signature, verifier.publicKey.toBytes())
  ) {
    return fail(401, "INVALID_ATTESTATION", "The attestation was not issued by this deployment's verifier.");
  }
  if (expiryTs <= Math.floor(Date.now() / 1000)) {
    return fail(401, "ATTESTATION_EXPIRED", "The attestation has expired. Verify again.");
  }
  // One signed transaction per attestation: asking again returns the same one,
  // so copies sent side by side share a signature and the relayer pays once.
  const attestationKey = `relayer:${cluster}:${message.toString("hex")}`;
  const previous = recall(attestationKey);
  if (previous) return ok(previous);

  try {
    const conn = connectionFor(cluster);
    const program = flumeProgramFor(cluster);
    const passPda = flumePassPda(program, nullifier);
    const [[pass, config, relayerAccount], latest] = await Promise.all([
      conn.getMultipleAccountsInfo([passPda, flumeConfig, relayer.publicKey], "confirmed"),
      conn.getLatestBlockhash("confirmed"),
    ]);
    if (pass) {
      return fail(409, "NULLIFIER_ALREADY_REGISTERED", "This World ID already has a Flume Pass bound to a wallet.");
    }
    if (!config || !config.owner.equals(program) || config.data.length !== FLUME_CONFIG_SIZE) {
      return fail(400, "INVALID_CONFIG", "flumeConfigPda is not a FlumeConfig account of this program.");
    }
    if (!Buffer.from(decodeFlumeConfig(config.data).verifierPubkey).equals(verifier.publicKey.toBuffer())) {
      return fail(
        409,
        "VERIFIER_MISMATCH",
        "This market was created with a different verifier key than the one this deployment signs with.",
      );
    }
    if ((relayerAccount?.lamports ?? 0) < MIN_RELAYER_LAMPORTS) {
      return paused("The relayer is out of SOL. You can still register by paying the rent yourself.");
    }

    const tx = new VersionedTransaction(
      new TransactionMessage({
        payerKey: relayer.publicKey,
        recentBlockhash: latest.blockhash,
        instructions: [
          Ed25519Program.createInstructionWithPublicKey({
            publicKey: verifier.publicKey.toBytes(),
            message,
            signature,
          }),
          registerFlumePassIx({
            program,
            payer: relayer.publicKey,
            trader: wallet,
            flumeConfig,
            nullifier,
            expiryTs,
          }),
        ],
      }).compileToV0Message(),
    );
    tx.sign([relayer]);
    const response = {
      ok: true,
      serializedTxBase64: Buffer.from(tx.serialize()).toString("base64"),
      flumePassPda: passPda.toBase58(),
      blockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight,
      estimatedUserCostSol: 0,
    };
    remember(attestationKey, expiryTs, response);
    rateLimit(ipLimitKey, 3, DAY_MS);
    return ok(response);
  } catch (e) {
    if (e instanceof NotConfigured) return fail(503, "NOT_CONFIGURED", e.message, { missing: e.missing });
    return fail(502, "RPC_ERROR", "Could not reach the Solana RPC to build the registration.");
  }
}
