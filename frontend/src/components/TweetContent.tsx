import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";

interface TweetContentProps {
  text: string;
  highlightTerms?: string[];
  className?: string;
  style?: React.CSSProperties;
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function renderHighlightedText(
  text: string,
  terms: string[],
  keyPrefix: string
): ReactNode {
  const cleanTerms = terms
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (cleanTerms.length === 0) return text;

  const pattern = new RegExp(
    `(${cleanTerms.map(escapeRegExp).join("|")})`,
    "gi"
  );
  const parts = text.split(pattern);
  if (parts.length === 1) return text;

  const lowerSet = new Set(cleanTerms.map((t) => t.toLowerCase()));
  return parts.map((part, idx) =>
    lowerSet.has(part.toLowerCase()) ? (
      <mark key={`${keyPrefix}-h-${idx}`} className="search-highlight">
        {part}
      </mark>
    ) : (
      part
    )
  );
}

// Matches URLs, @mentions, or #hashtags while avoiding mid-word false positives
const ENTITY_RE =
  /(https?:\/\/[^\s<>"'`]+)|((?:^|[\s([{"'])@[A-Za-z0-9_]{1,15}\b)|((?:^|[\s([{"'])#[\p{L}\p{N}_]+)/gu;

function splitTrailingUrlPunctuation(rawUrl: string): [string, string] {
  let url = rawUrl;
  let trailing = "";
  while (url.length > 0 && /[.,!?;:'")\]}>]$/.test(url)) {
    // Keep closing parenthesis if balanced inside the URL (e.g. Wikipedia links)
    if (url.endsWith(")")) {
      const opens = (url.match(/\(/g) || []).length;
      const closes = (url.match(/\)/g) || []).length;
      if (opens >= closes) break;
    }
    trailing = url.slice(-1) + trailing;
    url = url.slice(0, -1);
  }
  return [url, trailing];
}

export default function TweetContent({
  text,
  highlightTerms = [],
  className = "tweet-content",
  style,
}: TweetContentProps) {
  const navigate = useNavigate();

  if (!text) return null;

  const nodes: ReactNode[] = [];
  let lastIndex = 0;
  let tokenIdx = 0;

  for (const match of text.matchAll(ENTITY_RE)) {
    const start = match.index ?? 0;
    const full = match[0];

    if (start > lastIndex) {
      nodes.push(
        <span key={`txt-${tokenIdx++}`}>
          {renderHighlightedText(
            text.slice(lastIndex, start),
            highlightTerms,
            `t${tokenIdx}`
          )}
        </span>
      );
    }

    if (match[1]) {
      const [cleanUrl, trailing] = splitTrailingUrlPunctuation(match[1]);
      nodes.push(
        <a
          key={`url-${tokenIdx++}`}
          href={cleanUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="tweet-inline-link"
          onClick={(e) => e.stopPropagation()}
        >
          {renderHighlightedText(cleanUrl, highlightTerms, `u${tokenIdx}`)}
        </a>
      );
      if (trailing) {
        nodes.push(<span key={`tr-${tokenIdx++}`}>{trailing}</span>);
      }
    } else if (match[2]) {
      const atPos = full.indexOf("@");
      const prefix = full.slice(0, atPos);
      const handle = full.slice(atPos + 1);
      if (prefix) nodes.push(<span key={`mp-${tokenIdx++}`}>{prefix}</span>);
      nodes.push(
        <button
          key={`men-${tokenIdx++}`}
          type="button"
          className="tweet-inline-entity"
          onClick={(e) => {
            e.stopPropagation();
            navigate(`/search?author=${encodeURIComponent(handle)}`);
          }}
        >
          @{renderHighlightedText(handle, highlightTerms, `m${tokenIdx}`)}
        </button>
      );
    } else if (match[3]) {
      const hashPos = full.indexOf("#");
      const prefix = full.slice(0, hashPos);
      const tag = full.slice(hashPos + 1);
      if (prefix) nodes.push(<span key={`hp-${tokenIdx++}`}>{prefix}</span>);
      nodes.push(
        <button
          key={`tag-${tokenIdx++}`}
          type="button"
          className="tweet-inline-entity"
          onClick={(e) => {
            e.stopPropagation();
            navigate(`/?tag=${encodeURIComponent(tag)}`);
          }}
        >
          #{renderHighlightedText(tag, highlightTerms, `g${tokenIdx}`)}
        </button>
      );
    }

    lastIndex = start + full.length;
  }

  if (lastIndex < text.length) {
    nodes.push(
      <span key={`tail-${tokenIdx++}`}>
        {renderHighlightedText(text.slice(lastIndex), highlightTerms, `e${tokenIdx}`)}
      </span>
    );
  }

  return (
    <p className={className} style={style}>
      {nodes}
    </p>
  );
}
