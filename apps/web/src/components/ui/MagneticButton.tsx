import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";
import { Link } from "react-router";
import { motion, useMotionValue, useReducedMotion, useSpring, type MotionValue } from "motion/react";

const MotionLink = motion.create(Link);

type Variant = "primary" | "ghost";

const VARIANT: Record<Variant, string> = { primary: "fy-primary", ghost: "fy-ghost" };
const BASE =
  "fy-focus inline-flex h-12 items-center justify-center gap-2.5 whitespace-nowrap rounded-full px-6 text-[15px] font-medium transition-[background-color,box-shadow,color] duration-200 disabled:cursor-not-allowed disabled:opacity-60";

/** Pulls the element a quarter of the way toward a mouse pointer (never for touch or reduced motion). */
function useMagnet(): {
  x: MotionValue<number>;
  y: MotionValue<number>;
  onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
  onPointerLeave: () => void;
} {
  const reduce = useReducedMotion();
  const mx = useMotionValue(0);
  const my = useMotionValue(0);
  const x = useSpring(mx, { stiffness: 260, damping: 26, mass: 0.6 });
  const y = useSpring(my, { stiffness: 260, damping: 26, mass: 0.6 });
  return {
    x,
    y,
    onPointerMove: (e) => {
      if (reduce || e.pointerType !== "mouse") return;
      const r = e.currentTarget.getBoundingClientRect();
      mx.set((e.clientX - r.left - r.width / 2) * 0.25);
      my.set((e.clientY - r.top - r.height / 2) * 0.3);
    },
    onPointerLeave: () => {
      mx.set(0);
      my.set(0);
    },
  };
}

interface CommonProps {
  children: ReactNode;
  variant?: Variant;
  className?: string;
}

/** The design's large pill button with a magnetic hover. */
export function MagneticButton({
  children,
  variant = "primary",
  className = "",
  type = "button",
  disabled,
  onClick,
}: CommonProps & { type?: "button" | "submit"; disabled?: boolean; onClick?: () => void }) {
  const { x, y, onPointerMove, onPointerLeave } = useMagnet();
  return (
    <motion.button
      type={type}
      disabled={disabled}
      onClick={onClick}
      style={{ x, y }}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      className={`${BASE} ${VARIANT[variant]} ${className}`}
    >
      {children}
    </motion.button>
  );
}

/** Same look as MagneticButton, for navigation. */
export function MagneticLink({
  children,
  variant = "primary",
  className = "",
  to,
}: CommonProps & { to: string }) {
  const { x, y, onPointerMove, onPointerLeave } = useMagnet();
  return (
    <MotionLink
      to={to}
      style={{ x, y }}
      onPointerMove={onPointerMove}
      onPointerLeave={onPointerLeave}
      className={`${BASE} ${VARIANT[variant]} ${className}`}
    >
      {children}
    </MotionLink>
  );
}
