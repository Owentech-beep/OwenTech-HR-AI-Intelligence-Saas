import { describe, expect, it, beforeAll } from "vitest";
import { randomUUID } from "node:crypto";
import { SignJWT, generateKeyPair } from "jose";
import { createSupabaseJwtVerifier, InvalidTokenError, type TokenVerifier } from "./jwt";
import { createTestKeys, TEST_ISSUER, TEST_SUPABASE_URL } from "../../test/support/harness";

const b64url = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

describe("Supabase JWT verifier", () => {
  let keys: Awaited<ReturnType<typeof createTestKeys>>;
  let verify: TokenVerifier;
  const sub = randomUUID();

  beforeAll(async () => {
    keys = await createTestKeys();
    verify = createSupabaseJwtVerifier({
      supabaseUrl: TEST_SUPABASE_URL,
      keys: keys.jwks,
      clockToleranceSec: 0,
    });
  });

  it("accepts a valid token and returns the identity", async () => {
    const token = await keys.sign({
      sub,
      email: "Ann@Example.com",
      user_metadata: { full_name: " Ann Test " },
    });
    await expect(verify(token)).resolves.toEqual({
      userId: sub,
      email: "ann@example.com",
      fullName: "Ann Test",
    });
  });

  it("rejects an expired token", async () => {
    const token = await keys.sign({ sub }, { expiresIn: Math.floor(Date.now() / 1000) - 60 });
    await expect(verify(token)).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it("rejects the wrong issuer", async () => {
    const token = await keys.sign({ sub, iss: "https://evil.example/auth/v1" });
    await expect(verify(token)).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it("rejects the wrong audience", async () => {
    const token = await keys.sign({ sub, aud: "anon" });
    await expect(verify(token)).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it("rejects a token signed by a different key (bad signature)", async () => {
    const other = await generateKeyPair("ES256");
    const token = await new SignJWT({ sub, role: "authenticated" })
      .setProtectedHeader({ alg: "ES256", kid: "test-key" })
      .setIssuer(TEST_ISSUER)
      .setAudience("authenticated")
      .setExpirationTime("1h")
      .sign(other.privateKey);
    await expect(verify(token)).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it("rejects a tampered payload", async () => {
    const token = await keys.sign({ sub });
    const [h, , s] = token.split(".");
    const forged = `${h}.${b64url({ sub: randomUUID(), iss: TEST_ISSUER, aud: "authenticated", exp: 9999999999 })}.${s}`;
    await expect(verify(forged)).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it("rejects alg: none", async () => {
    const payload = { sub, iss: TEST_ISSUER, aud: "authenticated", role: "authenticated", exp: 9999999999 };
    const unsigned = `${b64url({ alg: "none", typ: "JWT" })}.${b64url(payload)}.`;
    await expect(verify(unsigned)).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it("rejects a shared-secret HS256 token", async () => {
    const token = await new SignJWT({ sub, role: "authenticated" })
      .setProtectedHeader({ alg: "HS256", kid: "test-key" })
      .setIssuer(TEST_ISSUER)
      .setAudience("authenticated")
      .setExpirationTime("1h")
      .sign(new TextEncoder().encode("x".repeat(32)));
    await expect(verify(token)).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it("rejects a missing or non-UUID subject", async () => {
    await expect(verify(await keys.sign({}))).rejects.toBeInstanceOf(InvalidTokenError);
    await expect(verify(await keys.sign({ sub: "not-a-uuid" }))).rejects.toBeInstanceOf(InvalidTokenError);
  });

  it("rejects anonymous users and non-authenticated roles", async () => {
    await expect(verify(await keys.sign({ sub, is_anonymous: true }))).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
    await expect(verify(await keys.sign({ sub, role: "service_role" }))).rejects.toBeInstanceOf(
      InvalidTokenError,
    );
  });

  it("rejects garbage", async () => {
    await expect(verify("not.a.jwt")).rejects.toBeInstanceOf(InvalidTokenError);
  });
});
