import type { Page } from "@playwright/test";
import { makePdf } from "../../apps/api/test/support/document-fixtures";
import { expect, expectAccessible, test } from "../e2e/support/guards";
import {
  E2E_COMPANY,
  INVITED_EMPLOYEE_PREFIX,
  PEOPLE,
  connect,
  ensureFixture,
  stagingInvitationLink,
} from "../e2e/support/fixture";
import { openOneTimeLink, signIn } from "../e2e/support/session";

/**
 * M10 staging journeys (M9 journeys adapted to what staging has): the admin adds a policy and it is embedded
 * with the real Voyage model; test search finds it; an invited employee joins; the assistant answers from the
 * policy, or (with no Claude credit yet) says it isn't available; the employee raises an HR request; the HR
 * manager replies and resolves it; the admin's Usage page loads. Every page is the deployed build behind
 * Render's real security headers: any CSP violation fails the test, and the main screens are checked with axe.
 *
 * Not here (covered elsewhere): sending invitation emails (example.com would bounce; see
 * stagingInvitationLink), the n8n alert (Actions → Simulate incident (staging)).
 */
test.describe.configure({ mode: "serial" });

const RUN = Date.now().toString(36);
const EMPLOYEE = `${INVITED_EMPLOYEE_PREFIX}${RUN}@example.com`;
const POLICY_TITLE = `Leave policy (E2E ${RUN})`;
const REQUEST_TITLE = `Parking at the office (E2E ${RUN})`;
let requestPath = "";

/** Real embeddings on a free Voyage key may wait out rate limits, so allow five minutes. */
const IN_USE_TIMEOUT = { timeout: 300_000 };
const SLOW = { timeout: 60_000 };

async function policyPdf(): Promise<Buffer> {
  return makePdf([
    [
      { text: "Annual Leave Policy", size: 18 },
      "Employees receive 15 working days of annual leave each year.",
      "Annual leave is requested from your line manager at least two weeks ahead.",
      "Unused annual leave may be carried over for up to six months.",
    ],
  ]);
}

async function inUse(page: Page) {
  const row = page.getByRole("listitem").filter({ hasText: POLICY_TITLE }).filter({ hasText: "Version 1" });
  await expect(row.getByText("In use")).toBeVisible(IN_USE_TIMEOUT);
}

test("1. the admin uploads a leave policy, it goes into use and test search finds it", async ({ page }) => {
  await signIn(page, PEOPLE.admin, "/documents");
  await page
    .getByRole("button", { name: /upload (your first )?document/i })
    .first()
    .click();
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({ name: "leave-policy.pdf", mimeType: "application/pdf", buffer: await policyPdf() });
  await page.getByLabel("Title").fill(POLICY_TITLE);
  await page.getByLabel("Category").selectOption("leave_policy");
  await page.getByRole("button", { name: "Upload document" }).last().click();
  await inUse(page);
  await expectAccessible(page, "Documents, with a document in use");

  await page.getByLabel("Question").fill("How many days of annual leave do I get?");
  await page.getByRole("button", { name: "Search", exact: true }).click();
  const results = page.getByRole("region", { name: "Test search" });
  await expect(results.getByText(/matching passages?, best first/)).toBeVisible(SLOW);
  await expect(results.getByText(POLICY_TITLE).first()).toBeVisible();
});

test("2. an invited employee accepts the invitation and joins the company", async ({ page }) => {
  const db = connect();
  let link: string;
  try {
    const { companyId, ids } = await ensureFixture(db);
    link = await stagingInvitationLink(db, EMPLOYEE, companyId, ids.admin);
  } finally {
    await db.sql.end({ timeout: 5 });
  }
  await openOneTimeLink(page, link);
  await expect(page.getByText(E2E_COMPANY.name).first()).toBeVisible(SLOW);
  await expectAccessible(page, "Accept invitation");
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page).not.toHaveURL(/accept-invitation/, SLOW);
});

test("3. the assistant answers from the policy, or says it isn't available yet", async ({ page }) => {
  const status = page.waitForResponse((r) => /\/api\/v1\/assistant\/status/.test(r.url()), SLOW);
  await signIn(page, EMPLOYEE, "/assistant");
  const { available } = (await (await status).json()) as { available: boolean };
  if (!available) {
    test
      .info()
      .annotations.push({ type: "note", description: "No Claude key on staging: checked the notice" });
    await expect(page.getByText("The assistant isn’t available yet")).toBeVisible();
    await expectAccessible(page, "Assistant, not available yet");
    return;
  }
  await page
    .getByPlaceholder("Ask about leave, working hours, benefits…")
    .fill("How many days of annual leave do I get?");
  await page.getByRole("button", { name: "Send question" }).click();
  const answer = page.getByRole("article", { name: "Answer from the HR assistant" }).last();
  await expect(answer).toContainText("15", { timeout: 120_000 });
  await expect(answer.getByRole("button", { name: /Source 1:/ })).toBeVisible();
  await expectAccessible(page, "Assistant with a cited answer");
});

test("4. the employee raises an HR request", async ({ page }) => {
  await signIn(page, EMPLOYEE, "/requests/new");
  await page.getByLabel("Title").fill(REQUEST_TITLE);
  await page.getByLabel("Category").selectOption("policies");
  await page.getByLabel(/^Details/).fill("Is there staff parking at the office, and do I need to book it?");
  await expectAccessible(page, "New HR request");
  await page.getByRole("button", { name: "Send to HR" }).click();
  await expect(page).toHaveURL(/\/requests\/[0-9a-f-]{36}$/, SLOW);
  requestPath = new URL(page.url()).pathname;
});

test("5. the HR manager replies and resolves it, and the employee sees the answer", async ({
  page,
  newUserPage,
}) => {
  expect(requestPath).not.toBe("");
  await signIn(page, PEOPLE.hr, requestPath);
  await page.getByLabel("Your reply").fill("Yes: bays 1 to 20 are for staff, no booking needed.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("bays 1 to 20 are for staff")).toBeVisible(SLOW);
  await page.getByLabel("Status").selectOption("resolved");
  await expect(page.getByLabel("Status")).toHaveValue("resolved", SLOW);
  await expectAccessible(page, "HR request, HR manager's view");

  const employee = await newUserPage();
  await signIn(employee, EMPLOYEE, requestPath);
  await expect(employee.getByText("Resolved").first()).toBeVisible();
  await expect(employee.getByText("bays 1 to 20 are for staff")).toBeVisible();
});

test("6. the admin's Usage page loads", async ({ page }) => {
  await signIn(page, PEOPLE.admin, "/usage");
  await expect(page.getByRole("heading", { name: "Usage", level: 1 })).toBeVisible();
  await expect(page.getByText("We couldn’t load your usage")).toHaveCount(0);
  await expectAccessible(page, "Usage");
});
