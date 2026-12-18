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

export interface Media {
  id: number;
  filename: string;
  file_path: string;
  thumbnail_path?: string | null;
  media_type: "image" | "video" | string;
  width?: number | null;
  height?: number | null;
  size?: number | null;
  spoiler: boolean;
}

export interface Tag {
  id: number;
  name: string;
}

export interface CommentItem {
  id: number;
  archive_id: number;
  content: string;
  created_at: string;
  updated_at: string;
}

export interface Archive {
  id: number;
  url: string;
  tweet_id?: string | null;
  user: User;
  content: string;
  tweet_created_at: string | null;
  saved_at: string;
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
  tweet_start?: string;
  tweet_end?: string;
  saved_start?: string;
  saved_end?: string;
}
