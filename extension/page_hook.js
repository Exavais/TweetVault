/* TweetVault Clipper - Passive MAIN-world Page Hook
 *
 * Strictly read-only:
 * - Passively observes JSON responses from X's own already-requested GraphQL endpoints.
 * - Never reads cookies/tokens, never alters requests, never makes extra network requests.
 * - Extracts normalized tweet metadata (including protected tweets visible in the user's
 *   active session, exact numeric twitter_id, long note_tweet text, and MP4 video variants)
 *   and posts them to content.js on the same origin.
 */

(() => {
  if (window.__TWEETVAULT_PAGE_HOOK_INSTALLED__) return;
  window.__TWEETVAULT_PAGE_HOOK_INSTALLED__ = true;

  const MAX_MEDIA = 20;
  const MESSAGE_SOURCE = "tweetvault-page-hook";

  function decodeHtmlEntities(text) {
    if (!text) return "";
    return String(text)
      .replace(/&amp;/g, "&")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'");
  }

  function upgradeAvatarUrl(url) {
    if (!url || typeof url !== "string") return null;
    return url.replace(/_normal(\.[a-z0-9]+)(\?.*)?$/i, "_400x400$1$2");
  }

  function upgradePhotoUrl(url) {
    if (!url || typeof url !== "string") return url;
    try {
      const u = new URL(url);
      if (u.hostname.toLowerCase() === "pbs.twimg.com" && u.pathname.startsWith("/media/")) {
        u.searchParams.set("name", "orig");
        return u.toString();
      }
    } catch {
      // ignore
    }
    return url;
  }

  function pickBestMp4Variant(variants) {
    if (!Array.isArray(variants)) return null;
    const mp4s = variants
      .filter((v) => v && v.url && String(v.content_type || "").toLowerCase().includes("mp4"))
      .sort((a, b) => (Number(b.bitrate) || 0) - (Number(a.bitrate) || 0));
    return mp4s.length > 0 ? String(mp4s[0].url) : null;
  }

  function toIsoDate(raw) {
    if (!raw) return null;
    const d = new Date(raw);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }

  function extractTweetObject(rawNode) {
    if (!rawNode || typeof rawNode !== "object") return null;
    const node =
      rawNode.__typename === "TweetWithVisibilityResults" && rawNode.tweet
        ? rawNode.tweet
        : rawNode;

    const legacy = node.legacy;
    if (!legacy || typeof legacy !== "object") return null;

    const tweetId = String(node.rest_id || legacy.id_str || "").trim();
    if (!/^\d+$/.test(tweetId)) return null;

    const userResult = node.core?.user_results?.result;
    const userLegacy = userResult?.legacy || {};
    const userCore = userResult?.core || {};

    const username = String(
      userCore.screen_name || userLegacy.screen_name || ""
    )
      .trim()
      .replace(/^@+/, "");
    if (!username) return null;

    const twitterId = String(userResult?.rest_id || legacy.user_id_str || "").trim();
    if (!twitterId) return null;

    const displayName =
      String(userCore.name || userLegacy.name || "").trim() || null;
    const avatarUrl = upgradeAvatarUrl(
      userResult?.avatar?.image_url || userLegacy.profile_image_url_https || null
    );
    const isProtected = Boolean(
      userResult?.privacy?.protected ?? userLegacy.protected ?? false
    );

    const noteResult = node.note_tweet?.note_tweet_results?.result;
    const noteText = noteResult?.text;
    let content = decodeHtmlEntities(
      typeof noteText === "string" && noteText.trim()
        ? noteText
        : legacy.full_text || ""
    );

    // Expand t.co short links into their real destination URLs
    const urlEntities = [
      ...(Array.isArray(legacy.entities?.urls) ? legacy.entities.urls : []),
      ...(Array.isArray(noteResult?.entity_set?.urls)
        ? noteResult.entity_set.urls
        : []),
    ];
    for (const u of urlEntities) {
      if (u && typeof u.url === "string" && typeof u.expanded_url === "string") {
        content = content.split(u.url).join(u.expanded_url);
      }
    }

    const rawMedia =
      legacy.extended_entities?.media || legacy.entities?.media || [];
    const media = [];
    const mediaShortUrls = new Set();

    if (Array.isArray(rawMedia)) {
      for (const item of rawMedia) {
        if (!item || typeof item !== "object") continue;
        if (item.url) mediaShortUrls.add(String(item.url));
        const kind = String(item.type || "").toLowerCase();
        const width =
          typeof item.original_info?.width === "number"
            ? item.original_info.width
            : null;
        const height =
          typeof item.original_info?.height === "number"
            ? item.original_info.height
            : null;
        const thumb = item.media_url_https ? String(item.media_url_https) : null;

        if (kind === "photo" && thumb) {
          media.push({
            url: upgradePhotoUrl(thumb),
            thumbnail_url: thumb,
            media_type: "image",
            width,
            height,
          });
        } else if (kind === "video" || kind === "animated_gif") {
          const mp4 = pickBestMp4Variant(item.video_info?.variants);
          if (mp4) {
            media.push({
              url: mp4,
              thumbnail_url: thumb,
              media_type: "video",
              width,
              height,
            });
          }
        }

        if (media.length >= MAX_MEDIA) break;
      }
    }

    // Remove trailing t.co media links that X appends to full_text
    for (const shortUrl of mediaShortUrls) {
      content = content.split(shortUrl).join("");
    }
    content = content.trim();

    return {
      url: `https://x.com/${username}/status/${tweetId}`,
      tweet_id: tweetId,
      twitter_id: twitterId,
      username,
      display_name: displayName,
      avatar_url: avatarUrl,
      content,
      tweet_created_at: toIsoDate(legacy.created_at),
      possibly_sensitive: Boolean(legacy.possibly_sensitive),
      is_protected: isProtected,
      media,
      source: "graphql",
    };
  }

  function collectTweetsFromJson(root) {
    const found = new Map();
    const stack = [root];
    let visited = 0;

    while (stack.length > 0 && visited < 40000) {
      const curr = stack.pop();
      visited += 1;
      if (!curr || typeof curr !== "object") continue;

      if (Array.isArray(curr)) {
        for (let i = 0; i < curr.length; i += 1) {
          stack.push(curr[i]);
        }
        continue;
      }

      if (curr.legacy && (curr.rest_id || curr.tweet?.rest_id)) {
        const parsed = extractTweetObject(curr);
        if (parsed && !found.has(parsed.tweet_id)) {
          found.set(parsed.tweet_id, parsed);
        }
      } else if (curr.__typename === "TweetWithVisibilityResults" && curr.tweet) {
        const parsed = extractTweetObject(curr);
        if (parsed && !found.has(parsed.tweet_id)) {
          found.set(parsed.tweet_id, parsed);
        }
      }

      const values = Object.values(curr);
      for (let i = 0; i < values.length; i += 1) {
        const v = values[i];
        if (v && typeof v === "object") {
          stack.push(v);
        }
      }
    }

    return Array.from(found.values());
  }

  function isRelevantXApiUrl(urlStr) {
    if (!urlStr || typeof urlStr !== "string") return false;
    return (
      urlStr.includes("/i/api/graphql/") ||
      urlStr.includes("/i/api/2/timeline/") ||
      urlStr.includes("/graphql/")
    );
  }

  function publishTweetsFromText(rawText) {
    if (!rawText || rawText.length < 40) return;
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      return;
    }
    const tweets = collectTweetsFromJson(parsed);
    if (tweets.length > 0) {
      window.postMessage(
        {
          source: MESSAGE_SOURCE,
          type: "TWEET_DATA",
          tweets,
        },
        window.location.origin
      );
    }
  }

  // Passively observe window.fetch responses
  const origFetch = window.fetch;
  if (typeof origFetch === "function") {
    window.fetch = function patchedFetch(...args) {
      const req = args[0];
      const reqUrl =
        typeof req === "string"
          ? req
          : req && typeof req.url === "string"
          ? req.url
          : "";
      const promise = origFetch.apply(this, args);
      if (isRelevantXApiUrl(reqUrl)) {
        promise
          .then((resp) => {
            if (!resp || !resp.ok) return;
            return resp.clone().text().then(publishTweetsFromText);
          })
          .catch(() => {
            // Never disrupt page requests
          });
      }
      return promise;
    };
  }

  // Passively observe XMLHttpRequest responses
  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function patchedOpen(method, url, ...rest) {
    this.__tvUrl = typeof url === "string" ? url : "";
    return origOpen.call(this, method, url, ...rest);
  };

  XMLHttpRequest.prototype.send = function patchedSend(...args) {
    if (isRelevantXApiUrl(this.__tvUrl)) {
      this.addEventListener("load", function onLoad() {
        try {
          if (
            this.status >= 200 &&
            this.status < 300 &&
            (!this.responseType || this.responseType === "text")
          ) {
            publishTweetsFromText(this.responseText);
          }
        } catch {
          // ignore
        }
      });
    }
    return origSend.apply(this, args);
  };
})();
