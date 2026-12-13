import { useId, useState, type FormEvent } from "react";
import {
  DOCUMENT_CATEGORIES,
  DOCUMENT_CATEGORY_LABELS,
  ErrorCode,
  type DocumentCategory,
  type KnowledgeDocument,
} from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { ApiError } from "../lib/api";
import { fileProblem, titleFromFileName } from "../lib/knowledge";
import { UPLOAD_STEP_LABEL, uploadDocument, uploadErrorMessage, type UploadStep } from "../lib/uploadFlow";
import { FileDropzone } from "./FileDropzone";
import { Notice } from "./Notice";
import { primaryButton, secondaryButton } from "./buttons";

interface DocumentUploadFormProps {
  onUploaded: (doc: KnowledgeDocument) => void;
  /** Omit to hide the Cancel button (e.g. when the form is the page's empty state). */
  onCancel?: () => void;
}

type FieldErrors = Partial<Record<"file" | "title" | "effectiveTo", string>>;

const inputClass =
  "mt-1 block min-h-11 w-full rounded-xl border border-border bg-card px-3 py-2 text-foreground focus-visible:border-brand-600 focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none aria-invalid:border-danger";

/** Upload a new policy document: file, title, category and optional effective dates. */
export function DocumentUploadForm({ onUploaded, onCancel }: DocumentUploadFormProps) {
  const { getAccessToken } = useAuth();
  const id = useId();
  const [file, setFile] = useState<File | null>(null);
  const [title, setTitle] = useState("");
  const [titleEdited, setTitleEdited] = useState(false);
  const [category, setCategory] = useState<DocumentCategory>("employee_handbook");
  const [effectiveFrom, setEffectiveFrom] = useState("");
  const [effectiveTo, setEffectiveTo] = useState("");
  const [errors, setErrors] = useState<FieldErrors>({});
  const [step, setStep] = useState<UploadStep | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const busy = step !== null;

  function chooseFile(next: File | null) {
    setFile(next);
    setFailure(null);
    setErrors((e) => ({ ...e, file: next ? (fileProblem(next) ?? undefined) : undefined }));
    if (next && !titleEdited) setTitle(titleFromFileName(next.name));
  }

  function validate(): FieldErrors {
    const found: FieldErrors = {};
    if (!file) found.file = "Choose a PDF or Word (.docx) file.";
    else {
      const problem = fileProblem(file);
      if (problem) found.file = problem;
    }
    const t = title.trim();
    if (t.length < 2 || t.length > 200) found.title = "Enter a title of 2–200 characters.";
    if (effectiveFrom && effectiveTo && effectiveTo < effectiveFrom) {
      found.effectiveTo = "The end date must be on or after the start date.";
    }
    return found;
  }

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const found = validate();
    setErrors(found);
    setFailure(null);
    if (Object.keys(found).length > 0 || !file) return;

    setStep("preparing");
    try {
      const accessToken = await getAccessToken();
      if (!accessToken) throw new ApiError(401, ErrorCode.UNAUTHENTICATED, "No session", null);
      const doc = await uploadDocument(
        file,
        {
          kind: "new",
          title: title.trim(),
          category,
          effectiveFrom: effectiveFrom || null,
          effectiveTo: effectiveTo || null,
        },
        { accessToken },
        setStep,
      );
      onUploaded(doc);
    } catch (err) {
      setFailure(uploadErrorMessage(err));
      setStep(null);
    }
  }

  const fileId = `${id}-file`;
  const titleId = `${id}-title`;
  const categoryId = `${id}-category`;
  const fromId = `${id}-from`;
  const toId = `${id}-to`;

  return (
    <form noValidate onSubmit={(e) => void onSubmit(e)} className="space-y-5" aria-busy={busy}>
      <FileDropzone id={fileId} file={file} onFile={chooseFile} error={errors.file} disabled={busy} />

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor={titleId} className="text-sm font-medium text-foreground">
            Title
          </label>
          <input
            id={titleId}
            value={title}
            maxLength={200}
            disabled={busy}
            onChange={(e) => {
              setTitle(e.target.value);
              setTitleEdited(true);
            }}
            aria-invalid={errors.title ? true : undefined}
            aria-describedby={errors.title ? `${titleId}-error` : undefined}
            className={inputClass}
          />
          {errors.title ? (
            <p id={`${titleId}-error`} className="mt-1 text-sm text-danger">
              {errors.title}
            </p>
          ) : null}
        </div>

        <div className="sm:col-span-2">
          <label htmlFor={categoryId} className="text-sm font-medium text-foreground">
            Category
          </label>
          <select
            id={categoryId}
            value={category}
            disabled={busy}
            onChange={(e) => setCategory(e.target.value as DocumentCategory)}
            className={inputClass}
          >
            {DOCUMENT_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {DOCUMENT_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label htmlFor={fromId} className="text-sm font-medium text-foreground">
            Effective from <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <input
            id={fromId}
            type="date"
            value={effectiveFrom}
            disabled={busy}
            onChange={(e) => setEffectiveFrom(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor={toId} className="text-sm font-medium text-foreground">
            Effective until <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <input
            id={toId}
            type="date"
            value={effectiveTo}
            min={effectiveFrom || undefined}
            disabled={busy}
            onChange={(e) => setEffectiveTo(e.target.value)}
            aria-invalid={errors.effectiveTo ? true : undefined}
            aria-describedby={errors.effectiveTo ? `${toId}-error` : undefined}
            className={inputClass}
          />
          {errors.effectiveTo ? (
            <p id={`${toId}-error`} className="mt-1 text-sm text-danger">
              {errors.effectiveTo}
            </p>
          ) : null}
        </div>
      </div>

      <p className="text-xs text-pretty text-muted-foreground">
        Don’t upload documents with personal information such as ID numbers, bank details or medical records.
        Files containing South African ID numbers are rejected.
      </p>

      {failure ? (
        <Notice tone="error" title="Upload didn’t finish">
          {failure}
        </Notice>
      ) : null}

      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy} className={primaryButton}>
          {busy ? "Uploading…" : "Upload document"}
        </button>
        {onCancel ? (
          <button type="button" disabled={busy} onClick={onCancel} className={secondaryButton}>
            Cancel
          </button>
        ) : null}
        <p role="status" className="text-sm text-muted-foreground">
          {step ? UPLOAD_STEP_LABEL[step] : ""}
        </p>
      </div>
    </form>
  );
}
