"use client";

import { createContext, use, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Connection, type PublicKey } from "@solana/web3.js";
import { WalletProvider, useWallet } from "@solana/wallet-adapter-react";
import type { Adapter, WalletError } from "@solana/wallet-adapter-base";
import { type Cluster, type ClusterConfig, DEFAULT_CLUSTER, clusterConfig } from "@/lib/config";
import type { PassState } from "@/lib/flume/fees";
import { TxError } from "@/lib/flume/tx";
import type { Direction } from "@/lib/pmamm";
import {
  type Balances,
  type ClaimStep,
  type LiveCtx,
  type LpView,
  type Phase,
  claim,
  fetchBalances,
  fetchLp,
  fetchPass,
  lpDeposit,
  registerPass,
  swap,
} from "@/lib/client/live";
import { useSim } from "@/lib/client/hooks";
import {
  type Lane,
  simClaimShield,
  simClaimWinnings,
  simDeposit,
  simSlot,
  simSwap,
} from "@/lib/sim/store";
import type { ApiError, Attestation, MarketView, MarketsResponse } from "@/lib/types";

export type { Lane };

export interface OrderInput {
  lane: Lane;
  dir: Direction;
  amountIn: number;
  minOutput: number;
  currentYesBps: number;
  /** What the preview showed; a live receipt reports these. */
  quotedOut: number;
  quotedFee: number;
  quotedRebate: number;
  /** Fee avoided against the Public Channel, micro-USDC. */
  saved: number;
  /** Devnet demo: skip the dry-run so a rejection lands on chain (see `run` in live.ts). */
  landRejected?: boolean;
}

export interface Receipt extends Pick<OrderInput, "lane" | "dir" | "amountIn" | "saved"> {
  id: number;
  /** Where the order went; the selected cluster may have changed since. */
  cluster: Cluster;
  at: number;
  marketName: string;
  out: number;
  fee: number;
  rebate: number;
  /** null for a simulated fill: there is no transaction to link to. */
  signature: string | null;
}

interface Flume {
  cluster: Cluster;
  setCluster: (c: Cluster) => void;
  cfg: ClusterConfig;
  /** "sim" until this cluster has an RPC URL and a Flume program id. */
  mode: "live" | "sim";
  connection: Connection | null;
  publicKey: PublicKey | null;
  /** null while loading. */
  markets: MarketView[] | null;
  marketsError: ApiError | null;
  /** Round trip of the last RPC ping, ms. */
  rpcMs: number | null;
  slotAt: (nowSecs: number) => number;
  /** undefined while looking, null when the wallet has none. */
  pass: PassState | null | undefined;
  passAddress: string | null;
  passError: boolean;
  /** Bumps whenever on-chain state should be read again. */
  nonce: number;
  refresh: () => void;
  walletError: string | null;
  walletMenu: boolean;
  setWalletMenu: (open: boolean) => void;
  receipts: Receipt[];
  order: (market: MarketView, o: OrderInput, onPhase?: (p: Phase) => void) => Promise<Receipt>;
  register: (market: MarketView, att: Attestation, selfPay: boolean, onPhase?: (p: Phase) => void) => Promise<string>;
  deposit: (market: MarketView, amount: number, onPhase?: (p: Phase) => void) => Promise<string | null>;
  claimStep: (
    market: MarketView,
    step: ClaimStep,
    winningTokens: number,
    onPhase?: (p: Phase) => void,
  ) => Promise<{ signature: string | null; amount: number | null }>;
}

const FlumeContext = createContext<Flume | null>(null);

export function useFlume(): Flume {
  const v = use(FlumeContext);
  if (!v) throw new Error("useFlume must be used inside <FlumeProvider>");
  return v;
}

// Wallets announce themselves through the Wallet Standard, so no adapters are bundled.
const NO_ADAPTERS: Adapter[] = [];
const POLL_MS = 15_000;

export function FlumeProvider({ children }: { children: React.ReactNode }) {
  const [walletError, setWalletError] = useState<string | null>(null);
  const onError = useCallback((e: WalletError) => setWalletError(e.message || e.name), []);
  const clearWalletError = useCallback(() => setWalletError(null), []);
  return (
    <WalletProvider wallets={NO_ADAPTERS} autoConnect onError={onError}>
      <Inner walletError={walletError} clearWalletError={clearWalletError}>
        {children}
      </Inner>
    </WalletProvider>
  );
}

