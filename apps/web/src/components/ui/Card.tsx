import type { ReactNode } from "react";
import { motion } from "motion/react";
import { cardVariants, EASE_OUT } from "./motion";

interface CardProps {
  children: ReactNode;
  className?: string;
  /** Accessible name when the card has no heading of its own. */
  label?: string;
  labelledBy?: string;
  /** Rise slightly on hover (clickable summary cards). */
  lift?: boolean;
  as?: "section" | "article" | "div";
}

/** The rounded white card of the design. Animates in with its page (see pageVariants). */
export function Card({ children, className = "", label, labelledBy, lift, as = "section" }: CardProps) {
  const Comp = as === "article" ? motion.article : as === "div" ? motion.div : motion.section;
  return (
    <Comp
      variants={cardVariants}
      aria-label={label}
      aria-labelledby={labelledBy}
      whileHover={lift ? { y: -4, transition: { duration: 0.45, ease: EASE_OUT } } : undefined}
      className={`relative min-w-0 rounded-[20px] bg-card p-[18px] text-foreground shadow-card sm:p-5 ${className}`}
    >
      {children}
    </Comp>
  );
}

export function CardTitle({ children, id }: { children: ReactNode; id?: string }) {
  return (
    <h2 id={id} className="text-[18px] font-medium tracking-[-0.02em]">
      {children}
    </h2>
  );
}
