import axios from "axios";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  addTag,
  createArchive,
  createComment,
  importArchive,
  importFromUrl,
  listUsers,
  previewTweetUrl,
  uploadMedia,
  uploadUserAvatar,
} from "../api/archives";
import { extractErrorMessage } from "../api/client";
import type {
  ArchiveImportPayload,
  PreviewMediaItem,
  TweetPreviewResponse,
  User,
} from "../types/tweet";
import { formatDateTimeFull } from "../utils/date";
import { getPreviewImageUrl, MAX_MEDIA_PER_ARCHIVE } from "../utils/media";

const SAMPLE_JSON = JSON.stringify(
  {
    url: "https://x.com/example/status/1890000000000000001",
    twitter_id: "987654321",
    username: "example",
    display_name: "Example User",
    content: "Sample imported tweet with tags and a personal note.",
    tweet_created_at: "2026-12-01T10:30:00Z",
    tags: ["Reference", "Demo"],
    comments: ["Imported via TweetVault JSON importer"],
  },
  null,
  2
);

interface SelectablePreviewMedia extends PreviewMediaItem {
  selected: boolean;
}

interface BatchQueueItem {
  url: string;
  status: "queued" | "running" | "saved" | "duplicate" | "failed";
  archiveId?: number;
  error?: string;
}

function PreviewAvatar({
  avatarUrl,
  displayName,
  username,
}: {
  avatarUrl: string | null;
  displayName: string | null;
  username: string;
}) {
  const [failed, setFailed] = useState(false);
  const src = getPreviewImageUrl(avatarUrl);
  const initial = (displayName || username || "?").trim().slice(0, 1).toUpperCase();

  if (src && !failed) {
    return (
      <img
        className="avatar-img"
        src={src}
        alt={`${displayName || username} avatar`}
        width={48}
        height={48}
        style={{ width: 48, height: 48 }}
        onError={() => setFailed(true)}
      />
    );
  }

  return (
    <div
      className="avatar-fallback"
      style={{
        width: 48,
        height: 48,
        fontSize: 20,
        background: "#1d9bf0",
      }}
    >
      {initial}
    </div>
  );
}

