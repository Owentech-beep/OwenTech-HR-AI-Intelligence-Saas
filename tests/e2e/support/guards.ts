import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type BrowserContext, type Page } from "@playwright/test";

/**
 * Checks that every E2E test gets for free (M9 step 5):
 * - CSP: the app is the BUILT app served with its production security headers (apps/web/src/securityHeaders.ts).
 *   Any Content-Security-Policy violation in any page of the test fails it, so the policy is proven against
 *   the real journeys (sign-in, uploads, answers, requests, the Platform page).
 * - Accessibility: `expectAccessible(page, name)` runs axe (WCAG 2.2 A/AA rules) in the light and the dark theme
 *   and fails on any serious or critical finding (M9 exit gate). Moderate/minor ones are attached to the report.
 */

export interface CspViolation {
  page: string;
  text: string;
}

function watchCsp(context: BrowserContext, into: CspViolation[]) {
  context.on("console", (msg) => {
    const text = msg.text();
    if (msg.type() === "error" && /Content Security Policy/i.test(text)) {
      into.push({ page: msg.page()?.url() ?? "(unknown page)", text });
    }
  });
}

export const test = base.extend<{
  cspViolations: CspViolation[];
  /** A second signed-out browser (another person), watched like the main one and closed afterwards. */
  newUserPage: () => Promise<Page>;
}>({
  cspViolations: [
    async ({ context }, use) => {
      const found: CspViolation[] = [];
      watchCsp(context, found);
      await use(found);
      expect(found, "Content-Security-Policy violations").toEqual([]);
    },
    { auto: true },
  ],
  newUserPage: async ({ browser, cspViolations }, use) => {
    const contexts: BrowserContext[] = [];
    await use(async () => {
      const context = await browser.newContext();
      contexts.push(context);
      watchCsp(context, cspViolations);
      return context.newPage();
    });
    for (const c of contexts) await c.close();
  },
});

export { expect };

/** WCAG 2.0/2.1/2.2 level A and AA rules. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const BLOCKING = new Set(["serious", "critical"]);

/** Lets entrance fades finish so colour contrast is measured on the settled screen (reduced motion is on). */
async function settle(page: Page) {
  await page
    .waitForFunction(() => document.getAnimations().every((a) => a.playState !== "running"), null, {
      timeout: 5_000,
    })
    .catch(() => {});
}

async function scan(page: Page, label: string) {
  await settle(page);
  const result = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze();
  const summary = (impacts: (string | null | undefined)[]) =>
    result.violations
      .filter((v) => impacts.includes(v.impact))
      .map((v) => ({
        rule: v.id,
        impact: v.impact,
        help: v.help,
        where: v.nodes.slice(0, 5).map((n) => n.target.join(" ")),
      }));
  const minor = summary(["moderate", "minor"]);
  if (minor.length) {
    test
      .info()
      .annotations.push({ type: `a11y (non-blocking): ${label}`, description: JSON.stringify(minor) });
  }
  return summary([...BLOCKING]);
}

/**
 * Zero serious/critical axe findings on this screen, in both themes. Leaves the page in the light theme and
 * with reduced motion emulated (so later steps aren't slowed by animations).
 */
export async function expectAccessible(page: Page, name: string) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const setDark = (dark: boolean) =>
    page.evaluate((d) => document.documentElement.classList.toggle("dark", d), dark);
  const light = await scan(page, `${name} (light)`);
  await setDark(true);
  const dark = await scan(page, `${name} (dark)`);
  await setDark(false);
  expect({ light, dark }, `serious/critical accessibility findings on ${name}`).toEqual({
    light: [],
    dark: [],
  });
}
