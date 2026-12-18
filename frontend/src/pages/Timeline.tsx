import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { getTimelinePage } from "../api/archives";
import { extractErrorMessage } from "../api/client";
import TweetCard from "../components/TweetCard";
import type { Archive } from "../types/tweet";

const PAGE_SIZE = 20;

export default function Timeline() {
  const [searchParams, setSearchParams] = useSearchParams();
  const authorFilter = searchParams.get("author") || "";
  const userIdRaw = searchParams.get("user_id") || "";
  const userIdFilter =
    userIdRaw && /^\d+$/.test(userIdRaw) ? Number(userIdRaw) : undefined;
  const tagFilter = searchParams.get("tag") || "";

  const [reloadTick, setReloadTick] = useState(0);
  const requestKey = `${authorFilter}|${userIdFilter ?? ""}|${tagFilter}|${reloadTick}`;

  const [state, setState] = useState<{
    key: string;
    tweets: Archive[];
    total: number;
    error: string | null;
  }>({
    key: "",
    tweets: [],
    total: 0,
    error: null,
  });
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    getTimelinePage({
      user_id: userIdFilter,
      author: userIdFilter ? undefined : authorFilter || undefined,
      tag: tagFilter || undefined,
      limit: PAGE_SIZE,
      offset: 0,
    })
      .then(({ items, total }) => {
        if (!active) return;
        setState({ key: requestKey, tweets: items, total, error: null });
        setLoadMoreError(null);
      })
      .catch((err) => {
        if (!active) return;
        setState({
          key: requestKey,
          tweets: [],
          total: 0,
          error: extractErrorMessage(err, "Failed to load timeline"),
        });
      });

    return () => {
      active = false;
    };
  }, [authorFilter, userIdFilter, tagFilter, requestKey]);

  const loading = state.key !== requestKey;
  const { tweets, total, error } = state;
  const hasFilter = Boolean(authorFilter || userIdFilter || tagFilter);
  const hasMore = !loading && tweets.length < total;

  async function handleLoadMore() {
    if (loadingMore || !hasMore) return;
    setLoadingMore(true);
    setLoadMoreError(null);
    const activeKey = requestKey;
    try {
      const { items, total: nextTotal } = await getTimelinePage({
        user_id: userIdFilter,
        author: userIdFilter ? undefined : authorFilter || undefined,
        tag: tagFilter || undefined,
        limit: PAGE_SIZE,
        offset: tweets.length,
      });
      setState((prev) => {
        if (prev.key !== activeKey) return prev;
        const existingIds = new Set(prev.tweets.map((t) => t.id));
        const merged = [
          ...prev.tweets,
          ...items.filter((t) => !existingIds.has(t.id)),
        ];
        return {
          ...prev,
          tweets: merged,
          total: nextTotal,
        };
      });
    } catch (err) {
      setLoadMoreError(extractErrorMessage(err, "Failed to load more tweets"));
    } finally {
      setLoadingMore(false);
    }
  }

  return (
    <div>
      {hasFilter && (
        <div
          className="card"
          style={{
            marginBottom: 14,
            padding: "12px 16px",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
            <span style={{ fontSize: 13, color: "var(--text-secondary)" }}>
              Filtered by:
            </span>
            {(authorFilter || userIdFilter) && (
              <span className="tag-chip">
                {authorFilter
                  ? `@${authorFilter}`
                  : `Author #${userIdFilter}`}
              </span>
            )}
            {tagFilter && <span className="tag-chip">#{tagFilter}</span>}
          </div>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setSearchParams({})}
          >
            Clear filter
          </button>
        </div>
      )}

      {!loading && error && (
        <div
          className="error-banner"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 12,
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
        <div className="status-box">Loading timeline...</div>
      ) : tweets.length === 0 ? (
        <div className="status-box">
          <div style={{ fontWeight: 600, marginBottom: 8, color: "var(--text)" }}>
            No archived tweets found
          </div>
          <div style={{ marginBottom: 16, fontSize: 14 }}>
            {hasFilter
              ? "Try clearing your active filter."
              : "Start archiving tweets to browse them here."}
          </div>
          {hasFilter ? (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setSearchParams({})}
            >
              Show all archives
            </button>
          ) : (
            <Link
              to="/import"
              className="btn btn-primary"
              style={{ textDecoration: "none" }}
            >
              Import first tweet
            </Link>
          )}
        </div>
      ) : (
        <>
          {total > 0 && (
            <div
              style={{
                fontSize: 12,
                color: "var(--text-secondary)",
                marginBottom: 10,
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <span>
                Showing {tweets.length} of {total}{" "}
                {total === 1 ? "archive" : "archives"}
              </span>
            </div>
          )}

          {tweets.map((tweet) => (
            <TweetCard key={tweet.id} tweet={tweet} />
          ))}

          {loadMoreError && (
            <div className="error-banner">{loadMoreError}</div>
          )}

          {hasMore && (
            <div style={{ display: "flex", justifyContent: "center", marginTop: 14 }}>
              <button
                type="button"
                className="btn"
                disabled={loadingMore}
                onClick={() => void handleLoadMore()}
              >
                {loadingMore
                  ? "Loading..."
                  : `Load more (${total - tweets.length} remaining)`}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
