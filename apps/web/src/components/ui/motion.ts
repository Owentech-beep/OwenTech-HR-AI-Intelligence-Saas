import type { Variants } from "motion/react";

/**
 * Motion vocabulary of the Fernly design (Code and Chill, via 21st): easings and the staggered
 * page → card → row entrance. Every animated component wraps in <MotionConfig reducedMotion="user">
 * (AppShell, PublicLayout), so people who ask for reduced motion get no movement.
 */
export const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];
export const EASE_TITLE: [number, number, number, number] = [0.16, 1, 0.3, 1];
export const EASE_IN: [number, number, number, number] = [0.4, 0, 1, 1];
export const EASE_IN_OUT: [number, number, number, number] = [0.65, 0, 0.35, 1];

/** A page: staggers its cards in, fades down on exit. */
export const pageVariants: Variants = {
  hidden: {},
  show: { transition: { staggerChildren: 0.07, delayChildren: 0.12 } },
  exit: { opacity: 0, y: 14, transition: { duration: 0.22, ease: EASE_IN } },
};

/** A card rising into place. */
export const cardVariants: Variants = {
  hidden: { opacity: 0, y: 36, scale: 0.985 },
  show: { opacity: 1, y: 0, scale: 1, transition: { duration: 0.85, ease: EASE_OUT } },
};

/** Small pieces of text and controls. */
export const fadeUpVariants: Variants = {
  hidden: { opacity: 0, y: 10 },
  show: { opacity: 1, y: 0, transition: { duration: 0.55, ease: EASE_OUT } },
};

/** List rows sliding in one after another; pass the row index as `custom`. */
export const rowVariants: Variants = {
  hidden: { opacity: 0, x: 18 },
  show: (i: number) => ({
    opacity: 1,
    x: 0,
    transition: { duration: 0.55, ease: EASE_OUT, delay: 0.25 + i * 0.045 },
  }),
};
