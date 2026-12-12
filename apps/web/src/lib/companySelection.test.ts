import { vi } from "vitest";
import { clearSelectedCompanyId, getSelectedCompanyId, setSelectedCompanyId } from "./companySelection";

describe("company selection storage", () => {
  beforeEach(() => window.localStorage.clear());

  it("stores, reads and clears the selection", () => {
    expect(getSelectedCompanyId()).toBeNull();
    setSelectedCompanyId("company-1");
    expect(getSelectedCompanyId()).toBe("company-1");
    clearSelectedCompanyId();
    expect(getSelectedCompanyId()).toBeNull();
  });

  it("never throws when storage is unavailable", () => {
    const boom = () => {
      throw new DOMException("denied", "SecurityError");
    };
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(boom);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(boom);
    vi.spyOn(Storage.prototype, "removeItem").mockImplementation(boom);

    expect(() => setSelectedCompanyId("company-1")).not.toThrow();
    expect(getSelectedCompanyId()).toBeNull();
    expect(() => clearSelectedCompanyId()).not.toThrow();
  });
});
