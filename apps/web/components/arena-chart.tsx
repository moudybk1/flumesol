"use client";

import { useEffect, useRef, useState } from "react";
import { signedDollars } from "@/lib/format";

export interface ArenaPoint {
  /** Seconds since the run started. */
  t: number;
  control: number;
  flume: number;
  shield: number;
}

/*
 * Two series, one axis, both in USDC. Colours are fixed to the entity:
 * the control pool is vermilion, the Flume pool is ink and drawn heavier.
 * Both hold their contrast on warm white and on porcelain, and identity never
 * rests on colour alone: both lines are labelled at their ends and keyed in
 * the legend. The grid is ink at low opacity, so it suits any flat ground.
 */
const SERIES = [
  { key: "control", name: "Plain PREDICT pool", short: "Control", color: "var(--color-vermilion)", width: 2 },
  { key: "flume", name: "Same pool behind Flume", short: "Flume", color: "var(--color-ink)", width: 3 },
] as const;

const HEIGHT = 264;
const M = { top: 14, right: 116, bottom: 28, left: 44 };

function niceStep(span: number) {
  const raw = span / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 5, 10].map((k) => k * pow).find((s) => s >= raw) ?? 10 * pow;
}

export function ArenaChart({ points, elapsed, duration }: { points: ArenaPoint[]; elapsed: number; duration: number }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(720);
  const [focus, setFocus] = useState<number | null>(null);

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(300, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // The right margin holds the end labels; with nothing plotted the grid takes the room.
  const innerW = width - M.left - (points.length ? M.right : 16);
  const innerH = HEIGHT - M.top - M.bottom;
  const values = points.flatMap((p) => [p.control, p.flume]);
  const hi = Math.max(0, ...values);
  // Before anything has moved, show a 4 USDC window below zero.
  const lo = Math.min(hi - 4, ...values);
  const step = niceStep(hi - lo);
  const yMin = Math.floor(lo / step) * step;
  const yMax = Math.ceil(hi / step) * step;
  const x = (t: number) => M.left + (Math.min(t, duration) / duration) * innerW;
  const y = (v: number) => M.top + ((yMax - v) / (yMax - yMin)) * innerH;
  const head = Math.min(elapsed, duration);

  const ticksY: number[] = [];
  for (let v = yMin; v <= yMax + 1e-9; v += step) ticksY.push(Math.round(v / step) * step);

  // PnL moves only when an order lands, so the lines are steps, not slopes.
  const path = (key: "control" | "flume") =>
    points.length
      ? points.map((p, i) => (i === 0 ? `M${x(p.t)} ${y(p[key])}` : `H${x(p.t)}V${y(p[key])}`)).join("") + `H${x(head)}`
      : "";

  const last = points.at(-1);
  // Keep the two end labels from sitting on each other.
  const ends = last
    ? (() => {
        let a = y(last.control);
        let b = y(last.flume);
        const gap = 16;
        if (Math.abs(a - b) < gap) {
          const mid = Math.max(M.top + gap / 2, Math.min(M.top + innerH - gap / 2, (a + b) / 2));
          // Ties go to the Flume line on top, where the figure is the better one.
          const controlOnTop = a < b;
          a = mid + ((controlOnTop ? -1 : 1) * gap) / 2;
          b = mid + ((controlOnTop ? 1 : -1) * gap) / 2;
        }
        return { control: a, flume: b };
      })()
    : null;

  const nearest = (clientX: number) => {
    const box = wrap.current?.getBoundingClientRect();
    if (!box || !points.length) return null;
    const t = ((clientX - box.left - M.left) / innerW) * duration;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(p.t - t) < Math.abs(points[best].t - t)) best = i;
    });
    return best;
  };

  const shown = focus !== null && points[focus] ? points[focus] : null;

  return (
    <figure>
      <figcaption className="flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-ink/75">
        <span className="w-full font-semibold text-ink sm:mr-auto sm:w-auto">LP profit and loss, USDC</span>
        {SERIES.map((s) => (
          <span key={s.key} className="inline-flex items-center gap-2">
            <span aria-hidden="true" className="w-4 rounded-full" style={{ background: s.color, height: s.width }} />
            {s.name}
          </span>
        ))}
      </figcaption>
      <div
        ref={wrap}
        tabIndex={0}
        role="group"
        aria-label="LP profit and loss over the run. Arrow keys step through the events."
        className="relative mt-3 touch-pan-y overflow-hidden outline-offset-4"
        onPointerMove={(e) => setFocus(nearest(e.clientX))}
        onPointerLeave={() => setFocus(null)}
        onFocus={() => points.length && setFocus(points.length - 1)}
        onBlur={() => setFocus(null)}
        onKeyDown={(e) => {
          if (!points.length || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
          e.preventDefault();
          const from = focus ?? points.length - 1;
          setFocus(Math.max(0, Math.min(points.length - 1, from + (e.key === "ArrowRight" ? 1 : -1))));
        }}
      >
        <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} className="block" aria-hidden="true">
          {ticksY.map((v) => (
            <g key={v}>
              <line
                x1={M.left}
                x2={M.left + innerW}
                y1={y(v)}
                y2={y(v)}
                className={v === 0 ? "stroke-ink/60" : "stroke-ink/15"}
                strokeWidth={1}
              />
              <text x={M.left - 8} y={y(v)} dy="0.32em" textAnchor="end" className="num fill-ink/70 text-[12px]">
                {signedDollars(v, 0)}
              </text>
            </g>
          ))}
          {[0, 10, 20, 30].filter((t) => t <= duration).map((t) => (
            <text key={t} x={x(t)} y={HEIGHT - 8} textAnchor={t === 0 ? "start" : "middle"} className="num fill-ink/70 text-[12px]">
              {t} s
            </text>
          ))}
          {shown && (
            <line x1={x(shown.t)} x2={x(shown.t)} y1={M.top} y2={M.top + innerH} className="stroke-ink/50" strokeWidth={1} />
          )}
          {SERIES.map((s) => (
            <path
              key={s.key}
              d={path(s.key)}
              fill="none"
              stroke={s.color}
              strokeWidth={s.width}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
          ))}
          {last &&
            ends &&
            SERIES.map((s) => (
              <g key={s.key}>
                <circle cx={x(head)} cy={y(last[s.key])} r={5} fill={s.color} />
                <text x={x(head) + 12} y={ends[s.key]} dy="0.34em" className="fill-ink text-[12px]">
                  <tspan className="num font-medium">{signedDollars(last[s.key])}</tspan>
                  <tspan dx="6" className="fill-ink/70 text-[12px]">
                    {s.short}
                  </tspan>
                </text>
              </g>
            ))}
        </svg>
        {!points.length && (
          <p className="absolute inset-x-0 top-1/2 -translate-y-1/2 px-12 text-center text-dim">
            <span className="box-decoration-clone bg-panel px-2 py-1">Launch a run to put both pools under the same attack.</span>
          </p>
        )}
        {shown && (
          <div
            role="status"
            className="pointer-events-none absolute top-0 z-10 w-52 rounded-xl border-[1.5px] border-ink bg-panel px-3 py-2 text-xs"
            style={{ left: Math.max(0, Math.min(width - 208, x(shown.t) + (x(shown.t) > width / 2 ? -220 : 12))) }}
          >
            <p className="num text-faint">{shown.t.toFixed(1)} s</p>
            {SERIES.map((s) => (
              <p key={s.key} className="mt-1 flex items-center gap-2">
                <span aria-hidden="true" className="w-3 shrink-0 rounded-full" style={{ background: s.color, height: s.width }} />
                <span className="num font-semibold text-ink">{signedDollars(shown[s.key])}</span>
                <span className="truncate text-dim">{s.short} LPs</span>
              </p>
            ))}
            <p className="mt-1 flex items-center gap-2 border-t border-line pt-1">
              <span className="num font-semibold text-ink">{signedDollars(shown.shield)}</span>
              <span className="text-dim">in the LP Shield</span>
            </p>
          </div>
        )}
      </div>
    </figure>
  );
}
