import { sendToTab, activeTab } from '../shared/messaging.js';

// Clicking the toolbar button opens the side panel.
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

// "OFF" on the toolbar button while the power switch is off.
async function showBadge() {
  const { enabled } = await chrome.storage.local.get('enabled');
  const off = enabled === false;
  await chrome.action.setBadgeText({ text: off ? 'OFF' : '' });
  if (off) await chrome.action.setBadgeBackgroundColor({ color: '#6b6b76' });
}
showBadge();
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.enabled) showBadge();
});

// Keyboard shortcuts (set them at chrome://extensions/shortcuts).
chrome.commands.onCommand.addListener(async (name) => {
  if (name === 'toggle-power') {
    const { enabled } = await chrome.storage.local.get('enabled');
    await chrome.storage.local.set({ enabled: enabled === false });
    return;
  }
  const tab = await activeTab();
  if (tab) await sendToTab(tab.id, { type: 'command', name });
});
