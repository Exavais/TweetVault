from dataclasses import dataclass, field
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import json
import logging
import math
import re
import urllib.error
import urllib.parse
import urllib.request

from .config import MAX_MEDIA_PER_ARCHIVE, REMOTE_FETCH_TIMEOUT, TWEETVAULT_PROXY

logger = logging.getLogger(__name__)

SUPPORTED_TWEET_HOSTS = frozenset(
    {
        "x.com",
        "www.x.com",
        "mobile.x.com",
        "twitter.com",
        "www.twitter.com",
        "mobile.twitter.com",
        "fxtwitter.com",
        "www.fxtwitter.com",
        "vxtwitter.com",
        "www.vxtwitter.com",
        "fixupx.com",
        "www.fixupx.com",
        "fixvx.com",
        "www.fixvx.com",
    }
)

STATUS_PATH_RE = re.compile(r"^/(?:i/web|([^/]+))/status/(\d+)(?:/.*)?$", re.IGNORECASE)


class TweetURLValidationError(ValueError):
    """Raised when the user provides an invalid or unsupported tweet URL."""


class TweetNotFoundError(RuntimeError):
    """Raised when the target tweet does not exist or is unavailable."""


class TweetParserError(RuntimeError):
    """Raised when upstream tweet parsers fail to fetch or decode metadata."""


@dataclass
class ParsedMediaCandidate:
    url: str
    media_type: str  # "image" | "video"
    thumbnail_url: str | None = None
    width: int | None = None
    height: int | None = None
    spoiler: bool = True


@dataclass
class ParsedTweetData:
    url: str
    tweet_id: str
    twitter_id: str
    username: str
    display_name: str | None
    avatar_url: str | None
    content: str
    tweet_created_at: datetime | None
    possibly_sensitive: bool = False
    media: list[ParsedMediaCandidate] = field(default_factory=list)
    parser_source: str = "fxtwitter"


def build_url_opener() -> urllib.request.OpenerDirector:
    handlers: list[urllib.request.BaseHandler] = []
    if TWEETVAULT_PROXY:
        handlers.append(
            urllib.request.ProxyHandler(
                {
                    "http": TWEETVAULT_PROXY,
                    "https": TWEETVAULT_PROXY,
                }
            )
        )
    return urllib.request.build_opener(*handlers)


def parse_tweet_url(raw_url: str) -> tuple[str, str, str]:
    """Validate an X/Twitter URL and return (canonical_url, username_hint, tweet_id)."""
    cleaned = (raw_url or "").strip()
    if not cleaned:
        raise TweetURLValidationError("Please enter a tweet URL")

    if not re.match(r"^https?://", cleaned, re.IGNORECASE):
        cleaned = f"https://{cleaned}"

    parsed = urllib.parse.urlparse(cleaned)
    host = (parsed.hostname or "").lower()
    if parsed.scheme not in ("http", "https") or host not in SUPPORTED_TWEET_HOSTS:
        raise TweetURLValidationError(
            "URL must be a valid x.com or twitter.com post link (e.g. https://x.com/user/status/123456)"
        )

    match = STATUS_PATH_RE.match(parsed.path.rstrip("/"))
    if not match:
        raise TweetURLValidationError(
            "Could not find a tweet status ID in the URL (expected /<username>/status/<id>)"
        )

    username_hint = match.group(1) or "i"
    tweet_id = match.group(2)
    canonical_url = f"https://x.com/{username_hint}/status/{tweet_id}"
    return canonical_url, username_hint, tweet_id


def _parse_datetime_flexible(value: object) -> datetime | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        try:
            return datetime.fromtimestamp(float(value), tz=timezone.utc)
        except Exception:
            return None
    if isinstance(value, str):
        text = value.strip()
        if not text:
            return None
        try:
            dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
            return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
        except ValueError:
            pass
        try:
            dt = parsedate_to_datetime(text)
            return dt.replace(tzinfo=timezone.utc) if dt.tzinfo is None else dt.astimezone(timezone.utc)
        except Exception:
            return None
    return None


def _fetch_json(url: str) -> dict:
    opener = build_url_opener()
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "TweetVault/0.2 (+https://github.com/tweet-vault)",
            "Accept": "application/json",
        },
    )
    try:
        with opener.open(req, timeout=REMOTE_FETCH_TIMEOUT) as resp:
            raw = resp.read().decode("utf-8")
            data = json.loads(raw)
            if not isinstance(data, dict):
                raise TweetParserError("Upstream API returned non-object JSON")
            return data
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise TweetNotFoundError("Tweet not found, deleted, or from a protected account") from exc
        raise TweetParserError(f"Upstream returned HTTP {exc.code}") from exc
    except urllib.error.URLError as exc:
        raise TweetParserError(f"Network error contacting upstream API: {exc.reason}") from exc
    except json.JSONDecodeError as exc:
        raise TweetParserError("Upstream API returned invalid JSON") from exc


