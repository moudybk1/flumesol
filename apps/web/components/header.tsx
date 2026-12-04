"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useWallet } from "@solana/wallet-adapter-react";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { CLUSTERS, clusterConfig, solscanAccount } from "@/lib/config";
import { shortKey, usdc } from "@/lib/format";
import { useSim } from "@/lib/client/hooks";
import { simReset } from "@/lib/sim/store";
import { useFlume } from "./flume-provider";
import { ExternalLink, Icon, Skel } from "./ui";

const TABS = [
  ["/trade", "Trade"],
  ["/arena", "Arena"],
  ["/lp", "LP Shield"],
  ["/stats", "Stats"],
] as const;

function Tabs({ className }: { className: string }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Sections" className={className}>
      {TABS.map(([href, label]) => {
        const active = pathname === href;
        return (
          <Link
            key={href}
            href={href}
            aria-current={active ? "page" : undefined}
            className={`flex min-h-9 items-center justify-center whitespace-nowrap rounded-full px-4 font-semibold transition-colors duration-150 ${
              active ? "bg-ink text-white" : "text-ink hover:bg-raised"
            }`}
          >
            {label}
          </Link>
        );
      })}
    </nav>
  );
}

function ClusterSwitch() {
  const { cluster, setCluster } = useFlume();
  return (
    <div role="group" aria-label="Cluster" className="flex gap-0.5 rounded-full border-[1.5px] border-ink bg-panel p-0.5">
      {CLUSTERS.map((c) => {
        const cfg = clusterConfig(c);
        return (
          <button
            key={c}
            type="button"
            aria-pressed={cluster === c}
            title={cfg.ready ? `${cfg.label}: live` : `${cfg.label}: not configured, runs the simulation`}
            onClick={() => setCluster(c)}
            className={`min-h-8 rounded-full px-3 text-xs font-semibold transition-colors duration-150 ${
              cluster === c ? "bg-ink text-white" : "text-dim hover:bg-raised hover:text-ink"
            }`}
          >
            {cfg.label}
          </button>
        );
      })}
    </div>
  );
}

/** Which channel this wallet's orders take, in words and colour. */
function ChannelStatus() {
  const { pass, mode, publicKey } = useFlume();
  if (mode === "live" && !publicKey) return null;
  if (pass === undefined) return <Skel className="h-8 w-8 sm:w-40" />;
  const verified = Boolean(pass);
  const label = verified ? "Verified Channel" : "Public Channel";
  // Phones keep the colour and the icon; the words come back from sm up.
  return (
    <p
      title={label}
      className={`chip min-h-9 border-[1.5px] border-ink px-2.5 text-xs sm:px-3 ${verified ? "bg-mint" : "bg-amber"}`}
    >
      <Icon name={verified ? "verified" : "public"} />
      <span className="sr-only sm:not-sr-only">{label}</span>
      <span className="num hidden xl:inline">{verified ? "· 0.00% entry fee" : "· 2.00–3.00% fee"}</span>
    </p>
  );
}

