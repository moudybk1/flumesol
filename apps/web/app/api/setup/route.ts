/**
 * GET /api/setup
 * Which server-side variables this deployment has, for the checklist on
 * /stats. Reports presence by name and nothing else: a value never leaves the
 * server, and a key that is present but unusable counts as missing.
 */
import { connection } from "next/server";
import { arenaWorker } from "@/lib/server/arena";
import { clientIp, limited, ok, rateLimit } from "@/lib/server/http";
import { relayerFor, sandboxVerifier, verifierFor } from "@/lib/server/keys";
import type { SetupStatus } from "@/lib/types";

const present = (name: string) => Boolean(process.env[name]?.trim());

export async function GET(req: Request) {
  await connection();
  const wait = rateLimit(`setup:${clientIp(req)}`, 30, 60_000);
  if (wait) return limited(wait);
  return ok({
    ok: true,
    set: {
      WLD_RP_ID: present("WLD_RP_ID"),
      WLD_RP_SIGNING_KEY: present("WLD_RP_SIGNING_KEY"),
      VERIFIER_ED25519_SECRET_KEY: Boolean(verifierFor("mainnet-beta")),
      DEVNET_SANDBOX_VERIFIER_SECRET_KEY: Boolean(sandboxVerifier()),
      MAINNET_RELAYER_SECRET_KEY: Boolean(relayerFor("mainnet-beta")),
      DEVNET_RELAYER_SECRET_KEY: Boolean(relayerFor("devnet")),
      ARENA_WORKER_URL: Boolean(arenaWorker()),
    },
  } satisfies SetupStatus);
}
