import type { CompanyRole, Permission } from "@owentech/shared";
import {
  BookOpenText,
  Building2,
  ChartNoAxesColumn,
  Inbox,
  LayoutDashboard,
  LifeBuoy,
  MessagesSquare,
  UserRound,
  type LucideIcon,
} from "lucide-react";
import { canShow, type WorkspaceState } from "../../workspace/WorkspaceContext";

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  /** Shown only when the active role has this permission (display only; the API decides access). */
  permission?: Permission;
  /** Shown only to these roles (for areas that have no API permission yet). */
  roles?: readonly CompanyRole[];
  /** Built in a later milestone: the page explains what is coming. */
  soon?: boolean;
  /** Shown only to OwenTech platform admins (display only; the API checks platform_admins). */
  platformOnly?: boolean;
}

export interface NavGroup {
  id: string;
  label: string;
  items: NavItem[];
}

/** The sidebar, in the Fernly layout: a "Menu" group for the work and a "General" group for the rest. */
export const NAV_GROUPS: NavGroup[] = [
  {
    id: "menu",
    label: "Menu",
    items: [
      { to: "/", label: "Home", icon: LayoutDashboard },
      { to: "/assistant", label: "HR assistant", icon: MessagesSquare },
      { to: "/documents", label: "Documents", icon: BookOpenText, permission: "knowledge.read" },
      { to: "/requests", label: "HR requests", icon: Inbox },
      { to: "/usage", label: "Usage", icon: ChartNoAxesColumn, permission: "usage.read" },
    ],
  },
  {
    id: "general",
    label: "General",
    items: [
      { to: "/platform", label: "Platform", icon: Building2, platformOnly: true },
      { to: "/me", label: "My account", icon: UserRound },
      { to: "/help", label: "Help", icon: LifeBuoy },
    ],
  },
];

export function isVisible(item: NavItem, state: WorkspaceState): boolean {
  if (item.platformOnly) return state.kind === "ready" && state.me.isPlatformAdmin;
  if (item.permission) return canShow(state, item.permission);
  if (item.roles) return state.kind === "ready" && !!state.active && item.roles.includes(state.active.role);
  return true;
}

export function visibleGroups(state: WorkspaceState): NavGroup[] {
  return NAV_GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => isVisible(i, state)) })).filter(
    (g) => g.items.length > 0,
  );
}

/** The nav item a path belongs to: exact match for "/", longest prefix otherwise. */
export function activeItem(pathname: string, items: NavItem[]): NavItem | undefined {
  if (pathname === "/") return items.find((i) => i.to === "/");
  return items
    .filter((i) => i.to !== "/" && (pathname === i.to || pathname.startsWith(`${i.to}/`)))
    .sort((a, b) => b.to.length - a.to.length)[0];
}
