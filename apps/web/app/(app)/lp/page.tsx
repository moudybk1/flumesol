import type { Metadata } from "next";
import { LpScreen } from "@/components/lp-screen";

export const metadata: Metadata = { title: "LP Shield" };

export default function LpPage() {
  return <LpScreen />;
}
