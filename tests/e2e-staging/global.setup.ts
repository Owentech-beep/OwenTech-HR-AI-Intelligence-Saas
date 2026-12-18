import { test as setup } from "@playwright/test";
import { connect, ensureFixture, resetRunData } from "../e2e/support/fixture";

setup("staging fixture: synthetic company, accounts and a clean slate", async () => {
  const db = connect(); // refuses unless this is the staging workflow on the staging project
  try {
    await ensureFixture(db);
    await resetRunData(db); // leftovers from an interrupted run
  } finally {
    await db.sql.end({ timeout: 5 });
  }
});
