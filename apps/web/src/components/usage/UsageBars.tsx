import { useId, useState } from "react";
import { motion, useReducedMotion } from "motion/react";
import { EASE_OUT } from "../ui/motion";
import { formatUnits } from "../../lib/usage";

export interface DayValue {
  /** YYYY-MM-DD (South African date). */
  day: string;
  units: number;
}

const dayLabel = (day: string) =>
  new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "short", timeZone: "UTC" }).format(
    new Date(`${day}T12:00:00Z`),
  );

/** Clean top value for the axis: 1, 2, 5 × 10ⁿ at or above the largest day. */
export function niceMax(max: number): number {
  if (max <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(max));
  for (const m of [1, 2, 5, 10]) if (m * p >= max) return m * p;
  return 10 * p;
}

/**
 * AI units per day this month, in the Fernly style: one series (no legend), bars at most 24px wide with 4px
 * rounded tops and square bottoms on one baseline, a recessive grid, and a tooltip on hover and keyboard focus.
 * The same numbers are available as a table (dataviz skill: identity and values never by colour or hover alone).
 */
export function UsageBars({ days, label }: { days: DayValue[]; label: string }) {
  const reduce = useReducedMotion();
  const tableId = useId();
  const [active, setActive] = useState<number | null>(null);
  const [showTable, setShowTable] = useState(false);
  const top = niceMax(Math.max(0, ...days.map((d) => d.units)));
  const ticks = [top, top / 2, 0];
  const total = days.reduce((n, d) => n + d.units, 0);
  const shown = active !== null ? days[active] : undefined;

  return (
    <div>
      <div className="relative mt-4 flex h-[180px] gap-2">
        {/* Y axis: three clean ticks in the muted text colour. */}
        <div className="flex w-8 flex-none flex-col justify-between pb-6 text-right text-[11px] text-muted-foreground tabular-nums">
          {ticks.map((t) => (
            <span key={t} className="-translate-y-1/2 first:translate-y-0 last:translate-y-1/2">
              {formatUnits(t)}
            </span>
          ))}
        </div>
        <div className="relative min-w-0 flex-1">
          {/* Recessive grid: three hairlines. */}
          <div aria-hidden="true" className="absolute inset-x-0 top-0 bottom-6 flex flex-col justify-between">
            {ticks.map((t) => (
              <span key={t} className="h-px bg-border" />
            ))}
          </div>
          <ul
            aria-label={label}
            className="absolute inset-x-0 top-0 bottom-6 flex items-end gap-[2px]"
            onPointerLeave={() => setActive(null)}
          >
            {days.map((d, i) => {
              const pct = (d.units / top) * 100;
              const isActive = active === i;
              return (
                <li key={d.day} className="flex h-full min-w-0 flex-1 items-end justify-center">
                  {/* The hit target is the whole column, not only the painted bar. */}
                  <button
                    type="button"
                    aria-label={`${dayLabel(d.day)}: ${formatUnits(d.units)} units`}
                    onPointerEnter={() => setActive(i)}
                    onFocus={() => setActive(i)}
                    onBlur={() => setActive(null)}
                    className="fy-focus flex h-full w-full max-w-6 items-end justify-center rounded-t-[4px]"
                  >
                    <motion.span
                      aria-hidden="true"
                      className={`block w-full rounded-t-[4px] transition-colors ${
                        d.units > 0 ? (isActive ? "bg-brand-strong" : "bg-brand-700") : "bg-transparent"
                      }`}
                      initial={reduce ? false : { height: 0 }}
                      animate={{ height: `${Math.max(pct, d.units > 0 ? 2 : 0)}%` }}
                      transition={{ duration: 0.8, ease: EASE_OUT, delay: reduce ? 0 : 0.2 + i * 0.012 }}
                    />
                  </button>
                </li>
              );
            })}
          </ul>
          {/* X axis: first and last day only. */}
          <div
            aria-hidden="true"
            className="absolute inset-x-0 bottom-0 flex justify-between text-[11px] text-muted-foreground"
          >
            <span>{days[0] ? dayLabel(days[0].day) : ""}</span>
            <span>{days.at(-1) ? dayLabel(days.at(-1)!.day) : ""}</span>
          </div>
          {shown ? (
            <div
              role="status"
              className="pointer-events-none absolute top-0 right-0 rounded-[12px] bg-foreground px-3 py-2 text-card shadow-card"
            >
              <p className="text-[15px] font-semibold tabular-nums">{formatUnits(shown.units)} units</p>
              <p className="text-[12px] opacity-80">{dayLabel(shown.day)}</p>
            </div>
          ) : null}
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[13px] text-muted-foreground">
        <span>
          {formatUnits(total)} units over {days.length} {days.length === 1 ? "day" : "days"}
        </span>
        <button
          type="button"
          className="fy-focus rounded-full font-medium text-foreground underline underline-offset-2"
          aria-expanded={showTable}
          aria-controls={tableId}
          onClick={() => setShowTable((v) => !v)}
        >
          {showTable ? "Hide table" : "Show as table"}
        </button>
      </div>
      {showTable ? (
        <div id={tableId} className="mt-2 max-h-64 overflow-y-auto rounded-[14px] bg-muted/50 p-3">
          <table className="w-full text-[13px]">
            <caption className="sr-only">{label}</caption>
            <thead>
              <tr className="text-left text-muted-foreground">
                <th scope="col" className="pb-1 font-medium">
                  Day
                </th>
                <th scope="col" className="pb-1 text-right font-medium">
                  Units
                </th>
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.day}>
                  <td className="py-0.5">{dayLabel(d.day)}</td>
                  <td className="py-0.5 text-right tabular-nums">{formatUnits(d.units)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
