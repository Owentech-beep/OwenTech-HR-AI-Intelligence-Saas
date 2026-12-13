/** OwenTech HR mark: a speech bubble holding a tick — answers you can trust. */
export function Logo({ className = "" }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M8.5 4h15A5.5 5.5 0 0 1 29 9.5v9a5.5 5.5 0 0 1-5.5 5.5H15l-6.5 5v-5A5.5 5.5 0 0 1 3 18.5v-9A5.5 5.5 0 0 1 8.5 4Z" />
      <path d="m10.5 14 3.6 3.5 7.4-7" />
    </svg>
  );
}

export const PRODUCT_NAME = "OwenTech HR";
