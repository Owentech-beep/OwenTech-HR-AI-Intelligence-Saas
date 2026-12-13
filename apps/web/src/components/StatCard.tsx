interface StatCardProps {
  label: string;
  value: number;
  hint: string;
  /** "dark" is the one highlighted card per row (Corbel style). */
  tone?: "dark" | "light" | "alert";
}

const TONE = {
  dark: { card: "border-brand-900 bg-brand-900 text-white", label: "text-brand-100", hint: "text-brand-100" },
  light: {
    card: "border-slate-200 bg-white text-slate-900",
    label: "text-slate-500",
    hint: "text-slate-500",
  },
  alert: { card: "border-red-200 bg-white text-red-800", label: "text-red-700", hint: "text-red-700" },
};

/** One headline number with a label and a short explanation. */
export function StatCard({ label, value, hint, tone = "light" }: StatCardProps) {
  const t = TONE[tone];
  return (
    <div className={`flex min-w-0 flex-col rounded-2xl border p-4 sm:p-5 ${t.card}`}>
      <dt className={`text-sm font-medium ${t.label}`}>{label}</dt>
      <dd className="mt-2 text-3xl font-semibold tracking-tight tabular-nums">
        {value.toLocaleString("en-ZA")}
      </dd>
      <dd className={`mt-1 text-xs text-pretty ${t.hint}`}>{hint}</dd>
    </div>
  );
}
