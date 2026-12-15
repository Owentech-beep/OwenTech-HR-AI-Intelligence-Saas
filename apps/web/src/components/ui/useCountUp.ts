import { useEffect, useRef, useState } from "react";
import { animate, useReducedMotion } from "motion/react";
import { EASE_OUT } from "./motion";

/**
 * A number that counts up to `to` (StatCard, pricing). Starts once `start` is true (e.g. when scrolled into
 * view). With reduced motion the final number is shown straight away, no animation.
 */
export function useCountUp(
  to: number,
  { start = true, delay = 0.3 }: { start?: boolean; delay?: number } = {},
) {
  const reduce = useReducedMotion();
  const [v, setV] = useState(reduce ? to : 0);
  const cur = useRef(reduce ? to : 0);
  useEffect(() => {
    if (reduce) {
      cur.current = to;
      return;
    }
    if (!start) return;
    const c = animate(cur.current, to, {
      duration: 1.4,
      delay,
      ease: EASE_OUT,
      onUpdate: (x) => {
        cur.current = x;
        setV(x);
      },
    });
    return () => c.stop();
  }, [to, reduce, start, delay]);
  return reduce ? to : v;
}
