import { useId, useRef, useState } from "react";
import { DOCUMENT_CATEGORY_LABELS, ErrorCode } from "@owentech/shared";
import { useAuth } from "../auth/AuthContext";
import { ApiError, archiveDocument } from "../lib/api";
import {
  ACCEPTED_FILE_TYPES,
  fileProblem,
  formatBytes,
  isInProgress,
  type DocumentGroup,
} from "../lib/knowledge";
import { UPLOAD_STEP_LABEL, uploadDocument, uploadErrorMessage, type UploadStep } from "../lib/uploadFlow";
import { DocumentStatusBadge } from "./DocumentStatusBadge";
import { FileTypeTile } from "./FileDropzone";
import { dangerButton, rowButton, rowDangerButton, secondaryButton } from "./buttons";

interface DocumentRowProps {
  group: DocumentGroup;
  /** Called after a change, with a confirmation to show; the page then reloads the list. */
  onChanged: (message: string) => void;
}

const dateFormat = new Intl.DateTimeFormat("en-ZA", { day: "numeric", month: "short", year: "numeric" });

function formatDate(value: string): string {
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? value : dateFormat.format(d);
}

/** One document (all its versions) with its status, failure reason and actions. Text is rendered as text only. */
export function DocumentRow({ group, onChanged }: DocumentRowProps) {
  const { getAccessToken } = useAuth();
  const { latest, live } = group;
  const id = useId();
  const fileInput = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<UploadStep | null>(null);
  const [archiving, setArchiving] = useState<"idle" | "confirm" | "working">("idle");
  const [error, setError] = useState<string | null>(null);

  const archived = latest.status === "archived";
  const busy = step !== null || archiving === "working";
  const canReplace = !archived && !isInProgress(latest.status);
  const showsOlderLive = live !== null && live.id !== latest.id;

  async function token(): Promise<string> {
    const accessToken = await getAccessToken();
    if (!accessToken) throw new ApiError(401, ErrorCode.UNAUTHENTICATED, "No session", null);
    return accessToken;
  }

  async function replace(file: File) {
    setError(null);
    setArchiving("idle");
    const problem = fileProblem(file);
    if (problem) {
      setError(problem);
      return;
    }
    setStep("preparing");
    try {
      await uploadDocument(
        file,
        { kind: "version", documentId: latest.id },
        { accessToken: await token() },
        setStep,
      );
      setStep(null);
      onChanged(
        `A new version of “${latest.title}” is being processed. The current version stays in use until it’s ready.`,
      );
    } catch (err) {
      setError(uploadErrorMessage(err));
      setStep(null);
    }
  }

  async function archive() {
    setError(null);
    setArchiving("working");
    try {
      await archiveDocument(latest.id, { accessToken: await token() });
      setArchiving("idle");
      onChanged(`“${latest.title}” was archived. It will no longer be used to answer questions.`);
    } catch (err) {
      setError(uploadErrorMessage(err));
      setArchiving("idle");
    }
  }

  const meta = [
    DOCUMENT_CATEGORY_LABELS[latest.category],
    `Version ${latest.version}`,
    formatBytes(latest.fileSizeBytes),
    latest.pageCount ? `${latest.pageCount} ${latest.pageCount === 1 ? "page" : "pages"}` : null,
    `Updated ${formatDate(latest.updatedAt)}`,
  ].filter(Boolean);

  const titleId = `${id}-title`;

  return (
    <li
      aria-labelledby={titleId}
      className="flex flex-col gap-3 p-4 sm:flex-row sm:items-start sm:gap-4 sm:p-5"
    >
      <FileTypeTile fileName={latest.originalFileName} />

      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h3 id={titleId} className="font-medium break-words text-foreground">
            {latest.title}
          </h3>
          <DocumentStatusBadge status={latest.status} />
        </div>
        <p className="truncate text-sm text-muted-foreground" title={latest.originalFileName}>
          {latest.originalFileName}
        </p>
        <p className="text-xs text-muted-foreground">{meta.join(" · ")}</p>

        {latest.status === "failed" && latest.failureReason ? (
          <p className="text-sm text-pretty text-danger">{latest.failureReason}</p>
        ) : null}
        {latest.status === "uploading" ? (
          <p className="text-sm text-muted-foreground">
            The file never finished uploading. Use “Replace file” to try again.
          </p>
        ) : null}
        {showsOlderLive ? (
          <p className="text-sm text-muted-foreground">
            Version {live.version} is still in use until a newer one is ready.
          </p>
        ) : null}
        {latest.status === "active" ? (
          <p className="text-sm text-muted-foreground">
            {latest.chunkCount.toLocaleString("en-ZA")} sections ready for the HR assistant.
          </p>
        ) : null}

        {step ? (
          <p role="status" className="text-sm text-brand-text">
            {UPLOAD_STEP_LABEL[step]}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        ) : null}
        {archiving === "confirm" ? (
          <div
            role="group"
            aria-label={`Confirm archiving ${latest.title}`}
            className="mt-2 flex flex-wrap items-center gap-2 rounded-xl border border-danger/30 bg-danger-soft p-3"
          >
            <p className="w-full text-sm text-danger sm:w-auto sm:flex-1">
              Archive every version? It stops being used for answers. The file is kept in private storage.
            </p>
            <button type="button" className={dangerButton} onClick={() => void archive()}>
              Archive
            </button>
            <button type="button" className={secondaryButton} onClick={() => setArchiving("idle")}>
              Keep it
            </button>
          </div>
        ) : null}
      </div>

      {!archived ? (
        <div className="flex shrink-0 flex-wrap gap-1 sm:justify-end">
          <input
            ref={fileInput}
            type="file"
            accept={ACCEPTED_FILE_TYPES}
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void replace(file);
            }}
          />
          <button
            type="button"
            className={rowButton}
            disabled={busy || !canReplace}
            title={canReplace ? undefined : "Wait until processing has finished"}
            aria-label={`Replace file for ${latest.title}`}
            onClick={() => fileInput.current?.click()}
          >
            Replace file
          </button>
          <button
            type="button"
            className={rowDangerButton}
            disabled={busy || archiving === "confirm"}
            aria-label={`${archiving === "working" ? "Archiving" : "Archive"} ${latest.title}`}
            onClick={() => setArchiving("confirm")}
          >
            {archiving === "working" ? "Archiving…" : "Archive"}
          </button>
        </div>
      ) : null}
    </li>
  );
}
