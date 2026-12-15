import { rmSync, mkdirSync } from "node:fs";
import { test as setup } from "@playwright/test";
import {
  assertDevStackStopped,
  connect,
  ensureFixture,
  resetRunData,
  setPlatformAdmin,
} from "./support/fixture";

setup("E2E fixture: synthetic company, accounts and a clean slate", async () => {
  await assertDevStackStopped();
  const outbox = process.env.E2E_OUTBOX_DIR!;
  rmSync(outbox, { recursive: true, force: true });
  mkdirSync(outbox, { recursive: true });
  const db = connect();
  try {
    const { ids } = await ensureFixture(db);
    await resetRunData(db); // leftovers from an interrupted run
    await setPlatformAdmin(db, ids.owner, true);
  } finally {
    await db.sql.end({ timeout: 5 });
  }
});
