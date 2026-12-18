import axios from "axios";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  addTag,
  createArchive,
  createComment,
  importArchive,
  listUsers,
  uploadMedia,
  uploadUserAvatar,
} from "../api/archives";
import { extractErrorMessage } from "../api/client";
import type { ArchiveImportPayload, User } from "../types/tweet";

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

export default function ImportPage() {
  const navigate = useNavigate();
  const [mode, setMode] = useState<"manual" | "json">("manual");
  const [users, setUsers] = useState<User[]>([]);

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

  async function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setDuplicateArchiveId(null);

    if (mediaFiles.length > 4) {
      setError("You can attach at most 4 media files per archive.");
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

  return (
    <div>
      <div className="tab-row">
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
          {error}
          {duplicateArchiveId && (
            <>
              {" · "}
              <Link
                to={`/archives/${duplicateArchiveId}`}
                style={{ fontWeight: 700, color: "inherit", textDecoration: "underline" }}
              >
                Open existing archive #{duplicateArchiveId}
              </Link>
            </>
          )}
        </div>
      )}

      {mode === "manual" ? (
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
                  Attach Media (up to 4 images/videos)
                </label>
                <input
                  id="imp-media"
                  className="input"
                  type="file"
                  accept="image/*,video/mp4,video/webm,video/quicktime"
                  multiple
                  onChange={(e) => {
                    const picked = Array.from(e.target.files ?? []);
                    if (picked.length > 4) {
                      setError("Only the first 4 selected media files were kept (4 max per archive).");
                    } else {
                      setError(null);
                    }
                    setMediaFiles(picked.slice(0, 4));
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
                    Selected ({mediaFiles.length}/4):{" "}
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
                      style={{ fontWeight: 700, color: "inherit", textDecoration: "underline" }}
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
