import type { CompanyRole } from "@owentech/shared";

/** Display labels only — what each role may do is decided by the API. */
export const ROLE_LABEL: Record<CompanyRole, string> = {
  company_admin: "Company admin",
  hr_manager: "HR manager",
  line_manager: "Line manager",
  employee: "Employee",
};
