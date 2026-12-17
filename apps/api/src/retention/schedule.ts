import type { Logger } from "../lib/logger";

/**
 * Runs `run` once after `firstRunDelayMs`, then every `intervalMs`, until stopped. A failed run is logged (error
 * name only, never a message that could hold data) and the loop carries on. Shared by the retention jobs.
 */
export function scheduleDaily(
  run: () => Promise<unknown>,
  opts: { firstRunDelayMs: number; intervalMs: number; logger: Logger; failureMessage: string },
) {
  let stopping = false;
  let wake: (() => void) | null = null;
  let loop: Promise<void> | null = null;
  const sleep = (ms: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, ms);
      wake = () => {
        clearTimeout(t);
        resolve();
      };
    });

  return {
    start() {
      if (loop) return;
      loop = (async () => {
        await sleep(opts.firstRunDelayMs);
        while (!stopping) {
          try {
            await run();
          } catch (err) {
            opts.logger.error({ errorName: (err as Error)?.name }, opts.failureMessage);
          }
          if (!stopping) await sleep(opts.intervalMs);
        }
      })();
    },
    async stop() {
      stopping = true;
      wake?.();
      await loop;
    },
  };
}
