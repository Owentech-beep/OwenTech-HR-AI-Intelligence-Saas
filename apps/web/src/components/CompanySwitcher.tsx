import { useId } from "react";
import type { MeResponse } from "@owentech/shared";

interface CompanySwitcherProps {
  memberships: MeResponse["memberships"];
  selectedCompanyId: string | null;
  onSelect: (companyId: string) => void;
}

/** Native select so it works with keyboard, screen readers and mobile pickers without extra code. */
export function CompanySwitcher({ memberships, selectedCompanyId, onSelect }: CompanySwitcherProps) {
  const id = useId();
  const hintId = `${id}-hint`;

  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium text-slate-900">
        Active company
      </label>
      <select
        id={id}
        aria-describedby={hintId}
        value={selectedCompanyId ?? ""}
        onChange={(e) => {
          if (e.target.value) onSelect(e.target.value);
        }}
        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2.5 text-base text-slate-900 focus-visible:border-brand-600 focus-visible:ring-2 focus-visible:ring-brand-600/30 focus-visible:outline-none sm:max-w-sm sm:text-sm"
      >
        {selectedCompanyId ? null : (
          <option value="" disabled>
            Choose a company…
          </option>
        )}
        {memberships.map((m) => (
          <option key={m.membershipId} value={m.company.id}>
            {m.company.name}
          </option>
        ))}
      </select>
      <p id={hintId} className="text-sm text-slate-600">
        You belong to more than one company. Choose the one you want to work in.
      </p>
    </div>
  );
}
