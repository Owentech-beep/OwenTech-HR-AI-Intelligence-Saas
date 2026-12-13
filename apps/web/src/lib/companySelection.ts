/**
 * Remembers which company a multi-company user is working in. This is only a preference:
 * the API checks the selection against the user's own memberships on every request.
 * localStorage can throw (privacy mode, disabled storage), so every access is guarded.
 */
const STORAGE_KEY = "owentech.selectedCompanyId";

/** Fired on window when the selection changes, so the app shell can follow along. */
export const COMPANY_CHANGED_EVENT = "owentech:company-changed";

function announce(): void {
  window.dispatchEvent(new Event(COMPANY_CHANGED_EVENT));
}

export function getSelectedCompanyId(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setSelectedCompanyId(companyId: string): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, companyId);
  } catch {
    // Storage unavailable: the choice lasts for this page view only.
  }
  announce();
}

export function clearSelectedCompanyId(): void {
  try {
    window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing to clear.
  }
  announce();
}
