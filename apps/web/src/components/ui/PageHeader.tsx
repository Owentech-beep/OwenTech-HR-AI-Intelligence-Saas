import type { ReactNode } from "react";
import { motion } from "motion/react";
import { EASE_TITLE, fadeUpVariants } from "./motion";

/** Page title whose letters rise into place. Screen readers get the plain text once. */
export function RiseTitle({ text, id, className = "" }: { text: string; id?: string; className?: string }) {
  const words = text.split(" ");
  let n = 0;
  return (
    <h1
      id={id}
      aria-label={text}
      className={`text-[30px] leading-[1.1] font-semibold tracking-[-0.035em] text-balance sm:text-[34px] xl:text-[38px] ${className}`}
    >
      {words.map((w, wi) => (
        <span key={wi}>
          {wi > 0 ? " " : null}
          <span
            aria-hidden="true"
            className="-mb-[0.08em] inline-block overflow-hidden pb-[0.08em] align-top"
          >
            {[...w].map((c, ci) => {
              const i = n++;
              return (
                <motion.span
                  key={ci}
                  className="inline-block"
                  initial={{ y: "115%" }}
                  animate={{ y: "0%" }}
                  transition={{ duration: 0.85, ease: EASE_TITLE, delay: 0.05 + Math.min(i, 40) * 0.024 }}
                >
                  {c}
                </motion.span>
              );
            })}
          </span>
        </span>
      ))}
    </h1>
  );
}

interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  id?: string;
  /** Primary/secondary actions shown at the right (full width on phones). */
  actions?: ReactNode;
}

/** Title, one-line description and the page's main actions. */
export function PageHeader({ title, description, id, actions }: PageHeaderProps) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-x-6 gap-y-4 px-1 sm:mb-6 sm:px-0">
      <div className="min-w-0">
        <RiseTitle text={title} id={id} />
        {description ? (
          <motion.p variants={fadeUpVariants} className="mt-1.5 max-w-2xl text-pretty text-muted-foreground">
            {description}
          </motion.p>
        ) : null}
      </div>
      {actions ? (
        <motion.div
          variants={fadeUpVariants}
          className="flex w-full flex-wrap gap-3 sm:w-auto [&>*]:flex-1 sm:[&>*]:flex-none"
        >
          {actions}
        </motion.div>
      ) : null}
    </div>
  );
}
