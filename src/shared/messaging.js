// Send a message to the page (or local player) open in a tab and get its
// current state back. Returns null when no video/audio can be reached there.

export async function sendToTab(tabId, msg) {
  const message = { ...msg, to: 'keyshift-page' };
  // Normal web pages: the content script answers.
  try {
    const res = await chrome.tabs.sendMessage(tabId, message);
    if (res) return res;
  } catch { /* no content script there, or no media; try the player */ }
  // The extension's own local file player answers broadcast messages.
  try {
    const res = await chrome.runtime.sendMessage({ ...message, targetTabId: tabId });
    if (res) return res;
  } catch { /* nobody answered */ }
  return null;
}

export async function activeTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab || null;
}
