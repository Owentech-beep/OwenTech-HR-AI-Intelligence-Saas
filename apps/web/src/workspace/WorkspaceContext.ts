import { createContext, useContext } from "react";
import { hasPermission, type MeResponse, type Permission } from "@owentech/shared";

export type Membership = MeResponse["memberships"][number];

export type WorkspaceState =
  | { kind: "loading" }
  | { kind: "error"; error: unknown }
  | { kind: "ready"; me: MeResponse; active: Membership | null };

export interface WorkspaceContextValue {
  state: WorkspaceState;
  reload: () => void;
}

export const WorkspaceContext = createContext<WorkspaceContextValue>({
  state: { kind: "loading" },
  reload: () => {},
});

export function useWorkspace(): WorkspaceContextValue {
  return useContext(WorkspaceContext);
}

/**
 * Whether to SHOW something for the active role. Display only: the API checks every request itself.
 * While the workspace is loading or failed, nothing role-gated is shown.
 */
export function canShow(state: WorkspaceState, permission: Permission): boolean {
  return state.kind === "ready" && state.active !== null && hasPermission(state.active.role, permission);
}

/** The company the user is working in: the saved choice if still valid, otherwise their only company. */
export function activeMembership(me: MeResponse, selectedCompanyId: string | null): Membership | null {
  return (
    me.memberships.find((m) => m.company.id === selectedCompanyId) ??
    (me.memberships.length === 1 ? (me.memberships[0] ?? null) : null)
  );
}
