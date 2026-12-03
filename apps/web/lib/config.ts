/**
 * Public (browser-safe) configuration. Everything here comes from
 * NEXT_PUBLIC_* variables; secrets live in `lib/server/` only.
 *
 * A cluster is "ready" once it has an RPC URL and a deployed Flume program id.
 * Until then the app runs its local simulation and says so on every screen.
 */

export type Cluster = "mainnet-beta" | "devnet";
export const CLUSTERS: readonly Cluster[] = ["mainnet-beta", "devnet"];

const PUBKEY_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const pubkey = (v: string | undefined) => (v && PUBKEY_RE.test(v.trim()) ? v.trim() : null);
/** Rejects blanks and the `.env.example` placeholders. */
const endpoint = (v: string | undefined) =>
  v && /^https?:\/\/[^\s]+$/.test(v.trim()) && !/YOUR_KEY/i.test(v) ? v.trim() : null;

/** PREDICT pm-AMM: the same program id on devnet and mainnet-beta. */
export const PREDICT_PROGRAM_ID =
  pubkey(process.env.NEXT_PUBLIC_PREDICT_PROGRAM_ID) ?? "GV1FMGHRYBjQLaghE5fnGuYCuCcpdt3GD5xEX3TwN16y";
/** Receives PREDICT's half of every swap fee. */
export const PREDICT_DAO = "4qXyczAr5DuBVaHUwmZT5Xt6hgQ6RwqBYcFGtrv8QEph";

export interface ClusterConfig {
  cluster: Cluster;
  label: string;
  rpc: string | null;
  flumeProgramId: string | null;
  /** Address Lookup Table for swap transactions. Optional; used when set. */
  altAddress: string | null;
  usdcMint: string;
  /** Names of the env variables still needed before this cluster can go live. */
  missing: string[];
  ready: boolean;
}

function build(
  cluster: Cluster,
  label: string,
  vars: { rpc: [string, string | undefined]; program: [string, string | undefined] },
  alt: string | undefined,
  usdcMint: string,
): ClusterConfig {
  const rpc = endpoint(vars.rpc[1]);
  const flumeProgramId = pubkey(vars.program[1]);
  const missing = [...(rpc ? [] : [vars.rpc[0]]), ...(flumeProgramId ? [] : [vars.program[0]])];
  return {
    cluster,
    label,
    rpc,
    flumeProgramId,
    altAddress: pubkey(alt),
    usdcMint,
    missing,
    ready: missing.length === 0,
  };
}

// NEXT_PUBLIC_* must be read with literal property access to be inlined.
const CONFIGS: Record<Cluster, ClusterConfig> = {
  "mainnet-beta": build(
    "mainnet-beta",
    "Mainnet",
    {
      rpc: ["NEXT_PUBLIC_ORBITFLARE_MAINNET_RPC", process.env.NEXT_PUBLIC_ORBITFLARE_MAINNET_RPC],
      program: ["NEXT_PUBLIC_FLUME_MAINNET_PROGRAM_ID", process.env.NEXT_PUBLIC_FLUME_MAINNET_PROGRAM_ID],
    },
    process.env.NEXT_PUBLIC_MAINNET_ALT_ADDRESS,
    pubkey(process.env.NEXT_PUBLIC_MAINNET_USDC_MINT) ?? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
  ),
  devnet: build(
    "devnet",
    "Devnet",
    {
      rpc: ["NEXT_PUBLIC_ORBITFLARE_DEVNET_RPC", process.env.NEXT_PUBLIC_ORBITFLARE_DEVNET_RPC],
      program: ["NEXT_PUBLIC_FLUME_DEVNET_PROGRAM_ID", process.env.NEXT_PUBLIC_FLUME_DEVNET_PROGRAM_ID],
    },
    process.env.NEXT_PUBLIC_DEVNET_ALT_ADDRESS,
    pubkey(process.env.NEXT_PUBLIC_DEVNET_USDC_MINT) ?? "3WQ8hCqTNwjrh8WzE2XyoZoUrd1miPcwWfMkmFPUMEWZ",
  ),
};

export const clusterConfig = (cluster: Cluster) => CONFIGS[cluster];
export const isCluster = (v: unknown): v is Cluster => v === "mainnet-beta" || v === "devnet";
/** The cluster to open on: the first one that is configured, mainnet first. */
export const DEFAULT_CLUSTER: Cluster =
  CLUSTERS.find((c) => CONFIGS[c].ready) ?? "mainnet-beta";

const appId = process.env.NEXT_PUBLIC_WLD_APP_ID?.trim();
/** World ID app. `ready` is false while the placeholder id is still in place. */
export const WORLD_ID = {
  appId: appId ?? "",
  action: process.env.NEXT_PUBLIC_WLD_ACTION?.trim() || "flume-trade",
  ready: Boolean(appId && /^app_[A-Za-z0-9]+$/.test(appId) && !/^app_x+$/i.test(appId)),
};

const solscanSuffix = (cluster: Cluster) => (cluster === "devnet" ? "?cluster=devnet" : "");
export const solscanTx = (signature: string, cluster: Cluster) =>
  `https://solscan.io/tx/${signature}${solscanSuffix(cluster)}`;
export const solscanAccount = (address: string, cluster: Cluster) =>
  `https://solscan.io/account/${address}${solscanSuffix(cluster)}`;
