function sendBackground(msg) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(msg, (response) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, error: chrome.runtime.lastError.message });
        return;
      }
      resolve(response || { ok: false, error: "No response" });
    });
  });
}

const statusPill = document.getElementById("status-pill");
const apiInput = document.getElementById("api-url");
const webInput = document.getElementById("web-url");
const spoilerCheckbox = document.getElementById("default-spoiler");
const openVaultLink = document.getElementById("open-vault-link");
const actionMsg = document.getElementById("action-msg");
const settingsMsg = document.getElementById("settings-msg");

async function refreshHealth() {
  statusPill.textContent = "Checking...";
  statusPill.className = "status-pill";
  const res = await sendBackground({ type: "HEALTH_CHECK" });
  if (res.ok) {
    statusPill.textContent = "Connected";
    statusPill.className = "status-pill ok";
  } else {
    statusPill.textContent = "Offline";
    statusPill.className = "status-pill err";
  }
}

async function init() {
  const res = await sendBackground({ type: "GET_SETTINGS" });
  if (res.ok && res.settings) {
    apiInput.value = res.settings.apiBaseUrl;
    webInput.value = res.settings.webBaseUrl;
    spoilerCheckbox.checked = res.settings.defaultSpoiler !== false;
    openVaultLink.href = res.settings.webBaseUrl;
  }
  await refreshHealth();
}

document.getElementById("save-settings-btn").addEventListener("click", async () => {
  settingsMsg.className = "msg";
  settingsMsg.textContent = "Saving...";
  const res = await sendBackground({
    type: "SAVE_SETTINGS",
    settings: {
      apiBaseUrl: apiInput.value,
      webBaseUrl: webInput.value,
      defaultSpoiler: spoilerCheckbox.checked,
    },
  });
  if (res.ok && res.settings) {
    apiInput.value = res.settings.apiBaseUrl;
    webInput.value = res.settings.webBaseUrl;
    openVaultLink.href = res.settings.webBaseUrl;
    settingsMsg.className = "msg ok";
    settingsMsg.textContent = "Settings saved (localhost-only enforced).";
    await refreshHealth();
  } else {
    settingsMsg.className = "msg err";
    settingsMsg.textContent = res.error || "Failed to save settings";
  }
});

document.getElementById("clip-current-btn").addEventListener("click", async () => {
  actionMsg.className = "msg";
  actionMsg.textContent = "";
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  const activeTab = tabs[0];
  if (!activeTab || !activeTab.id) {
    actionMsg.className = "msg err";
    actionMsg.textContent = "No active tab found.";
    return;
  }
  const tabUrl = activeTab.url || "";
  if (!/^https:\/\/(x\.com|twitter\.com)\//i.test(tabUrl)) {
    actionMsg.className = "msg err";
    actionMsg.textContent = "Open an x.com or twitter.com post first.";
    return;
  }

  chrome.tabs.sendMessage(
    activeTab.id,
    { type: "OPEN_CURRENT_TWEET_MODAL" },
    (resp) => {
      if (chrome.runtime.lastError) {
        actionMsg.className = "msg err";
        actionMsg.textContent =
          "Refresh the X tab once after loading the extension, then try again.";
        return;
      }
      if (resp && resp.ok) {
        window.close();
      } else {
        actionMsg.className = "msg err";
        actionMsg.textContent = resp?.error || "Could not open clipper modal.";
      }
    }
  );
});

void init();
