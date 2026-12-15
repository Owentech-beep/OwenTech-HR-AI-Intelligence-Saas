import { expect, type Page } from "@playwright/test";
import { connect, signInUrl } from "./fixture";

/** Signs `email` in with a one-time link (no email sent) and waits until the signed-in shell is showing. */
export async function signIn(page: Page, email: string, next = "/") {
  const db = connect();
  try {
    await page.goto(await signInUrl(db, email, next));
  } finally {
    await db.sql.end({ timeout: 5 });
  }
  await expect(page.getByRole("button", { name: /^Account menu for/ })).toBeVisible();
}
