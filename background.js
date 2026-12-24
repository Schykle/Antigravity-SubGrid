import { ensureRedditHeaderRules } from "./dnr-rules.js";

const GRID_PAGE_PATH = "grid.html";

async function syncHeaderRulesSafely() {
  try {
    await ensureRedditHeaderRules();
  } catch (err) {
    console.warn("SubGrid: unable to register declarativeNetRequest rules.", err);
  }
}

/**
 * Find an already-open SubGrid tab without requiring the broad "tabs" permission.
 * Uses Manifest V3 chrome.runtime.getContexts (Chrome 116+) with a fallback to tabs.query.
 */
async function findExistingGridTab(gridUrl) {
  if (typeof chrome.runtime?.getContexts === "function") {
    try {
      const contexts = await chrome.runtime.getContexts({
        contextTypes: ["TAB"]
      });
      const match = contexts.find(
        (ctx) =>
          typeof ctx.documentUrl === "string" &&
          ctx.documentUrl.startsWith(gridUrl) &&
          typeof ctx.tabId === "number" &&
          ctx.tabId >= 0
      );
      if (match) {
        return {
          tabId: match.tabId,
          windowId:
            typeof match.windowId === "number" && match.windowId >= 0
              ? match.windowId
              : undefined
        };
      }
      return null;
    } catch (err) {
      console.warn("SubGrid: runtime.getContexts failed, falling back to tabs.query.", err);
    }
  }

  try {
    const existingTabs = await chrome.tabs.query({ url: `${gridUrl}*` });
    if (existingTabs.length > 0 && typeof existingTabs[0].id === "number") {
      return {
        tabId: existingTabs[0].id,
        windowId: existingTabs[0].windowId
      };
    }
  } catch (err) {
    console.warn("SubGrid: unable to query existing tabs, opening a new one.", err);
  }

  return null;
}

export async function openOrFocusGridPage() {
  await syncHeaderRulesSafely();

  const gridUrl = chrome.runtime.getURL(GRID_PAGE_PATH);
  const existing = await findExistingGridTab(gridUrl);

  if (existing) {
    try {
      await chrome.tabs.update(existing.tabId, { active: true });
      if (existing.windowId !== undefined) {
        await chrome.windows.update(existing.windowId, { focused: true });
      }
      return;
    } catch (err) {
      // Tab or window may have closed between lookup and focus; fall through to create.
      console.warn("SubGrid: unable to focus existing tab, opening a new one.", err);
    }
  }

  await chrome.tabs.create({ url: gridUrl });
}

// Register all MV3 event listeners synchronously at top level.
if (typeof chrome !== "undefined" && chrome.runtime?.onInstalled) {
  chrome.runtime.onInstalled.addListener(() => {
    void syncHeaderRulesSafely();
  });
}

if (typeof chrome !== "undefined" && chrome.runtime?.onStartup) {
  chrome.runtime.onStartup.addListener(() => {
    void syncHeaderRulesSafely();
  });
}

if (typeof chrome !== "undefined" && chrome.action?.onClicked) {
  chrome.action.onClicked.addListener(() => {
    openOrFocusGridPage().catch((err) => {
      console.error("SubGrid: failed to open grid page.", err);
    });
  });
}
