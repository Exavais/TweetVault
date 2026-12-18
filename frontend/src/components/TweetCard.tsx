import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { updateArchive } from "../api/archives";
import type { Archive } from "../types/tweet";
import { formatDateTime } from "../utils/date";
import Avatar from "./Avatar";
import MediaGrid from "./MediaGrid";
import TweetContent from "./TweetContent";

interface TweetCardProps {
  tweet: Archive;
  highlightTerms?: string[];
  onUpdated?: (updated: Archive) => void;
}

export default function TweetCard({
  tweet,
  highlightTerms,
  onUpdated,
}: TweetCardProps) {
  const navigate = useNavigate();
  const [busyField, setBusyField] = useState<"fav" | "pin" | null>(null);

  function openDetail() {
    navigate(`/archives/${tweet.id}`);
  }

  async function handleToggle(
    e: React.MouseEvent,
    field: "fav" | "pin"
  ) {
    e.stopPropagation();
    if (busyField) return;
    setBusyField(field);
    try {
      const updated = await updateArchive(
        tweet.id,
        field === "fav"
          ? { is_favorite: !tweet.is_favorite }
          : { is_pinned: !tweet.is_pinned }
      );
      onUpdated?.(updated);
    } catch {
      // Keep current UI state on transient failure
    } finally {
      setBusyField(null);
    }
  }

  return (
    <article
      className="tweet-card"
      onClick={openDetail}
      role="link"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          openDetail();
        }
      }}
    >
      {tweet.is_pinned && (
        <div className="pinned-pill" aria-label="Pinned archive">
          <span>Pinned</span>
        </div>
      )}

      {/* Header */}
      <div className="tweet-header">
        <div className="tweet-author">
          <Avatar user={tweet.user} size={46} />
          <div className="tweet-author-meta">
            <h3 className="tweet-display-name">
              {tweet.user.display_name || tweet.user.username}
            </h3>
            <div className="tweet-username">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  navigate(
                    `/?user_id=${tweet.user.id}&author=${encodeURIComponent(
                      tweet.user.username
                    )}`
                  );
                }}
                style={{
                  border: "none",
                  background: "none",
                  padding: 0,
                  color: "inherit",
                  cursor: "pointer",
                  textAlign: "left",
                }}
                title={`Filter timeline by @${tweet.user.username}`}
              >
                @{tweet.user.username}
              </button>
            </div>
          </div>
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <time
            className="tweet-time"
            dateTime={tweet.tweet_created_at ?? undefined}
            title={
              tweet.tweet_created_at
                ? `Posted: ${formatDateTime(tweet.tweet_created_at)}`
                : "Original post time unknown"
            }
          >
            {formatDateTime(tweet.tweet_created_at)}
          </time>

          <div
            className="tweet-card-actions"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              className={`icon-toggle-btn${tweet.is_favorite ? " fav-active" : ""}`}
              disabled={busyField !== null}
              onClick={(e) => void handleToggle(e, "fav")}
              aria-label={
                tweet.is_favorite ? "Remove from favorites" : "Add to favorites"
              }
              title={
                tweet.is_favorite ? "Remove from favorites" : "Add to favorites"
              }
            >
              {tweet.is_favorite ? "★" : "☆"}
            </button>
            <button
              type="button"
              className={`icon-toggle-btn${tweet.is_pinned ? " pin-active" : ""}`}
              disabled={busyField !== null}
              onClick={(e) => void handleToggle(e, "pin")}
              aria-label={tweet.is_pinned ? "Unpin archive" : "Pin to top"}
              title={tweet.is_pinned ? "Unpin archive" : "Pin to top"}
            >
              {tweet.is_pinned ? "◆" : "◇"}
            </button>
          </div>
        </div>
      </div>

      {/* Rich Content */}
      {tweet.content && (
        <TweetContent text={tweet.content} highlightTerms={highlightTerms} />
      )}

      {/* Media (Single or Horizontal Carousel) */}
      {tweet.media && tweet.media.length > 0 && (
        <div
          className="tweet-media-wrap"
          onClick={(e) => e.stopPropagation()}
        >
          <MediaGrid media={tweet.media} />
        </div>
      )}

      {/* Compact Tag Chips */}
      {tweet.tags && tweet.tags.length > 0 && (
        <div
          className="tweet-tags-row"
          onClick={(e) => e.stopPropagation()}
        >
          {tweet.tags.map((tag) => (
            <button
              key={tag.id}
              type="button"
              className="tag-chip"
              style={{ border: "none", cursor: "pointer" }}
              onClick={() =>
                navigate(`/?tag=${encodeURIComponent(tag.name)}`)
              }
            >
              #{tag.name}
            </button>
          ))}
        </div>
      )}
    </article>
  );
}
