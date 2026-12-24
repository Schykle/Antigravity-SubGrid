const GRID_PAGE_PATH = "grid.html";

async function openOrFocusGridPage() {
  const gridUrl = chrome.runtime.getURL(GRID_PAGE_PATH);
  try {
    const existingTabs = await chrome.tabs.query({ url: gridUrl });
    if (existingTabs.length > 0 && existingTabs[0].id !== undefined) {
      const targetTab = existingTabs[0];
      await chrome.tabs.update(targetTab.id, { active: true });
      if (targetTab.windowId !== undefined) {
        await chrome.windows.update(targetTab.windowId, { focused: true });
      }
      return;
    }
  } catch (err) {
    // Fall back to opening a new tab if querying fails
    console.warn("SubGrid: unable to query existing tabs, opening a new one.", err);
  }

  await chrome.tabs.create({ url: gridUrl });
}

chrome.action.onClicked.addListener(() => {
  openOrFocusGridPage();
});
