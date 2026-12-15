import type { Page } from "@playwright/test";
import { makePdf } from "../../apps/api/test/support/document-fixtures";
import { expect, expectAccessible, test } from "./support/guards";
import { invitationLink } from "./support/outbox";
import { INVITED_EMPLOYEE_PREFIX, PEOPLE, accessToken, connect } from "./support/fixture";
import { signIn } from "./support/session";

/**
 * M9 end-to-end journeys (Technical Spec §16) in a real browser against the dev project, in order:
 * the admin adds a policy; an invited employee joins and gets a cited answer; an unsupported question becomes
 * an HR request; the HR manager resolves it; the admin replaces the policy and the next answer uses the new
 * text; an incident alert reaches the n8n stand-in and the OwenTech owner resolves it.
 * All names and policies are synthetic. Answers come from the E2E stand-in model, which quotes the cited passage.
 * Every test also fails on a CSP violation, and the main screens are checked with axe on the way (guards.ts).
 */
test.describe.configure({ mode: "serial" });

const RUN = Date.now().toString(36);
const EMPLOYEE = `${INVITED_EMPLOYEE_PREFIX}${RUN}@example.com`;
const POLICY_TITLE = `Leave policy (E2E ${RUN})`;
const API = "http://localhost:3100/api/v1";
let requestUrl = "";

async function policyPdf(days: number): Promise<Buffer> {
  return makePdf([
    [
      { text: "Annual Leave Policy", size: 18 },
      `Employees receive ${days} working days of annual leave each year.`,
      "Annual leave is requested from your line manager at least two weeks ahead.",
      "Unused annual leave may be carried over for up to six months.",
    ],
  ]);
}

async function waitUntilInUse(page: Page, title: string, version: number) {
  // The page refreshes statuses itself while a document is processing. The row shows the latest version, so
  // waiting for "Version N" and "In use" together skips the moment the old version is still in use.
  const row = page
    .getByRole("listitem")
    .filter({ hasText: title })
    .filter({ hasText: `Version ${version}` });
  await expect(row.getByText("In use")).toBeVisible({ timeout: 120_000 });
}

/** Answering makes many round trips to the remote dev database, so allow a minute. */
const ANSWER_TIMEOUT = { timeout: 60_000 };

async function ask(page: Page, question: string) {
  await page.getByPlaceholder("Ask about leave, working hours, benefits…").fill(question);
  await page.getByRole("button", { name: "Send question" }).click();
}

test("4a. the company admin uploads a leave policy and it goes into use", async ({ page }) => {
  await signIn(page, PEOPLE.admin, "/documents");
  await page
    .getByRole("button", { name: /upload (your first )?document/i })
    .first()
    .click();
  await page
    .locator('input[type="file"]')
    .first()
    .setInputFiles({
      name: "leave-policy-v1.pdf",
      mimeType: "application/pdf",
      buffer: await policyPdf(15),
    });
  await page.getByLabel("Title").fill(POLICY_TITLE);
  await page.getByLabel("Category").selectOption("leave_policy");
  await page.getByRole("button", { name: "Upload document" }).last().click();
  await waitUntilInUse(page, POLICY_TITLE, 1);
  await expectAccessible(page, "Documents, with a document in use");
});

test("1. an invited employee joins and gets a cited answer to a supported question", async ({ page }) => {
  // There is no invite screen yet, so the admin invites through the API (the same call a screen would make).
  const db = connect();
  try {
    const token = await accessToken(db, PEOPLE.admin);
    const res = await fetch(`${API}/company/invitations`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ email: EMPLOYEE, role: "employee" }),
    });
    expect(res.status).toBe(201);
  } finally {
    await db.sql.end({ timeout: 5 });
  }

  await page.goto(invitationLink(EMPLOYEE));
  await expect(page.getByText("E2E Protea (synthetic)").first()).toBeVisible();
  await expectAccessible(page, "Accept invitation");
  await page.getByRole("button", { name: "Accept invitation" }).click();
  await expect(page).not.toHaveURL(/accept-invitation/);

  await page.goto("/assistant");
  await ask(page, "How many days of annual leave do I get?");
  const answer = page.getByRole("article", { name: "Answer from the HR assistant" }).last();
  await expect(answer).toContainText("15 working days of annual leave", ANSWER_TIMEOUT);
  await expect(
    answer.getByRole("button", { name: new RegExp(`Source 1: ${POLICY_TITLE.replace(/[()]/g, "\\$&")}`) }),
  ).toBeVisible();
  await expectAccessible(page, "Assistant with a cited answer");
});

