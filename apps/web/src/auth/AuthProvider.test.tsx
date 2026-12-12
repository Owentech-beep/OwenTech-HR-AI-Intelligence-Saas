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

  it("requests a magic link back to this origin without creating accounts", async () => {
    fake.auth.signInWithOtp.mockResolvedValue({ data: {}, error: null });
    renderProvider();
    await expect(ctx.sendMagicLink("thandi@example.test")).resolves.toBe("sent");
    expect(fake.auth.signInWithOtp).toHaveBeenCalledWith({
      email: "thandi@example.test",
      options: { emailRedirectTo: window.location.origin, shouldCreateUser: false },
    });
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
