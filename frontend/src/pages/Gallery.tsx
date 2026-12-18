import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getGalleryPage } from "../api/archives";
import { extractErrorMessage } from "../api/client";
import MediaPreview from "../components/MediaPreview";
import MediaViewer from "../components/MediaViewer";
import type { GalleryMediaItem, Media } from "../types/tweet";

const PAGE_SIZE = 30;

export default function Gallery() {
  const [searchParams, setSearchParams] = useSearchParams();
  const mediaType =
    (searchParams.get("media_type") as "" | "image" | "video") || "";
  const authorParam = searchParams.get("author") || "";
  const tagParam = searchParams.get("tag") || "";
  const favoriteOnly = searchParams.get("favorite") === "true";

  const [authorDraft, setAuthorDraft] = useState(authorParam);
  const [tagDraft, setTagDraft] = useState(tagParam);
  const [reloadTick, setReloadTick] = useState(0);
  const [viewerIndex, setViewerIndex] = useState<number | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const requestKey = `${mediaType}|${authorParam}|${tagParam}|${favoriteOnly}|${reloadTick}`;

  const [state, setState] = useState<{
    key: string;
    items: GalleryMediaItem[];
    total: number;
    error: string | null;
  }>({
    key: "",
    items: [],
    total: 0,
    error: null,
  });

  useEffect(() => {
    let active = true;
    getGalleryPage({
      media_type: mediaType || undefined,
      author: authorParam || undefined,
      tag: tagParam || undefined,
      favorite_only: favoriteOnly || undefined,
      limit: PAGE_SIZE,
      offset: 0,
    })
      .then(({ items, total }) => {
        if (!active) return;
        setState({ key: requestKey, items, total, error: null });
      })
      .catch((err) => {
        if (!active) return;
        setState({
          key: requestKey,
          items: [],
          total: 0,
          error: extractErrorMessage(err, "Failed to load media gallery"),
        });
      });
    return () => {
      active = false;
    };
  }, [mediaType, authorParam, tagParam, favoriteOnly, requestKey]);

  const loading = state.key !== requestKey;
  const { items, total, error } = state;
  const hasMore = !loading && items.length < total;

  function applyParams(overrides: {
    media_type?: string;
    author?: string;
    tag?: string;
    favorite?: boolean;
  }) {
    const next = new URLSearchParams();
    const nextType =
      overrides.media_type !== undefined ? overrides.media_type : mediaType;
    const nextAuthor =
      overrides.author !== undefined ? overrides.author : authorDraft;
    const nextTag = overrides.tag !== undefined ? overrides.tag : tagDraft;
    const nextFav =
      overrides.favorite !== undefined ? overrides.favorite : favoriteOnly;

    if (nextType) next.set("media_type", nextType);
    if (nextAuthor.trim()) next.set("author", nextAuthor.trim());
    if (nextTag.trim()) next.set("tag", nextTag.trim());
    if (nextFav) next.set("favorite", "true");
    setSearchParams(next);
  }

  function handleFilterSubmit(e: React.FormEvent) {
    e.preventDefault();
    applyParams({});
  }

  function handleReset() {
    setAuthorDraft("");
    setTagDraft("");
    setSearchParams({});
  }

  async function handleLoadMore() {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    const activeKey = requestKey;
    try {
      const { items: more, total: nextTotal } = await getGalleryPage({
        media_type: mediaType || undefined,
        author: authorParam || undefined,
        tag: tagParam || undefined,
        favorite_only: favoriteOnly || undefined,
        limit: PAGE_SIZE,
        offset: items.length,
      });
      setState((prev) => {
        if (prev.key !== activeKey) return prev;
        const seen = new Set(prev.items.map((i) => i.id));
        return {
          ...prev,
          items: [...prev.items, ...more.filter((i) => !seen.has(i.id))],
          total: nextTotal,
        };
      });
    } catch {
      // ignore transient load-more errors
    } finally {
      setLoadingMore(false);
    }
  }

  const viewerMedia: Media[] = items.map((item) => ({
    id: item.id,
    filename: item.filename,
    file_path: item.file_path,
    thumbnail_path: item.thumbnail_path,
    media_type: item.media_type,
    width: item.width,
    height: item.height,
    size: item.size,
    sha256: item.sha256,
    spoiler: item.spoiler,
  }));

  return (
    <div>
      <section className="card" style={{ marginBottom: 16 }}>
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
          <h2 style={{ margin: 0, fontSize: 18 }}>Media Gallery</h2>

          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <div className="tab-row" style={{ marginBottom: 0 }}>
              {(
                [
                  ["", "All"],
                  ["image", "Images"],
                  ["video", "Videos"],
                ] as const
              ).map(([val, label]) => (
                <button
                  key={label}
                  type="button"
                  className={`tab-btn${mediaType === val ? " active" : ""}`}
                  style={{ padding: "4px 12px", fontSize: 13 }}
                  onClick={() => applyParams({ media_type: val })}
                >
                  {label}
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`btn btn-sm${favoriteOnly ? " btn-primary" : ""}`}
              onClick={() => applyParams({ favorite: !favoriteOnly })}
            >
              {favoriteOnly ? "★ Favorites" : "☆ Favorites"}
            </button>
          </div>
        </div>

        <form
          onSubmit={handleFilterSubmit}
          style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}
        >
          <input
            className="input"
            style={{ flex: "1 1 160px" }}
            type="text"
            placeholder="Filter by author..."
            value={authorDraft}
            onChange={(e) => setAuthorDraft(e.target.value)}
          />
          <input
            className="input"
            style={{ flex: "1 1 140px" }}
            type="text"
            placeholder="Filter by tag..."
            value={tagDraft}
            onChange={(e) => setTagDraft(e.target.value)}
          />
          <button type="submit" className="btn btn-sm btn-primary">
            Apply
          </button>
          {(mediaType || authorParam || tagParam || favoriteOnly) && (
            <button type="button" className="btn btn-sm" onClick={handleReset}>
              Reset
            </button>
          )}
        </form>
      </section>

      {!loading && error && (
        <div
          className="error-banner"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
          }}
        >
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setReloadTick((t) => t + 1)}
          >
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <div className="status-box">Loading gallery...</div>
      ) : items.length === 0 ? (
        <div className="status-box">
          <div style={{ fontWeight: 600, marginBottom: 6, color: "var(--text)" }}>
            No media items found
          </div>
          <div style={{ fontSize: 14 }}>
            Try adjusting your filters or archiving tweets with photos/videos.
          </div>
        </div>
      ) : (
        <>
          <div
            style={{
              fontSize: 12,
              color: "var(--text-secondary)",
              marginBottom: 10,
            }}
          >
            Showing {items.length} of {total}{" "}
            {total === 1 ? "media item" : "media items"}
          </div>

          <div className="gallery-grid">
            {items.map((item, idx) => (
              <div key={item.id} className="gallery-tile">
                <div className="gallery-tile-media">
                  <MediaPreview
                    media={viewerMedia[idx]}
                    mode="carousel"
                    onOpen={() => setViewerIndex(idx)}
                  />
                </div>
                <div className="gallery-tile-footer">
                  <span
                    style={{
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                    title={`@${item.user.username}`}
                  >
                    @{item.user.username}
                  </span>
                  <Link
                    to={`/archives/${item.archive_id}`}
                    style={{ flexShrink: 0, fontWeight: 600 }}
                  >
                    Post ↗
                  </Link>
                </div>
              </div>
            ))}
          </div>

          {hasMore && (
            <div style={{ display: "flex", justifyContent: "center", marginTop: 16 }}>
              <button
                type="button"
                className="btn"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
              >
                {loadingMore
                  ? "Loading..."
                  : `Load more (${total - items.length} remaining)`}
              </button>
            </div>
          )}
        </>
      )}

      {viewerIndex !== null && (
        <MediaViewer
          media={viewerMedia}
          index={viewerIndex}
          onChange={setViewerIndex}
          onClose={() => setViewerIndex(null)}
        />
      )}
    </div>
  );
}