function Inner({
  children,
  walletError,
  clearWalletError,
}: {
  children: React.ReactNode;
  walletError: string | null;
  clearWalletError: () => void;
}) {
  const [cluster, setCluster] = useState<Cluster>(DEFAULT_CLUSTER);
  const cfg = clusterConfig(cluster);
  const mode = cfg.ready ? "live" : "sim";
  const { publicKey: walletKey, signTransaction } = useWallet();
  // A connected wallet means nothing to the simulation; it trades from a test wallet.
  const publicKey = mode === "live" ? walletKey : null;
  const sim = useSim();

  const connection = useMemo(
    () => (cfg.ready && cfg.rpc ? new Connection(cfg.rpc, "confirmed") : null),
    [cfg.ready, cfg.rpc],
  );

  const [nonce, setNonce] = useState(0);
  const refresh = useCallback(() => setNonce((n) => n + 1), []);
  const [walletMenu, setWalletMenuState] = useState(false);
  const setWalletMenu = useCallback(
    (open: boolean) => {
      if (open) clearWalletError();
      setWalletMenuState(open);
    },
    [clearWalletError],
  );

  // Live markets: one request every 15 s while the tab is visible.
  const [feed, setFeed] = useState<{ data: MarketsResponse; receivedAt: number } | null>(null);
  const [feedError, setFeedError] = useState<{ cluster: Cluster; error: ApiError } | null>(null);
  const [rpcMs, setRpcMs] = useState<number | null>(null);
  useEffect(() => {
    if (mode !== "live") return;
    let alive = true;
    // After a transaction (`nonce` bumped) the first read skips the server's few-second cache.
    const load = async (fresh = false) => {
      if (document.hidden) return;
      try {
        const res = await fetch(`/api/markets?cluster=${cluster}${fresh ? "&fresh=1" : ""}`, { cache: "no-store" });
        const body = await res.json();
        if (!alive) return;
        if (res.ok) {
          setFeed({ data: body, receivedAt: Date.now() });
          setFeedError(null);
        } else setFeedError({ cluster, error: body });
      } catch {
        if (alive) {
          setFeedError({
            cluster,
            error: { ok: false, error: "NETWORK", message: "Could not reach the Flume API. Retrying." },
          });
        }
      }
      if (connection) {
        const t0 = performance.now();
        connection.getSlot("processed").then(
          () => alive && setRpcMs(Math.round(performance.now() - t0)),
          () => alive && setRpcMs(null),
        );
      }
    };
    const poll = () => load();
    load(nonce > 0);
    const id = setInterval(poll, POLL_MS);
    document.addEventListener("visibilitychange", poll);
    return () => {
      alive = false;
      clearInterval(id);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [mode, cluster, connection, nonce]);

  const liveFeed = feed && feed.data.cluster === cluster ? feed : null;
  const markets = mode === "sim" ? (sim?.markets ?? null) : (liveFeed?.data.markets ?? null);
  const marketsError = mode === "live" && feedError?.cluster === cluster ? feedError.error : null;

  // The slot was read at the server's `fetchedAt`, up to its 4 s cache before the
  // response arrived. Clamped to that window so a skewed client clock cannot run far off.
  const slotAt = useCallback(
    (nowSecs: number) => {
      if (!liveFeed) return simSlot(nowSecs);
      const readAt = Math.min(liveFeed.receivedAt, Math.max(liveFeed.data.fetchedAt, liveFeed.receivedAt - 4000));
      return liveFeed.data.slot + Math.max(0, Math.floor((nowSecs * 1000 - readAt) / 400));
    },
    [liveFeed],
  );

  // The wallet's FlumePass, found by memcmp on bound_wallet. No World ID re-scan on return.
  const passKey = publicKey ? `${cluster}:${publicKey.toBase58()}` : null;
  const [found, setFound] = useState<{
    key: string;
    value: Awaited<ReturnType<typeof fetchPass>>;
    error: boolean;
  } | null>(null);
  useEffect(() => {
    if (!passKey || !connection || !publicKey) return;
    let alive = true;
    fetchPass(connection, cfg, publicKey).then(
      (value) => alive && setFound({ key: passKey, value, error: false }),
      () => alive && setFound({ key: passKey, value: null, error: true }),
    );
    return () => {
      alive = false;
    };
  }, [passKey, connection, publicKey, cfg, nonce]);
  const livePass = found && found.key === passKey ? found : null;
  const pass: Flume["pass"] =
    mode === "sim" ? (sim ? sim.pass : undefined) : !publicKey ? null : livePass && !livePass.error ? (livePass.value?.pass ?? null) : undefined;
  const passAddress = livePass?.value?.address ?? null;

  const ctxFor = useCallback(
    (onPhase?: (p: Phase) => void): LiveCtx => {
      if (!connection) throw new TxError("Not configured", "This cluster has no RPC endpoint configured.");
      if (!publicKey) throw new TxError("Wallet not connected", "Connect a wallet to send this transaction.");
      if (!signTransaction) {
        throw new TxError("Wallet cannot sign", "This wallet does not support signing transactions. Try Solflare or Phantom.");
      }
      return { connection, cfg, wallet: publicKey, signTransaction, onPhase };
    },
    [connection, cfg, publicKey, signTransaction],
  );

  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const receiptId = useRef(0);

  const order = useCallback<Flume["order"]>(
    async (market, o, onPhase) => {
      const sentOn = cluster;
      let fill: Pick<Receipt, "out" | "fee" | "rebate" | "signature">;
      if (mode === "sim") {
        fill = { ...simSwap(market.pda, o.lane, o.dir, o.amountIn), signature: null };
      } else {
        const signature = await swap(ctxFor(onPhase), market, { ...o, flumePass: passAddress });
        fill = { out: o.quotedOut, fee: o.quotedFee, rebate: o.quotedRebate, signature };
        refresh();
      }
      const receipt: Receipt = {
        id: ++receiptId.current,
        cluster: sentOn,
        at: Date.now(),
        marketName: market.name,
        lane: o.lane,
        dir: o.dir,
        amountIn: o.amountIn,
        saved: o.saved,
        ...fill,
      };
      setReceipts((r) => [receipt, ...r].slice(0, 20));
      return receipt;
    },
    [mode, cluster, ctxFor, passAddress, refresh],
  );

  const register = useCallback<Flume["register"]>(
    async (market, att, selfPay, onPhase) => {
      const signature = await registerPass(ctxFor(onPhase), market, att, selfPay);
      refresh();
      return signature;
    },
    [ctxFor, refresh],
  );

  const deposit = useCallback<Flume["deposit"]>(
    async (market, amount, onPhase) => {
      if (mode === "sim") {
        simDeposit(market.pda, amount);
        return null;
      }
      const signature = await lpDeposit(ctxFor(onPhase), market, amount);
      refresh();
      return signature;
    },
    [mode, ctxFor, refresh],
  );

  const claimStep = useCallback<Flume["claimStep"]>(
    async (market, step, winningTokens, onPhase) => {
      if (mode === "sim") {
        if (step === "residuals") {
          throw new TxError("Not in the simulation", "PREDICT's residual accrual is not part of the local model.");
        }
        const amount = step === "winnings" ? simClaimWinnings(market.pda) : simClaimShield(market.pda);
        return { signature: null, amount };
      }
      const signature = await claim(ctxFor(onPhase), market, step, winningTokens);
      refresh();
      return { signature, amount: null };
    },
    [mode, ctxFor, refresh],
  );

  const value: Flume = {
    cluster,
    setCluster,
    cfg,
    mode,
    connection,
    publicKey,
    markets,
    marketsError,
    rpcMs: mode === "live" ? rpcMs : null,
    slotAt,
    pass,
    passAddress,
    passError: Boolean(livePass?.error),
    nonce,
    refresh,
    walletError,
    walletMenu,
    setWalletMenu,
    receipts,
    order,
    register,
    deposit,
    claimStep,
  };
  return <FlumeContext value={value}>{children}</FlumeContext>;
}

/** The trading wallet's balances in one market. null while unknown. */
export function useBalances(market: MarketView | null): Balances | null {
  const { mode, connection, publicKey, nonce } = useFlume();
  const sim = useSim();
  const key = mode === "live" && market && publicKey ? `${market.pda}:${publicKey.toBase58()}` : null;
  const [live, setLive] = useState<{ key: string; value: Balances } | null>(null);
  useEffect(() => {
    if (!key || !connection || !market || !publicKey) return;
    let alive = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // null means "not known yet": a failed read is retried, never shown as a zero balance.
    const load = () =>
      fetchBalances(connection, publicKey, market).then(
        (value) => alive && setLive({ key, value }),
        () => {
          if (alive) retry = setTimeout(load, 5000);
        },
      );
    load();
    return () => {
      alive = false;
      clearTimeout(retry);
    };
  }, [key, connection, market, publicKey, nonce]);
  if (mode === "sim") {
    if (!sim || !market) return null;
    return { usdc: sim.usdc, yes: sim.tokens[market.pda]?.yes ?? 0, no: sim.tokens[market.pda]?.no ?? 0 };
  }
  return live && live.key === key ? live.value : null;
}

/** The wallet's LP position in one market. undefined while loading, null when there is none. */
export function useLp(market: MarketView | null): LpView | null | undefined {
  const { mode, connection, cfg, publicKey, nonce } = useFlume();
  const sim = useSim();
  const key = mode === "live" && market && publicKey ? `${market.pda}:${publicKey.toBase58()}` : null;
  const [live, setLive] = useState<{ key: string; value: LpView | null } | null>(null);
  useEffect(() => {
    if (!key || !connection || !market || !publicKey) return;
    let alive = true;
    fetchLp(connection, cfg, publicKey, market).then(
      (value) => alive && setLive({ key, value }),
      () => alive && setLive({ key, value: null }),
    );
    return () => {
      alive = false;
    };
  }, [key, connection, cfg, market, publicKey, nonce]);
  if (mode === "sim") {
    if (!sim || !market) return undefined;
    const lp = sim.lp[market.pda];
    if (!lp) return null;
    return {
      shares: lp.shares,
      poolShare: market.totalLpShares > 0 ? lp.shares / market.totalLpShares : 0,
      deposited: lp.deposited,
      pendingYes: null,
      pendingNo: null,
      shieldClaimed: lp.shieldClaimed,
    };
  }
  if (!publicKey) return null;
  return live && live.key === key ? live.value : undefined;
}
