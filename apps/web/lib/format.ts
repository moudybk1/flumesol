/** Number formatting. One precision per kind of value, so columns line up. */

const USDC = 1_000_000;
// U+2212, the real minus sign: same width as a digit in tabular figures.
const MINUS = "−";

const group = (n: number, dp: number) =>
  n.toLocaleString("en-US", { minimumFractionDigits: dp, maximumFractionDigits: dp });

/** Micro-USDC to "1,234.56". */
export function usdc(micro: number, dp = 2): string {
  const v = micro / USDC;
  return (v < 0 ? MINUS : "") + group(Math.abs(v), dp);
}

/** Signed micro-USDC: "+1.20", "−0.34". */
export function signedUsdc(micro: number, dp = 2): string {
  const v = micro / USDC;
  const rounded = Number(Math.abs(v).toFixed(dp));
  if (rounded === 0) return group(0, dp);
  return (v < 0 ? MINUS : "+") + group(Math.abs(v), dp);
}

/** Signed whole-USDC value (already in dollars). */
export const signedDollars = (v: number, dp = 2) => signedUsdc(v * USDC, dp);

/** Basis points to "2.65%". */
export const bps = (v: number, dp = 2) => (v / 100).toFixed(dp) + "%";

/** Probability in [0,1] to "54.2%". */
export const prob = (p: number, dp = 1) => (p * 100).toFixed(dp) + "%";

/** Outcome-token price in cents per share: 0.542 to "54.2¢". */
export const cents = (p: number) => (p * 100).toFixed(1) + "¢";

/** Token amounts (6 dp on chain) shown to 2 dp. */
export const shares = (micro: number) => group(micro / USDC, 2);

const pad = (n: number) => String(Math.floor(n)).padStart(2, "0");

/** Seconds to "00:14" (under an hour) or "03:12:45". */
export function clock(secs: number): string {
  const s = Math.max(0, Math.ceil(secs));
  const h = Math.floor(s / 3600);
  const mm = pad((s % 3600) / 60);
  const ss = pad(s % 60);
  return h > 0 ? `${pad(h)}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** Time left on a market: "2d 04h", "5h 12m", "04:32". */
export function timeLeft(secs: number): string {
  if (secs <= 0) return "Ended";
  const d = Math.floor(secs / 86_400);
  const h = Math.floor((secs % 86_400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  if (d > 0) return `${d}d ${pad(h)}h`;
  if (h > 0) return `${h}h ${pad(m)}m`;
  return clock(secs);
}

/** "7xK9…3mPq" */
export const shortKey = (key: string, n = 4) =>
  key.length <= n * 2 + 1 ? key : `${key.slice(0, n)}…${key.slice(-n)}`;

/** Parse a user-typed USDC amount to micro units, or null if it is not a number. */
export function parseUsdc(input: string): number | null {
  const raw = input.trim();
  // A lone comma with no dot and not followed by exactly three digits is a decimal comma
  // ("12,5" from a European keypad); otherwise commas group thousands ("1,000").
  const decimalComma = !raw.includes(".") && /^\d*,\d{0,2}$|^\d*,\d{4,}$/.test(raw);
  const t = decimalComma ? raw.replace(",", ".") : raw.replace(/,/g, "");
  if (!/^\d*\.?\d{0,6}$/.test(t) || t === "" || t === ".") return null;
  return Math.round(Number(t) * USDC);
}
