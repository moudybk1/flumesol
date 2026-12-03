import type { Metadata } from "next";
import { ArenaScreen } from "@/components/arena-screen";

export const metadata: Metadata = { title: "HFT attack arena" };

export default function ArenaPage() {
  return <ArenaScreen />;
}
