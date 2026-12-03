"use client";

import { useMemo } from "react";
import { IDKitRequestWidget, type IDKitResult, type RpContext, deviceLegacy } from "@worldcoin/idkit";
import { WORLD_ID } from "@/lib/config";

/**
 * The World ID request, loaded only when someone starts verifying.
 * The wallet address is the proof's signal, so a proof made for one wallet
 * cannot be replayed to register another. Device or Orb credentials qualify;
 * both return World ID 3.0 proofs, which keeps one nullifier per person.
 */
export default function WorldIdWidget({
  open,
  onOpenChange,
  rpContext,
  wallet,
  onVerify,
  onDone,
  onError,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  rpContext: RpContext;
  wallet: string;
  /** Sends the proof to our verifier. Throwing shows the failure inside the widget. */
  onVerify: (result: IDKitResult) => Promise<void>;
  onDone: () => void;
  onError: (code: string) => void;
}) {
  const preset = useMemo(() => deviceLegacy({ signal: wallet }), [wallet]);
  return (
    <IDKitRequestWidget
      open={open}
      onOpenChange={onOpenChange}
      app_id={WORLD_ID.appId as `app_${string}`}
      action={WORLD_ID.action}
      rp_context={rpContext}
      allow_legacy_proofs
      preset={preset}
      handleVerify={onVerify}
      onSuccess={onDone}
      onError={(code) => onError(String(code))}
    />
  );
}
