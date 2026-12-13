const TINTS = ["#f4c9b4", "#f6c6c2", "#cdeccf", "#cfd6f7", "#f5dfb5", "#e5d3f5", "#c9ebf0"];

export function initialsOf(nameOrEmail: string): string {
  const base = nameOrEmail.includes("@")
    ? (nameOrEmail.split("@")[0] ?? "").replace(/[._-]+/g, " ")
    : nameOrEmail;
  const letters = base
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("");
  return letters || "?";
}

/** Stable pastel per person, so the same person always gets the same colour. */
export function tintFor(key: string): string {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TINTS[h % TINTS.length] ?? "#cdeccf";
}

/** Initials in a pastel circle. Decorative: the name is always shown or announced next to it. */
export function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden="true"
      className="grid flex-none place-items-center rounded-full font-semibold tracking-[0.02em] text-[rgb(19_26_21/0.78)]"
      style={{ width: size, height: size, background: tintFor(name), fontSize: Math.round(size * 0.31) }}
    >
      {initialsOf(name)}
    </span>
  );
}
