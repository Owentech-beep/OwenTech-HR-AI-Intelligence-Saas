import { useEffect } from "react";
import { act, render, screen } from "@testing-library/react";
import { vi } from "vitest";
import { AuthError } from "@supabase/supabase-js";
import { useAuth, type AuthContextValue } from "./AuthContext";
import { AuthProvider } from "./AuthProvider";
import { getSelectedCompanyId, setSelectedCompanyId } from "../lib/companySelection";

type Listener = (event: string, session: unknown) => void;

const fake = vi.hoisted(() => {
  const state = { listener: null as null | ((event: string, session: unknown) => void) };
  const auth = {
    onAuthStateChange: vi.fn((cb: (event: string, session: unknown) => void) => {
      state.listener = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    }),
    getSession: vi.fn(),
    signInWithOtp: vi.fn(),
    verifyOtp: vi.fn(),
    setSession: vi.fn(),
    signOut: vi.fn(),
  };
  return { state, auth, configured: { value: true } };
});

vi.mock("../lib/supabase", () => ({
  getSupabase: () => (fake.configured.value ? { auth: fake.auth } : null),
}));

const session = { access_token: "tok-abc", user: { id: "u1", email: "thandi@example.test" } };

let ctx: AuthContextValue;
function Probe() {
  const value = useAuth();
  useEffect(() => {
    ctx = value;
  });
  return <p data-testid="status">{value.status}</p>;
}

function renderProvider() {
  return render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );
}

function emit(event: string, s: unknown) {
  act(() => (fake.state.listener as Listener)(event, s));
}

describe("AuthProvider", () => {
  beforeEach(() => {
    fake.configured.value = true;
    fake.state.listener = null;
    window.localStorage.clear();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  it("starts loading, then follows auth state changes", () => {
    renderProvider();
    expect(screen.getByTestId("status")).toHaveTextContent("loading");
    emit("INITIAL_SESSION", null);
    expect(screen.getByTestId("status")).toHaveTextContent("signedOut");
    emit("SIGNED_IN", session);
    expect(screen.getByTestId("status")).toHaveTextContent("signedIn");
    expect(ctx.user).toEqual({ id: "u1", email: "thandi@example.test" });
  });

  it("reports unconfigured when public Supabase settings are missing", () => {
    fake.configured.value = false;
    renderProvider();
    expect(screen.getByTestId("status")).toHaveTextContent("unconfigured");
  });

  it("returns the current access token", async () => {
    fake.auth.getSession.mockResolvedValue({ data: { session } });
    renderProvider();
    await expect(ctx.getAccessToken()).resolves.toBe("tok-abc");
  });

  it("requests a magic link via /auth/confirm on this origin without creating accounts", async () => {
    fake.auth.signInWithOtp.mockResolvedValue({ data: {}, error: null });
    renderProvider();
    await expect(ctx.sendMagicLink("thandi@example.test")).resolves.toBe("sent");
    expect(fake.auth.signInWithOtp).toHaveBeenCalledWith({
      email: "thandi@example.test",
      options: {
        emailRedirectTo: `${window.location.origin}/auth/confirm?next=%2F`,
        shouldCreateUser: false,
      },
    });
  });

  it("carries a same-site next path in the magic link, and drops an off-site one", async () => {
    fake.auth.signInWithOtp.mockResolvedValue({ data: {}, error: null });
    renderProvider();
    await ctx.sendMagicLink("thandi@example.test", "/accept-invitation?invitationId=abc");
    await ctx.sendMagicLink("thandi@example.test", "//evil.example");
    const redirects = fake.auth.signInWithOtp.mock.calls.map(
      (c) => new URL((c[0] as { options: { emailRedirectTo: string } }).options.emailRedirectTo),
    );
    expect(redirects[0]!.searchParams.get("next")).toBe("/accept-invitation?invitationId=abc");
    expect(redirects[1]!.searchParams.get("next")).toBe("/");
  });

  it("verifies an emailed token_hash (magiclink is sent as the 'email' type)", async () => {
    fake.auth.verifyOtp.mockResolvedValue({ data: {}, error: null });
    renderProvider();
    await expect(ctx.verifyEmailLink("hash-1", "invite")).resolves.toBe("ok");
    await expect(ctx.verifyEmailLink("hash-2", "magiclink")).resolves.toBe("ok");
    expect(fake.auth.verifyOtp).toHaveBeenNthCalledWith(1, { token_hash: "hash-1", type: "invite" });
    expect(fake.auth.verifyOtp).toHaveBeenNthCalledWith(2, { token_hash: "hash-2", type: "email" });
  });

  it("reports expired/used links as 'invalid' and network trouble as 'failed'", async () => {
    fake.auth.verifyOtp
      .mockResolvedValueOnce({
        data: {},
        error: new AuthError("Token has expired or is invalid", 403, "otp_expired"),
      })
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderProvider();
    await expect(ctx.verifyEmailLink("old", "invite")).resolves.toBe("invalid");
    await expect(ctx.verifyEmailLink("x", "invite")).resolves.toBe("failed");
  });

  it("signs in with the tokens of a default Supabase email link only after Supabase accepts them", async () => {
    fake.auth.setSession
      .mockResolvedValueOnce({ data: {}, error: null })
      .mockResolvedValueOnce({ data: {}, error: new AuthError("invalid JWT", 401, "bad_jwt") })
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderProvider();
    await expect(ctx.adoptLinkSession("at", "rt")).resolves.toBe("ok");
    expect(fake.auth.setSession).toHaveBeenCalledWith({ access_token: "at", refresh_token: "rt" });
    await expect(ctx.adoptLinkSession("forged", "rt")).resolves.toBe("invalid");
    await expect(ctx.adoptLinkSession("at", "rt")).resolves.toBe("failed");
  });

  it("reports 'sent' for an unknown email so accounts can't be discovered", async () => {
    fake.auth.signInWithOtp.mockResolvedValue({
      data: {},
      error: new AuthError("Signups not allowed for otp", 422, "otp_disabled"),
    });
    renderProvider();
    await expect(ctx.sendMagicLink("nobody@example.test")).resolves.toBe("sent");
  });

  it("reports 'failed' for rate limits and network errors", async () => {
    fake.auth.signInWithOtp.mockResolvedValueOnce({
      data: {},
      error: new AuthError("Too many", 429, "over_email_send_rate_limit"),
    });
    fake.auth.signInWithOtp.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    renderProvider();
    await expect(ctx.sendMagicLink("thandi@example.test")).resolves.toBe("failed");
    await expect(ctx.sendMagicLink("thandi@example.test")).resolves.toBe("failed");
  });

  it("signs out, clears the company selection and falls back to a local sign-out", async () => {
    setSelectedCompanyId("company-1");
    fake.auth.signOut
      .mockResolvedValueOnce({ error: new AuthError("offline", 0) })
      .mockResolvedValueOnce({ error: null });
    renderProvider();
    await ctx.signOut();
    expect(getSelectedCompanyId()).toBeNull();
    expect(fake.auth.signOut).toHaveBeenNthCalledWith(2, { scope: "local" });
  });
});