/** Close on Escape or a press outside, and hand focus back to the trigger. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      close();
      ref.current?.querySelector<HTMLElement>("[data-trigger]")?.focus();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, close]);
  return ref;
}

const menuPanel =
  "absolute right-0 top-full z-30 mt-2 w-72 rounded-2xl border-[1.5px] border-ink bg-panel p-1.5 text-sm shadow-[0_16px_32px_-16px_rgb(35_24_64/0.45)]";
const menuItem =
  "flex min-h-10 w-full items-center gap-2.5 rounded-xs px-2.5 text-left text-ink transition-colors duration-150 hover:bg-raised";

function WalletButton() {
  const { mode, cluster, walletMenu, setWalletMenu, walletError } = useFlume();
  const { wallets, select, publicKey, connecting, disconnect, wallet } = useWallet();
  const sim = useSim();
  const [copied, setCopied] = useState(false);
  const ref = useDismiss(walletMenu, () => setWalletMenu(false));

  if (mode === "sim") {
    return (
      <p className="flex min-h-9 items-center gap-2 whitespace-nowrap rounded-full border-[1.5px] border-ink bg-panel px-3 text-xs text-dim">
        <span className="hidden sm:inline">Test wallet</span>
        <span className="num font-medium text-ink">{sim ? usdc(sim.usdc) : <Skel className="w-14" />}</span>
        USDC
      </p>
    );
  }

  const address = publicKey?.toBase58();
  const usable = wallets.filter(
    (w) => w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable,
  );

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        data-trigger
        aria-expanded={walletMenu}
        aria-haspopup="dialog"
        onClick={() => setWalletMenu(!walletMenu)}
        className={`btn min-h-9 px-4 text-xs ${address ? "btn-quiet bg-panel" : "btn-primary"}`}
      >
        {address ? (
          <>
            <span className="num">{shortKey(address)}</span>
            <Icon name="chevron" className="size-3.5" />
          </>
        ) : connecting ? (
          "Connecting…"
        ) : (
          "Connect wallet"
        )}
      </button>
      {walletMenu && (
        <div role="dialog" aria-label={address ? "Wallet" : "Choose a wallet"} className={menuPanel}>
          {address ? (
            <>
              <p className="px-2.5 pb-1 pt-1.5 text-xs text-faint">{wallet?.adapter.name ?? "Wallet"}</p>
              <button
                type="button"
                className={menuItem}
                onClick={() => {
                  navigator.clipboard?.writeText(address).then(() => setCopied(true));
                  setTimeout(() => setCopied(false), 1500);
                }}
              >
                <Icon name={copied ? "check" : "copy"} />
                <span className="num">{copied ? "Copied" : shortKey(address, 8)}</span>
              </button>
              <a className={menuItem} href={solscanAccount(address, cluster)} target="_blank" rel="noreferrer">
                <Icon name="external" />
                View on Solscan
              </a>
              <button
                type="button"
                className={menuItem}
                onClick={() => {
                  setWalletMenu(false);
                  disconnect().catch(() => {});
                }}
              >
                <Icon name="close" />
                Disconnect
              </button>
            </>
          ) : usable.length ? (
            <>
              <p className="px-2.5 pb-1 pt-1.5 text-xs text-faint">Wallets found in this browser</p>
              {usable.map((w) => (
                <button
                  key={w.adapter.name}
                  type="button"
                  className={menuItem}
                  onClick={() => {
                    select(w.adapter.name);
                    setWalletMenu(false);
                  }}
                >
                  {/* Wallets supply their icon as a data URI; nothing to optimise. */}
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={w.adapter.icon} alt="" width={20} height={20} className="size-5 rounded-xs" />
                  {w.adapter.name}
                </button>
              ))}
            </>
          ) : (
            <div className="space-y-2 p-2.5 text-dim">
              <p className="font-semibold text-ink">No Solana wallet found</p>
              <p>Install one, then reload this page.</p>
              <p className="flex gap-4">
                <ExternalLink href="https://solflare.com/download">Solflare</ExternalLink>
                <ExternalLink href="https://phantom.com/download">Phantom</ExternalLink>
              </p>
            </div>
          )}
          {walletError && (
            <p role="alert" className="mt-1 border-t border-line px-2.5 py-2 text-xs font-medium text-danger">
              {walletError}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export function Header() {
  const { mode, rpcMs } = useFlume();
  return (
    <header className="border-b border-line">
      <div className="mx-auto grid h-16 max-w-[1440px] grid-cols-[auto_1fr] items-center gap-3 px-4 lg:grid-cols-[1fr_auto_1fr] lg:gap-6 lg:px-6">
        <Link href="/" aria-label="Flume home" className="justify-self-start rounded-full bg-plum px-3.5 py-2 sm:px-4">
          <Image src="/brand/mark.svg" alt="" width={102} height={66} unoptimized priority className="h-5 w-auto sm:hidden" />
          <Image
            src="/brand/horizontal.svg"
            alt="Flume"
            width={307}
            height={66}
            unoptimized
            priority
            className="hidden h-5 w-auto sm:block"
          />
        </Link>
        <Tabs className="hidden gap-1 lg:flex" />
        <div className="flex items-center justify-end gap-2">
          {mode === "live" && rpcMs !== null && (
            <p className="hidden text-xs text-dim xl:block" title="Round trip of the last RPC request">
              RPC <span className="num text-ink">{rpcMs}</span> ms
            </p>
          )}
          <ClusterSwitch />
          <ChannelStatus />
          <WalletButton />
        </div>
      </div>
      <Tabs className="grid grid-cols-4 gap-1 border-t border-line px-3 py-1.5 lg:hidden" />
    </header>
  );
}

/** Shown on every screen while the selected cluster runs the local model. */
export function SimStrip() {
  const { mode, cfg } = useFlume();
  if (mode !== "sim") return null;
  return (
    <div className="border-b border-line bg-raised">
      <div className="mx-auto flex max-w-[1440px] flex-wrap items-center gap-x-4 gap-y-1.5 px-4 py-2 text-xs text-dim lg:px-6">
        <p className="min-w-0 flex-1 basis-80">
          <strong className="chip mr-1.5 bg-iris text-xs">Simulation</strong> {cfg.label} has no RPC endpoint or Flume
          program set, so orders run against a local model of the router with a test wallet. Nothing is sent to a
          chain.
        </p>
        <Link href="/stats#setup" className="link whitespace-nowrap font-medium text-ink">
          What to configure
        </Link>
        <button type="button" onClick={simReset} className="link whitespace-nowrap font-medium text-ink">
          Reset simulation
        </button>
      </div>
    </div>
  );
}
