import { Link } from "react-router";
import { ArrowUpRight } from "lucide-react";
import { Card } from "./Card";
import { useCountUp } from "./useCountUp";

interface StatCardProps {
  label: string;
  value: number;
  hint: string;
  /** "dark" is the one highlighted card per row; "alert" draws attention to a problem. */
  tone?: "dark" | "light" | "alert";
  /** Optional link behind the round arrow button. */
  to?: string;
  linkLabel?: string;
}

/**
 * One headline number. The visible number counts up; assistive tech reads the final value once.
 * Use inside a <dl> (the label is a <dt>).
 */
export function StatCard({ label, value, hint, tone = "light", to, linkLabel }: StatCardProps) {
  const shown = useCountUp(value);
  const hero = tone === "dark";
  return (
    // A <dl> group may hold only <dt> then <dd>s, so the optional link sits inside the value's <dd>,
    // positioned in the card's top-right corner.
    <Card as="div" lift className={`flex min-h-[150px] flex-col ${hero ? "fy-hero" : ""}`}>
      <dt className={`text-[14.5px] font-medium tracking-[-0.015em] sm:text-[16px] ${to ? "pr-11" : ""}`}>
        {label}
      </dt>
      <dd className="mt-auto pt-3 text-[40px] leading-none font-semibold tracking-[-0.04em] sm:text-[46px]">
        <span className="sr-only">{value.toLocaleString("en-ZA")}</span>
        <span className="relative z-[1]" aria-hidden="true">
          {Math.round(shown).toLocaleString("en-ZA")}
        </span>
        {to ? (
          <Link
            to={to}
            aria-label={linkLabel ?? `Open ${label}`}
            className={`fy-focus absolute top-4 right-4 z-[2] grid size-[34px] place-items-center rounded-full transition-[transform,background-color,color] duration-300 hover:rotate-45 sm:top-5 sm:right-5 ${
              hero
                ? "bg-on-deep text-brand-900 hover:bg-brand-400"
                : "shadow-[inset_0_0_0_1.5px_currentColor] hover:bg-foreground hover:text-card"
            }`}
          >
            <ArrowUpRight className="size-[18px]" aria-hidden="true" />
          </Link>
        ) : null}
      </dd>
      <dd
        className={`relative z-[1] mt-2 text-[12.5px] text-pretty sm:text-[13px] ${
          hero
            ? "text-on-deep-accent"
            : tone === "alert"
              ? "font-medium text-danger"
              : "text-muted-foreground"
        }`}
      >
        {hint}
      </dd>
    </Card>
  );
}
