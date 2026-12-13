import { useState, type DragEvent } from "react";
import { ACCEPTED_FILE_TYPES, MAX_UPLOAD_LABEL, formatBytes, mimeTypeForFileName } from "../lib/knowledge";

/** Small "PDF" / "DOCX" tile used for chosen files and document rows. */
export function FileTypeTile({ fileName }: { fileName: string }) {
  const isPdf = mimeTypeForFileName(fileName) === "application/pdf";
  return (
    <span
      aria-hidden="true"
      className={`grid size-10 shrink-0 place-items-center rounded-xl text-xs font-semibold ${
        isPdf ? "bg-danger-soft text-danger" : "bg-brand-soft text-brand-text"
      }`}
    >
      {isPdf ? "PDF" : "DOCX"}
    </span>
  );
}

function UploadIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="size-5"
    >
      <path d="M12 16V4m0 0-4 4m4-4 4 4" />
      <path d="M4 16v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
    </svg>
  );
}

interface FileDropzoneProps {
  id: string;
  file: File | null;
  onFile: (file: File | null) => void;
  /** Problem with the chosen file, shown under the zone and linked with aria-describedby. */
  error?: string | null;
  disabled?: boolean;
}

/**
 * Drop area backed by a real file input, so it works by keyboard and screen reader (Tab to it, Enter/Space
 * opens the picker). Checks here are hints only: the API and worker validate the file again.
 */
export function FileDropzone({ id, file, onFile, error, disabled = false }: FileDropzoneProps) {
  const [dragging, setDragging] = useState(false);
  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  function onDrop(e: DragEvent<HTMLLabelElement>) {
    e.preventDefault();
    setDragging(false);
    if (disabled) return;
    const dropped = e.dataTransfer.files[0];
    if (dropped) onFile(dropped);
  }

  return (
    <div className="space-y-2">
      {file ? (
        <div className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3">
          <FileTypeTile fileName={file.name} />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-medium text-foreground" title={file.name}>
              {file.name}
            </p>
            <p className="text-xs text-muted-foreground">{formatBytes(file.size)}</p>
          </div>
          <button
            type="button"
            disabled={disabled}
            onClick={() => onFile(null)}
            className="min-h-11 rounded-full px-3 text-sm font-medium text-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-brand-600 focus-visible:outline-none disabled:opacity-50"
          >
            Choose another file
          </button>
        </div>
      ) : (
        <label
          htmlFor={id}
          onDragOver={(e) => {
            e.preventDefault();
            if (!disabled) setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={onDrop}
          className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed px-4 py-8 text-center transition-colors focus-within:ring-2 focus-within:ring-brand-600 focus-within:ring-offset-2 motion-reduce:transition-none ${
            dragging ? "border-brand-600 bg-brand-soft" : "border-border bg-muted hover:bg-muted"
          } ${error ? "border-danger/60" : ""}`}
        >
          <span className="grid size-10 place-items-center rounded-xl border border-border bg-card text-foreground shadow-sm">
            <UploadIcon />
          </span>
          <span className="text-sm font-medium text-foreground">
            Drop a file here or <span className="text-brand-text underline underline-offset-2">browse</span>
          </span>
          <span id={hintId} className="text-xs text-muted-foreground">
            PDF or Word (.docx) · up to {MAX_UPLOAD_LABEL} · text-based, not scanned
          </span>
          <input
            id={id}
            type="file"
            accept={ACCEPTED_FILE_TYPES}
            disabled={disabled}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? `${hintId} ${errorId}` : hintId}
            className="sr-only"
            onChange={(e) => {
              onFile(e.target.files?.[0] ?? null);
              e.target.value = ""; // allow picking the same file again after removing it
            }}
          />
        </label>
      )}
      {error ? (
        <p id={errorId} className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
