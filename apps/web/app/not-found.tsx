import Image from "next/image";
import Link from "next/link";

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center px-5 text-center">
      <div className="max-w-xl">
        <Link href="/" aria-label="Flume home" className="inline-block rounded-full bg-plum px-4 py-2">
          <Image src="/brand/horizontal.svg" alt="Flume" width={307} height={66} unoptimized className="h-5 w-auto" />
        </Link>
        <h1 className="display mt-10 text-[clamp(2.25rem,7vw,4rem)]">
          No page at this <span className="hl [--hl:var(--color-iris)]">address</span>
        </h1>
        <p className="mt-5 text-lg text-dim">The link is wrong or the page has moved.</p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <Link href="/trade" className="btn btn-primary min-h-12 px-7 text-base">
            Open the app
          </Link>
          <Link href="/" className="btn btn-quiet min-h-12 px-7 text-base">
            Home
          </Link>
        </div>
      </div>
    </main>
  );
}
