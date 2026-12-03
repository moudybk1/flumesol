import Image from "next/image";
import Link from "next/link";

export default function NotFound() {
  return (
    <main className="grid min-h-dvh place-items-center bg-plum px-5 text-ink">
      <div className="max-w-md">
        <Image src="/brand/mark.svg" alt="Flume" width={64} height={41} unoptimized />
        <h1 className="mt-8 text-4xl font-bold leading-tight tracking-[-0.03em]">No page at this address.</h1>
        <p className="mt-3 text-lg text-lilac">The link is wrong or the page has moved.</p>
        <div className="mt-7 flex flex-wrap gap-3">
          <Link href="/trade" className="btn btn-primary min-h-12 px-6 text-base">
            Open the app
          </Link>
          <Link href="/" className="btn btn-on-plum min-h-12 px-6 text-base">
            Home
          </Link>
        </div>
      </div>
    </main>
  );
}
