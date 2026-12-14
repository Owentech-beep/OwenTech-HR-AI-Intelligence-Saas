import { useId } from "react";
import { motion } from "motion/react";
import { EASE_IN_OUT } from "./motion";

export interface GaugeSegment {
  key: string;
  label: string;
  value: number;
  /** "solid" uses the brand colour, "strong" the darker shade, "hatch" the striped pattern, "track" the empty ring. */
  look: "solid" | "strong" | "hatch" | "track";
}

const D = "M32 120a98 98 0 0 1 196 0";

/**
 * Half-ring gauge from the Fernly dashboard. Decorative: always pair it with a text legend that carries the
 * numbers (the caller renders `label` and the legend).
 */
export function Gauge({
  segments,
  headline,
  caption,
}: {
  segments: GaugeSegment[];
  headline: string;
  caption: string;
}) {
  const raw = useId();
  const pid = `gauge-hatch-${raw.replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const total = segments.reduce((s, x) => s + x.value, 0);
  const lens = segments.map((s) => (total ? (s.value / total) * 100 : 0));
  const parts = segments.map((s, i) => ({
    ...s,
    len: lens[i] ?? 0,
    off: -lens.slice(0, i).reduce((a, b) => a + b, 0),
  }));
  const stroke = {
    solid: "var(--fy-700)",
    strong: "var(--brand-strong)",
    hatch: `url(#${pid})`,
    track: "var(--muted)",
  };
  return (
    <div className="relative mx-auto mt-3 grid w-full max-w-[290px] flex-1 place-items-end">
      <svg viewBox="0 0 260 142" className="h-auto w-full overflow-visible" aria-hidden="true">
        <defs>
          <pattern id={pid} patternUnits="userSpaceOnUse" width="8" height="8">
            <rect width="8" height="8" style={{ fill: "var(--card)" }} />
            <path d="M-2 2l4-4M0 8l8-8M6 10l4-4" style={{ stroke: "var(--hatch)", strokeWidth: 2 }} />
          </pattern>
        </defs>
        <path
          d={D}
          pathLength={100}
          fill="none"
          strokeWidth={44}
          strokeLinecap="round"
          style={{ stroke: "var(--muted)" }}
        />
        {[...parts].reverse().map((s, i) => (
          <motion.path
            key={s.key}
            d={D}
            pathLength={100}
            fill="none"
            strokeWidth={44}
            strokeLinecap="round"
            style={{ stroke: stroke[s.look] }}
            initial={{ strokeDasharray: "0 100", strokeDashoffset: 0, opacity: 0 }}
            animate={{
              strokeDasharray: `${s.len} 100`,
              strokeDashoffset: s.off,
              opacity: s.len < 0.5 ? 0 : 1,
            }}
            transition={{ duration: 1.3, ease: EASE_IN_OUT, delay: 0.45 + (parts.length - 1 - i) * 0.08 }}
          />
        ))}
      </svg>
      <p className="absolute inset-x-0 bottom-0 grid justify-items-center">
        <span className="text-[44px] leading-none font-semibold tracking-[-0.05em]">{headline}</span>
        <span className="mt-1 text-[13px] text-muted-foreground">{caption}</span>
      </p>
    </div>
  );
}