test("2. an unsupported question is passed to HR as a request", async ({ page }) => {
  await signIn(page, EMPLOYEE, "/assistant");
  await ask(page, "Can I bring my dog to the office on Fridays?");
  const reply = page.getByRole("article", { name: "The assistant couldn’t answer" }).last();
  await expect(reply).toBeVisible(ANSWER_TIMEOUT);
  await expectAccessible(page, "Assistant, question it couldn't answer");
  await reply.getByRole("link", { name: "Create HR request" }).click();

  await expect(page.getByLabel("Title")).not.toHaveValue("");
  await expectAccessible(page, "New HR request, filled from the chat");
  await page.getByLabel("Category").selectOption("policies");
  await page.getByRole("button", { name: "Send to HR" }).click();
  await expect(page).toHaveURL(/\/requests\/[0-9a-f-]{36}$/);
  requestUrl = new URL(page.url()).pathname;
});

test("3. the HR manager resolves the request and the employee sees it", async ({ page, newUserPage }) => {
  expect(requestUrl).not.toBe("");
  await signIn(page, PEOPLE.hr, requestUrl);
  await page.getByLabel("Your reply").fill("Pets aren't allowed in the office, but thank you for asking.");
  await page.getByRole("button", { name: "Send reply" }).click();
  await expect(page.getByText("Pets aren't allowed in the office")).toBeVisible();
  await page.getByLabel("Status").selectOption("resolved");
  // Saving makes several round trips to the remote dev database (about 6 s seen), so allow 30 s.
  await expect(page.getByLabel("Status")).toHaveValue("resolved", { timeout: 30_000 });
  await expectAccessible(page, "HR request, HR manager's view");

  const employee = await newUserPage();
  await signIn(employee, EMPLOYEE, requestUrl);
  await expect(employee.getByText("Resolved").first()).toBeVisible();
  await expect(employee.getByText("Pets aren't allowed in the office")).toBeVisible();
  await expectAccessible(employee, "HR request, employee's view");
});

test("4b + 5. the admin replaces the policy and the next answer uses the new text", async ({
  page,
  newUserPage,
}) => {
  await signIn(page, PEOPLE.admin, "/documents");
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: `Replace file for ${POLICY_TITLE}` }).click();
  await (
    await chooser
  ).setFiles({ name: "leave-policy-v2.pdf", mimeType: "application/pdf", buffer: await policyPdf(18) });
  await waitUntilInUse(page, POLICY_TITLE, 2);

  const employee = await newUserPage();
  await signIn(employee, EMPLOYEE, "/assistant");
  await ask(employee, "How many days of annual leave do I get now?");
  const answer = employee.getByRole("article", { name: "Answer from the HR assistant" }).last();
  await expect(answer).toContainText("18 working days of annual leave", ANSWER_TIMEOUT);
  await expect(answer).not.toContainText("15 working days");
});

test("6. an incident alert reaches the n8n stand-in and the OwenTech owner resolves it", async ({ page }) => {
  const correlation = `e2e-${RUN}`;
  const db = connect();
  try {
    await db.sql`select app.record_incident('alerts.simulation', 'scenario_e2e', ${correlation}, null)`;
  } finally {
    await db.sql.end({ timeout: 5 });
  }
  await expect
    .poll(
      async () => {
        const r = (await fetch("http://127.0.0.1:5679/e2e/deliveries").then((x) => x.json())) as {
          accepted: { correlationId: string | null }[];
        };
        return r.accepted.some((d) => d.correlationId === correlation);
      },
      { timeout: 30_000 },
    )
    .toBe(true);

  await signIn(page, PEOPLE.owner, "/platform");
  const item = page.getByRole("listitem").filter({ hasText: `request ${correlation}` });
  await expect(item).toBeVisible();
  await expect(item.getByText("Alert: Emailed")).toBeVisible();
  await expectAccessible(page, "Platform, open incidents");
  await item.getByRole("button", { name: "Resolve" }).click();
  await item.getByLabel(/What fixed it/).fill("E2E simulation, nothing to fix");
  await item.getByRole("button", { name: "Mark resolved" }).click();
  await expect(page.getByText("Incident resolved.")).toBeVisible();
});
