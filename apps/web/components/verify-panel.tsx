"use client";

import { useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import type { RpContext } from "@worldcoin/idkit";
import { WORLD_ID } from "@/lib/config";
import { usdc } from "@/lib/format";
import { ApiFailure, type Phase, api } from "@/lib/client/live";
import { simIssuePass } from "@/lib/sim/store";
import type { Attestation, MarketView } from "@/lib/types";
import { useFlume } from "./flume-provider";
import { Notice, PHASE_LABEL, type Problem, problemOf } from "./ui";

const WorldIdWidget = dynamic(() => import("./world-id"), { ssr: false });

type Step = "idle" | "preparing" | "scanning" | "attesting" | Phase | "loading-pass";

const STEP_LABEL: Record<Exclude<Step, "idle">, string> = {
  preparing: "Preparing the request…",
  scanning: "Waiting for World App…",
  attesting: "Checking the proof…",
  checking: "Building the registration…",
  signing: PHASE_LABEL.signing,
  confirming: PHASE_LABEL.confirming,
  "loading-pass": "Registered. Loading your pass…",
};

/**
 * One-time verification: a World ID proof, a short-lived attestation from our
 * verifier, then `register_flume_pass` signed by the trader and paid for by
 * the relayer. `saving` is what the pass would take off the order on screen.
 */
export function VerifyPanel({ market, saving }: { market: MarketView; saving: number }) {
  const { mode, cluster, publicKey, register, setWalletMenu, refresh } = useFlume();
  const [step, setStep] = useState<Step>("idle");
  const [problem, setProblem] = useState<Problem | null>(null);
  /** An attestation the relayer could not sponsor; the trader may pay the rent. */
  const [unsponsored, setUnsponsored] = useState<Attestation | null>(null);
  const [rpContext, setRpContext] = useState<RpContext | null>(null);
  const [widgetOpen, setWidgetOpen] = useState(false);
  const attestation = useRef<Attestation | null>(null);

  const wallet = publicKey?.toBase58() ?? null;
  const busy = step !== "idle";

  // The panel unmounts once the pass shows up. Ask again until it does; if the
  // RPC still has not shown it after 20 s, let the user go on rather than spin.
  useEffect(() => {
    if (step !== "loading-pass") return;
    let tries = 0;
    const id = setInterval(() => {
      if (++tries <= 10) return refresh();
      clearInterval(id);
      setStep("idle");
      setProblem({
        title: "Pass not showing yet",
        message: "The registration landed, but the RPC has not returned the pass yet. Reload the page in a moment.",
      });
    }, 2000);
    return () => clearInterval(id);
  }, [step, refresh]);

  async function registerWith(att: Attestation, selfPay: boolean) {
    setProblem(null);
    setUnsponsored(null);
    try {
      await register(market, att, selfPay, setStep);
      setStep("loading-pass");
    } catch (e) {
      setStep("idle");
      if (e instanceof ApiFailure && (e.code === "RELAYER_PAUSED" || e.code === "RATE_LIMITED")) setUnsponsored(att);
      else setProblem(problemOf(e));
    }
  }

  async function startWorldId() {
    setProblem(null);
    setUnsponsored(null);
    setStep("preparing");
    try {
      const { rpContext } = await api<{ rpContext: RpContext }>("/api/world/rp-context");
      setRpContext(rpContext);
      setWidgetOpen(true);
      setStep("scanning");
    } catch (e) {
      setStep("idle");
      setProblem(problemOf(e));
    }
  }

  async function startSandbox() {
    setProblem(null);
    setUnsponsored(null);
    setStep("attesting");
    try {
      const att = await api<Attestation>("/api/sandbox-verify", { cluster, walletPubkey: wallet });
      await registerWith(att, false);
    } catch (e) {
      setStep("idle");
      setProblem(problemOf(e));
    }
  }

  const pitch = (
    <>
      <h3 className="font-bold text-ink">Get a Flume Pass</h3>
      <p className="mt-1 text-dim">
        Prove once, with World ID, that you are one person. Your wallet is bound to a pass on chain and entry orders
        up to <span className="num">250</span> USDC cost <span className="num">0.00%</span>.
        {saving > 0 && (
          <>
            {" "}
            On this order that saves <span className="num font-semibold text-verified">{usdc(saving)}</span> USDC.
          </>
        )}
      </p>
    </>
  );

  if (mode === "sim") {
    return (
      <div className="rounded-xl border-[1.5px] border-ink bg-mint-soft p-3.5">
        {pitch}
        <button type="button" className="btn btn-quiet mt-3 w-full bg-panel" onClick={simIssuePass}>
          Issue a test pass
        </button>
        <p className="mt-2 text-xs text-dim">
          Simulation only. On a live cluster this step is a World ID scan and one signature.
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border-[1.5px] border-ink bg-mint-soft p-3.5">
      {pitch}
      {!wallet ? (
        <button type="button" className="btn btn-quiet mt-3 w-full bg-panel" onClick={() => setWalletMenu(true)}>
          Connect a wallet to verify
        </button>
      ) : (
        <>
          {WORLD_ID.ready ? (
            <button type="button" className="btn btn-quiet mt-3 w-full bg-panel" disabled={busy} onClick={startWorldId}>
              {busy ? STEP_LABEL[step] : "Verify with World ID"}
            </button>
          ) : cluster === "devnet" ? null : (
            <Notice className="mt-3" title="World ID is not configured">
              Set <code className="num">NEXT_PUBLIC_WLD_APP_ID</code>, <code className="num">WLD_RP_ID</code> and{" "}
              <code className="num">WLD_RP_SIGNING_KEY</code> to enable verification here.
            </Notice>
          )}
          {cluster === "devnet" && (
            <>
              <button type="button" className="btn btn-quiet mt-2 w-full bg-panel" disabled={busy} onClick={startSandbox}>
                {busy && !WORLD_ID.ready ? STEP_LABEL[step] : "Judge sandbox: simulate a verified human"}
              </button>
              <p className="mt-1.5 text-xs text-dim">
                Devnet only. Our sandbox verifier attests this wallet without a World ID scan; mainnet markets do not
                accept it.
              </p>
            </>
          )}
          <p className="mt-2 text-xs text-dim">Free, once. The relayer pays the network fee and the account rent.</p>
        </>
      )}

      {unsponsored && (
        <Notice tone="public" role="alert" className="mt-3" title="The relayer cannot sponsor this right now">
          <p>
            You can still register by paying the account rent yourself, about <span className="num">0.002</span> SOL.
            The proof is valid for 60 seconds.
          </p>
          <button type="button" className="btn btn-quiet mt-2 w-full bg-panel" onClick={() => registerWith(unsponsored, true)}>
            Register and pay the rent myself
          </button>
        </Notice>
      )}
      {problem && (
        <Notice tone="danger" role="alert" className="mt-3" title={problem.title}>
          {problem.message}
        </Notice>
      )}

      {rpContext && wallet && (
        <WorldIdWidget
          open={widgetOpen}
          onOpenChange={(open) => {
            setWidgetOpen(open);
            // Closed before registration began: back to the start.
            if (!open) setStep((s) => (s === "scanning" || s === "attesting" ? "idle" : s));
          }}
          rpContext={rpContext}
          wallet={wallet}
          onVerify={async (result) => {
            setStep("attesting");
            attestation.current = await api<Attestation>("/api/world-verify", {
              cluster,
              walletPubkey: wallet,
              result,
            });
          }}
          onDone={() => {
            const att = attestation.current;
            attestation.current = null;
            setWidgetOpen(false);
            if (att) registerWith(att, false);
          }}
          onError={(code) => {
            setStep("idle");
            setProblem({
              title: "World ID did not complete",
              message: `World App reported ${code.replace(/_/g, " ")}. Start again when you are ready.`,
            });
          }}
        />
      )}
    </div>
  );
}
