/* TweetVault Clipper - ISOLATED-world Content Script
 *
 * - Receives passive GraphQL tweet payloads from page_hook.js (bounded LRU cache).
 * - Provides DOM extraction fallback when a tab was already loaded before extension install.
 * - Injects a lightweight "Save to TweetVault" button into each tweet's action bar.
 * - Renders an isolated Shadow DOM modal for selective media saving, Spoiler toggles,
 *   tags, and personal notes, then forwards the payload to background.js -> localhost backend.
 */

(() => {
  if (window.__TWEETVAULT_CONTENT_INSTALLED__) return;
  window.__TWEETVAULT_CONTENT_INSTALLED__ = true;

  const MAX_CACHE = 500;
  const MAX_MEDIA = 20;
  const PAGE_HOOK_SOURCE = "tweetvault-page-hook";
  const BTN_CLASS = "tv-clipper-action-btn";

  const tweetCache = new Map();
  const savedTweetIds = new Map(); // tweet_id -> archive_id

  function cacheTweet(item) {
    if (!item || !item.tweet_id) return;
    if (tweetCache.has(item.tweet_id)) {
      tweetCache.delete(item.tweet_id);
    }
    tweetCache.set(item.tweet_id, item);
    while (tweetCache.size > MAX_CACHE) {
      const oldestKey = tweetCache.keys().next().value;
      tweetCache.delete(oldestKey);
    }
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const data = event.data;
    if (!data || data.source !== PAGE_HOOK_SOURCE || data.type !== "TWEET_DATA") {
      return;
    }
    if (Array.isArray(data.tweets)) {
      for (const t of data.tweets) {
        cacheTweet(t);
      }
    }
  });

  function sendBackground(msg) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage(msg, (response) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, error: chrome.runtime.lastError.message });
          return;
        }
        resolve(response || { ok: false, error: "Empty response from background worker" });
      });
    });
  }

  function upgradePhotoUrl(url) {
    if (!url) return url;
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

  function upgradeAvatarUrl(url) {
    if (!url) return null;
    return url.replace(/_normal(\.[a-z0-9]+)(\?.*)?$/i, "_400x400$1$2");
  }

  function getStatusFromArticle(article) {
    const timeEl = article.querySelector("time");
    const timeLink = timeEl ? timeEl.closest("a[href*='/status/']") : null;
    const links = timeLink
      ? [timeLink]
      : Array.from(article.querySelectorAll("a[href*='/status/']"));

    for (const a of links) {
      const href = a.getAttribute("href") || "";
      const match = href.match(/^\/([^/]+)\/status\/(\d+)/);
      if (match) {
        return {
          username: match[1],
          tweetId: match[2],
          url: `https://x.com/${match[1]}/status/${match[2]}`,
        };
      }
    }
    return null;
  }

  function extractTweetFromDom(article) {
    const status = getStatusFromArticle(article);
    if (!status) return null;

    const cached = tweetCache.get(status.tweetId);
    if (cached) {
      return cached;
    }

    const userNameEl = article.querySelector('[data-testid="User-Name"]');
    let displayName = null;
    let username = status.username;

    if (userNameEl) {
      const spans = Array.from(userNameEl.querySelectorAll("span"))
        .map((s) => (s.textContent || "").trim())
        .filter(Boolean);
      const handleToken = spans.find((t) => t.startsWith("@") && t.length > 1);
      if (handleToken) {
        username = handleToken.slice(1);
      }
      const displayToken = spans.find(
        (t) => !t.startsWith("@") && t !== "·" && !t.includes("Verified")
      );
      if (displayToken) {
        displayName = displayToken;
      }
    }

    const avatarImg = article.querySelector('[data-testid="Tweet-User-Avatar"] img');
    const avatarUrl = avatarImg ? upgradeAvatarUrl(avatarImg.src) : null;

    const timeEl = article.querySelector("time[datetime]");
    const createdAt = timeEl ? timeEl.getAttribute("datetime") : null;

    const textEl = article.querySelector('[data-testid="tweetText"]');
    const content = textEl ? (textEl.innerText || textEl.textContent || "").trim() : "";

    const media = [];
    const seenUrls = new Set();
    const photoImgs = article.querySelectorAll('[data-testid="tweetPhoto"] img');
    for (const img of photoImgs) {
      const raw = img.src;
      if (!raw || !raw.startsWith("http")) continue;
      const orig = upgradePhotoUrl(raw);
      if (seenUrls.has(orig)) continue;
      seenUrls.add(orig);
      media.push({
        url: orig,
        thumbnail_url: raw,
        media_type: "image",
        width: img.naturalWidth || null,
        height: img.naturalHeight || null,
      });
      if (media.length >= MAX_MEDIA) break;
    }

    const hasDomVideo = Boolean(
      article.querySelector('[data-testid="videoPlayer"], [data-testid="videoComponent"], video')
    );

    const isProtected = Boolean(
      article.querySelector('svg[aria-label*="Protected"], svg[data-testid="icon-lock"]')
    );

    return {
      url: `https://x.com/${username}/status/${status.tweetId}`,
      tweet_id: status.tweetId,
      twitter_id: `x_${username.toLowerCase()}`,
      username,
      display_name: displayName,
      avatar_url: avatarUrl,
      content,
      tweet_created_at: createdAt,
      possibly_sensitive: false,
      is_protected: isProtected,
      media,
      source: "dom",
      dom_video_missing: hasDomVideo,
    };
  }

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ---- Shadow DOM Modal ----

  let activeModalHost = null;

  function closeModal() {
    if (activeModalHost) {
      activeModalHost.remove();
      activeModalHost = null;
    }
  }

  async function openClipModal(tweet, triggerButton) {
    closeModal();

    const settingsRes = await sendBackground({ type: "GET_SETTINGS" });
    const settings = settingsRes.settings || {
      apiBaseUrl: "http://127.0.0.1:8000",
      webBaseUrl: "http://localhost:5173",
      defaultSpoiler: true,
    };

    const host = document.createElement("div");
    host.id = "tweetvault-clipper-modal-host";
    host.style.position = "fixed";
    host.style.inset = "0";
    host.style.zIndex = "2147483647";
    const shadow = host.attachShadow({ mode: "open" });

    const mediaState = (tweet.media || []).map((m) => ({
      ...m,
      selected: true,
      spoiler: settings.defaultSpoiler !== false,
    }));

    shadow.innerHTML = `
      <style>
        * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
        .backdrop {
          position: fixed; inset: 0; background: rgba(15, 20, 25, 0.68);
          display: flex; align-items: center; justify-content: center;
          padding: 16px; backdrop-filter: blur(4px);
        }
        .dialog {
          width: 100%; max-width: 560px; max-height: 90vh; overflow-y: auto;
          background: #ffffff; color: #0f1419; border-radius: 16px;
          border: 1px solid #e2e8f0; box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
          padding: 18px 20px;
        }
        @media (prefers-color-scheme: dark) {
          .dialog { background: #12171f; color: #e7e9ea; border-color: #26303d; }
          .input, .textarea { background: #0b0e13 !important; border-color: #26303d !important; color: #e7e9ea !important; }
          .media-card { background: #1c2430 !important; border-color: #26303d !important; }
          .badge { background: #1c2430 !important; border-color: #374556 !important; color: #8b98a5 !important; }
          .btn { background: #1c2430 !important; border-color: #374556 !important; color: #e7e9ea !important; }
        }
        .topbar { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 12px; }
        .title { font-size: 16px; font-weight: 700; display: flex; align-items: center; gap: 8px; }
        .brand-dot {
          width: 24px; height: 24px; border-radius: 7px;
          background: linear-gradient(135deg, #1d9bf0, #0284c7); color: #fff;
          display: inline-flex; align-items: center; justify-content: center; font-size: 12px; font-weight: 800;
        }
        .close-btn {
          border: none; background: transparent; color: inherit; cursor: pointer;
          font-size: 18px; width: 32px; height: 32px; border-radius: 50%;
        }
        .close-btn:hover { background: rgba(127, 127, 127, 0.16); }
        .author { display: flex; align-items: center; gap: 10px; margin-bottom: 10px; }
        .avatar { width: 42px; height: 42px; border-radius: 50%; object-fit: cover; border: 1px solid #cbd5e1; }
        .author-name { font-weight: 700; font-size: 15px; }
        .author-handle { font-size: 13px; color: #64748b; }
        .badges { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 10px; }
        .badge {
          font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px;
          background: #f1f5f9; border: 1px solid #e2e8f0; color: #475569;
        }
        .badge.protected { background: rgba(245, 158, 11, 0.16) !important; color: #d97706 !important; border-color: rgba(245, 158, 11, 0.4) !important; }
        .badge.warn { background: rgba(239, 68, 68, 0.14) !important; color: #dc2626 !important; border-color: rgba(239, 68, 68, 0.35) !important; }
        .label { display: block; font-size: 12px; font-weight: 600; color: #64748b; margin-bottom: 4px; }
        .input, .textarea {
          width: 100%; padding: 8px 10px; border-radius: 10px; border: 1px solid #cbd5e1;
          background: #f8fafc; color: #0f1419; font-size: 13px; margin-bottom: 10px;
        }
        .textarea { min-height: 76px; resize: vertical; }
        .media-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; margin-bottom: 12px; }
        .media-card {
          border-radius: 10px; border: 1px solid #e2e8f0; background: #f8fafc; overflow: hidden;
        }
        .media-card.excluded { opacity: 0.48; }
        .media-thumb { width: 100%; height: 110px; object-fit: cover; display: block; background: #0f172a; }
        .media-thumb.blurred { filter: blur(10px); }
        .media-bar { display: flex; align-items: center; justify-content: space-between; padding: 6px 8px; font-size: 12px; }
        .banner {
          padding: 10px 12px; border-radius: 10px; font-size: 13px; margin-bottom: 10px;
          display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap;
        }
        .banner.info { background: rgba(29, 155, 240, 0.12); color: #0284c7; border: 1px solid rgba(29, 155, 240, 0.3); }
        .banner.warn { background: rgba(245, 158, 11, 0.15); color: #b45309; border: 1px solid rgba(245, 158, 11, 0.4); }
        .banner.error { background: rgba(220, 38, 38, 0.12); color: #dc2626; border: 1px solid rgba(220, 38, 38, 0.35); }
        .banner.success { background: rgba(22, 163, 74, 0.14); color: #16a34a; border: 1px solid rgba(22, 163, 74, 0.35); }
        .footer { display: flex; align-items: center; justify-content: flex-end; gap: 8px; margin-top: 10px; }
        .btn {
          padding: 7px 14px; border-radius: 999px; border: 1px solid #cbd5e1;
          background: #fff; color: #0f1419; font-size: 13px; font-weight: 600; cursor: pointer;
          text-decoration: none; display: inline-flex; align-items: center; gap: 5px;
        }
        .btn-primary { background: #1d9bf0 !important; border-color: #1d9bf0 !important; color: #fff !important; }
        .btn:disabled { opacity: 0.55; cursor: not-allowed; }
      </style>
      <div class="backdrop" id="tv-backdrop">
        <div class="dialog" id="tv-dialog" role="dialog" aria-modal="true">
          <div class="topbar">
            <div class="title">
              <span class="brand-dot">TV</span>
              <span>Save to TweetVault</span>
            </div>
            <button type="button" class="close-btn" id="tv-close" aria-label="Close">✕</button>
          </div>

          <div id="tv-banner-slot"></div>

          <div class="author">
            ${
              tweet.avatar_url
                ? `<img class="avatar" src="${escapeHtml(tweet.avatar_url)}" alt="avatar" />`
                : ""
            }
            <div>
              <div class="author-name">${escapeHtml(tweet.display_name || tweet.username)}</div>
              <div class="author-handle">@${escapeHtml(tweet.username)}</div>
            </div>
          </div>

          <div class="badges">
            <span class="badge">Capture: ${tweet.source === "graphql" ? "Page GraphQL (full)" : "DOM fallback"}</span>
            ${tweet.is_protected ? `<span class="badge protected">Protected Tweet</span>` : ""}
            ${tweet.possibly_sensitive ? `<span class="badge warn">Sensitive</span>` : ""}
            ${
              tweet.dom_video_missing
                ? `<span class="badge warn">Video detected: refresh tab once for MP4 capture</span>`
                : ""
            }
          </div>

          <label class="label" for="tv-content">Tweet Content</label>
          <textarea class="textarea" id="tv-content">${escapeHtml(tweet.content || "")}</textarea>

          <div id="tv-media-section"></div>

          <label class="label" for="tv-tags">Tags (comma-separated)</label>
          <input class="input" id="tv-tags" type="text" placeholder="AI, Reference, Locked" />

          <label class="label" for="tv-note">Personal Note (optional)</label>
          <input class="input" id="tv-note" type="text" placeholder="Why you archived this tweet..." />

          <div class="footer">
            <button type="button" class="btn" id="tv-cancel">Cancel</button>
            <button type="button" class="btn btn-primary" id="tv-save">Save to Vault</button>
          </div>
        </div>
      </div>
    `;

    const bannerSlot = shadow.getElementById("tv-banner-slot");
    const mediaSection = shadow.getElementById("tv-media-section");
    const saveBtn = shadow.getElementById("tv-save");
    const contentEl = shadow.getElementById("tv-content");
    const tagsEl = shadow.getElementById("tv-tags");
    const noteEl = shadow.getElementById("tv-note");

    function setBanner(kind, html) {
      bannerSlot.innerHTML = html ? `<div class="banner ${kind}">${html}</div>` : "";
    }

    function renderMedia() {
      if (mediaState.length === 0) {
        mediaSection.innerHTML = "";
        return;
      }
      const selectedCount = mediaState.filter((m) => m.selected).length;
      const allBlurred = mediaState.every((m) => m.spoiler);
      mediaSection.innerHTML = `
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;gap:6px;">
          <span class="label" style="margin:0;">Media (${selectedCount}/${mediaState.length} selected)</span>
          <div style="display:flex;gap:6px;">
            <button type="button" class="btn" style="padding:3px 9px;font-size:11px;" id="tv-toggle-all-sel">
              ${selectedCount < mediaState.length ? "Select All" : "Deselect All"}
            </button>
            <button type="button" class="btn" style="padding:3px 9px;font-size:11px;" id="tv-toggle-all-blur">
              ${allBlurred ? "Unblur All" : "Blur All"}
            </button>
          </div>
        </div>
        <div class="media-grid">
          ${mediaState
            .map((m, idx) => {
              const thumb = m.thumbnail_url || m.url;
              return `
                <div class="media-card ${m.selected ? "" : "excluded"}">
                  <img class="media-thumb ${m.spoiler ? "blurred" : ""}" src="${escapeHtml(thumb)}" alt="media ${idx + 1}" />
                  <div class="media-bar">
                    <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
                      <input type="checkbox" data-sel="${idx}" ${m.selected ? "checked" : ""} />
                      <span>${m.media_type === "video" ? "▶ Video" : "Image"} #${idx + 1}</span>
                    </label>
                    <label style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
                      <input type="checkbox" data-blur="${idx}" ${m.spoiler ? "checked" : ""} ${m.selected ? "" : "disabled"} />
                      <span>Spoiler</span>
                    </label>
                  </div>
                </div>
              `;
            })
            .join("")}
        </div>
      `;

      mediaSection.querySelector("#tv-toggle-all-sel")?.addEventListener("click", () => {
        const next = selectedCount < mediaState.length;
        mediaState.forEach((m) => {
          m.selected = next;
        });
        renderMedia();
      });
      mediaSection.querySelector("#tv-toggle-all-blur")?.addEventListener("click", () => {
        const next = !allBlurred;
        mediaState.forEach((m) => {
          m.spoiler = next;
        });
        renderMedia();
      });
      mediaSection.querySelectorAll("input[data-sel]").forEach((inp) => {
        inp.addEventListener("change", () => {
          const i = Number(inp.getAttribute("data-sel"));
          mediaState[i].selected = inp.checked;
          renderMedia();
        });
      });
      mediaSection.querySelectorAll("input[data-blur]").forEach((inp) => {
        inp.addEventListener("change", () => {
          const i = Number(inp.getAttribute("data-blur"));
          mediaState[i].spoiler = inp.checked;
          renderMedia();
        });
      });
    }

    renderMedia();

    shadow.getElementById("tv-close")?.addEventListener("click", closeModal);
    shadow.getElementById("tv-cancel")?.addEventListener("click", closeModal);
    shadow.getElementById("tv-backdrop")?.addEventListener("click", (e) => {
      if (e.target === shadow.getElementById("tv-backdrop")) closeModal();
    });

    function onKeyDown(e) {
      if (e.key === "Escape") {
        closeModal();
        window.removeEventListener("keydown", onKeyDown);
      }
    }
    window.addEventListener("keydown", onKeyDown);

    document.documentElement.appendChild(host);
    activeModalHost = host;

    // Local-only duplicate lookup (never sends locked tweet ID to external services)
    const lookup = await sendBackground({
      type: "LOOKUP_ARCHIVE",
      tweet_id: tweet.tweet_id,
      url: tweet.url,
    });
    if (lookup.ok && lookup.exists && lookup.archiveId) {
      savedTweetIds.set(tweet.tweet_id, lookup.archiveId);
      markButtonSaved(triggerButton);
      const detailUrl = `${settings.webBaseUrl}/archives/${lookup.archiveId}`;
      setBanner(
        "warn",
        `<span>Already archived (Archive #${lookup.archiveId}).</span>
         <a class="btn btn-primary" href="${escapeHtml(detailUrl)}" target="_blank" rel="noopener noreferrer">Open in Vault ↗</a>`
      );
      saveBtn.disabled = true;
    } else if (!lookup.ok && lookup.error) {
      setBanner("error", `<span>${escapeHtml(lookup.error)}</span>`);
    }

    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      saveBtn.textContent = "Saving to Vault...";
      setBanner("info", "<span>Downloading media and saving locally...</span>");

      const tags = (tagsEl.value || "")
        .split(",")
        .map((t) => t.trim().replace(/^#+/, ""))
        .filter(Boolean);
      const note = (noteEl.value || "").trim();
      const selectedMedia = mediaState
        .filter((m) => m.selected)
        .slice(0, MAX_MEDIA)
        .map((m) => ({
          url: m.url,
          spoiler: m.spoiler,
          thumbnail_url: m.thumbnail_url || null,
        }));

      const res = await sendBackground({
        type: "IMPORT_TWEET",
        payload: {
          url: tweet.url,
          tweet_id: tweet.tweet_id,
          twitter_id: tweet.twitter_id,
          username: tweet.username,
          display_name: tweet.display_name,
          avatar_url: tweet.avatar_url,
          content: (contentEl.value || "").trim(),
          tweet_created_at: tweet.tweet_created_at,
          tags,
          comments: note ? [note] : [],
          media: selectedMedia,
        },
      });

      if (res.ok && res.archiveId) {
        savedTweetIds.set(tweet.tweet_id, res.archiveId);
        markButtonSaved(triggerButton);
        const webBase = res.settings?.webBaseUrl || settings.webBaseUrl;
        const detailUrl = `${webBase}/archives/${res.archiveId}`;
        setBanner(
          "success",
          `<span>Saved to TweetVault (Archive #${res.archiveId})!</span>
           <a class="btn btn-primary" href="${escapeHtml(detailUrl)}" target="_blank" rel="noopener noreferrer">Open in Vault ↗</a>`
        );
        saveBtn.textContent = "Saved ✓";
        return;
      }

      if (res.duplicate && res.archiveId) {
        savedTweetIds.set(tweet.tweet_id, res.archiveId);
        markButtonSaved(triggerButton);
        const webBase = res.settings?.webBaseUrl || settings.webBaseUrl;
        const detailUrl = `${webBase}/archives/${res.archiveId}`;
        setBanner(
          "warn",
          `<span>Already archived (Archive #${res.archiveId}).</span>
           <a class="btn btn-primary" href="${escapeHtml(detailUrl)}" target="_blank" rel="noopener noreferrer">Open in Vault ↗</a>`
        );
        saveBtn.textContent = "Already Saved";
        return;
      }

      setBanner("error", `<span>${escapeHtml(res.error || "Failed to save tweet")}</span>`);
      saveBtn.disabled = false;
      saveBtn.textContent = "Save to Vault";
    });
  }

  // ---- Action Bar Button Injection ----

  function markButtonSaved(btn) {
    if (!btn) return;
    btn.dataset.saved = "1";
    btn.title = "Saved in TweetVault (click to view)";
    btn.style.color = "#16a34a";
    btn.innerHTML = `
      <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true">
        <path d="M5 3h14a1 1 0 0 1 1 1v17l-8-4.5L4 21V4a1 1 0 0 1 1-1zm5.4 10.6 5.3-5.3-1.4-1.4-3.9 3.9-1.7-1.7-1.4 1.4 3.1 3.1z"/>
      </svg>
    `;
  }

  function createVaultButton(article) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = BTN_CLASS;
    btn.title = "Save to TweetVault";
    btn.setAttribute("aria-label", "Save to TweetVault");
    Object.assign(btn.style, {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: "34px",
      height: "34px",
      borderRadius: "999px",
      border: "none",
      background: "transparent",
      color: "rgb(113, 118, 123)",
      cursor: "pointer",
      padding: "0",
      marginLeft: "4px",
      transition: "background 0.15s ease, color 0.15s ease",
    });

    btn.innerHTML = `
      <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M19 21l-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"></path>
        <path d="M12 7v6"></path>
        <path d="M9 10h6"></path>
      </svg>
    `;

    btn.addEventListener("mouseenter", () => {
      btn.style.background = "rgba(29, 155, 240, 0.12)";
      if (btn.dataset.saved !== "1") btn.style.color = "#1d9bf0";
    });
    btn.addEventListener("mouseleave", () => {
      btn.style.background = "transparent";
      btn.style.color = btn.dataset.saved === "1" ? "#16a34a" : "rgb(113, 118, 123)";
    });

    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const tweet = extractTweetFromDom(article);
      if (!tweet) {
        window.alert("TweetVault Clipper: could not locate tweet metadata on this card.");
        return;
      }
      void openClipModal(tweet, btn);
    });

    return btn;
  }

  function injectButtons() {
    const articles = document.querySelectorAll('article[data-testid="tweet"]');
    for (const article of articles) {
      const actionBar = article.querySelector('div[role="group"]');
      if (!actionBar || actionBar.querySelector(`.${BTN_CLASS}`)) continue;

      const status = getStatusFromArticle(article);
      if (!status) continue;

      const btn = createVaultButton(article);
      if (savedTweetIds.has(status.tweetId)) {
        markButtonSaved(btn);
      }
      actionBar.appendChild(btn);
    }
  }

  let scheduled = false;
  function scheduleInject() {
    if (scheduled) return;
    scheduled = true;
    window.requestAnimationFrame(() => {
      scheduled = false;
      injectButtons();
    });
  }

  const observer = new MutationObserver(scheduleInject);
  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
  injectButtons();

  // Support triggering from the toolbar popup
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== "OPEN_CURRENT_TWEET_MODAL") return false;
    const match = window.location.pathname.match(/\/status\/(\d+)/);
    const articles = Array.from(document.querySelectorAll('article[data-testid="tweet"]'));

    let targetArticle = null;
    if (match) {
      const targetId = match[1];
      targetArticle =
        articles.find((a) => getStatusFromArticle(a)?.tweetId === targetId) || null;
    }
    if (!targetArticle && articles.length > 0) {
      targetArticle = articles[0];
    }

    if (!targetArticle) {
      sendResponse({
        ok: false,
        error: "No tweet found on the current page. Open an X post first.",
      });
      return false;
    }

    const tweet = extractTweetFromDom(targetArticle);
    if (!tweet) {
      sendResponse({ ok: false, error: "Could not read tweet data from current page." });
      return false;
    }

    const triggerBtn = targetArticle.querySelector(`.${BTN_CLASS}`);
    void openClipModal(tweet, triggerBtn);
    sendResponse({ ok: true });
    return false;
  });
})();