def _pick_best_mp4_variant(variants: object, fallback_url: str | None = None) -> str | None:
    if not isinstance(variants, list):
        return fallback_url
    mp4s: list[tuple[int, str]] = []
    for item in variants:
        if not isinstance(item, dict):
            continue
        url = item.get("url")
        ctype = str(item.get("content_type") or "").lower()
        if not url:
            continue
        if "mp4" in ctype or str(url).lower().split("?")[0].endswith(".mp4"):
            bitrate = item.get("bitrate")
            score = int(bitrate) if isinstance(bitrate, (int, float)) else 0
            mp4s.append((score, str(url)))
    if mp4s:
        mp4s.sort(key=lambda pair: pair[0], reverse=True)
        return mp4s[0][1]
    return fallback_url


def _extract_fxtwitter_media(media_block: object) -> list[ParsedMediaCandidate]:
    if not isinstance(media_block, dict):
        return []

    raw_items: list[dict] = []
    if isinstance(media_block.get("all"), list) and media_block["all"]:
        raw_items = [x for x in media_block["all"] if isinstance(x, dict)]
    else:
        for key in ("photos", "videos"):
            bucket = media_block.get(key)
            if isinstance(bucket, list):
                raw_items.extend(x for x in bucket if isinstance(x, dict))

    results: list[ParsedMediaCandidate] = []
    for item in raw_items:
        kind = str(item.get("type") or "").lower()
        width = item.get("width") if isinstance(item.get("width"), int) else None
        height = item.get("height") if isinstance(item.get("height"), int) else None

        if kind == "photo" or (not kind and item.get("url") and not item.get("thumbnail_url")):
            url = item.get("url")
            if url:
                results.append(
                    ParsedMediaCandidate(
                        url=str(url),
                        media_type="image",
                        thumbnail_url=str(url),
                        width=width,
                        height=height,
                        spoiler=True,
                    )
                )
        elif kind in ("video", "gif") or item.get("variants") or item.get("thumbnail_url"):
            video_url = _pick_best_mp4_variant(item.get("variants"), item.get("url"))
            if video_url:
                thumb = item.get("thumbnail_url")
                results.append(
                    ParsedMediaCandidate(
                        url=str(video_url),
                        media_type="video",
                        thumbnail_url=str(thumb) if thumb else None,
                        width=width,
                        height=height,
                        spoiler=True,
                    )
                )

        if len(results) >= MAX_MEDIA_PER_ARCHIVE:
            break

    return results


def parse_with_fxtwitter(username_hint: str, tweet_id: str) -> ParsedTweetData:
    endpoint = f"https://api.fxtwitter.com/{urllib.parse.quote(username_hint)}/status/{tweet_id}"
    data = _fetch_json(endpoint)

    code = data.get("code")
    if code == 404:
        raise TweetNotFoundError(str(data.get("message") or "Tweet not found"))
    if code and code != 200:
        raise TweetParserError(f"FxTwitter error {code}: {data.get('message', 'unknown')}")

    tweet = data.get("tweet")
    if not isinstance(tweet, dict):
        raise TweetParserError("FxTwitter response missing tweet payload")

    author = tweet.get("author") if isinstance(tweet.get("author"), dict) else {}
    username = str(author.get("screen_name") or username_hint or "unknown").lstrip("@")
    twitter_id = str(author.get("id") or "").strip() or f"x_{username.lower()}"
    display_name = str(author.get("name") or "").strip() or None
    avatar_url = str(author.get("avatar_url") or "").strip() or None

    content = str(tweet.get("text") or "").strip()
    created_at = _parse_datetime_flexible(
        tweet.get("created_timestamp") or tweet.get("created_at")
    )
    possibly_sensitive = bool(tweet.get("possibly_sensitive", False))
    media = _extract_fxtwitter_media(tweet.get("media"))

    canonical_url = f"https://x.com/{username}/status/{tweet_id}"
    return ParsedTweetData(
        url=canonical_url,
        tweet_id=str(tweet.get("id") or tweet_id),
        twitter_id=twitter_id,
        username=username,
        display_name=display_name,
        avatar_url=avatar_url,
        content=content,
        tweet_created_at=created_at,
        possibly_sensitive=possibly_sensitive,
        media=media,
        parser_source="fxtwitter",
    )


