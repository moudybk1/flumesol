/** Shapes shared by the API routes, the live client and the local simulation. */
import type { Cluster } from "./config.ts";
import type { PoolInput } from "./pmamm.ts";
import type { RouterConfig, TelemetryState } from "./flume/fees.ts";

/** Router state for a Flume-wrapped market. */
export interface RouterView {
  flumeConfig: string;
  authoritySigner: string;
  telemetryPda: string;
  creatorUsdc: string;
  /** Ed25519 key whose attestations `register_flume_pass` accepts, base58. */
  verifierPubkey: string;
  config: RouterConfig;
  telemetry: TelemetryState;
  /** Creator fees in the vault that `sync_external_fees` has not booked yet. */
  pendingBypass: number;
}

export interface MarketView {
  pda: string;
  name: string;
  cluster: Cluster;
  /** True when the market exists only in the local simulation. */
  simulated: boolean;
  pool: PoolInput;
  /** Total LP shares as a float; only ever used in ratios. */
  totalLpShares: number;
  collateralMint: string;
  yesMint: string;
  noMint: string;
  marketVault: string;
  /** null on a plain PREDICT pool with no router in front of it. */
  router: RouterView | null;
}

export interface MarketsResponse {
  cluster: Cluster;
  slot: number;
  /** Server clock when the accounts were read, ms. */
  fetchedAt: number;
  markets: MarketView[];
}

export interface ApiError {
  ok: false;
  error: string;
  message: string;
  /** Env variable names still to be set, when the error is NOT_CONFIGURED. */
  missing?: string[];
}

/** What `/api/world-verify` and `/api/sandbox-verify` return. */
export interface Attestation {
  ok: true;
  nullifierHashHex: string;
  expiryTs: number;
  messageBase64: string;
  signatureBase64: string;
  verifierPubkey: string;
}

/** Router counters summed over a set of markets. All amounts are micro-USDC. */
export interface RouterTotals {
  humanVolume: number;
  publicVolume: number;
  humanTxCount: number;
  publicTxCount: number;
  bypassFeesCaptured: number;
  humanRebatesPaid: number;
  lpShieldPool: number;
  humanRebateSurplus: number;
}

export function routerTotals(markets: MarketView[]): RouterTotals {
  const sum = (pick: (r: RouterView) => number) => markets.reduce((acc, m) => acc + (m.router ? pick(m.router) : 0), 0);
  return {
    humanVolume: sum((r) => r.telemetry.humanVolume),
    publicVolume: sum((r) => r.telemetry.publicVolume),
    humanTxCount: sum((r) => r.telemetry.humanTxCount),
    publicTxCount: sum((r) => r.telemetry.publicTxCount),
    bypassFeesCaptured: sum((r) => r.telemetry.bypassFeesCaptured),
    humanRebatesPaid: sum((r) => r.telemetry.humanRebatesPaid),
    lpShieldPool: sum((r) => r.config.lpShieldPool),
    humanRebateSurplus: sum((r) => r.config.humanRebateSurplus),
  };
}

export interface ClusterStats extends RouterTotals {
  cluster: Cluster;
  ready: boolean;
  flumeProgramId: string | null;
  slot: number | null;
  /** FlumePass accounts owned by the program. */
  verifiedHumans: number;
  markets: MarketView[];
  error?: string;
}

export interface OnchainStats {
  ok: true;
  /** Every cluster read answered. Not a reconciliation: there is no indexer. */
  allReadsSucceeded: boolean;
  readAt: number;
  clusters: ClusterStats[];
}

/** `/api/setup`: which server-side variables are present, by name. Never their values. */
export interface SetupStatus {
  ok: true;
  set: Record<string, boolean>;
}
