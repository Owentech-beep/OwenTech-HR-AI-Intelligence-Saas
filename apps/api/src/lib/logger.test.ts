import { Writable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createLogger, serializeError } from "./logger";

function capture() {
  const lines: string[] = [];
  const stream = new Writable({
    write(chunk, _enc, cb) {
      lines.push(String(chunk));
      cb();
    },
  });
  return { logger: createLogger("info", "test", stream), lines };
}

/** Shaped like postgres.js's PostgresError. */
function postgresError(message: string, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(message), {
    name: "PostgresError",
    severity: "ERROR",
    code: "42501",
    routine: "aclcheck_error",
    detail: "Key (email)=(jane@acme.co.za) already exists.",
    ...extra,
  });
}

describe("serializeError (security review M3)", () => {
  it("drops Drizzle's query text and parameters but keeps the SQLSTATE", () => {
    const err = Object.assign(
      new Error(
        'Failed query: insert into "user_profiles" ("id", "email") values ($1, $2)\nparams: 0f9b…,jane@acme.co.za',
      ),
      { name: "DrizzleQueryError", cause: postgresError("permission denied for table user_profiles") },
    );
    const out = serializeError(err);
    const text = JSON.stringify(out);
    expect(text).not.toContain("jane@acme.co.za");
    expect(text).not.toContain("params");
    expect(text).not.toContain("insert into");
    expect(out).toMatchObject({
      type: "DrizzleQueryError",
      code: "42501",
      message: "permission denied for table user_profiles",
    });
  });

  it("masks values Postgres quotes in its own message and never logs `detail`", () => {
    const out = serializeError(
      postgresError('invalid input syntax for type uuid: "jane@acme.co.za"', { code: "22P02" }),
    );
    const text = JSON.stringify(out);
    expect(text).not.toContain("jane@acme.co.za");
    expect(text).not.toContain("Key (email)");
    expect(out.message).toBe('invalid input syntax for type uuid: "[value]"');
  });

  it("logs only the code for connection errors (their message names the database host)", () => {
    const err = Object.assign(
      new Error("write CONNECTION_DESTROYED aws-0-eu-west-1.pooler.supabase.com:5432"),
      {
        code: "CONNECTION_DESTROYED",
      },
    );
    expect(serializeError(err)).toEqual({ type: "Error", code: "CONNECTION_DESTROYED" });
  });

  it("masks email addresses in ordinary errors, including the stack and cause", () => {
    const err = new Error("could not invite jane@acme.co.za", { cause: new Error("bob@acme.co.za bounced") });
    const text = JSON.stringify(serializeError(err));
    expect(text).not.toMatch(/@acme\.co\.za/);
    expect(text).toContain("could not invite [email]");
  });

  it("is wired into createLogger for the `err` key", () => {
    const { logger, lines } = capture();
    logger.error(
      {
        err: Object.assign(new Error("Failed query ... params: jane@acme.co.za"), {
          name: "DrizzleQueryError",
        }),
      },
      "unhandled error",
    );
    expect(lines.join("")).not.toContain("jane@acme.co.za");
    expect(JSON.parse(lines[0]!).err).toEqual({ type: "DrizzleQueryError" });
  });
});
