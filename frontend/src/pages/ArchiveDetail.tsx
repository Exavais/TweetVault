import axios from "axios";
import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  addTag,
  createComment,
  deleteArchive,
  deleteComment,
  deleteMedia,
  getArchive,
  getArchiveTags,
  getComments,
  getUserProfileHistory,
  removeTag,
  updateArchive,
  updateComment,
  updateMediaSpoiler,
  uploadMedia,
} from "../api/archives";
import { extractErrorMessage } from "../api/client";
import Avatar from "../components/Avatar";
import MediaGrid from "../components/MediaGrid";
import TweetContent from "../components/TweetContent";
import type { Archive, CommentItem, Tag, UserProfileHistoryItem } from "../types/tweet";
import { formatDateTimeFull } from "../utils/date";
import { formatBytes, isVideoMedia, MAX_MEDIA_PER_ARCHIVE } from "../utils/media";

function toDatetimeLocalValue(iso: string | null | undefined): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(
    date.getDate()
  )}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export default function ArchiveDetail() {
  const { id } = useParams();
  const navigate = useNavigate();

  const isValidId = Boolean(id && /^\d+$/.test(id) && Number(id) > 0);
  const archiveId = isValidId ? Number(id) : NaN;

  const [reloadTick, setReloadTick] = useState(0);
  const requestKey = `${archiveId}:${reloadTick}`;

  const [archive, setArchive] = useState<Archive | null>(null);
  const [loadedKey, setLoadedKey] = useState<string>("");
  const [archiveError, setArchiveError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);

  const [tags, setTags] = useState<Tag[]>([]);
  const [tagsError, setTagsError] = useState<string | null>(null);
  const [newTag, setNewTag] = useState("");
  const [tagBusy, setTagBusy] = useState(false);

  const [comments, setComments] = useState<CommentItem[]>([]);
  const [commentsError, setCommentsError] = useState<string | null>(null);
  const [newComment, setNewComment] = useState("");
  const [commentBusy, setCommentBusy] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<number | null>(null);
  const [editingText, setEditingText] = useState("");
  const [expandedCommentHistory, setExpandedCommentHistory] = useState<
    Record<number, boolean>
  >({});

  const [editingArchive, setEditingArchive] = useState(false);
  const [editArchiveContent, setEditArchiveContent] = useState("");
  const [editArchiveTime, setEditArchiveTime] = useState("");
  const [editArchiveBusy, setEditArchiveBusy] = useState(false);
  const [editArchiveError, setEditArchiveError] = useState<string | null>(null);

  const [showMediaPanel, setShowMediaPanel] = useState(false);
  const [mediaBusy, setMediaBusy] = useState(false);
  const [mediaError, setMediaError] = useState<string | null>(null);

  const [userHistory, setUserHistory] = useState<UserProfileHistoryItem[]>([]);
  const [showHistoryPanel, setShowHistoryPanel] = useState(false);

  const archiveLoading = isValidId && loadedKey !== requestKey;

  useEffect(() => {
    if (!isValidId) return;
    let active = true;

    getArchive(archiveId)
      .then((data) => {
        if (!active) return;
        setArchive(data);
        setArchiveError(null);
        setNotFound(false);
        setLoadedKey(requestKey);
        getUserProfileHistory(data.user.id)
          .then((hist) => {
            if (active) setUserHistory(hist);
          })
          .catch(() => {
            if (active) setUserHistory([]);
          });
      })
      .catch((err) => {
        if (!active) return;
        setArchive(null);
        if (axios.isAxiosError(err) && err.response?.status === 404) {
          setNotFound(true);
          setArchiveError(null);
        } else {
          setNotFound(false);
          setArchiveError(extractErrorMessage(err, "Failed to load archive"));
        }
        setLoadedKey(requestKey);
      });

    getArchiveTags(archiveId)
      .then((data) => {
        if (!active) return;
        setTags(data);
        setTagsError(null);
      })
      .catch((err) => {
        if (!active) return;
        if (!(axios.isAxiosError(err) && err.response?.status === 404)) {
          setTagsError(extractErrorMessage(err, "Failed to load tags"));
        }
      });

    getComments(archiveId)
      .then((data) => {
        if (!active) return;
        setComments(data);
        setCommentsError(null);
      })
      .catch((err) => {
        if (!active) return;
        if (!(axios.isAxiosError(err) && err.response?.status === 404)) {
          setCommentsError(extractErrorMessage(err, "Failed to load comments"));
        }
      });

    return () => {
      active = false;
    };
  }, [archiveId, isValidId, requestKey]);

  async function handleAddTag(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newTag.trim().replace(/^#+/, "");
    if (!trimmed || tagBusy) return;
    setTagBusy(true);
    setTagsError(null);
    try {
      const created = await addTag(archiveId, trimmed);
      setTags((prev) =>
        prev.some((t) => t.id === created.id)
          ? prev
          : [...prev, created].sort((a, b) => a.name.localeCompare(b.name))
      );
      setNewTag("");
    } catch (err) {
      setTagsError(extractErrorMessage(err, "Failed to add tag"));
    } finally {
      setTagBusy(false);
    }
  }

  async function handleRemoveTag(tagId: number) {
    setTagsError(null);
    try {
      await removeTag(archiveId, tagId);
      setTags((prev) => prev.filter((t) => t.id !== tagId));
    } catch (err) {
      setTagsError(extractErrorMessage(err, "Failed to remove tag"));
    }
  }

  async function handleAddComment(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = newComment.trim();
    if (!trimmed || commentBusy) return;
    setCommentBusy(true);
    setCommentsError(null);
    try {
      const created = await createComment(archiveId, trimmed);
      setComments((prev) => [...prev, created]);
      setNewComment("");
    } catch (err) {
      setCommentsError(extractErrorMessage(err, "Failed to add comment"));
    } finally {
      setCommentBusy(false);
    }
  }

  async function handleSaveComment(commentId: number) {
    const trimmed = editingText.trim();
    if (!trimmed) return;
    setCommentsError(null);
    try {
      const updated = await updateComment(commentId, trimmed);
      setComments((prev) =>
        prev.map((c) => (c.id === commentId ? updated : c))
      );
      setEditingCommentId(null);
      setEditingText("");
    } catch (err) {
      setCommentsError(extractErrorMessage(err, "Failed to update comment"));
    }
  }

  async function handleDeleteComment(commentId: number) {
    setCommentsError(null);
    try {
      await deleteComment(commentId);
      setComments((prev) => prev.filter((c) => c.id !== commentId));
    } catch (err) {
      setCommentsError(extractErrorMessage(err, "Failed to delete comment"));
    }
  }

  async function handleUploadFiles(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files;
    if (!files || files.length === 0 || !archive) return;

    const selected = Array.from(files);
    const remaining = Math.max(0, MAX_MEDIA_PER_ARCHIVE - archive.media.length);
    if (remaining === 0) {
      setMediaError(`Maximum of ${MAX_MEDIA_PER_ARCHIVE} media attachments reached.`);
      e.target.value = "";
      return;
    }
    if (selected.length > remaining) {
      setMediaError(
        `You can upload at most ${remaining} more ${
          remaining === 1 ? "file" : "files"
        } (${MAX_MEDIA_PER_ARCHIVE} media max per archive).`
      );
      e.target.value = "";
      return;
    }

    setMediaBusy(true);
    setMediaError(null);
    try {
      for (const file of selected) {
        const uploaded = await uploadMedia(archive.id, file, true);
        setArchive((prev) =>
          prev ? { ...prev, media: [...prev.media, uploaded] } : prev
        );
      }
    } catch (err) {
      setMediaError(extractErrorMessage(err, "Failed to upload media"));
    } finally {
      setMediaBusy(false);
      e.target.value = "";
    }
  }

  async function handleToggleDefaultSpoiler(mediaId: number) {
    setMediaError(null);
    try {
      const updated = await updateMediaSpoiler(mediaId);
      setArchive((prev) =>
        prev
          ? {
              ...prev,
              media: prev.media.map((m) => (m.id === mediaId ? updated : m)),
            }
          : prev
      );
    } catch (err) {
      setMediaError(extractErrorMessage(err, "Failed to update spoiler setting"));
    }
  }

  async function handleDeleteMedia(mediaId: number) {
    if (!window.confirm("Delete this media attachment from local storage?")) {
      return;
    }
    setMediaError(null);
    try {
      await deleteMedia(mediaId);
      setArchive((prev) =>
        prev
          ? { ...prev, media: prev.media.filter((m) => m.id !== mediaId) }
          : prev
      );
    } catch (err) {
      setMediaError(extractErrorMessage(err, "Failed to delete media"));
    }
  }

  function startEditArchive() {
    if (!archive) return;
    setEditArchiveContent(archive.content || "");
    setEditArchiveTime(toDatetimeLocalValue(archive.tweet_created_at));
    setEditArchiveError(null);
    setEditingArchive(true);
  }

  async function handleSaveArchiveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!archive || editArchiveBusy) return;
    setEditArchiveBusy(true);
    setEditArchiveError(null);
    try {
      const trimmedTime = editArchiveTime.trim();
      const updated = await updateArchive(archive.id, {
        content: editArchiveContent,
        tweet_created_at: trimmedTime
          ? new Date(trimmedTime).toISOString()
          : null,
        clear_tweet_created_at: !trimmedTime,
      });
      setArchive(updated);
      setEditingArchive(false);
    } catch (err) {
      setEditArchiveError(extractErrorMessage(err, "Failed to update archive"));
    } finally {
      setEditArchiveBusy(false);
    }
  }

  async function handleToggleFlag(field: "is_favorite" | "is_pinned") {
    if (!archive) return;
    try {
      const updated = await updateArchive(archive.id, {
        [field]: !archive[field],
      });
      setArchive(updated);
    } catch (err) {
      setArchiveError(extractErrorMessage(err, "Failed to update archive"));
    }
  }

  async function handleDeleteArchive() {
    if (
      !archive ||
      !window.confirm(
        "Delete this archived tweet along with its saved media, tags, and notes?"
      )
    ) {
      return;
    }
    try {
      await deleteArchive(archive.id);
      navigate("/");
    } catch (err) {
      setArchiveError(extractErrorMessage(err, "Failed to delete archive"));
    }
  }

  if (!isValidId) {
    return (
      <div className="status-box">
        <div style={{ fontWeight: 700, marginBottom: 8, color: "var(--text)" }}>
          Invalid archive ID
        </div>
        <div style={{ marginBottom: 16 }}>
          The archive identifier &quot;{id}&quot; is not a valid number.
        </div>
        <Link to="/" className="btn btn-primary" style={{ textDecoration: "none" }}>
          Back to Timeline
        </Link>
      </div>
    );
  }

  if (archiveLoading) {
    return <div className="status-box">Loading archive...</div>;
  }

  if (notFound) {
    return (
      <div className="status-box">
        <div style={{ fontWeight: 700, marginBottom: 8, color: "var(--text)" }}>
          Archive not found
        </div>
        <div style={{ marginBottom: 16 }}>
          Archive #{archiveId} could not be found or may have been deleted.
        </div>
        <Link to="/" className="btn btn-primary" style={{ textDecoration: "none" }}>
          Back to Timeline
        </Link>
      </div>
    );
  }

  if (archiveError || !archive) {
    return (
      <div className="status-box">
        <div style={{ fontWeight: 700, marginBottom: 8, color: "var(--danger)" }}>
          {archiveError || "Failed to load archive"}
        </div>
        <div style={{ display: "flex", justifyContent: "center", gap: 10 }}>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setReloadTick((t) => t + 1)}
          >
            Retry
          </button>
          <Link to="/" className="btn" style={{ textDecoration: "none" }}>
            Back to Timeline
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* Top Action Bar */}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          marginBottom: 14,
          gap: 10,
          flexWrap: "wrap",
        }}
      >
        <Link to="/" className="btn btn-sm" style={{ textDecoration: "none" }}>
          ← Back to Timeline
        </Link>

        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className={`btn btn-sm${archive.is_favorite ? " btn-primary" : ""}`}
            onClick={() => void handleToggleFlag("is_favorite")}
          >
            {archive.is_favorite ? "★ Favorited" : "☆ Favorite"}
          </button>
          <button
            type="button"
            className={`btn btn-sm${archive.is_pinned ? " btn-primary" : ""}`}
            onClick={() => void handleToggleFlag("is_pinned")}
          >
            {archive.is_pinned ? "◆ Pinned" : "◇ Pin"}
          </button>
          {userHistory.length > 1 && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setShowHistoryPanel((v) => !v)}
            >
              {showHistoryPanel
                ? "Hide Author History"
                : `Author History (${userHistory.length})`}
            </button>
          )}
          <button
            type="button"
            className="btn btn-sm"
            onClick={() =>
              editingArchive ? setEditingArchive(false) : startEditArchive()
            }
          >
            {editingArchive ? "Cancel Edit" : "Edit Tweet"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setShowMediaPanel((v) => !v)}
          >
            {showMediaPanel ? "Close Media Manager" : "Manage Media"}
          </button>
          <button
            type="button"
            className="btn btn-sm btn-danger"
            onClick={() => void handleDeleteArchive()}
          >
            Delete Archive
          </button>
        </div>
      </div>

      {/* Main Tweet Card */}
      <article className="card">
        <div className="tweet-header">
          <div className="tweet-author">
            <Avatar user={archive.user} size={54} />
            <div className="tweet-author-meta">
              <h2 className="tweet-display-name" style={{ fontSize: 18 }}>
                {archive.user.display_name || archive.user.username}
              </h2>
              <div className="tweet-username">
                <Link
                  to={`/?user_id=${archive.user.id}&author=${encodeURIComponent(
                    archive.user.username
                  )}`}
                  style={{ color: "inherit" }}
                >
                  @{archive.user.username}
                </Link>
              </div>
            </div>
          </div>

          <time
            className="tweet-time"
            dateTime={archive.tweet_created_at ?? undefined}
          >
            {formatDateTimeFull(archive.tweet_created_at)}
          </time>
        </div>

        {editingArchive ? (
          <form onSubmit={handleSaveArchiveEdit} style={{ marginTop: 14 }}>
            {editArchiveError && (
              <div className="error-banner">{editArchiveError}</div>
            )}
            <div style={{ marginBottom: 12 }}>
              <label className="field-label" htmlFor="edit-archive-content">
                Tweet Content
              </label>
              <textarea
                id="edit-archive-content"
                className="textarea"
                style={{ minHeight: 110 }}
                value={editArchiveContent}
                onChange={(e) => setEditArchiveContent(e.target.value)}
              />
            </div>
            <div style={{ marginBottom: 12 }}>
              <label className="field-label" htmlFor="edit-archive-time">
                Original Post Time (leave empty for unknown)
              </label>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <input
                  id="edit-archive-time"
                  className="input"
                  type="datetime-local"
                  value={editArchiveTime}
                  onChange={(e) => setEditArchiveTime(e.target.value)}
                />
                {editArchiveTime && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => setEditArchiveTime("")}
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setEditingArchive(false)}
                disabled={editArchiveBusy}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-sm btn-primary"
                disabled={editArchiveBusy}
              >
                {editArchiveBusy ? "Saving..." : "Save Changes"}
              </button>
            </div>
          </form>
        ) : (
          archive.content && (
            <TweetContent
              text={archive.content}
              style={{ fontSize: 16 }}
            />
          )
        )}

        {archive.media && archive.media.length > 0 && (
          <div className="tweet-media-wrap">
            <MediaGrid media={archive.media} />
          </div>
        )}

        <div className="meta-bar">
          <div>
            <strong>Posted:</strong> {formatDateTimeFull(archive.tweet_created_at)}
            {" · "}
            <strong>Saved:</strong> {formatDateTimeFull(archive.saved_at)}
          </div>
          {archive.url && (
            <a
              href={archive.url}
              target="_blank"
              rel="noopener noreferrer"
              style={{ fontWeight: 600 }}
            >
              Original post ↗
            </a>
          )}
        </div>
      </article>

      {/* Author Identity History Panel */}
      {showHistoryPanel && userHistory.length > 0 && (
        <section className="card section-card">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              marginBottom: 12,
              flexWrap: "wrap",
            }}
          >
            <h3 className="section-title" style={{ margin: 0 }}>
              Author Profile History ({userHistory.length})
            </h3>
            <Link
              to={`/?user_id=${archive.user.id}&author=${encodeURIComponent(
                archive.user.username
              )}`}
              className="btn btn-sm"
              style={{ textDecoration: "none" }}
            >
              All posts by this author →
            </Link>
          </div>
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {userHistory.map((snap, idx) => (
              <div
                key={snap.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  padding: "10px 12px",
                  borderRadius: 10,
                  background: "var(--surface-subtle)",
                  border: "1px solid var(--border)",
                  flexWrap: "wrap",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
                  <Avatar
                    user={{
                      id: archive.user.id,
                      twitter_id: archive.user.twitter_id,
                      username: snap.username,
                      display_name: snap.display_name,
                      avatar_path: snap.avatar_path,
                    }}
                    size={38}
                  />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: 14 }}>
                      {snap.display_name || snap.username}
                      {idx === 0 && (
                        <span
                          className="preview-badge"
                          style={{ marginLeft: 8 }}
                        >
                          Current
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: 13, color: "var(--text-secondary)" }}>
                      @{snap.username}
                    </div>
                  </div>
                </div>
                <span style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                  {formatDateTimeFull(snap.recorded_at)}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Media Management Panel */}
      {showMediaPanel && (
        <section className="card section-card">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 10,
              marginBottom: 12,
              flexWrap: "wrap",
            }}
          >
            <h3 className="section-title" style={{ margin: 0 }}>
              Media Attachments ({archive.media.length} / {MAX_MEDIA_PER_ARCHIVE})
            </h3>
            {archive.media.length < MAX_MEDIA_PER_ARCHIVE && (
              <label
                className="btn btn-sm btn-primary"
                style={{ cursor: mediaBusy ? "wait" : "pointer" }}
              >
                {mediaBusy ? "Uploading..." : "+ Upload Image / Video"}
                <input
                  type="file"
                  accept="image/*,video/mp4,video/webm,video/quicktime"
                  multiple
                  disabled={mediaBusy}
                  onChange={handleUploadFiles}
                  style={{ display: "none" }}
                />
              </label>
            )}
          </div>

          {mediaError && <div className="error-banner">{mediaError}</div>}

          {archive.media.length === 0 ? (
            <div style={{ fontSize: 14, color: "var(--text-secondary)" }}>
              No media attached to this archive yet.
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {archive.media.map((m) => (
                <div
                  key={m.id}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    padding: "10px 12px",
                    borderRadius: 10,
                    background: "var(--surface-subtle)",
                    border: "1px solid var(--border)",
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ minWidth: 0, flex: "1 1 200px" }}>
                    <div
                      style={{
                        fontWeight: 600,
                        fontSize: 14,
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        whiteSpace: "nowrap",
                      }}
                    >
                      {m.filename}
                    </div>
                    <div style={{ fontSize: 12, color: "var(--text-secondary)" }}>
                      {isVideoMedia(m) ? "Video" : "Image"}
                      {m.width && m.height ? ` · ${m.width}×${m.height}` : ""}
                      {m.size ? ` · ${formatBytes(m.size)}` : ""}
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void handleToggleDefaultSpoiler(m.id)}
                    >
                      Default Spoiler: {m.spoiler ? "On" : "Off"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={() => void handleDeleteMedia(m.id)}
                    >
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Tags Section */}
      <section className="card section-card">
        <h3 className="section-title">Tags</h3>
        {tagsError && <div className="error-banner">{tagsError}</div>}

        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: 8,
            marginBottom: 14,
          }}
        >
          {tags.length === 0 ? (
            <span style={{ fontSize: 14, color: "var(--text-secondary)" }}>
              No tags yet
            </span>
          ) : (
            tags.map((tag) => (
              <span key={tag.id} className="tag-chip">
                <Link
                  to={`/?tag=${encodeURIComponent(tag.name)}`}
                  style={{ color: "inherit", textDecoration: "none" }}
                >
                  #{tag.name}
                </Link>
                <button
                  type="button"
                  className="tag-chip-remove"
                  onClick={() => void handleRemoveTag(tag.id)}
                  aria-label={`Remove tag ${tag.name}`}
                >
                  ×
                </button>
              </span>
            ))
          )}
        </div>

        <form
          onSubmit={handleAddTag}
          style={{ display: "flex", gap: 8, alignItems: "center" }}
        >
          <input
            type="text"
            className="input"
            placeholder="Add a tag (e.g. AI, Design)"
            value={newTag}
            onChange={(e) => setNewTag(e.target.value)}
            maxLength={64}
          />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={tagBusy || !newTag.trim()}
            style={{ flexShrink: 0 }}
          >
            {tagBusy ? "Adding..." : "Add Tag"}
          </button>
        </form>
      </section>

      {/* Personal Comments / Notes Section */}
      <section className="card section-card">
        <h3 className="section-title">Personal Notes</h3>
        {commentsError && <div className="error-banner">{commentsError}</div>}

        {comments.length === 0 ? (
          <p
            style={{
              fontSize: 14,
              color: "var(--text-secondary)",
              margin: "0 0 14px",
            }}
          >
            No personal notes yet.
          </p>
        ) : (
          <div style={{ marginBottom: 14 }}>
            {comments.map((comment) => {
              const isEditing = editingCommentId === comment.id;
              return (
                <div key={comment.id} className="comment-item">
                  {isEditing ? (
                    <div>
                      <textarea
                        className="textarea"
                        value={editingText}
                        onChange={(e) => setEditingText(e.target.value)}
                      />
                      <div
                        style={{
                          display: "flex",
                          gap: 8,
                          marginTop: 8,
                          justifyContent: "flex-end",
                        }}
                      >
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setEditingCommentId(null);
                            setEditingText("");
                          }}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={!editingText.trim()}
                          onClick={() => void handleSaveComment(comment.id)}
                        >
                          Save
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="comment-content">{comment.content}</p>
                      <div className="comment-footer">
                        <span>
                          {formatDateTimeFull(comment.created_at)}
                          {comment.updated_at !== comment.created_at &&
                            ` (edited ${formatDateTimeFull(comment.updated_at)})`}
                        </span>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          {comment.history && comment.history.length > 0 && (
                            <button
                              type="button"
                              className="btn btn-sm"
                              onClick={() =>
                                setExpandedCommentHistory((prev) => ({
                                  ...prev,
                                  [comment.id]: !prev[comment.id],
                                }))
                              }
                            >
                              {expandedCommentHistory[comment.id]
                                ? "Hide History"
                                : `History (${comment.history.length})`}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              setEditingCommentId(comment.id);
                              setEditingText(comment.content);
                            }}
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            onClick={() => void handleDeleteComment(comment.id)}
                          >
                            Delete
                          </button>
                        </div>
                      </div>
                      {expandedCommentHistory[comment.id] &&
                        comment.history &&
                        comment.history.length > 0 && (
                          <div
                            style={{
                              marginTop: 10,
                              paddingTop: 10,
                              borderTop: "1px dashed var(--border)",
                              display: "flex",
                              flexDirection: "column",
                              gap: 8,
                            }}
                          >
                            <div
                              style={{
                                fontSize: 12,
                                fontWeight: 600,
                                color: "var(--text-secondary)",
                              }}
                            >
                              Previous versions
                            </div>
                            {comment.history.map((item) => (
                              <div
                                key={item.id}
                                style={{
                                  padding: "8px 10px",
                                  borderRadius: 8,
                                  background: "var(--surface)",
                                  border: "1px solid var(--border)",
                                  fontSize: 13,
                                }}
                              >
                                <div
                                  style={{
                                    whiteSpace: "pre-wrap",
                                    wordBreak: "break-word",
                                  }}
                                >
                                  {item.content}
                                </div>
                                <div
                                  style={{
                                    marginTop: 4,
                                    fontSize: 11,
                                    color: "var(--text-secondary)",
                                  }}
                                >
                                  Saved at {formatDateTimeFull(item.created_at)}
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                    </>
                  )}
                </div>
              );
            })}
          </div>
        )}

        <form onSubmit={handleAddComment}>
          <textarea
            className="textarea"
            placeholder="Write a personal note about this tweet..."
            value={newComment}
            onChange={(e) => setNewComment(e.target.value)}
          />
          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              marginTop: 8,
            }}
          >
            <button
              type="submit"
              className="btn btn-primary"
              disabled={commentBusy || !newComment.trim()}
            >
              {commentBusy ? "Saving..." : "Add Note"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}
