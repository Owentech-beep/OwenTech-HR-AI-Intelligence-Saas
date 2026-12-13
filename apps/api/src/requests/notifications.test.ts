import { describe, expect, it, vi } from "vitest";
import { EmailError, createResendEmailSender } from "../notifications/email";
import { notifyPayloadSchema, renderEmail, type NotifyPayload } from "./notifications";

const base: NotifyPayload = {
  template: "request_created",
  requestId: "5e6f7a8b-9c0d-4e5f-8a6b-7c8d9e0f1a2b",
  number: 12,
  category: "pay_and_benefits",
  status: "open",
  audience: "hr",
  recipients: ["6f7a8b9c-0d1e-4f6a-9b7c-8d9e0f1a2b3c"],
};

describe("renderEmail", () => {
  it("names the request by number and category and links to it", () => {
    const e = renderEmail(base, "https://app.example/");
    expect(e.subject).toBe("New HR request #12 (Pay and benefits)");
    expect(e.text).toContain("https://app.example/requests/5e6f7a8b-9c0d-4e5f-8a6b-7c8d9e0f1a2b");
    expect(e.text).toContain("doesn't include the request's details");
  });

  it("uses wording for the requester", () => {
    expect(
      renderEmail({ ...base, template: "request_status", status: "resolved", audience: "requester" }, "x")
        .subject,
    ).toBe("Your HR request #12 is now resolved");
    expect(
      renderEmail(
        { ...base, template: "request_status", status: "waiting_for_employee", audience: "requester" },
        "x",
      ).text,
    ).toMatch(/HR needs something from you/);
    expect(renderEmail({ ...base, template: "request_comment", audience: "requester" }, "x").subject).toBe(
      "HR replied to your request #12",
    );
    expect(renderEmail({ ...base, template: "request_comment", audience: "hr" }, "x").subject).toBe(
      "New reply on HR request #12",
    );
  });

  it("accepts only ids, a number, fixed codes and recipients (no free text)", () => {
    expect(notifyPayloadSchema.safeParse(base).success).toBe(true);
    expect(notifyPayloadSchema.safeParse({ ...base, subject: "Salary dispute" }).success).toBe(false);
    expect(notifyPayloadSchema.safeParse({ ...base, recipients: [] }).success).toBe(false);
    expect(notifyPayloadSchema.safeParse({ ...base, recipients: ["someone@example.com"] }).success).toBe(
      false,
    );
  });
});

describe("Resend sender", () => {
  const msg = { to: "hr@example.test", subject: "S", text: "T", idempotencyKey: "job:user" };

  it("posts one email with the idempotency key and the key in the header only", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}", { status: 200 }));
    await createResendEmailSender({
      apiKey: "re_test_key_123",
      from: "HR <hr@x.test>",
      fetch: fetchMock,
    }).send(msg);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.resend.com/emails");
    expect(init.headers).toMatchObject({
      Authorization: "Bearer re_test_key_123",
      "Idempotency-Key": "job:user",
    });
    expect(JSON.parse(init.body)).toEqual({
      from: "HR <hr@x.test>",
      to: ["hr@example.test"],
      subject: "S",
      text: "T",
    });
  });

  it("classifies failures: retry outages and rate limits, not rejected messages", async () => {
    const sender = (status: number) =>
      createResendEmailSender({
        apiKey: "re_test_key_123",
        from: "x",
        fetch: vi.fn().mockResolvedValue(new Response("secret body", { status })),
      });
    const err = async (status: number) =>
      (await sender(status)
        .send(msg)
        .catch((e: unknown) => e)) as EmailError;
    expect(await err(429)).toMatchObject({ code: "rate_limited", retryable: true });
    expect(await err(503)).toMatchObject({ code: "unavailable", retryable: true });
    expect(await err(422)).toMatchObject({ code: "rejected", retryable: false });
    expect((await err(500)).message).not.toContain("secret body");
    const down = createResendEmailSender({
      apiKey: "k".repeat(12),
      from: "x",
      fetch: vi.fn().mockRejectedValue(new Error("ECONNRESET")),
    });
    expect(await down.send(msg).catch((e: unknown) => e)).toMatchObject({
      code: "unavailable",
      retryable: true,
    });
  });
});
