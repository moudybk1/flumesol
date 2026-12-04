/**
 * Server-side reads. One `getProgramAccounts` finds every Flume-wrapped market,
 * then one batched `getMultipleAccountsInfo` reads each market, its telemetry
 * and its fee vault, so a page of markets costs three RPC calls however many
 * markets there are.
 */
import { Connection, PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddressSync } from "@solana/spl-token";
import { PmAmmClient } from "@pm-amm/sdk";
import { i80f48ToNumber } from "@pm-amm/sdk/math";
import { type Cluster, PREDICT_PROGRAM_ID, clusterConfig } from "../config.ts";
import {
  FLUME_CONFIG_SIZE,
  FLUME_PASS_SIZE,
  PASS_WALLET_OFFSET,
  authoritySignerPda,
  decodeFlumeConfig,
  decodeFlumePass,
  decodeTelemetry,
  telemetryPda,
  tokenAmount,
} from "../flume/accounts.ts";
import type { MarketView, MarketsResponse } from "../types.ts";

export class NotConfigured extends Error {
  readonly missing: string[];
  constructor(missing: string[]) {
    super(`Not configured: set ${missing.join(", ")}`);
    this.missing = missing;
  }
}

const connections = new Map<Cluster, Connection>();

/** RPC connection for a cluster. Throws NotConfigured until its env is filled in. */
export function connectionFor(cluster: Cluster): Connection {
  const cfg = clusterConfig(cluster);
  if (!cfg.rpc) throw new NotConfigured(cfg.missing);
  let c = connections.get(cluster);
  if (!c) {
    c = new Connection(cfg.rpc, "confirmed");
    connections.set(cluster, c);
  }
  return c;
}

export function flumeProgramFor(cluster: Cluster): PublicKey {
  const cfg = clusterConfig(cluster);
  if (!cfg.ready || !cfg.flumeProgramId) throw new NotConfigured(cfg.missing);
  return new PublicKey(cfg.flumeProgramId);
}

async function getMany(conn: Connection, keys: PublicKey[]) {
  const out = [];
  for (let i = 0; i < keys.length; i += 100) {
    out.push(...(await conn.getMultipleAccountsInfo(keys.slice(i, i + 100), "confirmed")));
  }
  return out;
}

/** PREDICT's `Market` layout comes from its own IDL, via the SDK's coder. */
function decodeMarket(conn: Connection, usdcMint: PublicKey, data: Buffer) {
  const client = PmAmmClient.readOnly(conn, new PublicKey(PREDICT_PROGRAM_ID), usdcMint);
  return client.program.coder.accounts.decode("market", data);
}

const marketName = (bytes: number[]) =>
  Buffer.from(bytes).toString("utf8").replace(/\0+$/, "").trim() || "Untitled market";

