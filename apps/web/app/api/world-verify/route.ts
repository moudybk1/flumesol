/**
 * POST /api/world-verify
 * Checks a World ID proof with World's verify API, then signs a 60-second
 * Ed25519 attestation binding the proof's nullifier to the caller's wallet.
 * `register_flume_pass` accepts nothing else.
 */
import { hashSignal } from "@worldcoin/idkit-core/hashing";
import { WORLD_ID, isCluster } from "@/lib/config";
import { flumePassPda } from "@/lib/flume/accounts";
import { NotConfigured, connectionFor, flumeProgramFor } from "@/lib/server/chain";
import { clientIp, fail, limited, ok, rateLimit, readJson } from "@/lib/server/http";
import { attest, parsePubkey, verifierFor, worldNullifierBytes } from "@/lib/server/keys";

const VERIFY_URL = "https://developer.worldcoin.org/api/v4/verify";

interface WorldResult {
  protocol_version?: string;
  action?: string;
  environment?: string;
  responses?: { nullifier?: unknown; signal_hash?: unknown }[];
}

export async function POST(req: Request) {
  const wait = rateLimit(`world:${clientIp(req)}`, 5, 60_000);
  if (wait) return limited(wait);

  const body = await readJson(req);
  const cluster = body?.cluster;
  const wallet = parsePubkey(body?.walletPubkey);
  const result = body?.result as WorldResult | undefined;
  if (!isCluster(cluster)) return fail(400, "INVALID_CLUSTER", "cluster must be mainnet-beta or devnet.");
  if (!wallet) return fail(400, "INVALID_WALLET", "walletPubkey is not a valid Solana address.");
  if (!result || typeof result !== "object") return fail(400, "INVALID_PROOF", "result is missing.");

  const rpId = process.env.WLD_RP_ID?.trim();
  const verifier = verifierFor(cluster);
  if (!WORLD_ID.ready || !rpId || !verifier) {
    return fail(503, "WORLD_ID_NOT_CONFIGURED", "World ID verification is not configured on this deployment.");
  }

  // One nullifier space only. Accepting 3.0 and 4.0 proofs side by side would
  // let one person hold two passes, so the widget asks for 3.0 and we insist.
  // Exactly one response: World's `success` covers the request as a whole, so
  // with several, the nullifier we sign might not be the one World checked.
  const responses = Array.isArray(result.responses) ? result.responses : [];
  const item = responses.length === 1 ? responses[0] : undefined;
  const nullifier = worldNullifierBytes(item?.nullifier);
  if (result.protocol_version !== "3.0" || result.action !== WORLD_ID.action || !nullifier) {
    return fail(401, "WORLD_ID_VERIFICATION_FAILED", "The proof is not a single World ID 3.0 proof for this action.");
  }
  // Staging and sandbox proofs come from World's simulator, which mints identities freely.
  if (cluster === "mainnet-beta" && result.environment !== "production") {
    return fail(401, "WORLD_ID_VERIFICATION_FAILED", "Mainnet accepts production World ID proofs only.");
  }
  // The proof must have been generated for THIS wallet (signal = wallet address).
  const signalHash = typeof item?.signal_hash === "string" ? item.signal_hash.toLowerCase() : null;
  if (signalHash !== hashSignal(wallet.toBase58()).toLowerCase()) {
    return fail(401, "WORLD_ID_VERIFICATION_FAILED", "The proof was generated for a different wallet.");
  }

  // Before asking World, so a person who already holds a pass, or a cluster
  // that is not set up, does not use up a verification.
  try {
    const pass = await connectionFor(cluster).getAccountInfo(flumePassPda(flumeProgramFor(cluster), nullifier));
    if (pass) {
      return fail(409, "NULLIFIER_ALREADY_REGISTERED", "This World ID already has a Flume Pass bound to a wallet.");
    }
  } catch (e) {
    if (e instanceof NotConfigured) return fail(503, "NOT_CONFIGURED", e.message, { missing: e.missing });
    return fail(502, "RPC_ERROR", "Could not reach the Solana RPC to check for an existing pass.");
  }

  let verified: { success?: boolean; detail?: string; code?: string };
  try {
    const res = await fetch(`${VERIFY_URL}/${rpId}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(result),
      signal: AbortSignal.timeout(15_000),
    });
    const parsed: unknown = await res.json().catch(() => null);
    verified = parsed && typeof parsed === "object" ? (parsed as typeof verified) : {};
    if (!res.ok) verified.success = false;
  } catch {
    return fail(502, "WORLD_ID_UNREACHABLE", "World's verification service did not respond. Try again.");
  }
  if (verified.success !== true) {
    const detail = typeof verified.detail === "string" ? verified.detail : "World rejected the proof.";
    return fail(401, "WORLD_ID_VERIFICATION_FAILED", detail);
  }

  return ok(attest(verifier, wallet, nullifier));
}
