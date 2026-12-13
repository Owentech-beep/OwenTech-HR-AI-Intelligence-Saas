/**
 * Button styles of the Fernly design: a green gradient pill for the main action, an outlined pill otherwise.
 * Plain class strings so they work on <button>, <a> and router <Link> alike.
 */
const base =
  "fy-focus inline-flex min-h-11 items-center justify-center gap-2 whitespace-nowrap rounded-full px-5 py-2 text-[15px] font-medium transition-[background-color,box-shadow,color] duration-200 disabled:cursor-not-allowed disabled:opacity-60";

export const primaryButton = `${base} fy-primary`;
export const secondaryButton = `${base} fy-ghost`;
export const dangerButton = `${base} bg-danger text-white hover:brightness-110 dark:text-[#1a0d0d]`;
/** Compact text-style actions inside list rows. */
const rowBase =
  "fy-focus inline-flex min-h-11 items-center rounded-full px-3 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50";
export const rowButton = `${rowBase} text-muted-foreground hover:bg-muted hover:text-foreground`;
export const rowDangerButton = `${rowBase} text-danger hover:bg-danger-soft`;
/** Small outlined pill used for secondary actions inside cards ("New", "View all"). */
export const chipButton =
  "fy-focus inline-flex h-9 flex-none items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 text-sm font-medium shadow-[inset_0_0_0_1.5px_var(--brand-line)] transition-colors hover:bg-brand-soft";
/** Light pill for the deep-green panels (fy-hero / fy-swirl), with a focus ring that shows on the dark panel. */
export const onDeepButton =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-full bg-on-deep px-5 text-[15px] font-medium text-on-deep-ink transition-colors hover:bg-white focus-visible:shadow-[0_0_0_3px_var(--deep),0_0_0_5px_var(--on-deep)] focus-visible:outline-none";
