import { useNavigate } from "react-router-dom";
import type { Archive } from "../types/tweet";
import { formatDateTime } from "../utils/date";
import Avatar from "./Avatar";
import MediaGrid from "./MediaGrid";

interface TweetCardProps {
  tweet: Archive;
}

export default function TweetCard({ tweet }: TweetCardProps) {
  const navigate = useNavigate();

  function openDetail() {
    navigate(`/archives/${tweet.id}`);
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
      </div>

      {/* Content */}
      {tweet.content && <p className="tweet-content">{tweet.content}</p>}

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
