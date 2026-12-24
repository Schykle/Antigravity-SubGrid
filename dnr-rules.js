export const REDDIT_SUBSCRIBE_RULE_IDS = [1, 2];

/**
 * Build declarativeNetRequest rules scoped strictly to requests initiated by
 * this extension (via chrome.runtime.id) so third-party origins are never affected.
 */
export function buildRedditHeaderRules(extensionId) {
  if (typeof extensionId !== "string" || !extensionId.trim()) {
    throw new Error("Missing extension ID for declarativeNetRequest rules.");
  }

  const initiatorDomains = [extensionId.trim()];

  return [
    {
      id: REDDIT_SUBSCRIBE_RULE_IDS[0],
      priority: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: [
          {
            header: "Origin",
            operation: "set",
            value: "https://www.reddit.com"
          },
          {
            header: "Referer",
            operation: "set",
            value: "https://www.reddit.com/"
          }
        ]
      },
      condition: {
        urlFilter: "|https://www.reddit.com/api/subscribe^",
        initiatorDomains,
        requestMethods: ["post"],
        resourceTypes: ["xmlhttprequest"]
      }
    },
    {
      id: REDDIT_SUBSCRIBE_RULE_IDS[1],
      priority: 1,
      action: {
        type: "modifyHeaders",
        requestHeaders: [
          {
            header: "Origin",
            operation: "set",
            value: "https://old.reddit.com"
          },
          {
            header: "Referer",
            operation: "set",
            value: "https://old.reddit.com/"
          }
        ]
      },
      condition: {
        urlFilter: "|https://old.reddit.com/api/subscribe^",
        initiatorDomains,
        requestMethods: ["post"],
        resourceTypes: ["xmlhttprequest"]
      }
    }
  ];
}

/**
 * Idempotently register dynamic header-rewrite rules for this extension's
 * Reddit /api/subscribe POST requests.
 */
export async function ensureRedditHeaderRules() {
  if (
    typeof chrome === "undefined" ||
    !chrome.declarativeNetRequest?.updateDynamicRules ||
    !chrome.runtime?.id
  ) {
    return false;
  }

  const addRules = buildRedditHeaderRules(chrome.runtime.id);
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: REDDIT_SUBSCRIBE_RULE_IDS,
    addRules
  });
  return true;
}
