import { FlumeProvider } from "@/components/flume-provider";
import { Header, SimStrip } from "@/components/header";
import { PREDICT_PROGRAM_ID, solscanAccount } from "@/lib/config";

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <FlumeProvider>
      <div className="flex min-h-dvh flex-col text-sm">
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-3 focus:top-3 focus:z-50 focus:rounded-full focus:border-[1.5px] focus:border-ink focus:bg-citron focus:px-4 focus:py-2 focus:font-semibold focus:text-plum"
        >
          Skip to content
        </a>
        <Header />
        <SimStrip />
        <main id="main" className="flex-1">
          {children}
        </main>
        <footer className="border-t border-line">
          <p className="mx-auto max-w-[1440px] px-4 py-5 text-xs text-dim lg:px-6">
            Flume routes orders into{" "}
            <a className="link" href={solscanAccount(PREDICT_PROGRAM_ID, "mainnet-beta")} target="_blank" rel="noreferrer">
              PREDICT pm-AMM
            </a>{" "}
            pools. The router is unaudited software. Prediction markets carry risk and are restricted in some places.
          </p>
        </footer>
      </div>
    </FlumeProvider>
  );
}