export default function ImportPage() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<"url" | "batch" | "manual" | "json">("url");
  const [users, setUsers] = useState<User[]>([]);

  // Batch URL import fields
  const [batchUrlsText, setBatchUrlsText] = useState("");
  const [batchTags, setBatchTags] = useState("");
  const [batchSpoiler, setBatchSpoiler] = useState(true);
  const [batchItems, setBatchItems] = useState<BatchQueueItem[]>([]);
  const [batchRunning, setBatchRunning] = useState(false);

  // URL import fields
  const [sourceUrl, setSourceUrl] = useState("");
  const [parsing, setParsing] = useState(false);
  const [preview, setPreview] = useState<TweetPreviewResponse | null>(null);
  const [previewContent, setPreviewContent] = useState("");
  const [previewMedia, setPreviewMedia] = useState<SelectablePreviewMedia[]>([]);
  const [previewTags, setPreviewTags] = useState("");
  const [previewNote, setPreviewNote] = useState("");
  const [failedThumbUrls, setFailedThumbUrls] = useState<Record<string, boolean>>({});

  // Manual form fields
  const [url, setUrl] = useState("");
  const [twitterId, setTwitterId] = useState("");
  const [username, setUsername] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [content, setContent] = useState("");
  const [tweetCreatedAt, setTweetCreatedAt] = useState("");
  const [tagsInput, setTagsInput] = useState("");
  const [commentInput, setCommentInput] = useState("");
  const [spoilerDefault, setSpoilerDefault] = useState(true);
  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [mediaFiles, setMediaFiles] = useState<File[]>([]);

  // JSON import fields
  const [jsonText, setJsonText] = useState("");
  const [jsonResults, setJsonResults] = useState<
    Array<{ ok: boolean; label: string; archiveId?: number; error?: string }>
  >([]);

  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicateArchiveId, setDuplicateArchiveId] = useState<number | null>(
    null
  );

  useEffect(() => {
    listUsers()
      .then(setUsers)
      .catch(() => {
        // Non-blocking convenience list
      });
  }, []);

  function applyExistingUser(userIdStr: string) {
    const found = users.find((u) => String(u.id) === userIdStr);
    if (!found) return;
    setTwitterId(found.twitter_id);
    setUsername(found.username);
    setDisplayName(found.display_name || "");
  }

  async function handleParseUrl(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = sourceUrl.trim();
    if (!trimmed || parsing) return;

    setParsing(true);
    setError(null);
    setDuplicateArchiveId(null);
    setFailedThumbUrls({});
    try {
      const data = await previewTweetUrl(trimmed);
      setPreview(data);
      setPreviewContent(data.content || "");
      setPreviewMedia(
        data.media.map((m) => ({
          ...m,
          selected: true,
        }))
      );
      setPreviewTags("");
      setPreviewNote("");
    } catch (err) {
      setPreview(null);
      setPreviewMedia([]);
      setError(extractErrorMessage(err, "Failed to parse tweet URL"));
    } finally {
      setParsing(false);
    }
  }

  async function handleConfirmUrlImport(e: React.FormEvent) {
    e.preventDefault();
    if (!preview || preview.already_archived || submitting) return;

    setSubmitting(true);
    setError(null);
    setDuplicateArchiveId(null);

    try {
      const tagList = previewTags
        .split(",")
        .map((t) => t.trim().replace(/^#+/, ""))
        .filter(Boolean);
      const commentList = previewNote.trim() ? [previewNote.trim()] : [];
      const selectedMedia = previewMedia
        .filter((m) => m.selected)
        .map((m) => ({
          url: m.url,
          spoiler: m.spoiler,
          thumbnail_url: m.thumbnail_url ?? null,
        }));

      const created = await importArchive({
        url: preview.url,
        tweet_id: preview.tweet_id,
        twitter_id: preview.twitter_id,
        username: preview.username,
        display_name: preview.display_name,
        avatar_url: preview.avatar_url,
        content: previewContent.trim(),
        tweet_created_at: preview.tweet_created_at,
        tags: tagList,
        comments: commentList,
        media: selectedMedia,
      });

      navigate(`/archives/${created.id}`);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 409) {
        const detail = err.response.data?.detail;
        if (detail && typeof detail === "object" && "existing_archive_id" in detail) {
          setDuplicateArchiveId(Number(detail.existing_archive_id));
        }
      }
      setError(extractErrorMessage(err, "Failed to import tweet"));
    } finally {
      setSubmitting(false);
    }
  }

  function toggleMediaSelected(index: number) {
    setPreviewMedia((prev) =>
      prev.map((item, idx) =>
        idx === index ? { ...item, selected: !item.selected } : item
      )
    );
  }

  function toggleMediaSpoiler(index: number) {
    setPreviewMedia((prev) =>
      prev.map((item, idx) =>
        idx === index ? { ...item, spoiler: !item.spoiler } : item
      )
    );
  }

  function setAllMediaSelected(selected: boolean) {
    setPreviewMedia((prev) => prev.map((item) => ({ ...item, selected })));
  }

  function setAllMediaSpoiler(spoiler: boolean) {
    setPreviewMedia((prev) => prev.map((item) => ({ ...item, spoiler })));
  }

  async function runBatchQueue(queue: BatchQueueItem[], indicesToRun: number[]) {
    if (indicesToRun.length === 0) return;
    setBatchRunning(true);
    setError(null);

    const tagList = batchTags
      .split(",")
      .map((t) => t.trim().replace(/^#+/, ""))
      .filter(Boolean);

    const working = queue.map((item, idx) =>
      indicesToRun.includes(idx)
        ? { ...item, status: "queued" as const, error: undefined }
        : item
    );
    setBatchItems([...working]);

    for (const idx of indicesToRun) {
      working[idx] = { ...working[idx], status: "running", error: undefined };
      setBatchItems([...working]);
      try {
        const created = await importFromUrl({
          url: working[idx].url,
          tags: tagList,
          spoiler: batchSpoiler,
        });
        working[idx] = {
          ...working[idx],
          status: "saved",
          archiveId: created.id,
        };
      } catch (err) {
        if (axios.isAxiosError(err) && err.response?.status === 409) {
          const detail = err.response.data?.detail;
          const existingId =
            detail && typeof detail === "object" && "existing_archive_id" in detail
              ? Number(detail.existing_archive_id)
              : undefined;
          working[idx] = {
            ...working[idx],
            status: "duplicate",
            archiveId: existingId,
            error: "Already archived",
          };
        } else {
          working[idx] = {
            ...working[idx],
            status: "failed",
            error: extractErrorMessage(err, "Import failed"),
          };
        }
      }
      setBatchItems([...working]);
    }

    setBatchRunning(false);
  }

  async function handleStartBatchImport(e: React.FormEvent) {
    e.preventDefault();
    if (batchRunning) return;
    const rawLines = batchUrlsText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    const uniqueUrls = Array.from(new Set(rawLines));
    if (uniqueUrls.length === 0) {
      setError("Please paste at least one X / Twitter post URL.");
      return;
    }
    const queue: BatchQueueItem[] = uniqueUrls.map((u) => ({
      url: u,
      status: "queued",
    }));
    await runBatchQueue(
      queue,
      queue.map((_, i) => i)
    );
  }

  async function handleRetryFailedBatch() {
    if (batchRunning) return;
    const failedIndices = batchItems
      .map((item, idx) => (item.status === "failed" ? idx : -1))
      .filter((idx) => idx >= 0);
    await runBatchQueue(batchItems, failedIndices);
  }

  async function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setDuplicateArchiveId(null);

    if (mediaFiles.length > MAX_MEDIA_PER_ARCHIVE) {
      setError(
        `You can attach at most ${MAX_MEDIA_PER_ARCHIVE} media files per archive.`
      );
      return;
    }

    setSubmitting(true);
    try {
      const isoPostTime = tweetCreatedAt
        ? new Date(tweetCreatedAt).toISOString()
        : null;

      const archive = await createArchive({
        url: url.trim(),
        twitter_id: twitterId.trim(),
        username: username.trim().replace(/^@+/, ""),
        display_name: displayName.trim() || null,
        content: content.trim(),
        tweet_created_at: isoPostTime,
      });

      if (avatarFile) {
        await uploadUserAvatar(archive.user.id, avatarFile);
      }

      for (const file of mediaFiles) {
        await uploadMedia(archive.id, file, spoilerDefault);
      }

      const tagList = tagsInput
        .split(",")
        .map((t) => t.trim().replace(/^#+/, ""))
        .filter(Boolean);
      for (const tagName of tagList) {
        await addTag(archive.id, tagName);
      }

      if (commentInput.trim()) {
        await createComment(archive.id, commentInput.trim());
      }

      navigate(`/archives/${archive.id}`);
    } catch (err) {
      if (axios.isAxiosError(err) && err.response?.status === 409) {
        const detail = err.response.data?.detail;
        if (detail && typeof detail === "object" && "existing_archive_id" in detail) {
          setDuplicateArchiveId(Number(detail.existing_archive_id));
        }
      }
      setError(extractErrorMessage(err, "Failed to save archive"));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleJsonSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setJsonResults([]);

    let parsed: unknown;
    try {
      parsed = JSON.parse(jsonText);
    } catch {
      setError("Invalid JSON syntax. Please check the payload.");
      return;
    }

    const items: ArchiveImportPayload[] = Array.isArray(parsed)
      ? (parsed as ArchiveImportPayload[])
      : [parsed as ArchiveImportPayload];

    if (items.length === 0) {
      setError("JSON array is empty.");
      return;
    }

    setSubmitting(true);
    const outcome: Array<{
      ok: boolean;
      label: string;
      archiveId?: number;
      error?: string;
    }> = [];

    for (const item of items) {
      const label = item.url || item.tweet_id || "Untitled tweet";
      try {
        const created = await importArchive(item);
        outcome.push({ ok: true, label, archiveId: created.id });
      } catch (err) {
        let existingId: number | undefined;
        if (axios.isAxiosError(err) && err.response?.status === 409) {
          const detail = err.response.data?.detail;
          if (detail && typeof detail === "object" && "existing_archive_id" in detail) {
            existingId = Number(detail.existing_archive_id);
          }
        }
        outcome.push({
          ok: false,
          label,
          archiveId: existingId,
          error: extractErrorMessage(err, "Import failed"),
        });
      }
    }

    setJsonResults(outcome);
    setSubmitting(false);
  }

  const selectedMediaCount = previewMedia.filter((m) => m.selected).length;
  const allMediaBlurred =
    previewMedia.length > 0 && previewMedia.every((m) => m.spoiler);

  return (
    <div>
      <div className="tab-row">
        <button
          type="button"
          className={`tab-btn${mode === "url" ? " active" : ""}`}
          onClick={() => {
            setMode("url");
            setError(null);
          }}
        >
          URL Import
        </button>
        <button
          type="button"
          className={`tab-btn${mode === "batch" ? " active" : ""}`}
          onClick={() => {
            setMode("batch");
            setError(null);
          }}
        >
          Batch URLs
        </button>
        <button
          type="button"
          className={`tab-btn${mode === "manual" ? " active" : ""}`}
          onClick={() => {
            setMode("manual");
            setError(null);
          }}
        >
          Manual Archive
        </button>
        <button
          type="button"
          className={`tab-btn${mode === "json" ? " active" : ""}`}
          onClick={() => {
            setMode("json");
            setError(null);
          }}
        >
          JSON Import
        </button>
      </div>

      {error && (
        <div className="error-banner">
          <div>
            {error}
            {duplicateArchiveId && (
              <>
                {" · "}
                <Link
                  to={`/archives/${duplicateArchiveId}`}
                  style={{
                    fontWeight: 700,
                    color: "inherit",
                    textDecoration: "underline",
                  }}
                >
                  Open existing archive #{duplicateArchiveId}
                </Link>
              </>
            )}
          </div>
          {mode === "url" && !duplicateArchiveId && (
            <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => {
                  setUrl(sourceUrl.trim());
                  setMode("manual");
                  setError(null);
                }}
              >
                Fallback to Manual Archive
              </button>
            </div>
          )}
        </div>
      )}

      {mode === "url" ? (
        <div>
          <section className="card">
            <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>
              Import from X / Twitter URL
            </h2>
            <p
              style={{
                fontSize: 13,
                color: "var(--text-secondary)",
                margin: "0 0 14px",
              }}
            >
              Paste a public X post link to fetch author info, text, and media for
              preview before saving locally.
            </p>

            <form
              onSubmit={handleParseUrl}
              style={{ display: "flex", gap: 8, flexWrap: "wrap" }}
            >
              <input
                className="input"
                style={{ flex: "1 1 280px" }}
                type="text"
                placeholder="https://x.com/username/status/1234567890"
                value={sourceUrl}
                onChange={(e) => setSourceUrl(e.target.value)}
                required
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={parsing || !sourceUrl.trim()}
              >
                {parsing ? "Parsing..." : "Parse Tweet"}
              </button>
              {preview && (
                <button
                  type="button"
                  className="btn"
                  disabled={parsing || submitting}
                  onClick={() => {
                    setPreview(null);
                    setPreviewMedia([]);
                    setSourceUrl("");
                    setError(null);
                  }}
                >
                  Clear
                </button>
              )}
            </form>
          </section>

          {preview && (
            <section className="card section-card">
              {preview.already_archived && preview.existing_archive_id && (
                <div
                  className="warning-banner"
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 10,
                    flexWrap: "wrap",
                  }}
                >
                  <span>
                    This tweet is already saved in your vault (Archive #
                    {preview.existing_archive_id}).
                  </span>
                  <Link
                    to={`/archives/${preview.existing_archive_id}`}
                    className="btn btn-sm btn-primary"
                    style={{ textDecoration: "none" }}
                  >
                    Open Archive #{preview.existing_archive_id}
                  </Link>
                </div>
              )}

              {/* Preview Author Header */}
              <div className="tweet-header">
                <div className="tweet-author">
                  <PreviewAvatar
                    key={`${preview.tweet_id}:${preview.avatar_url ?? ""}`}
                    avatarUrl={preview.avatar_url}
                    displayName={preview.display_name}
                    username={preview.username}
                  />
                  <div className="tweet-author-meta">
                    <h3 className="tweet-display-name">
                      {preview.display_name || preview.username}
                    </h3>
                    <div className="tweet-username">@{preview.username}</div>
                  </div>
                </div>

                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "flex-end",
                    gap: 6,
                  }}
                >
                  <time className="tweet-time">
                    {formatDateTimeFull(preview.tweet_created_at)}
                  </time>
                  <div className="preview-badges">
                    <span className="preview-badge">
                      Source: {preview.parser_source}
                    </span>
                    {preview.possibly_sensitive && (
                      <span className="preview-badge sensitive">Sensitive</span>
                    )}
                  </div>
                </div>
              </div>

              <form onSubmit={handleConfirmUrlImport} style={{ marginTop: 14 }}>
                {/* Editable Content */}
                <div style={{ marginBottom: 14 }}>
                  <label className="field-label" htmlFor="preview-content">
                    Tweet Content
                  </label>
                  <textarea
                    id="preview-content"
                    className="textarea"
                    value={previewContent}
                    onChange={(e) => setPreviewContent(e.target.value)}
                    disabled={preview.already_archived}
                  />
                </div>

                {/* Media Selection */}
                {previewMedia.length > 0 && (
                  <div style={{ marginBottom: 16 }}>
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        marginBottom: 10,
                        flexWrap: "wrap",
                      }}
                    >
                      <span className="field-label" style={{ margin: 0 }}>
                        Media Attachments ({selectedMediaCount} /{" "}
                        {previewMedia.length} selected)
                      </span>
                      {!preview.already_archived && (
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() =>
                              setAllMediaSelected(
                                selectedMediaCount < previewMedia.length
                              )
                            }
                          >
                            {selectedMediaCount < previewMedia.length
                              ? "Select All"
                              : "Deselect All"}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setAllMediaSpoiler(!allMediaBlurred)}
                          >
                            {allMediaBlurred ? "Unblur All" : "Blur All"}
                          </button>
                        </div>
                      )}
                    </div>

                    <div className="preview-media-grid">
                      {previewMedia.map((item, idx) => {
                        const rawThumb = item.thumbnail_url || item.url;
                        const proxiedThumb = getPreviewImageUrl(rawThumb);
                        const thumbFailed = Boolean(failedThumbUrls[rawThumb]);
                        const isVideo = item.media_type
                          .toLowerCase()
                          .startsWith("video");

                        return (
                          <div
                            key={`${item.url}-${idx}`}
                            className={`preview-media-card${
                              item.selected ? " selected" : " excluded"
                            }`}
                          >
                            <div className="preview-media-thumb-wrap">
                              {proxiedThumb && !thumbFailed ? (
                                <img
                                  className={`preview-media-thumb${
                                    item.spoiler ? " blurred" : ""
                                  }`}
                                  src={proxiedThumb}
                                  alt={`Attachment ${idx + 1}`}
                                  onError={() =>
                                    setFailedThumbUrls((prev) => ({
                                      ...prev,
                                      [rawThumb]: true,
                                    }))
                                  }
                                />
                              ) : (
                                <div
                                  style={{
                                    color: "#cbd5e1",
                                    fontSize: 13,
                                    textAlign: "center",
                                    padding: 12,
                                  }}
                                >
                                  {isVideo ? "▶ Video attachment" : "Image preview"}
                                </div>
                              )}
                              <div className="media-video-badge">
                                <span>{isVideo ? "▶ Video" : "Image"}</span>
                                {item.width && item.height && (
                                  <span>
                                    · {item.width}×{item.height}
                                  </span>
                                )}
                              </div>
                            </div>

                            <div className="preview-media-controls">
                              <label className="preview-media-check">
                                <input
                                  type="checkbox"
                                  checked={item.selected}
                                  disabled={preview.already_archived}
                                  onChange={() => toggleMediaSelected(idx)}
                                />
                                <span>Save #{idx + 1}</span>
                              </label>

                              <label className="preview-media-check">
                                <input
                                  type="checkbox"
                                  checked={item.spoiler}
                                  disabled={
                                    preview.already_archived || !item.selected
                                  }
                                  onChange={() => toggleMediaSpoiler(idx)}
                                />
                                <span>Spoiler</span>
                              </label>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {!preview.already_archived && (
                  <>
                    <div className="form-grid" style={{ marginBottom: 14 }}>
                      <div>
                        <label className="field-label" htmlFor="preview-tags">
                          Tags (comma-separated)
                        </label>
                        <input
                          id="preview-tags"
                          className="input"
                          type="text"
                          placeholder="AI, Design, Reading"
                          value={previewTags}
                          onChange={(e) => setPreviewTags(e.target.value)}
                        />
                      </div>

                      <div>
                        <label className="field-label" htmlFor="preview-note">
                          Initial Personal Note (optional)
                        </label>
                        <input
                          id="preview-note"
                          className="input"
                          type="text"
                          placeholder="Why you saved this tweet..."
                          value={previewNote}
                          onChange={(e) => setPreviewNote(e.target.value)}
                        />
                      </div>
                    </div>

                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        flexWrap: "wrap",
                      }}
                    >
                      <a
                        href={preview.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        style={{ fontSize: 13, fontWeight: 600 }}
                      >
                        Open original tweet ↗
                      </a>
                      <button
                        type="submit"
                        className="btn btn-primary"
                        disabled={submitting}
                      >
                        {submitting
                          ? "Downloading media & saving..."
                          : "Save to Vault"}
                      </button>
                    </div>
                  </>
                )}
              </form>
            </section>
          )}
        </div>
      ) : mode === "batch" ? (
        <section className="card">
          <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>
            Batch URL Import Queue
          </h2>
          <p
            style={{
              fontSize: 13,
              color: "var(--text-secondary)",
              margin: "0 0 14px",
            }}
          >
            Paste multiple public X / Twitter post URLs (one per line). Each
            tweet will be parsed, deduplicated, and archived locally with live
            progress.
          </p>

          <form onSubmit={handleStartBatchImport}>
            <div style={{ marginBottom: 12 }}>
              <label className="field-label" htmlFor="batch-urls">
                Post URLs (one per line)
              </label>
              <textarea
                id="batch-urls"
                className="textarea"
                style={{
                  minHeight: 150,
                  fontFamily: "var(--font-mono)",
                  fontSize: 13,
                }}
                placeholder={
                  "https://x.com/user1/status/1234567890\nhttps://x.com/user2/status/9876543210"
                }
                value={batchUrlsText}
                onChange={(e) => setBatchUrlsText(e.target.value)}
                disabled={batchRunning}
              />
            </div>

            <div className="form-grid" style={{ marginBottom: 14 }}>
              <div>
                <label className="field-label" htmlFor="batch-tags">
                  Shared Tags (comma-separated, optional)
                </label>
                <input
                  id="batch-tags"
                  className="input"
                  type="text"
                  placeholder="Bookmarks, Batch"
                  value={batchTags}
                  onChange={(e) => setBatchTags(e.target.value)}
                  disabled={batchRunning}
                />
              </div>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  paddingTop: 22,
                }}
              >
                <input
                  id="batch-spoiler"
                  type="checkbox"
                  checked={batchSpoiler}
                  onChange={(e) => setBatchSpoiler(e.target.checked)}
                  disabled={batchRunning}
                />
                <label htmlFor="batch-spoiler" style={{ fontSize: 14 }}>
                  Blur media by default (Spoiler)
                </label>
              </div>
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                gap: 8,
                flexWrap: "wrap",
              }}
            >
              {batchItems.some((i) => i.status === "failed") && !batchRunning && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleRetryFailedBatch()}
                >
                  Retry Failed (
                  {batchItems.filter((i) => i.status === "failed").length})
                </button>
              )}
              <button
                type="submit"
                className="btn btn-primary"
                disabled={batchRunning || !batchUrlsText.trim()}
              >
                {batchRunning ? "Importing Queue..." : "Start Batch Import"}
              </button>
            </div>
          </form>

          {batchItems.length > 0 && (() => {
            const doneCount = batchItems.filter(
              (i) => i.status !== "queued" && i.status !== "running"
            ).length;
            const savedCount = batchItems.filter((i) => i.status === "saved").length;
            const dupCount = batchItems.filter((i) => i.status === "duplicate").length;
            const failCount = batchItems.filter((i) => i.status === "failed").length;
            const pct = Math.round((doneCount / batchItems.length) * 100);

            return (
              <div style={{ marginTop: 18 }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: 13,
                    marginBottom: 6,
                    color: "var(--text-secondary)",
                    flexWrap: "wrap",
                    gap: 8,
                  }}
                >
                  <span>
                    Progress: {doneCount} / {batchItems.length} ({pct}%)
                  </span>
                  <span>
                    Saved: {savedCount} · Skipped: {dupCount} · Failed:{" "}
                    {failCount}
                  </span>
                </div>
                <div className="progress-track" style={{ marginBottom: 12 }}>
                  <div className="progress-fill" style={{ width: `${pct}%` }} />
                </div>

                <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                  {batchItems.map((item, idx) => (
                    <div
                      key={`${item.url}-${idx}`}
                      className={
                        item.status === "saved"
                          ? "success-banner"
                          : item.status === "failed"
                          ? "error-banner"
                          : item.status === "duplicate"
                          ? "warning-banner"
                          : "comment-item"
                      }
                      style={{
                        margin: 0,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 10,
                        flexWrap: "wrap",
                        fontSize: 13,
                      }}
                    >
                      <span
                        style={{
                          wordBreak: "break-all",
                          flex: "1 1 220px",
                        }}
                      >
                        <strong>
                          {item.status === "queued"
                            ? "Queued"
                            : item.status === "running"
                            ? "Importing..."
                            : item.status === "saved"
                            ? "Saved"
                            : item.status === "duplicate"
                            ? "Already archived"
                            : "Failed"}
                          :
                        </strong>{" "}
                        {item.url}
                        {item.status === "failed" && item.error
                          ? ` — ${item.error}`
                          : ""}
                      </span>
                      {item.archiveId && (
                        <Link
                          to={`/archives/${item.archiveId}`}
                          style={{
                            fontWeight: 700,
                            color: "inherit",
                            textDecoration: "underline",
                            flexShrink: 0,
                          }}
                        >
                          Open #{item.archiveId}
                        </Link>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}
        </section>
      ) : mode === "manual" ? (
        <section className="card">
          <h2 style={{ margin: "0 0 14px", fontSize: 18 }}>
            Archive a Tweet
          </h2>

          <form onSubmit={handleManualSubmit}>
            {users.length > 0 && (
              <div style={{ marginBottom: 14 }}>
                <label className="field-label" htmlFor="existing-user-select">
                  Reuse existing author (optional)
                </label>
                <select
                  id="existing-user-select"
                  className="select"
                  defaultValue=""
                  onChange={(e) => applyExistingUser(e.target.value)}
                >
                  <option value="">-- Select saved author --</option>
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.display_name || u.username} (@{u.username}) · ID:{" "}
                      {u.twitter_id}
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="form-grid">
              <div style={{ gridColumn: "1 / -1" }}>
                <label className="field-label" htmlFor="imp-url">
                  Original Tweet URL *
                </label>
                <input
                  id="imp-url"
                  className="input"
                  type="text"
                  required
                  placeholder="https://x.com/username/status/1234567890"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                />
              </div>

              <div>
                <label className="field-label" htmlFor="imp-twitter-id">
                  Author Twitter ID *
                </label>
                <input
                  id="imp-twitter-id"
                  className="input"
                  type="text"
                  required
                  placeholder="Stable X numeric ID (for deduplication)"
                  value={twitterId}
                  onChange={(e) => setTwitterId(e.target.value)}
                />
              </div>

              <div>
                <label className="field-label" htmlFor="imp-username">
                  Username *
                </label>
                <input
                  id="imp-username"
                  className="input"
                  type="text"
                  required
                  placeholder="username (without @)"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </div>

              <div>
                <label className="field-label" htmlFor="imp-display-name">
                  Display Name
                </label>
                <input
                  id="imp-display-name"
                  className="input"
                  type="text"
                  placeholder="Display name"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                />
              </div>

              <div>
                <label className="field-label" htmlFor="imp-post-time">
                  Original Post Time
                </label>
                <input
                  id="imp-post-time"
                  className="input"
                  type="datetime-local"
                  value={tweetCreatedAt}
                  onChange={(e) => setTweetCreatedAt(e.target.value)}
                />
              </div>

              <div style={{ gridColumn: "1 / -1" }}>
                <label className="field-label" htmlFor="imp-content">
                  Tweet Content
                </label>
                <textarea
                  id="imp-content"
                  className="textarea"
                  placeholder="Paste tweet text..."
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                />
              </div>

              <div>
                <label className="field-label" htmlFor="imp-avatar">
                  Upload Local Avatar (optional)
                </label>
                <input
                  id="imp-avatar"
                  className="input"
                  type="file"
                  accept="image/*"
                  onChange={(e) => setAvatarFile(e.target.files?.[0] ?? null)}
                />
              </div>

              <div>
                <label className="field-label" htmlFor="imp-media">
                  Attach Media (up to {MAX_MEDIA_PER_ARCHIVE} images/videos)
                </label>
                <input
                  id="imp-media"
                  className="input"
                  type="file"
                  accept="image/*,video/mp4,video/webm,video/quicktime"
                  multiple
                  onChange={(e) => {
                    const picked = Array.from(e.target.files ?? []);
                    if (picked.length > MAX_MEDIA_PER_ARCHIVE) {
                      setError(
                        `Only the first ${MAX_MEDIA_PER_ARCHIVE} selected media files were kept (${MAX_MEDIA_PER_ARCHIVE} max per archive).`
                      );
                    } else {
                      setError(null);
                    }
                    setMediaFiles(picked.slice(0, MAX_MEDIA_PER_ARCHIVE));
                  }}
                />
                {mediaFiles.length > 0 && (
                  <div
                    style={{
                      marginTop: 6,
                      fontSize: 12,
                      color: "var(--text-secondary)",
                    }}
                  >
                    Selected ({mediaFiles.length}/{MAX_MEDIA_PER_ARCHIVE}):{" "}
                    {mediaFiles.map((f) => f.name).join(", ")}
                  </div>
                )}
              </div>

              <div>
                <label className="field-label" htmlFor="imp-tags">
                  Tags (comma-separated)
                </label>
                <input
                  id="imp-tags"
                  className="input"
                  type="text"
                  placeholder="AI, UI, Inspiration"
                  value={tagsInput}
                  onChange={(e) => setTagsInput(e.target.value)}
                />
              </div>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 8,
                  paddingTop: 22,
                }}
              >
                <input
                  id="imp-spoiler"
                  type="checkbox"
                  checked={spoilerDefault}
                  onChange={(e) => setSpoilerDefault(e.target.checked)}
                />
                <label htmlFor="imp-spoiler" style={{ fontSize: 14 }}>
                  Blur attached media by default (Spoiler)
                </label>
              </div>

              <div style={{ gridColumn: "1 / -1" }}>
                <label className="field-label" htmlFor="imp-comment">
                  Initial Personal Note (optional)
                </label>
                <input
                  id="imp-comment"
                  className="input"
                  type="text"
                  placeholder="Why you archived this tweet..."
                  value={commentInput}
                  onChange={(e) => setCommentInput(e.target.value)}
                />
              </div>
            </div>

            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                marginTop: 16,
              }}
            >
              <button
                type="submit"
                className="btn btn-primary"
                disabled={submitting}
              >
                {submitting ? "Archiving..." : "Save Archive"}
              </button>
            </div>
          </form>
        </section>
      ) : (
        <section className="card">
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
            <h2 style={{ margin: 0, fontSize: 18 }}>Structured JSON Import</h2>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setJsonText(SAMPLE_JSON)}
            >
              Load Sample JSON
            </button>
          </div>

          <p
            style={{
              fontSize: 13,
              color: "var(--text-secondary)",
              margin: "0 0 12px",
            }}
          >
            Paste a single JSON object or an array of tweet objects. Authors are
            deduplicated by <code>twitter_id</code>, and tweets are deduplicated
            by <code>tweet_id</code> / <code>url</code>.
          </p>

          <form onSubmit={handleJsonSubmit}>
            <textarea
              className="textarea"
              style={{
                minHeight: 240,
                fontFamily: "var(--font-mono)",
                fontSize: 13,
              }}
              placeholder="Paste JSON payload here..."
              value={jsonText}
              onChange={(e) => setJsonText(e.target.value)}
            />
            <div
              style={{
                display: "flex",
                justifyContent: "flex-end",
                marginTop: 12,
              }}
            >
              <button
                type="submit"
                className="btn btn-primary"
                disabled={submitting || !jsonText.trim()}
              >
                {submitting ? "Importing..." : "Import JSON"}
              </button>
            </div>
          </form>

          {jsonResults.length > 0 && (
            <div style={{ marginTop: 16 }}>
              {jsonResults.map((res, idx) => (
                <div
                  key={idx}
                  className={res.ok ? "success-banner" : "error-banner"}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 10,
                    flexWrap: "wrap",
                  }}
                >
                  <span>
                    {res.ok ? "Imported: " : "Failed: "}
                    {res.label}
                    {res.error ? ` — ${res.error}` : ""}
                  </span>
                  {res.archiveId && (
                    <Link
                      to={`/archives/${res.archiveId}`}
                      style={{
                        fontWeight: 700,
                        color: "inherit",
                        textDecoration: "underline",
                      }}
                    >
                      View Archive #{res.archiveId}
                    </Link>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
