export interface User {
  id: number;
  twitter_id: string;
  username: string;
  display_name: string | null;
  avatar_path: string | null;
}

export interface UserProfileHistoryItem {
  id: number;
  user_id: number;
  username: string;
  display_name: string | null;
  avatar_path: string | null;
  recorded_at: string;
}

export interface UserStats extends User {
  archive_count: number;
  history_count: number;
  previous_usernames: string[];
}

export interface Media {
  id: number;
  filename: string;
  file_path: string;
  thumbnail_path?: string | null;
  media_type: "image" | "video" | string;
  width?: number | null;
  height?: number | null;
  size?: number | null;
  sha256?: string | null;
  spoiler: boolean;
}

export interface Tag {
  id: number;
  name: string;
}

export interface TagStats extends Tag {
  archive_count: number;
}

export interface CommentHistoryItem {
  id: number;
  comment_id: number;
  content: string;
  created_at: string;
}

export interface CommentItem {
  id: number;
  archive_id: number;
  content: string;
  created_at: string;
  updated_at: string;
  history?: CommentHistoryItem[];
}

export interface ArchiveUpdatePayload {
  content?: string;
  tweet_created_at?: string | null;
  clear_tweet_created_at?: boolean;
  is_favorite?: boolean;
  is_pinned?: boolean;
}

export interface Archive {
  id: number;
  url: string;
  tweet_id?: string | null;
  user: User;
  content: string;
  tweet_created_at: string | null;
  saved_at: string;
  is_favorite: boolean;
  is_pinned: boolean;
  media: Media[];
  tags?: Tag[];
}

export type Tweet = Archive;

export interface ArchiveCreatePayload {
  url: string;
  tweet_id?: string | null;
  twitter_id: string;
  username: string;
  display_name?: string | null;
  avatar_url?: string | null;
  content: string;
  tweet_created_at?: string | null;
}

export interface ArchiveImportPayload extends ArchiveCreatePayload {
  tags?: string[];
  comments?: string[];
  media?: Array<{
    url: string;
    spoiler?: boolean;
    thumbnail_url?: string | null;
  }>;
}

export interface PreviewMediaItem {
  url: string;
  thumbnail_url?: string | null;
  media_type: "image" | "video" | string;
  width?: number | null;
  height?: number | null;
  spoiler: boolean;
}

export interface TweetPreviewResponse {
  url: string;
  tweet_id: string;
  already_archived: boolean;
  existing_archive_id: number | null;
  twitter_id: string;
  username: string;
  display_name: string | null;
  avatar_url: string | null;
  content: string;
  tweet_created_at: string | null;
  possibly_sensitive: boolean;
  media: PreviewMediaItem[];
  parser_source: string;
}

export interface SearchFilters {
  author?: string;
  keyword?: string;
  tag?: string;
  comment?: string;
  media_type?: "" | "image" | "video";
  has_media?: "" | "true" | "false";
  favorite_only?: "" | "true";
  tweet_start?: string;
  tweet_end?: string;
  saved_start?: string;
  saved_end?: string;
}

export interface GalleryMediaItem {
  id: number;
  archive_id: number;
  filename: string;
  file_path: string;
  thumbnail_path?: string | null;
  media_type: "image" | "video" | string;
  width?: number | null;
  height?: number | null;
  size?: number | null;
  sha256?: string | null;
  spoiler: boolean;
  tweet_created_at: string | null;
  saved_at: string;
  archive_content: string;
  is_favorite: boolean;
  user: User;
}

export interface BackupRestoreResult {
  users_created: number;
  users_reused: number;
  archives_created: number;
  archives_skipped: number;
  tags_created: number;
  comments_created: number;
  media_records_created: number;
  errors: string[];
}

export interface StorageOrphanFile {
  path: string;
  size: number;
}

export interface DuplicateMediaGroup {
  sha256: string;
  count: number;
  media_ids: number[];
  filenames: string[];
}

export interface StorageAudit {
  total_files: number;
  total_bytes: number;
  referenced_files: number;
  orphan_files: StorageOrphanFile[];
  orphan_bytes: number;
  missing_files: string[];
  duplicate_media_groups: DuplicateMediaGroup[];
}

export interface StorageCleanupResult {
  deleted_count: number;
  freed_bytes: number;
  deleted_paths: string[];
}
