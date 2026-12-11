import type { ApiErrorBody, UploadResponse } from "@docsays/shared";
import { ApiError, reportIfSessionExpired } from "./api";

export const ACCEPTED_EXTENSIONS = [".pdf", ".docx", ".txt", ".md"];
export const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

/** A new document goes into a chat (each chat answers from its own); a new version stays in its document's. */
export type UploadMode =
  | { mode: "auto"; chatId: string }
  | { mode: "separate"; chatId: string }
  | { mode: "new_version"; documentId: string };

/**
 * Uploads one file through the same-origin /api proxy. Uses XMLHttpRequest because fetch
 * cannot report upload progress.
 */
export function uploadFile(
  file: File,
  target: UploadMode,
  onProgress: (fraction: number) => void,
  signal?: AbortSignal,
): Promise<UploadResponse> {
  return new Promise((resolve, reject) => {
    const form = new FormData();
    form.append("mode", target.mode);
    if (target.mode === "new_version") form.append("documentId", target.documentId);
    else form.append("chatId", target.chatId);
    form.append("file", file, file.name);

    const xhr = new XMLHttpRequest();
    xhr.open("POST", "/api/documents");
    xhr.withCredentials = true;
    xhr.responseType = "json";
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    xhr.onload = () => {
      const body = xhr.response as unknown;
      if (xhr.status === 202) return resolve(body as UploadResponse);
      const error = (body as ApiErrorBody | null)?.error;
      if (error && typeof error.code === "string") {
        const issues = Array.isArray(error.details) ? error.details : [];
        const conflict = error.details && !Array.isArray(error.details) ? error.details : undefined;
        const apiError = new ApiError(xhr.status, error.code, error.message, issues, error.requestId, conflict);
        reportIfSessionExpired(apiError);
        return reject(apiError);
      }
      reject(new ApiError(xhr.status, "NETWORK", "The server is not responding. Try again in a moment."));
    };
    xhr.onerror = () => reject(new ApiError(0, "NETWORK", "Could not reach the server. Check your connection and try again."));
    xhr.onabort = () => reject(new DOMException("Upload cancelled", "AbortError"));
    signal?.addEventListener("abort", () => xhr.abort());
    xhr.send(form);
  });
}

/** Checks what the browser can know before sending: the name and the size. */
export function precheck(file: File): string | null {
  const name = file.name.toLowerCase();
  if (!ACCEPTED_EXTENSIONS.some((ext) => name.endsWith(ext))) {
    return `“${file.name}” is not a supported file. Upload a PDF, Word (.docx), text (.txt) or Markdown (.md) file.`;
  }
  if (file.size > MAX_UPLOAD_BYTES) return `“${file.name}” is larger than the 50 MB limit.`;
  if (file.size === 0) return `“${file.name}” is empty.`;
  return null;
}
