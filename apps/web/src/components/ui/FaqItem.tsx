import { useId, useState } from "react";
import { AnimatePresence, motion } from "motion/react";
import { ChevronDown } from "lucide-react";
import { EASE_OUT } from "./motion";

/** One question of an FAQ list (a disclosure button that reveals the answer). Use inside a <ul>. */
export function FaqItem({ q, a }: { q: string; a: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <li className="border-b border-border last:border-0">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((o) => !o)}
          className="fy-focus-in flex min-h-14 w-full items-center justify-between gap-4 rounded-xl px-1 py-3 text-left text-[16px] font-semibold"
        >
          {q}
          <ChevronDown
            aria-hidden="true"
            className={`size-5 flex-none text-muted-foreground transition-transform duration-300 ${open ? "rotate-180" : ""}`}
          />
        </button>
      </h3>
      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            id={id}
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.35, ease: EASE_OUT }}
            className="overflow-hidden"
          >
            <p className="max-w-3xl px-1 pb-4 text-pretty text-muted-foreground">{a}</p>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  );
}
