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

let pendingEnsurePromise = null;

function canonicalizeStringList(values) {
  if (!Array.isArray(values)) return [];
  return [...values].map((v) => String(v).toLowerCase()).sort();
}

function canonicalizeHeaders(headers) {
  if (!Array.isArray(headers)) return [];
  return [...headers]
    .map((h) => ({
      header: String(h?.header ?? "").toLowerCase(),
      operation: String(h?.operation ?? "").toLowerCase(),
      value: h?.value === undefined ? undefined : String(h.value)
    }))
    .sort((a, b) => a.header.localeCompare(b.header) || a.operation.localeCompare(b.operation));
}

function canonicalizeRule(rule) {
  return JSON.stringify({
    id: rule?.id,
    priority: rule?.priority,
    actionType: rule?.action?.type,
    requestHeaders: canonicalizeHeaders(rule?.action?.requestHeaders),
    urlFilter: rule?.condition?.urlFilter,
    initiatorDomains: canonicalizeStringList(rule?.condition?.initiatorDomains),
    requestMethods: canonicalizeStringList(rule?.condition?.requestMethods),
    resourceTypes: canonicalizeStringList(rule?.condition?.resourceTypes)
  });
}

/**
 * Compare registered dynamic rules against the expected ruleset so we avoid
 * unnecessary updateDynamicRules writes on every click or page boot.
 */
export function rulesMatchExpected(existingRules, expectedRules) {
  if (!Array.isArray(existingRules) || !Array.isArray(expectedRules)) {
    return false;
  }

  const expectedIds = new Set(expectedRules.map((rule) => rule?.id));
  const relevantExisting = existingRules
    .filter((rule) => expectedIds.has(rule?.id))
    .sort((a, b) => a.id - b.id);
  const sortedExpected = [...expectedRules].sort((a, b) => a.id - b.id);

  if (relevantExisting.length !== sortedExpected.length) {
    return false;
  }

  for (let i = 0; i < sortedExpected.length; i += 1) {
    if (canonicalizeRule(relevantExisting[i]) !== canonicalizeRule(sortedExpected[i])) {
      return false;
    }
  }
  return true;
}

async function readExistingRules(dnrApi) {
  if (typeof dnrApi.getDynamicRules !== "function") {
    return null;
  }
  try {
    return await dnrApi.getDynamicRules({ ruleIds: REDDIT_SUBSCRIBE_RULE_IDS });
  } catch {
    try {
      return await dnrApi.getDynamicRules();
    } catch {
      return null;
    }
  }
}

/**
 * Idempotently register dynamic header-rewrite rules for this extension's
 * Reddit /api/subscribe POST requests. Coalesces concurrent calls and skips
 * updateDynamicRules when existing rules already match.
 */
export async function ensureRedditHeaderRules() {
  if (
    typeof chrome === "undefined" ||
    !chrome.declarativeNetRequest?.updateDynamicRules ||
    !chrome.runtime?.id
  ) {
    return false;
  }

  if (pendingEnsurePromise) {
    return pendingEnsurePromise;
  }

  pendingEnsurePromise = (async () => {
    const dnrApi = chrome.declarativeNetRequest;
    const addRules = buildRedditHeaderRules(chrome.runtime.id);
    const existing = await readExistingRules(dnrApi);

    if (existing && rulesMatchExpected(existing, addRules)) {
      return true;
    }

    await dnrApi.updateDynamicRules({
      removeRuleIds: REDDIT_SUBSCRIBE_RULE_IDS,
      addRules
    });
    return true;
  })().finally(() => {
    pendingEnsurePromise = null;
  });

  return pendingEnsurePromise;
}
