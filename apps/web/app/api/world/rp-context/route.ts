/**
 * GET /api/world/rp-context
 * Signs a World ID request for this relying party. IDKit 4 will not open a
 * verification without it, and the signing key must never reach the browser.
 */
import { connection } from "next/server";
import { signRequest } from "@worldcoin/idkit-core/signing";
import { WORLD_ID } from "@/lib/config";
import { clientIp, fail, limited, ok, rateLimit } from "@/lib/server/http";

export async function GET(req: Request) {
  await connection();
  const wait = rateLimit(`rp:${clientIp(req)}`, 20, 60_000);
  if (wait) return limited(wait);

  const rpId = process.env.WLD_RP_ID?.trim();
  const signingKeyHex = process.env.WLD_RP_SIGNING_KEY?.trim();
  if (!WORLD_ID.ready || !rpId || !signingKeyHex) {
    return fail(503, "WORLD_ID_NOT_CONFIGURED", "World ID is not configured on this deployment.", {
      missing: [
        ...(WORLD_ID.ready ? [] : ["NEXT_PUBLIC_WLD_APP_ID"]),
        ...(rpId ? [] : ["WLD_RP_ID"]),
        ...(signingKeyHex ? [] : ["WLD_RP_SIGNING_KEY"]),
      ],
    });
  }
  const sig = signRequest({ action: WORLD_ID.action, signingKeyHex });
  return ok({
    ok: true,
    rpContext: {
      rp_id: rpId,
      nonce: sig.nonce,
      created_at: sig.createdAt,
      expires_at: sig.expiresAt,
      signature: sig.sig,
    },
  });
}
