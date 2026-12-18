import { sendToTab, activeTab } from '../shared/messaging.js';

// Clicking the toolbar button opens the side panel.
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

// Keyboard shortcuts (set them at chrome://extensions/shortcuts).
chrome.commands.onCommand.addListener(async (name) => {
  const tab = await activeTab();
  if (tab) await sendToTab(tab.id, { type: 'command', name });
});
