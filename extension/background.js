/* TweetVault Clipper - Manifest V3 Background Service Worker
 *
 * Security notes:
 * - Only talks to localhost / 127.0.0.1 TweetVault backend.
 * - Never accesses browser cookies or X authentication tokens.
 * - Routes backend API requests outside X page CSP boundaries.
 */

const DEFAULT_SETTINGS = {
  apiBaseUrl: "http://127.0.0.1:8000",
  webBaseUrl: "http://localhost:5173",
  defaultSpoiler: true,
};

function sanitizeLocalUrl(raw, fallback) {
  try {
    const u = new URL((raw || "").trim());
    const host = u.hostname.toLowerCase();
    if (
      (u.protocol === "http:" || u.protocol === "https:") &&
      (host === "127.0.0.1" || host === "localhost")
    ) {
      return `${u.protocol}//${u.host}`.replace(/\/+$/, "");
    }
  } catch {
    // Fall back to default
  }
  return fallback;
}

async function getSettings() {
  const stored = await chrome.storage.local.get(DEFAULT_SETTINGS);
  return {
    apiBaseUrl: sanitizeLocalUrl(stored.apiBaseUrl, DEFAULT_SETTINGS.apiBaseUrl),
    webBaseUrl: sanitizeLocalUrl(stored.webBaseUrl, DEFAULT_SETTINGS.webBaseUrl),
    defaultSpoiler: stored.defaultSpoiler !== false,
  };
}

function extractApiError(data, fallback) {
  if (!data) return fallback;
  if (typeof data.detail === "string" && data.detail.trim()) {
    return data.detail;
  }
  if (data.detail && typeof data.detail === "object" && typeof data.detail.message === "string") {
    return data.detail.message;
  }
  return fallback;
}

async function apiRequest(path, options = {}) {
  const settings = await getSettings();
  const url = `${settings.apiBaseUrl}${path}`;
  let resp;
  try {
    resp = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...(options.headers || {}),
      },
    });
  } catch (err) {
    throw new Error(
      `Cannot connect to local TweetVault backend at ${settings.apiBaseUrl}. Is uvicorn running? (${err.message || err})`
    );
  }

  let data = null;
  try {
    data = await resp.json();
  } catch {
    data = null;
  }

  return { ok: resp.ok, status: resp.status, data, settings };
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || typeof message.type !== "string") {
    return false;
  }

  (async () => {
    try {
      if (message.type === "GET_SETTINGS") {
        const settings = await getSettings();
        sendResponse({ ok: true, settings });
        return;
      }

      if (message.type === "SAVE_SETTINGS") {
        const next = {
          apiBaseUrl: sanitizeLocalUrl(
            message.settings?.apiBaseUrl,
            DEFAULT_SETTINGS.apiBaseUrl
          ),
          webBaseUrl: sanitizeLocalUrl(
            message.settings?.webBaseUrl,
            DEFAULT_SETTINGS.webBaseUrl
          ),
          defaultSpoiler: message.settings?.defaultSpoiler !== false,
        };
        await chrome.storage.local.set(next);
        sendResponse({ ok: true, settings: next });
        return;
      }

      if (message.type === "HEALTH_CHECK") {
        const res = await apiRequest("/api/health", { method: "GET" });
        sendResponse({
          ok: res.ok,
          status: res.status,
          data: res.data,
          settings: res.settings,
        });
        return;
      }

      if (message.type === "LOOKUP_ARCHIVE") {
        const params = new URLSearchParams();
        if (message.tweet_id) params.set("tweet_id", String(message.tweet_id));
        if (message.url) params.set("url", String(message.url));
        const res = await apiRequest(`/api/archives/lookup?${params.toString()}`, {
          method: "GET",
        });
        if (!res.ok) {
          sendResponse({
            ok: false,
            error: extractApiError(res.data, `Lookup failed (${res.status})`),
          });
          return;
        }
        sendResponse({
          ok: true,
          exists: Boolean(res.data?.exists),
          archiveId: res.data?.archive_id ?? null,
          settings: res.settings,
        });
        return;
      }

      if (message.type === "IMPORT_TWEET") {
        const payload = message.payload;
        if (!payload || !payload.url || !payload.twitter_id || !payload.username) {
          sendResponse({
            ok: false,
            error: "Incomplete tweet metadata (missing url, twitter_id, or username).",
          });
          return;
        }

        const res = await apiRequest("/api/archives/import", {
          method: "POST",
          body: JSON.stringify(payload),
        });

        if (res.status === 409) {
          const existingId = res.data?.detail?.existing_archive_id ?? null;
          sendResponse({
            ok: false,
            duplicate: true,
            archiveId: existingId,
            error: "This tweet is already archived in TweetVault.",
            settings: res.settings,
          });
          return;
        }

        if (!res.ok) {
          sendResponse({
            ok: false,
            error: extractApiError(res.data, `Import failed (HTTP ${res.status})`),
            settings: res.settings,
          });
          return;
        }

        sendResponse({
          ok: true,
          archive: res.data,
          archiveId: res.data?.id ?? null,
          settings: res.settings,
        });
        return;
      }

      sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
    } catch (err) {
      sendResponse({
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();

  return true; // keep async response channel open
});
