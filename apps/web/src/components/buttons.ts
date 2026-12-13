/** Button styles for the Corbel-inspired screens: dark pill for the main action, outlined pill otherwise. */
const base =
  "inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-4 py-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:ring-offset-2 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-60";

export const primaryButton = `${base} bg-brand-900 text-white hover:bg-brand-700`;
export const secondaryButton = `${base} border border-slate-300 bg-white text-slate-900 hover:bg-slate-50`;
export const dangerButton = `${base} bg-red-700 text-white hover:bg-red-800`;
/** Compact text-style actions inside list rows. */
const rowBase =
  "inline-flex min-h-11 items-center rounded-full px-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50";
export const rowButton = `${rowBase} text-slate-700 hover:bg-slate-100`;
export const rowDangerButton = `${rowBase} text-red-700 hover:bg-red-50`;
