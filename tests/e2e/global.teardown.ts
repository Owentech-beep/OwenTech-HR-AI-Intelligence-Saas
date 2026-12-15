import { test as teardown } from "@playwright/test";
import { connect, ensureFixture, resetRunData, setPlatformAdmin } from "./support/fixture";

teardown("E2E clean-up: remove run data and the test platform-admin grant", async () => {
  const db = connect();
  try {
    const { ids } = await ensureFixture(db);
    await setPlatformAdmin(db, ids.owner, false);
    if (!process.env.E2E_KEEP_DATA) await resetRunData(db);
  } finally {
    await db.sql.end({ timeout: 5 });
  }
});
