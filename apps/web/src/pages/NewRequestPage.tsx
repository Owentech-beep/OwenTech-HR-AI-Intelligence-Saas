import { useId, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate, useSearchParams } from "react-router";
import { ChevronLeft, ShieldAlert } from "lucide-react";
import {
  REQUEST_CATEGORIES,
  REQUEST_CATEGORY_LABELS,
  REQUEST_SUBJECT_MAX,
  REQUEST_SUBJECT_MIN,
  REQUEST_TEXT_MAX,
  type RequestCategory,
} from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { Notice } from "../components/Notice";
import { PageHeader } from "../components/ui/PageHeader";
import { primaryButton, rowButton } from "../components/buttons";
import { createRequest, requestErrorCopy } from "../lib/requests";

const inputClass =
  "mt-1 block min-h-11 w-full rounded-xl border border-border bg-card px-3 py-2 text-foreground focus-visible:border-brand-600 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none aria-invalid:border-danger";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** What the assistant page passes along when the employee asks HR from an abstention. */
export interface FromAssistantState {
  question?: string;
}

export function prefillFromQuestion(question: string | undefined) {
  const q = (question ?? "").replace(/\s+/g, " ").trim();
  if (!q) return { subject: "", description: "" };
  const subject = q.length > REQUEST_SUBJECT_MAX ? `${q.slice(0, REQUEST_SUBJECT_MAX - 1).trimEnd()}…` : q;
  return {
    subject,
    description: `I asked the HR assistant: “${q.slice(0, 1500)}”\nIt couldn’t find the answer in our HR documents.`,
  };
}

/** Raise an HR request, blank or pre-filled from an assistant answer that couldn't help (`?from=<message id>`). */
export function NewRequestPage() {
  const navigate = useNavigate();
  const location = useLocation();
  const [params] = useSearchParams();
  const { getAccessToken } = useAuth();
  const from = params.get("from");
  const sourceMessageId = from && UUID.test(from) ? from : undefined;
  const initial = prefillFromQuestion((location.state as FromAssistantState | null)?.question);

  const ids = { subject: useId(), category: useId(), description: useId(), hint: useId() };
  const [subject, setSubject] = useState(initial.subject);
  const [category, setCategory] = useState<RequestCategory | "">("");
  const [description, setDescription] = useState(initial.description);
  const [errors, setErrors] = useState<{ subject?: string; category?: string }>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    const next: typeof errors = {};
    if (subject.trim().length < REQUEST_SUBJECT_MIN) next.subject = "Give your request a short title.";
    if (!category) next.category = "Choose the closest category.";
    setErrors(next);
    if (Object.keys(next).length || !category) return;
    setBusy(true);
    setFailure(null);
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) throw new Error("no session");
      const r = await createRequest(
        {
          subject: subject.trim(),
          description: description.trim(),
          category,
          ...(sourceMessageId ? { sourceMessageId } : {}),
        },
        { accessToken },
      );
      void navigate(`/requests/${r.request.id}`, { state: { created: !r.existing, existing: r.existing } });
    } catch (err) {
      setFailure(requestErrorCopy(err, "We couldn’t send your request."));
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <Link to="/requests" className={`${rowButton} -ml-3`}>
        <ChevronLeft aria-hidden="true" className="size-4" />
        HR requests
      </Link>
      <PageHeader
        id="h-new-request"
        title="New HR request"
        description="Your HR team will see this request and reply here. Only you and HR can read it."
      />

      {sourceMessageId ? (
        <Notice tone="info" title="From your HR assistant conversation" assertive={false}>
          We’ve started this request with your question. Your chat itself stays private: HR only sees what you
          send here.
        </Notice>
      ) : null}

      <form
        noValidate
        onSubmit={(e) => void submit(e)}
        className="space-y-5 rounded-[20px] bg-card p-5 shadow-card"
        aria-busy={busy}
      >
        <div>
          <label htmlFor={ids.subject} className="text-sm font-medium">
            Title
          </label>
          <input
            id={ids.subject}
            value={subject}
            maxLength={REQUEST_SUBJECT_MAX}
            disabled={busy}
            onChange={(e) => setSubject(e.target.value)}
            aria-invalid={errors.subject ? true : undefined}
            aria-describedby={errors.subject ? `${ids.subject}-error` : undefined}
            className={inputClass}
          />
          {errors.subject ? (
            <p id={`${ids.subject}-error`} className="mt-1 text-sm text-danger">
              {errors.subject}
            </p>
          ) : null}
        </div>

        <div>
          <label htmlFor={ids.category} className="text-sm font-medium">
            Category
          </label>
          <select
            id={ids.category}
            value={category}
            disabled={busy}
            onChange={(e) => setCategory(e.target.value as RequestCategory)}
            aria-invalid={errors.category ? true : undefined}
            aria-describedby={errors.category ? `${ids.category}-error` : undefined}
            className={inputClass}
          >
            <option value="">Choose a category</option>
            {REQUEST_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {REQUEST_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
          {errors.category ? (
            <p id={`${ids.category}-error`} className="mt-1 text-sm text-danger">
              {errors.category}
            </p>
          ) : null}
        </div>

        <div>
          <label htmlFor={ids.description} className="text-sm font-medium">
            Details <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <textarea
            id={ids.description}
            value={description}
            maxLength={REQUEST_TEXT_MAX}
            rows={6}
            disabled={busy}
            onChange={(e) => setDescription(e.target.value)}
            aria-describedby={ids.hint}
            className={`${inputClass} resize-y`}
          />
          <p
            id={ids.hint}
            className="mt-1.5 flex items-start gap-1.5 text-xs text-pretty text-muted-foreground"
          >
            <ShieldAlert aria-hidden="true" className="mt-px size-3.5 flex-none" />
            Don’t include ID numbers, bank details or medical information. HR will ask if they need anything
            sensitive. {description.length.toLocaleString("en-ZA")} /{" "}
            {REQUEST_TEXT_MAX.toLocaleString("en-ZA")}
          </p>
        </div>

        {failure ? (
          <Notice tone="error" title="Your request wasn’t sent">
            {failure}
          </Notice>
        ) : null}

        <div className="flex flex-wrap gap-3">
          <button type="submit" className={primaryButton} disabled={busy}>
            {busy ? "Sending…" : "Send to HR"}
          </button>
          <Link to="/requests" className={rowButton}>
            Cancel
          </Link>
        </div>
      </form>
    </div>
  );
}
