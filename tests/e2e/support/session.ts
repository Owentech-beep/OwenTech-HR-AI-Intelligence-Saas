import { expect, type Page } from "@playwright/test";
import { connect, signInUrl } from "./fixture";

/**
 * Opens a one-time sign-in or invitation link. If navigation fails, the error names the page but never the
 * link: it holds a usable token, and the staging run's logs are public.
 */
export async function openOneTimeLink(page: Page, url: string) {
  try {
    await page.goto(url);
  } catch (err) {
    const path = new URL(url).pathname;
    // eslint-disable-next-line preserve-caught-error -- the cause quotes the link, which holds a usable token
    throw new Error(`E2E: could not open the one-time link for ${path} (${(err as Error).name})`);
  }
}

/** Signs `email` in with a one-time link (no email sent) and waits until the signed-in shell is showing. */
export async function signIn(page: Page, email: string, next = "/") {
  const db = connect();
  try {
    await openOneTimeLink(page, await signInUrl(db, email, next));
  } finally {
    await db.sql.end({ timeout: 5 });
  }
  await expect(page.getByRole("button", { name: /^Account menu for/ })).toBeVisible();
}