async function readMarkets(cluster: Cluster): Promise<MarketsResponse> {
  const cfg = clusterConfig(cluster);
  const conn = connectionFor(cluster);
  const program = flumeProgramFor(cluster);
  const usdcMint = new PublicKey(cfg.usdcMint);

  const [configs, slot] = await Promise.all([
    conn.getProgramAccounts(program, { commitment: "confirmed", filters: [{ dataSize: FLUME_CONFIG_SIZE }] }),
    conn.getSlot("confirmed"),
  ]);

  const rows = configs.map(({ pubkey, account }) => {
    const config = decodeFlumeConfig(account.data);
    const authority = authoritySignerPda(program, pubkey);
    return {
      configPda: pubkey,
      config,
      authority,
      telemetry: telemetryPda(program, config.market),
      creatorUsdc: getAssociatedTokenAddressSync(config.collateralMint, authority, true),
    };
  });
  const infos = await getMany(conn, rows.flatMap((r) => [r.config.market, r.telemetry, r.creatorUsdc]));

  const markets: MarketView[] = [];
  rows.forEach((r, i) => {
    const [marketInfo, telemetryInfo, vaultInfo] = infos.slice(i * 3, i * 3 + 3);
    // Skip anything that is not a live PREDICT market with router telemetry.
    if (!marketInfo || marketInfo.owner.toBase58() !== PREDICT_PROGRAM_ID || !telemetryInfo) return;
    const m = decodeMarket(conn, usdcMint, marketInfo.data);
    const { market: _market, ...telemetry } = decodeTelemetry(telemetryInfo.data);
    void _market;
    const { admin: _a, market: _m, collateralMint, verifierPubkey, ...config } = r.config;
    void _a;
    void _m;
    markets.push({
      pda: r.config.market.toBase58(),
      name: marketName(m.name),
      cluster,
      simulated: false,
      pool: {
        lZero: i80f48ToNumber(m.lZero),
        reserveYes: i80f48ToNumber(m.reserveYes),
        reserveNo: i80f48ToNumber(m.reserveNo),
        endTs: m.endTs.toNumber(),
        lastAccrualTs: m.lastAccrualTs.toNumber(),
        resolved: m.resolved,
        winningSide: m.winningSide,
      },
      totalLpShares: i80f48ToNumber(m.totalLpShares),
      collateralMint: collateralMint.toBase58(),
      yesMint: m.yesMint.toBase58(),
      noMint: m.noMint.toBase58(),
      marketVault: m.vault.toBase58(),
      router: {
        flumeConfig: r.configPda.toBase58(),
        authoritySigner: r.authority.toBase58(),
        telemetryPda: r.telemetry.toBase58(),
        creatorUsdc: r.creatorUsdc.toBase58(),
        verifierPubkey: new PublicKey(verifierPubkey).toBase58(),
        config,
        telemetry,
        pendingBypass: Math.max(0, tokenAmount(vaultInfo?.data) - config.trackedVaultBalance),
      },
    });
  });
  // Open markets first, soonest end first; ended ones after, most recent first.
  const nowSecs = Math.floor(Date.now() / 1000);
  const closed = (m: (typeof markets)[number]) => m.pool.resolved || m.pool.endTs <= nowSecs;
  markets.sort((a, b) => Number(closed(a)) - Number(closed(b)) || (closed(a) ? b.pool.endTs - a.pool.endTs : a.pool.endTs - b.pool.endTs));
  return { cluster, slot, fetchedAt: Date.now(), markets };
}

// ponytail: per-instance cache. It only has to absorb bursts of identical
// reads; move to a shared cache if many instances poll the same RPC key.
const CACHE_MS = 4000;
const cache = new Map<Cluster, { at: number; value: Promise<MarketsResponse> }>();

/** Markets for a cluster, cached for a few seconds so polling tabs share one read. `fresh` skips the cache (right after a trade). */
export function loadMarkets(cluster: Cluster, fresh = false): Promise<MarketsResponse> {
  const hit = cache.get(cluster);
  if (!fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.value;
  const value = readMarkets(cluster);
  cache.set(cluster, { at: Date.now(), value });
  value.catch(() => cache.delete(cluster));
  return value;
}

/** The FlumePass bound to a wallet: `memcmp` on `bound_wallet` at offset 40. */
export async function findPass(cluster: Cluster, wallet: PublicKey) {
  const accounts = await connectionFor(cluster).getProgramAccounts(flumeProgramFor(cluster), {
    commitment: "confirmed",
    filters: [{ dataSize: FLUME_PASS_SIZE }, { memcmp: { offset: PASS_WALLET_OFFSET, bytes: wallet.toBase58() } }],
  });
  return accounts.length ? decodeFlumePass(accounts[0].account.data) : null;
}

/** How many FlumePass accounts exist: one per verified human. */
export async function countPasses(cluster: Cluster): Promise<number> {
  const accounts = await connectionFor(cluster).getProgramAccounts(flumeProgramFor(cluster), {
    commitment: "confirmed",
    filters: [{ dataSize: FLUME_PASS_SIZE }],
    dataSlice: { offset: 0, length: 0 },
  });
  return accounts.length;
}
