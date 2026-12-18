import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  auditStorage,
  cleanupStorageOrphans,
  deleteTagGlobal,
  getExportJsonUrl,
  getUserProfileHistory,
  listTagStats,
  listUserStats,
  renameTag,
  restoreBackupJson,
  updateUser,
  uploadUserAvatar,
} from "../api/archives";
import { extractErrorMessage } from "../api/client";
import Avatar from "../components/Avatar";
import type {
  BackupRestoreResult,
  StorageAudit,
  StorageCleanupResult,
  TagStats,
  UserProfileHistoryItem,
  UserStats,
} from "../types/tweet";
import { formatDateTimeFull } from "../utils/date";
import { formatBytes } from "../utils/media";

export default function Library() {
  const [tab, setTab] = useState<"authors" | "tags" | "backup">("authors");

  const [authors, setAuthors] = useState<UserStats[]>([]);
  const [tags, setTags] = useState<TagStats[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // Author editing & history
  const [editingUserId, setEditingUserId] = useState<number | null>(null);
  const [editDisplayName, setEditDisplayName] = useState("");
  const [authorBusy, setAuthorBusy] = useState(false);
  const [historyByUser, setHistoryByUser] = useState<
    Record<number, UserProfileHistoryItem[]>
  >({});
  const [expandedHistoryUser, setExpandedHistoryUser] = useState<
    Record<number, boolean>
  >({});

  // Tag renaming
  const [renamingTagId, setRenamingTagId] = useState<number | null>(null);
  const [renameText, setRenameText] = useState("");
  const [tagBusy, setTagBusy] = useState(false);

  // Storage audit
  const [audit, setAudit] = useState<StorageAudit | null>(null);
  const [auditBusy, setAuditBusy] = useState(false);
  const [cleanupBusy, setCleanupBusy] = useState(false);
  const [cleanupResult, setCleanupResult] =
    useState<StorageCleanupResult | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [restoreResult, setRestoreResult] =
    useState<BackupRestoreResult | null>(null);

  async function refreshLibrary() {
    setError(null);
    try {
      const [uData, tData] = await Promise.all([
        listUserStats(),
        listTagStats(),
      ]);
      setAuthors(uData);
      setTags(tData);
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to load library"));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    Promise.all([listUserStats(), listTagStats()])
      .then(([uData, tData]) => {
        if (!active) return;
        setAuthors(uData);
        setTags(tData);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(extractErrorMessage(err, "Failed to load library"));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  async function handleSaveAuthor(userId: number) {
    if (authorBusy) return;
    setAuthorBusy(true);
    setError(null);
    setNotice(null);
    try {
      await updateUser(userId, {
        display_name: editDisplayName.trim() || null,
      });
      setEditingUserId(null);
      setNotice("Author profile updated.");
      await refreshLibrary();
      if (expandedHistoryUser[userId]) {
        const hist = await getUserProfileHistory(userId);
        setHistoryByUser((prev) => ({ ...prev, [userId]: hist }));
      }
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to update author"));
    } finally {
      setAuthorBusy(false);
    }
  }

  async function handleUploadAvatar(
    userId: number,
    e: React.ChangeEvent<HTMLInputElement>
  ) {
    const file = e.target.files?.[0];
    if (!file || authorBusy) return;
    setAuthorBusy(true);
    setError(null);
    setNotice(null);
    try {
      await uploadUserAvatar(userId, file);
      setNotice("Avatar updated (previous avatar preserved in history).");
      await refreshLibrary();
      if (expandedHistoryUser[userId]) {
        const hist = await getUserProfileHistory(userId);
        setHistoryByUser((prev) => ({ ...prev, [userId]: hist }));
      }
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to upload avatar"));
    } finally {
      setAuthorBusy(false);
      e.target.value = "";
    }
  }

  async function toggleAuthorHistory(userId: number) {
    const next = !expandedHistoryUser[userId];
    setExpandedHistoryUser((prev) => ({ ...prev, [userId]: next }));
    if (next && !historyByUser[userId]) {
      try {
        const hist = await getUserProfileHistory(userId);
        setHistoryByUser((prev) => ({ ...prev, [userId]: hist }));
      } catch (err) {
        setError(extractErrorMessage(err, "Failed to load author history"));
      }
    }
  }

  async function handleRenameTag(tagId: number) {
    const cleaned = renameText.trim().replace(/^#+/, "");
    if (!cleaned || tagBusy) return;
    setTagBusy(true);
    setError(null);
    setNotice(null);
    try {
      await renameTag(tagId, cleaned);
      setRenamingTagId(null);
      setRenameText("");
      setNotice(`Tag renamed to #${cleaned}.`);
      await refreshLibrary();
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to rename tag"));
    } finally {
      setTagBusy(false);
    }
  }

  async function handleDeleteTag(tag: TagStats) {
    const msg =
      tag.archive_count > 0
        ? `Delete tag #${tag.name}? It will be removed from ${tag.archive_count} archived tweets.`
        : `Delete unused tag #${tag.name}?`;
    if (!window.confirm(msg)) return;
    setTagBusy(true);
    setError(null);
    setNotice(null);
    try {
      await deleteTagGlobal(tag.id);
      setNotice(`Tag #${tag.name} deleted.`);
      await refreshLibrary();
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to delete tag"));
    } finally {
      setTagBusy(false);
    }
  }

  async function handleRunAudit() {
    setAuditBusy(true);
    setError(null);
    setCleanupResult(null);
    try {
      const data = await auditStorage();
      setAudit(data);
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to audit local storage"));
    } finally {
      setAuditBusy(false);
    }
  }

  async function handleCleanupOrphans() {
    if (
      !audit ||
      audit.orphan_files.length === 0 ||
      !window.confirm(
        `Delete ${audit.orphan_files.length} unreferenced orphan files (${formatBytes(
          audit.orphan_bytes
        ) || `${audit.orphan_bytes} B`})? Historical avatars and active media are never deleted.`
      )
    ) {
      return;
    }
    setCleanupBusy(true);
    setError(null);
    try {
      const res = await cleanupStorageOrphans();
      setCleanupResult(res);
      const updatedAudit = await auditStorage();
      setAudit(updatedAudit);
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to clean up orphan files"));
    } finally {
      setCleanupBusy(false);
    }
  }

  async function handleRestoreBackup(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || restoreBusy) return;
    setRestoreBusy(true);
    setError(null);
    setRestoreResult(null);
    try {
      const res = await restoreBackupJson(file);
      setRestoreResult(res);
      await refreshLibrary();
    } catch (err) {
      setError(extractErrorMessage(err, "Failed to restore backup"));
    } finally {
      setRestoreBusy(false);
      e.target.value = "";
    }
  }

  return (
    <div>
      <div className="tab-row">
        <button
          type="button"
          className={`tab-btn${tab === "authors" ? " active" : ""}`}
          onClick={() => {
            setTab("authors");
            setError(null);
            setNotice(null);
          }}
        >
          Authors ({authors.length})
        </button>
        <button
          type="button"
          className={`tab-btn${tab === "tags" ? " active" : ""}`}
          onClick={() => {
            setTab("tags");
            setError(null);
            setNotice(null);
          }}
        >
          Tags ({tags.length})
        </button>
        <button
          type="button"
          className={`tab-btn${tab === "backup" ? " active" : ""}`}
          onClick={() => {
            setTab("backup");
            setError(null);
            setNotice(null);
          }}
        >
          Backup &amp; Storage
        </button>
      </div>

      {error && <div className="error-banner">{error}</div>}
      {notice && <div className="success-banner">{notice}</div>}

      {tab === "authors" && (
        <section className="card">
          <h2 style={{ margin: "0 0 14px", fontSize: 18 }}>
            Archived Authors
          </h2>
          {loading ? (
            <div className="status-box">Loading authors...</div>
          ) : authors.length === 0 ? (
            <div className="status-box">No authors archived yet.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {authors.map((u) => {
                const isEditing = editingUserId === u.id;
                const isExpanded = Boolean(expandedHistoryUser[u.id]);
                const history = historyByUser[u.id] || [];

                return (
                  <div
                    key={u.id}
                    style={{
                      padding: "14px 16px",
                      borderRadius: 12,
                      background: "var(--surface-subtle)",
                      border: "1px solid var(--border)",
                    }}
                  >
                    <div
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 12,
                        flexWrap: "wrap",
                      }}
                    >
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 12,
                          minWidth: 0,
                          flex: "1 1 220px",
                        }}
                      >
                        <Avatar user={u} size={46} />
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 700, fontSize: 15 }}>
                            {u.display_name || u.username}
                          </div>
                          <div
                            style={{
                              fontSize: 13,
                              color: "var(--text-secondary)",
                            }}
                          >
                            @{u.username} · {u.archive_count}{" "}
                            {u.archive_count === 1 ? "tweet" : "tweets"}
                          </div>
                          {u.previous_usernames.length > 0 && (
                            <div
                              style={{
                                marginTop: 4,
                                fontSize: 12,
                                color: "var(--text-secondary)",
                              }}
                            >
                              Previously:{" "}
                              {u.previous_usernames
                                .map((name) => `@${name}`)
                                .join(", ")}
                            </div>
                          )}
                        </div>
                      </div>

                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 6,
                          flexWrap: "wrap",
                        }}
                      >
                        <Link
                          to={`/?user_id=${u.id}&author=${encodeURIComponent(
                            u.username
                          )}`}
                          className="btn btn-sm"
                          style={{ textDecoration: "none" }}
                        >
                          View Posts
                        </Link>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void toggleAuthorHistory(u.id)}
                        >
                          {isExpanded
                            ? "Hide History"
                            : `History (${u.history_count})`}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            if (isEditing) {
                              setEditingUserId(null);
                            } else {
                              setEditingUserId(u.id);
                              setEditDisplayName(u.display_name || "");
                            }
                          }}
                        >
                          {isEditing ? "Cancel" : "Edit"}
                        </button>
                      </div>
                    </div>

                    {isEditing && (
                      <div
                        style={{
                          marginTop: 12,
                          paddingTop: 12,
                          borderTop: "1px dashed var(--border)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 10,
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            gap: 8,
                            alignItems: "center",
                            flexWrap: "wrap",
                          }}
                        >
                          <input
                            className="input"
                            style={{ flex: "1 1 200px" }}
                            type="text"
                            placeholder="Display name"
                            value={editDisplayName}
                            onChange={(e) => setEditDisplayName(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            disabled={authorBusy}
                            onClick={() => void handleSaveAuthor(u.id)}
                          >
                            Save Name
                          </button>
                          <label
                            className="btn btn-sm"
                            style={{ cursor: authorBusy ? "wait" : "pointer" }}
                          >
                            Upload New Avatar
                            <input
                              type="file"
                              accept="image/*"
                              disabled={authorBusy}
                              onChange={(e) => void handleUploadAvatar(u.id, e)}
                              style={{ display: "none" }}
                            />
                          </label>
                        </div>
                      </div>
                    )}

                    {isExpanded && (
                      <div
                        style={{
                          marginTop: 12,
                          paddingTop: 12,
                          borderTop: "1px dashed var(--border)",
                          display: "flex",
                          flexDirection: "column",
                          gap: 8,
                        }}
                      >
                        {history.length === 0 ? (
                          <div
                            style={{
                              fontSize: 13,
                              color: "var(--text-secondary)",
                            }}
                          >
                            No history recorded yet.
                          </div>
                        ) : (
                          history.map((snap, idx) => (
                            <div
                              key={snap.id}
                              style={{
                                display: "flex",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: 10,
                                padding: "8px 10px",
                                borderRadius: 8,
                                background: "var(--surface)",
                                border: "1px solid var(--border)",
                                flexWrap: "wrap",
                              }}
                            >
                              <div
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  gap: 10,
                                }}
                              >
                                <Avatar
                                  user={{
                                    id: u.id,
                                    twitter_id: u.twitter_id,
                                    username: snap.username,
                                    display_name: snap.display_name,
                                    avatar_path: snap.avatar_path,
                                  }}
                                  size={34}
                                />
                                <div>
                                  <div style={{ fontWeight: 600, fontSize: 13 }}>
                                    {snap.display_name || snap.username}
                                    {idx === 0 && (
                                      <span
                                        className="preview-badge"
                                        style={{ marginLeft: 6 }}
                                      >
                                        Current
                                      </span>
                                    )}
                                  </div>
                                  <div
                                    style={{
                                      fontSize: 12,
                                      color: "var(--text-secondary)",
                                    }}
                                  >
                                    @{snap.username}
                                  </div>
                                </div>
                              </div>
                              <span
                                style={{
                                  fontSize: 12,
                                  color: "var(--text-secondary)",
                                }}
                              >
                                {formatDateTimeFull(snap.recorded_at)}
                              </span>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {tab === "tags" && (
        <section className="card">
          <h2 style={{ margin: "0 0 14px", fontSize: 18 }}>Tags</h2>
          {loading ? (
            <div className="status-box">Loading tags...</div>
          ) : tags.length === 0 ? (
            <div className="status-box">No tags created yet.</div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {tags.map((t) => {
                const isRenaming = renamingTagId === t.id;
                return (
                  <div
                    key={t.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      padding: "10px 14px",
                      borderRadius: 10,
                      background: "var(--surface-subtle)",
                      border: "1px solid var(--border)",
                      flexWrap: "wrap",
                    }}
                  >
                    {isRenaming ? (
                      <div
                        style={{
                          display: "flex",
                          alignItems: "center",
                          gap: 8,
                          flex: "1 1 240px",
                        }}
                      >
                        <input
                          className="input"
                          type="text"
                          value={renameText}
                          onChange={(e) => setRenameText(e.target.value)}
                          maxLength={64}
                        />
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          disabled={tagBusy || !renameText.trim()}
                          onClick={() => void handleRenameTag(t.id)}
                        >
                          Save
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setRenamingTagId(null);
                            setRenameText("");
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <>
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 10,
                          }}
                        >
                          <Link
                            to={`/?tag=${encodeURIComponent(t.name)}`}
                            className="tag-chip"
                            style={{ textDecoration: "none" }}
                          >
                            #{t.name}
                          </Link>
                          <span
                            style={{
                              fontSize: 13,
                              color: "var(--text-secondary)",
                            }}
                          >
                            {t.archive_count}{" "}
                            {t.archive_count === 1 ? "tweet" : "tweets"}
                            {t.archive_count === 0 && " (unused)"}
                          </span>
                        </div>
                        <div style={{ display: "flex", gap: 6 }}>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => {
                              setRenamingTagId(t.id);
                              setRenameText(t.name);
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-danger"
                            disabled={tagBusy}
                            onClick={() => void handleDeleteTag(t)}
                          >
                            Delete
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {tab === "backup" && (
        <div>
          <section className="card">
            <h2 style={{ margin: "0 0 8px", fontSize: 18 }}>
              Export Vault Backup (JSON)
            </h2>
            <p
              style={{
                fontSize: 13,
                color: "var(--text-secondary)",
                margin: "0 0 14px",
              }}
            >
              Download a full JSON snapshot of all archived tweets, authors,
              identity history, tags, personal notes (including edit history),
              and media metadata with SHA-256 hashes.
            </p>
            <div style={{ display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
              <a
                href={getExportJsonUrl()}
                download
                className="btn btn-primary"
                style={{ textDecoration: "none" }}
              >
                Download JSON Backup
              </a>
              <label
                className="btn"
                style={{ cursor: restoreBusy ? "wait" : "pointer" }}
              >
                {restoreBusy ? "Restoring..." : "Restore from JSON Backup"}
                <input
                  type="file"
                  accept="application/json,.json"
                  disabled={restoreBusy}
                  onChange={(e) => void handleRestoreBackup(e)}
                  style={{ display: "none" }}
                />
              </label>
            </div>

            {restoreResult && (
              <div className="success-banner" style={{ marginTop: 14, marginBottom: 0 }}>
                Restore complete: {restoreResult.archives_created} archives added (
                {restoreResult.archives_skipped} duplicates skipped),{" "}
                {restoreResult.users_created} new authors,{" "}
                {restoreResult.tags_created} new tags,{" "}
                {restoreResult.media_records_created} media records,{" "}
                {restoreResult.comments_created} personal notes.
                {restoreResult.errors.length > 0 && (
                  <div style={{ marginTop: 6, fontSize: 12 }}>
                    Warnings: {restoreResult.errors.join("; ")}
                  </div>
                )}
              </div>
            )}
          </section>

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
              <h2 style={{ margin: 0, fontSize: 18 }}>Local Storage Audit</h2>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={auditBusy}
                onClick={() => void handleRunAudit()}
              >
                {auditBusy ? "Scanning..." : "Run Storage Audit"}
              </button>
            </div>
            <p
              style={{
                fontSize: 13,
                color: "var(--text-secondary)",
                margin: "0 0 14px",
              }}
            >
              Inspect disk usage, detect duplicate media via SHA-256, check for
              missing files, and safely remove unreferenced orphan files.
            </p>

            {cleanupResult && (
              <div className="success-banner">
                Cleaned up {cleanupResult.deleted_count} orphan{" "}
                {cleanupResult.deleted_count === 1 ? "file" : "files"} (freed{" "}
                {formatBytes(cleanupResult.freed_bytes) ||
                  `${cleanupResult.freed_bytes} B`}
                ).
              </div>
            )}

            {audit && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <div className="form-grid">
                  <div className="comment-item" style={{ margin: 0 }}>
                    <div
                      style={{ fontSize: 12, color: "var(--text-secondary)" }}
                    >
                      Files on disk
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 700 }}>
                      {audit.total_files} (
                      {formatBytes(audit.total_bytes) || `${audit.total_bytes} B`}
                      )
                    </div>
                  </div>
                  <div className="comment-item" style={{ margin: 0 }}>
                    <div
                      style={{ fontSize: 12, color: "var(--text-secondary)" }}
                    >
                      DB-referenced files
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 700 }}>
                      {audit.referenced_files}
                    </div>
                  </div>
                </div>

                {/* Orphan files */}
                <div className="comment-item" style={{ margin: 0 }}>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 10,
                      flexWrap: "wrap",
                    }}
                  >
                    <strong>
                      Unreferenced orphan files: {audit.orphan_files.length} (
                      {formatBytes(audit.orphan_bytes) ||
                        `${audit.orphan_bytes} B`}
                      )
                    </strong>
                    {audit.orphan_files.length > 0 && (
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        disabled={cleanupBusy}
                        onClick={() => void handleCleanupOrphans()}
                      >
                        {cleanupBusy ? "Cleaning..." : "Clean Up Orphans"}
                      </button>
                    )}
                  </div>
                  {audit.orphan_files.length > 0 && (
                    <ul
                      style={{
                        margin: "8px 0 0",
                        paddingLeft: 18,
                        fontSize: 12,
                        fontFamily: "var(--font-mono)",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {audit.orphan_files.map((o) => (
                        <li key={o.path}>
                          {o.path} ({formatBytes(o.size) || `${o.size} B`})
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Duplicate SHA-256 media */}
                <div className="comment-item" style={{ margin: 0 }}>
                  <strong>
                    Duplicate media groups (same SHA-256):{" "}
                    {audit.duplicate_media_groups.length}
                  </strong>
                  {audit.duplicate_media_groups.length > 0 && (
                    <ul
                      style={{
                        margin: "8px 0 0",
                        paddingLeft: 18,
                        fontSize: 12,
                        color: "var(--text-secondary)",
                      }}
                    >
                      {audit.duplicate_media_groups.map((g) => (
                        <li key={g.sha256}>
                          <code>{g.sha256.slice(0, 12)}…</code> ({g.count}{" "}
                          copies): {g.filenames.join(", ")}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>

                {/* Missing files */}
                {audit.missing_files.length > 0 && (
                  <div className="error-banner" style={{ margin: 0 }}>
                    <strong>
                      Missing files referenced by DB ({audit.missing_files.length}
                      ):
                    </strong>
                    <ul
                      style={{
                        margin: "6px 0 0",
                        paddingLeft: 18,
                        fontSize: 12,
                        fontFamily: "var(--font-mono)",
                      }}
                    >
                      {audit.missing_files.map((p) => (
                        <li key={p}>{p}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
