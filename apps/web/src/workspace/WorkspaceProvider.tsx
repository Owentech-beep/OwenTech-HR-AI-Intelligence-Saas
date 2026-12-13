import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ErrorCode, type MeResponse } from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { ApiError, fetchMe } from "../lib/api";
import { COMPANY_CHANGED_EVENT, clearSelectedCompanyId, getSelectedCompanyId } from "../lib/companySelection";
import { activeMembership, WorkspaceContext, type WorkspaceState } from "./WorkspaceContext";

/**
 * Loads the signed-in user's profile and memberships once for the app shell (name, company, which menu
 * items to show). Pages that need fresh data still call the API themselves.
 */
export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { getAccessToken } = useAuth();
  const [state, setState] = useState<WorkspaceState>({ kind: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const [selected, setSelected] = useState<string | null>(() => getSelectedCompanyId());

  useEffect(() => {
    const onChange = () => setSelected(getSelectedCompanyId());
    window.addEventListener(COMPANY_CHANGED_EVENT, onChange);
    return () => window.removeEventListener(COMPANY_CHANGED_EVENT, onChange);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;

    async function load(): Promise<MeResponse> {
      const accessToken = await getAccessToken();
      if (!accessToken) throw new ApiError(401, ErrorCode.UNAUTHENTICATED, "No session", null);
      try {
        return await fetchMe({ accessToken, signal });
      } catch (err) {
        if (err instanceof ApiError && err.code === ErrorCode.TENANT_MISMATCH && getSelectedCompanyId()) {
          clearSelectedCompanyId();
          return fetchMe({ accessToken, companyId: null, signal });
        }
        throw err;
      }
    }

    load()
      .then((me) => {
        if (!signal.aborted)
          setState({ kind: "ready", me, active: activeMembership(me, getSelectedCompanyId()) });
      })
      .catch((error: unknown) => {
        if (!signal.aborted) setState({ kind: "error", error });
      });
    return () => controller.abort();
  }, [getAccessToken, reloadKey]);

  const value = useMemo(() => {
    const current: WorkspaceState =
      state.kind === "ready" ? { ...state, active: activeMembership(state.me, selected) } : state;
    return { state: current, reload: () => setReloadKey((k) => k + 1) };
  }, [state, selected]);

  return <WorkspaceContext value={value}>{children}</WorkspaceContext>;
}
