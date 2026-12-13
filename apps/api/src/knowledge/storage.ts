import { createClient } from "@supabase/supabase-js";
import { IngestionError } from "./ingestion/errors";

/**
 * Private document storage (Supabase Storage, bucket from migration 0012). Server-side only: the service-role
 * key never leaves this module, and paths are always chosen by the server (see storagePathFor in service.ts).
 */
export interface DocumentStorage {
  readonly bucket: string;
  /** One-time upload URL for exactly this path (Supabase signed upload, ~2 h validity, no overwrite). */
  createSignedUpload(path: string): Promise<{ signedUrl: string; token: string; path: string }>;
  /** Size and content type of an uploaded object, or null when nothing has been uploaded there. */
  stat(path: string): Promise<{ size: number; contentType: string | null } | null>;
  /** Downloads the object; throws IngestionError (transient) on storage failures. */
  download(path: string, maxBytes: number): Promise<Buffer>;
}

export class StorageUnavailableError extends Error {
  constructor() {
    super("document storage unavailable");
    this.name = "StorageUnavailableError";
  }
}

/** Supabase Storage reports a missing object as 404, or 400 "Object not found". */
function isNotFound(error: unknown): boolean {
  const e = error as { status?: number; statusCode?: string | number; message?: string };
  const status = Number(e.status ?? e.statusCode);
  return status === 404 || (status === 400 && /not found/i.test(e.message ?? ""));
}

export function createSupabaseDocumentStorage(opts: {
  supabaseUrl: string;
  serviceRoleKey: string;
  bucket: string;
}): DocumentStorage {
  const client = createClient(opts.supabaseUrl, opts.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const bucket = () => client.storage.from(opts.bucket);

  return {
    bucket: opts.bucket,

    async createSignedUpload(path) {
      const { data, error } = await bucket().createSignedUploadUrl(path, { upsert: false });
      if (error || !data) throw new StorageUnavailableError();
      return { signedUrl: data.signedUrl, token: data.token, path: data.path };
    },

    async stat(path) {
      const exists = await bucket().exists(path);
      if (!exists.data) {
        if (exists.error && !isNotFound(exists.error)) throw new StorageUnavailableError();
        return null;
      }
      const { data, error } = await bucket().info(path);
      if (error || !data) throw new StorageUnavailableError();
      return { size: Number(data.size ?? 0), contentType: data.contentType ?? null };
    },

    async download(path, maxBytes) {
      let blob: Blob | null;
      try {
        const { data, error } = await bucket().download(path);
        if (error) {
          if (isNotFound(error)) throw new IngestionError("upload_missing");
          throw new IngestionError("storage_unavailable", false);
        }
        blob = data;
      } catch (err) {
        if (err instanceof IngestionError) throw err;
        throw new IngestionError("storage_unavailable", false);
      }
      if (!blob) throw new IngestionError("upload_missing");
      if (blob.size > maxBytes) throw new IngestionError("file_too_large");
      return Buffer.from(await blob.arrayBuffer());
    },
  };
}
