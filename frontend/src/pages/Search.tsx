import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { searchArchives } from "../api/archives";
import { extractErrorMessage } from "../api/client";
import TweetCard from "../components/TweetCard";
import type { Archive, SearchFilters } from "../types/tweet";

function filtersFromParams(params: URLSearchParams): SearchFilters {
  return {
    keyword: params.get("keyword") || "",
    author: params.get("author") || "",
    tag: params.get("tag") || "",
    comment: params.get("comment") || "",
    media_type: (params.get("media_type") as SearchFilters["media_type"]) || "",
    has_media: (params.get("has_media") as SearchFilters["has_media"]) || "",
    favorite_only: (params.get("favorite_only") as SearchFilters["favorite_only"]) || "",
    tweet_start: params.get("tweet_start") || "",
    tweet_end: params.get("tweet_end") || "",
    saved_start: params.get("saved_start") || "",
    saved_end: params.get("saved_end") || "",
  };
}

function toIsoBoundary(
  dateStr: string | undefined,
  endOfDay: boolean
): string | undefined {
  if (!dateStr) return undefined;
  if (dateStr.includes("T")) return dateStr;
  return endOfDay ? `${dateStr}T23:59:59Z` : `${dateStr}T00:00:00Z`;
}

export default function Search() {
  const [searchParams, setSearchParams] = useSearchParams();
  const queryString = searchParams.toString();

  const [draft, setDraft] = useState<{
    sourceKey: string;
    filters: SearchFilters;
  }>(() => ({
    sourceKey: queryString,
    filters: filtersFromParams(searchParams),
  }));

  const filters =
    draft.sourceKey === queryString
      ? draft.filters
      : filtersFromParams(new URLSearchParams(queryString));

  function updateFilters(updater: (prev: SearchFilters) => SearchFilters) {
    setDraft((prev) => {
      const base =
        prev.sourceKey === queryString
          ? prev.filters
          : filtersFromParams(new URLSearchParams(queryString));
      return { sourceKey: queryString, filters: updater(base) };
    });
  }
  const [searchTick, setSearchTick] = useState(0);
  const [searchState, setSearchState] = useState<{
    key: string;
    results: Archive[];
    error: string | null;
  }>({
    key: "",
    results: [],
    error: null,
  });

  const hasActiveQuery = queryString.length > 0;
  const activeKey = hasActiveQuery ? `${queryString}|${searchTick}` : "";

  useEffect(() => {
    if (!hasActiveQuery) return;
    let active = true;
    const current = filtersFromParams(new URLSearchParams(queryString));

    searchArchives({
      ...current,
      tweet_start: toIsoBoundary(current.tweet_start, false),
      tweet_end: toIsoBoundary(current.tweet_end, true),
      saved_start: toIsoBoundary(current.saved_start, false),
      saved_end: toIsoBoundary(current.saved_end, true),
    })
      .then((data) => {
        if (!active) return;
        setSearchState({ key: activeKey, results: data, error: null });
      })
      .catch((err) => {
        if (!active) return;
        setSearchState({
          key: activeKey,
          results: [],
          error: extractErrorMessage(err, "Search failed"),
        });
      });

    return () => {
      active = false;
    };
  }, [hasActiveQuery, queryString, activeKey]);

  const loading = hasActiveQuery && searchState.key !== activeKey;
  const results = hasActiveQuery ? searchState.results : [];
  const error = hasActiveQuery ? searchState.error : null;

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const nextParams = new URLSearchParams();
    for (const [k, v] of Object.entries(filters)) {
      if (v && String(v).trim()) {
        nextParams.set(k, String(v).trim());
      }
    }
    setSearchParams(nextParams);
    setSearchTick((t) => t + 1);
  }

  function handleReset() {
    const empty: SearchFilters = {
      keyword: "",
      author: "",
      tag: "",
      comment: "",
      media_type: "",
      has_media: "",
      favorite_only: "",
      tweet_start: "",
      tweet_end: "",
      saved_start: "",
      saved_end: "",
    };
    setDraft({ sourceKey: "", filters: empty });
    setSearchParams({});
  }

  return (
    <div>
      <section className="card" style={{ marginBottom: 16 }}>
        <h2 style={{ margin: "0 0 14px", fontSize: 18 }}>Search Archives</h2>

        <form onSubmit={handleSubmit}>
          <div className="form-grid">
            <div>
              <label className="field-label" htmlFor="search-keyword">
                Tweet content keyword
              </label>
              <input
                id="search-keyword"
                className="input"
                type="text"
                placeholder="Search tweet text (space-separated keywords)..."
                value={filters.keyword || ""}
                onChange={(e) =>
                  updateFilters((f) => ({ ...f, keyword: e.target.value }))
                }
              />
            </div>

            <div>
              <label className="field-label" htmlFor="search-author">
                Author (current or past @username / display name)
              </label>
              <input
                id="search-author"
                className="input"
                type="text"
                placeholder="e.g. elonmusk"
                value={filters.author || ""}
                onChange={(e) =>
                  updateFilters((f) => ({ ...f, author: e.target.value }))
                }
              />
            </div>

            <div>
              <label className="field-label" htmlFor="search-tag">
                Tag
              </label>
              <input
                id="search-tag"
                className="input"
                type="text"
                placeholder="e.g. AI"
                value={filters.tag || ""}
                onChange={(e) =>
                  updateFilters((f) => ({ ...f, tag: e.target.value }))
                }
              />
            </div>

            <div>
              <label className="field-label" htmlFor="search-comment">
                Personal note keyword
              </label>
              <input
                id="search-comment"
                className="input"
                type="text"
                placeholder="Search your comments..."
                value={filters.comment || ""}
                onChange={(e) =>
                  updateFilters((f) => ({ ...f, comment: e.target.value }))
                }
              />
            </div>

            <div>
              <label className="field-label" htmlFor="search-media-type">
                Media type
              </label>
              <select
                id="search-media-type"
                className="select"
                value={filters.media_type || ""}
                onChange={(e) =>
                  updateFilters((f) => ({
                    ...f,
                    media_type: e.target.value as SearchFilters["media_type"],
                  }))
                }
              >
                <option value="">Any media type</option>
                <option value="image">Images</option>
                <option value="video">Videos</option>
              </select>
            </div>

            <div>
              <label className="field-label" htmlFor="search-has-media">
                Attachments
              </label>
              <select
                id="search-has-media"
                className="select"
                value={filters.has_media || ""}
                onChange={(e) =>
                  updateFilters((f) => ({
                    ...f,
                    has_media: e.target.value as SearchFilters["has_media"],
                  }))
                }
              >
                <option value="">All tweets</option>
                <option value="true">With media only</option>
                <option value="false">Text only</option>
              </select>
            </div>

            <div>
              <label className="field-label" htmlFor="search-tweet-start">
                Posted from
              </label>
              <input
                id="search-tweet-start"
                className="input"
                type="date"
                value={(filters.tweet_start || "").slice(0, 10)}
                onChange={(e) =>
                  updateFilters((f) => ({ ...f, tweet_start: e.target.value }))
                }
              />
            </div>

            <div>
              <label className="field-label" htmlFor="search-tweet-end">
                Posted to
              </label>
              <input
                id="search-tweet-end"
                className="input"
                type="date"
                value={(filters.tweet_end || "").slice(0, 10)}
                onChange={(e) =>
                  updateFilters((f) => ({ ...f, tweet_end: e.target.value }))
                }
              />
            </div>

            <div>
              <label className="field-label" htmlFor="search-saved-start">
                Saved from
              </label>
              <input
                id="search-saved-start"
                className="input"
                type="date"
                value={(filters.saved_start || "").slice(0, 10)}
                onChange={(e) =>
                  updateFilters((f) => ({ ...f, saved_start: e.target.value }))
                }
              />
            </div>

            <div>
              <label className="field-label" htmlFor="search-saved-end">
                Saved to
              </label>
              <input
                id="search-saved-end"
                className="input"
                type="date"
                value={(filters.saved_end || "").slice(0, 10)}
                onChange={(e) =>
                  updateFilters((f) => ({ ...f, saved_end: e.target.value }))
                }
              />
            </div>

            <div>
              <label className="field-label" htmlFor="search-favorite-only">
                Favorites
              </label>
              <select
                id="search-favorite-only"
                className="select"
                value={filters.favorite_only || ""}
                onChange={(e) =>
                  updateFilters((f) => ({
                    ...f,
                    favorite_only: e.target.value as SearchFilters["favorite_only"],
                  }))
                }
              >
                <option value="">All archives</option>
                <option value="true">Favorites only (★)</option>
              </select>
            </div>
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "flex-end",
              gap: 8,
              marginTop: 14,
            }}
          >
            <button type="button" className="btn" onClick={handleReset}>
              Reset
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={loading}
            >
              {loading ? "Searching..." : "Search"}
            </button>
          </div>
        </form>
      </section>

      {error && <div className="error-banner">{error}</div>}

      {hasActiveQuery && !loading && (
        <div
          style={{
            fontSize: 13,
            color: "var(--text-secondary)",
            marginBottom: 12,
          }}
        >
          Found {results.length} matching{" "}
          {results.length === 1 ? "archive" : "archives"}
        </div>
      )}

      {loading ? (
        <div className="status-box">Searching...</div>
      ) : hasActiveQuery && results.length === 0 ? (
        <div className="status-box">
          No archives match your current search criteria.
        </div>
      ) : (
        results.map((item) => {
          const activeKeyword = searchParams.get("keyword") || "";
          const terms = activeKeyword
            .trim()
            .split(/\s+/)
            .filter(Boolean);
          return (
            <TweetCard
              key={item.id}
              tweet={item}
              highlightTerms={terms}
              onUpdated={(updated) =>
                setSearchState((prev) => ({
                  ...prev,
                  results: prev.results.map((r) =>
                    r.id === updated.id ? updated : r
                  ),
                }))
              }
            />
          );
        })
      )}
    </div>
  );
}
