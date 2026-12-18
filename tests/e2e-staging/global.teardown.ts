import { test as teardown } from "@playwright/test";
import { connect, resetRunData } from "../e2e/support/fixture";

teardown("staging clean-up: remove everything this run created (not the audit trail)", async () => {
  const db = connect();
  try {
    await resetRunData(db);
  } finally {
    await db.sql.end({ timeout: 5 });
  }
});
