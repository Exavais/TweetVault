import type { Media } from "../types/tweet";

const defaultApiBase =
  import.meta.env.DEV ||
  (typeof window !== "undefined" && window.location.port === "4173")
    ? "http://127.0.0.1:8000"
    : "";

export const API_BASE_URL: string = (
  import.meta.env.VITE_API_BASE_URL ?? defaultApiBase
).replace(/\/+$/, "");

export const MAX_MEDIA_PER_ARCHIVE = 20;

export function getStorageUrl(relPath: string | null | undefined): string | null {
  if (!relPath) return null;
  const normalized = relPath.replace(/\\/g, "/").replace(/^\/+/, "");
  const encoded = normalized
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  return `${API_BASE_URL}/${encoded}`;
}

export function getPreviewImageUrl(urlOrPath: string | null | undefined): string | null {
  if (!urlOrPath) return null;
  const trimmed = urlOrPath.trim();
  if (!trimmed) return null;
  if (/^https?:\/\//i.test(trimmed)) {
    return `${API_BASE_URL}/api/import/media-proxy?url=${encodeURIComponent(trimmed)}`;
  }
  return getStorageUrl(trimmed);
}

export function isVideoMedia(media: Pick<Media, "media_type">): boolean {
  return media.media_type.toLowerCase().startsWith("video");
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes || bytes <= 0) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
