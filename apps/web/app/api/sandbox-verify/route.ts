/**
 * POST /api/sandbox-verify (devnet only)
 * Judge Sandbox: issues an attestation without a World ID proof, so a judge
 * without World App can register a devnet pass and hit the on-chain limits.
 * The nullifier is derived from the wallet, so one wallet gets one sandbox pass.
 */
import { createHash } from "node:crypto";
import { flumePassPda } from "@/lib/flume/accounts";
import { NotConfigured, connectionFor, flumeProgramFor } from "@/lib/server/chain";
import { clientIp, fail, limited, ok, rateLimit, readJson } from "@/lib/server/http";
import { attest, parsePubkey, sandboxVerifier } from "@/lib/server/keys";

export async function POST(req: Request) {
  const wait = rateLimit(`sandbox:${clientIp(req)}`, 10, 60_000);
  if (wait) return limited(wait);

  const body = await readJson(req);
  if (body?.cluster !== undefined && body.cluster !== "devnet") {
    return fail(403, "DEVNET_ONLY", "The sandbox verifier only signs for devnet.");
  }
  const wallet = parsePubkey(body?.walletPubkey);
  if (!wallet) return fail(400, "INVALID_WALLET", "walletPubkey is not a valid Solana address.");

  const verifier = sandboxVerifier();
  if (!verifier) {
    return fail(503, "NOT_CONFIGURED", "The devnet sandbox needs its own verifier key, different from the mainnet one.", {
      missing: ["DEVNET_SANDBOX_VERIFIER_SECRET_KEY"],
    });
  }

  const nullifier = Uint8Array.from(
    createHash("sha256").update("FLUME_SANDBOX_V1").update(wallet.toBuffer()).digest(),
  );
  try {
    const pass = await connectionFor("devnet").getAccountInfo(flumePassPda(flumeProgramFor("devnet"), nullifier));
    if (pass) return fail(409, "NULLIFIER_ALREADY_REGISTERED", "This wallet already has a devnet sandbox pass.");
  } catch (e) {
    if (e instanceof NotConfigured) return fail(503, "NOT_CONFIGURED", e.message, { missing: e.missing });
    return fail(502, "RPC_ERROR", "Could not reach the devnet RPC.");
  }
  return ok(attest(verifier, wallet, nullifier));
}
