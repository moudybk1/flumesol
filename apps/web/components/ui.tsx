import type { Cluster } from "@/lib/config";
import { solscanAccount, solscanTx } from "@/lib/config";
import { shortKey } from "@/lib/format";

const ICONS = {
  check: "M3 8.5l3.2 3.2L13 5",
  external: "M6.5 3H3v10h10V9.5M9.5 3H13v3.5M13 3L7.5 8.5",
  chevron: "M4 6l4 4 4-4",
  alert: "M8 2.5l6 11H2l6-11zM8 7v3M8 11.6v.6",
  copy: "M5.5 5.5h7.5v7.5H5.5zM3 10.5V3h7.5",
  close: "M4 4l8 8M12 4l-8 8",
  arrow: "M3 8h10M9 4l4 4-4 4",
  verified: "M2.5 2.5h11v11h-11zM5 8.3l2.1 2.1L11 6",
  public: "M2.5 2.5h11v11h-11zM5.5 8h5",
} as const;

/** One icon family: 16px grid, 1.5px stroke, square ends, like the mark's geometry. */
export function Icon({ name, className = "" }: { name: keyof typeof ICONS; className?: string }) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="square"
      strokeLinejoin="miter"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <path d={ICONS[name]} />
    </svg>
  );
}

/** A channel is always named in words next to its colour. */
export function ChannelTag({ lane, className = "" }: { lane: "verified" | "public"; className?: string }) {
  return (
    <span className={`chip ${lane === "verified" ? "bg-mint" : "bg-amber"} ${className}`}>
      <Icon name={lane} />
      {lane === "verified" ? "Verified Channel" : "Public Channel"}
    </span>
  );
}

export function Skel({ className = "w-16" }: { className?: string }) {
  return <span className={`skel ${className}`} aria-hidden="true">&nbsp;</span>;
}

/** Label on the left, figure on the right, on a hairline. */
export function Row({
  label,
  children,
  strong = false,
  hint,
}: {
  label: React.ReactNode;
  children: React.ReactNode;
  strong?: boolean;
  hint?: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-line py-2.5 last:border-b-0">
      <dt className={`min-w-0 ${strong ? "font-semibold text-ink" : "text-dim"}`}>
        {label}
        {hint && <span className="mt-0.5 block text-xs font-normal text-faint">{hint}</span>}
      </dt>
      <dd className={`num whitespace-nowrap text-right text-ink ${strong ? "font-semibold" : ""}`}>{children}</dd>
    </div>
  );
}

const TONES = {
  neutral: "bg-raised",
  verified: "bg-mint-soft",
  public: "bg-amber-soft",
  danger: "bg-coral-soft",
  iris: "bg-raised",
} as const;

/** An inline message: a flat tinted field with a plum outline. The title carries the tone. */
export function Notice({
  tone = "neutral",
  title,
  children,
  role,
  className = "",
}: {
  tone?: keyof typeof TONES;
  title?: React.ReactNode;
  children?: React.ReactNode;
  role?: "alert" | "status";
  className?: string;
}) {
  return (
    <div role={role} className={`rounded-xl border-[1.5px] border-ink px-3.5 py-3 ${TONES[tone]} ${className}`}>
      {title && <p className="font-semibold text-ink">{title}</p>}
      {children && <div className={`text-dim ${title ? "mt-1" : ""}`}>{children}</div>}
    </div>
  );
}

export interface SegmentOption<T extends string> {
  value: T;
  label: React.ReactNode;
}

/** A radio group drawn as one pill with a plum thumb. Arrow keys move the selection. */
export function Segmented<T extends string>({
  name,
  legend,
  options,
  value,
  onChange,
  className = "",
}: {
  name: string;
  legend: string;
  options: SegmentOption<T>[];
  value: T;
  onChange: (v: T) => void;
  className?: string;
}) {
  return (
    <fieldset className={className}>
      <legend className="sr-only">{legend}</legend>
      <div className="grid auto-cols-fr grid-flow-col gap-1 rounded-full border-[1.5px] border-ink bg-panel p-1">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-9 cursor-pointer items-center justify-center gap-2 rounded-full px-3 font-semibold text-dim transition-colors duration-150 hover:bg-raised hover:text-ink has-checked:bg-ink has-checked:text-white has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ink"
          >
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={value === o.value}
              onChange={() => onChange(o.value)}
              className="sr-only"
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

export function ExternalLink({ href, children, className = "" }: { href: string; children: React.ReactNode; className?: string }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={`link inline-flex items-center gap-1 ${className}`}>
      {children}
      <Icon name="external" className="size-3.5" />
    </a>
  );
}

export const TxLink = ({ signature, cluster }: { signature: string; cluster: Cluster }) => (
  <ExternalLink href={solscanTx(signature, cluster)}>
    <span className="num">{shortKey(signature, 6)}</span>
  </ExternalLink>
);

export const AccountLink = ({ address, cluster, label }: { address: string; cluster: Cluster; label?: string }) => (
  <ExternalLink href={solscanAccount(address, cluster)}>
    <span className={label ? "" : "num"}>{label ?? shortKey(address, 4)}</span>
  </ExternalLink>
);

/** What an action button says while a transaction is in flight. */
export const PHASE_LABEL = {
  checking: "Checking order…",
  signing: "Approve in your wallet…",
  confirming: "Confirming on chain…",
} as const;

export interface Problem {
  title: string;
  message: string;
  /** A transaction that was sent: rejected on chain, or not confirmed in time. */
  signature?: string;
  /** The cluster it was sent to, which may no longer be the selected one. */
  cluster?: Cluster;
}

/** Any thrown value as a title and a sentence. */
export function problemOf(e: unknown): Problem {
  const err = e as { title?: string; message?: string; signature?: string; cluster?: Cluster };
  return {
    title: err?.title ?? "Something went wrong",
    message: err?.message ?? String(e),
    signature: err?.signature,
    cluster: err?.cluster,
  };
}
