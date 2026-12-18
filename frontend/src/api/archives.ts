import client from "./client";
import type {
  Archive,
  ArchiveCreatePayload,
  ArchiveImportPayload,
  CommentItem,
  Media,
  SearchFilters,
  Tag,
  TweetPreviewResponse,
  User,
  UserProfileHistoryItem,
} from "../types/tweet";

export async function getTimeline(params?: {
  author?: string;
  user_id?: number;
  tag?: string;
  limit?: number;
  offset?: number;
}): Promise<Archive[]> {
  const res = await client.get<Archive[]>("/timeline", { params });
  return res.data;
}

export async function getArchive(id: number): Promise<Archive> {
  const res = await client.get<Archive>(`/archives/${id}`);
  return res.data;
}

export async function createArchive(payload: ArchiveCreatePayload): Promise<Archive> {
  const res = await client.post<Archive>("/archives", payload);
  return res.data;
}

export async function importArchive(payload: ArchiveImportPayload): Promise<Archive> {
  const res = await client.post<Archive>("/archives/import", payload);
  return res.data;
}

export async function previewTweetUrl(url: string): Promise<TweetPreviewResponse> {
  const res = await client.post<TweetPreviewResponse>("/import/preview", { url });
  return res.data;
}

export async function deleteArchive(id: number): Promise<void> {
  await client.delete(`/archives/${id}`);
}

export async function uploadMedia(
  archiveId: number,
  file: File,
  spoiler = true
): Promise<Media> {
  const formData = new FormData();
  formData.append("file", file);
  const res = await client.post<Media>(
    `/archives/${archiveId}/media/upload`,
    formData,
    {
      params: { spoiler },
      headers: { "Content-Type": "multipart/form-data" },
    }
  );
  return res.data;
}

export async function updateMediaSpoiler(
  mediaId: number,
  spoiler?: boolean
): Promise<Media> {
  const res = await client.patch<Media>(
    `/media/${mediaId}/spoiler`,
    spoiler === undefined ? undefined : { spoiler }
  );
  return res.data;
}

export async function deleteMedia(mediaId: number): Promise<void> {
  await client.delete(`/media/${mediaId}`);
}

export async function listAllTags(): Promise<Tag[]> {
  const res = await client.get<Tag[]>("/tags");
  return res.data;
}

export async function getArchiveTags(archiveId: number): Promise<Tag[]> {
  const res = await client.get<Tag[]>(`/archives/${archiveId}/tags`);
  return res.data;
}

export async function addTag(archiveId: number, name: string): Promise<Tag> {
  const res = await client.post<Tag>(`/archives/${archiveId}/tags`, { name });
  return res.data;
}

export async function removeTag(archiveId: number, tagId: number): Promise<void> {
  await client.delete(`/archives/${archiveId}/tags/${tagId}`);
}

export async function getComments(archiveId: number): Promise<CommentItem[]> {
  const res = await client.get<CommentItem[]>(`/archives/${archiveId}/comments`);
  return res.data;
}

export async function createComment(
  archiveId: number,
  content: string
): Promise<CommentItem> {
  const res = await client.post<CommentItem>(
    `/archives/${archiveId}/comments`,
    { content }
  );
  return res.data;
}

export async function updateComment(
  commentId: number,
  content: string
): Promise<CommentItem> {
  const res = await client.patch<CommentItem>(`/comments/${commentId}`, {
    content,
  });
  return res.data;
}

export async function deleteComment(commentId: number): Promise<void> {
  await client.delete(`/comments/${commentId}`);
}

export async function searchArchives(filters: SearchFilters): Promise<Archive[]> {
  const params: Record<string, string> = {};
  for (const [key, value] of Object.entries(filters)) {
    if (value !== undefined && value !== null && String(value).trim() !== "") {
      params[key] = String(value).trim();
    }
  }
  const res = await client.get<Archive[]>("/search", { params });
  return res.data;
}

export async function listUsers(): Promise<User[]> {
  const res = await client.get<User[]>("/users");
  return res.data;
}

export async function getUserProfileHistory(
  userId: number
): Promise<UserProfileHistoryItem[]> {
  const res = await client.get<UserProfileHistoryItem[]>(
    `/users/${userId}/history`
  );
  return res.data;
}

export async function uploadUserAvatar(userId: number, file: File): Promise<User> {
  const formData = new FormData();
  formData.append("file", file);
  const res = await client.post<User>(
    `/users/${userId}/avatar/upload`,
    formData,
    { headers: { "Content-Type": "multipart/form-data" } }
  );
  return res.data;
}