def _syndication_token(tweet_id: str) -> str:
    """Compute X syndication token parameter from numeric tweet ID."""
    num = (int(tweet_id) / 1e15) * math.pi
    # Base-36 encoding of integer + fractional digits, matching syndication widget logic
    chars = "0123456789abcdefghijklmnopqrstuvwxyz"
    int_part = int(num)
    frac_part = num - int_part

    def to_base36(n: int) -> str:
        if n == 0:
            return "0"
        out = []
        while n > 0:
            n, rem = divmod(n, 36)
            out.append(chars[rem])
        return "".join(reversed(out))

    frac_digits = []
    for _ in range(10):
        frac_part *= 36
        digit = int(frac_part)
        frac_digits.append(chars[digit])
        frac_part -= digit

    raw = f"{to_base36(int_part)}.{''.join(frac_digits)}"
    return re.sub(r"[0.]", "", raw) or "1"


def parse_with_syndication(username_hint: str, tweet_id: str) -> ParsedTweetData:
    token = _syndication_token(tweet_id)
    endpoint = (
        f"https://cdn.syndication.twimg.com/tweet-result"
        f"?id={tweet_id}&lang=en&token={urllib.parse.quote(token)}"
    )
    data = _fetch_json(endpoint)

    if data.get("__typename") == "TweetTombstone" or not data.get("id_str"):
        raise TweetNotFoundError("Tweet unavailable or tombstone returned by X Syndication")

    user = data.get("user") if isinstance(data.get("user"), dict) else {}
    username = str(user.get("screen_name") or username_hint or "unknown").lstrip("@")
    twitter_id = str(user.get("id_str") or user.get("id") or "").strip() or f"x_{username.lower()}"
    display_name = str(user.get("name") or "").strip() or None
    avatar_url = str(user.get("profile_image_url_https") or "").strip() or None
    if avatar_url and "_normal." in avatar_url:
        avatar_url = avatar_url.replace("_normal.", "_400x400.")

    content = str(data.get("text") or "").strip()
    created_at = _parse_datetime_flexible(data.get("created_at"))
    possibly_sensitive = bool(data.get("possibly_sensitive", False))

    media_list: list[ParsedMediaCandidate] = []
    details = data.get("mediaDetails")
    if isinstance(details, list):
        for item in details:
            if not isinstance(item, dict):
                continue
            mtype = str(item.get("type") or "").lower()
            orig = item.get("original_info") if isinstance(item.get("original_info"), dict) else {}
            width = orig.get("width") if isinstance(orig.get("width"), int) else None
            height = orig.get("height") if isinstance(orig.get("height"), int) else None
            thumb = str(item.get("media_url_https") or "").strip() or None

            if mtype == "photo" and thumb:
                media_list.append(
                    ParsedMediaCandidate(
                        url=thumb,
                        media_type="image",
                        thumbnail_url=thumb,
                        width=width,
                        height=height,
                        spoiler=True,
                    )
                )
            elif mtype in ("video", "animated_gif"):
                vinfo = item.get("video_info") if isinstance(item.get("video_info"), dict) else {}
                vurl = _pick_best_mp4_variant(vinfo.get("variants"))
                if vurl:
                    media_list.append(
                        ParsedMediaCandidate(
                            url=vurl,
                            media_type="video",
                            thumbnail_url=thumb,
                            width=width,
                            height=height,
                            spoiler=True,
                        )
                    )

            if len(media_list) >= MAX_MEDIA_PER_ARCHIVE:
                break

    canonical_url = f"https://x.com/{username}/status/{tweet_id}"
    return ParsedTweetData(
        url=canonical_url,
        tweet_id=str(data.get("id_str") or tweet_id),
        twitter_id=twitter_id,
        username=username,
        display_name=display_name,
        avatar_url=avatar_url,
        content=content,
        tweet_created_at=created_at,
        possibly_sensitive=possibly_sensitive,
        media=media_list,
        parser_source="syndication",
    )


def fetch_tweet_metadata(raw_url: str) -> ParsedTweetData:
    """Parse a public X/Twitter post URL using primary FxTwitter API with Syndication fallback."""
    _canonical_url, username_hint, tweet_id = parse_tweet_url(raw_url)

    errors: list[str] = []
    not_found_count = 0

    for name, fn in (
        ("fxtwitter", parse_with_fxtwitter),
        ("syndication", parse_with_syndication),
    ):
        try:
            return fn(username_hint, tweet_id)
        except TweetNotFoundError as exc:
            not_found_count += 1
            errors.append(f"{name}: {exc}")
            logger.info("Parser %s reported not found for %s: %s", name, tweet_id, exc)
        except TweetParserError as exc:
            errors.append(f"{name}: {exc}")
            logger.warning("Parser %s failed for %s: %s", name, tweet_id, exc)

    if not_found_count == 2:
        raise TweetNotFoundError(
            "Tweet not found, deleted, age-restricted, or from a protected account. "
            "You can still save it via Manual Archive or JSON Import."
        )

    raise TweetParserError(
        "Failed to parse tweet metadata (" + "; ".join(errors) + "). "
        "Please check your network/proxy connection or use Manual Archive."
    )
