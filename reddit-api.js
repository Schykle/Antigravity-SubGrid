const REDDIT_BASES = ["https://www.reddit.com", "https://old.reddit.com"];
const MAX_PAGES = 100;
const PAGE_LIMIT = 100;

const FALLBACK_COLORS = [
  "#FF4500",
  "#0079D3",
  "#46D160",
  "#FF585B",
  "#7193FF",
  "#FFB000",
  "#EA0027",
  "#24A0ED",
  "#DB0064",
  "#0DD3BB",
  "#8C52FF",
  "#FF8717"
];

export class RedditAuthError extends Error {
  constructor(message = "Not signed in to Reddit") {
    super(message);
    this.name = "RedditAuthError";
  }
}

export class RedditApiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "RedditApiError";
    this.status = status;
  }
}

/**
 * Decode common HTML entities in Reddit URLs and validate protocol.
 */
export function cleanImageUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  let url = rawUrl.trim();
  if (!url) return null;

  url = url
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"');

  if (url.startsWith("//")) {
    url = `https:${url}`;
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function cleanText(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

export function pickAccentColor(primaryColor, keyColor, seedText) {
  for (const candidate of [primaryColor, keyColor]) {
    if (typeof candidate === "string" && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(candidate.trim())) {
      return candidate.trim();
    }
  }
  let hash = 0;
  const str = String(seedText || "reddit");
  for (let i = 0; i < str.length; i += 1) {
    hash = (hash * 31 + str.charCodeAt(i)) >>> 0;
  }
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length];
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new DOMException("Aborted", "AbortError"));
      },
      { once: true }
    );
  });
}

async function fetchJsonWithRetry(url, options = {}, retries = 2) {
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const res = await fetch(url, {
      credentials: "include",
      cache: "no-store",
      ...options
    });

    if (res.status === 429 && attempt < retries) {
      const retryAfterSec = Number(res.headers.get("Retry-After")) || (attempt + 1) * 2;
      await sleep(Math.min(retryAfterSec, 10) * 1000, options.signal);
      continue;
    }

    const contentType = res.headers.get("content-type") || "";
    const text = await res.text();

    if (res.status === 401 || res.status === 403) {
      throw new RedditApiError(`Reddit rejected request (HTTP ${res.status})`, res.status);
    }

    if (!res.ok) {
      if (attempt < retries && res.status >= 500) {
        await sleep((attempt + 1) * 1000, options.signal);
        continue;
      }
      throw new RedditApiError(`Reddit returned HTTP ${res.status}`, res.status);
    }

    if (!contentType.includes("json") && text.trim().startsWith("<")) {
      throw new RedditApiError("Reddit returned HTML instead of JSON", res.status);
    }

    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new RedditApiError("Failed to parse JSON response from Reddit", res.status);
    }
  }

  throw new RedditApiError("Exceeded retry limit while contacting Reddit");
}

/**
 * Normalize a Reddit t5 listing child into a SubGrid item.
 */
export function normalizeSubscriptionItem(child) {
  const d = child?.data;
  if (!d || !d.name) return null;

  const rawPrefixed = typeof d.display_name_prefixed === "string" ? d.display_name_prefixed : "";
  const rawDisplay = typeof d.display_name === "string" ? d.display_name : "";
  const rawUrl = typeof d.url === "string" ? d.url : "";

  const isUser =
    d.subreddit_type === "user" ||
    rawPrefixed.toLowerCase().startsWith("u/") ||
    rawUrl.toLowerCase().startsWith("/user/") ||
    rawDisplay.toLowerCase().startsWith("u_");

  let shortName = rawDisplay;
  if (isUser) {
    if (rawPrefixed.toLowerCase().startsWith("u/")) {
      shortName = rawPrefixed.slice(2);
    } else if (rawDisplay.toLowerCase().startsWith("u_")) {
      shortName = rawDisplay.slice(2);
    }
  } else if (rawPrefixed.toLowerCase().startsWith("r/")) {
    shortName = rawPrefixed.slice(2);
  }

  const prefixedName = isUser ? `u/${shortName}` : `r/${shortName}`;
  const infoUrl = isUser
    ? `https://www.reddit.com/user/${encodeURIComponent(shortName)}/`
    : `https://www.reddit.com/r/${encodeURIComponent(shortName)}/`;

  const thumbnailSet = new Set();
  for (const candidate of [d.community_icon, d.icon_img, d.header_img]) {
    const cleaned = cleanImageUrl(candidate);
    if (cleaned) thumbnailSet.add(cleaned);
  }

  const bannerUrl =
    cleanImageUrl(d.banner_background_image) ||
    cleanImageUrl(d.mobile_banner_image) ||
    cleanImageUrl(d.banner_img) ||
    null;

  return {
    id: d.id || d.name,
    fullname: d.name,
    kind: isUser ? "user" : "subreddit",
    name: shortName,
    prefixedName,
    title: cleanText(d.title) || prefixedName,
    description: cleanText(d.public_description) || cleanText(d.description),
    subscribers: typeof d.subscribers === "number" ? d.subscribers : null,
    over18: Boolean(d.over18),
    subredditType: d.subreddit_type || (isUser ? "user" : "public"),
    infoUrl,
    thumbnailCandidates: Array.from(thumbnailSet),
    bannerUrl,
    accentColor: pickAccentColor(d.primary_color, d.key_color, shortName)
  };
}

/**
 * Inspect the user's current browser Reddit session.
 */
export async function fetchSession(signal) {
  let lastError = null;
  let loggedInResult = null;

  for (const base of REDDIT_BASES) {
    try {
      const json = await fetchJsonWithRetry(`${base}/api/me.json?raw_json=1`, { signal }, 1);
      const data = json?.data;

      if (!data || !data.name) {
        return {
          loggedIn: false,
          user: null,
          modhash: "",
          base
        };
      }

      const result = {
        loggedIn: true,
        user: {
          name: data.name,
          prefixedName: `u/${data.name}`,
          iconUrl: cleanImageUrl(data.snoovatar_img) || cleanImageUrl(data.icon_img),
          profileUrl: `https://www.reddit.com/user/${encodeURIComponent(data.name)}/`
        },
        modhash: typeof data.modhash === "string" ? data.modhash : "",
        base
      };

      // If we got a valid modhash, return immediately; otherwise try old.reddit.com too.
      if (result.modhash) {
        return result;
      }
      loggedInResult = loggedInResult || result;
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      lastError = err;
    }
  }

  if (loggedInResult) {
    return loggedInResult;
  }

  throw lastError || new RedditApiError("Unable to reach Reddit. Check your internet connection.");
}

/**
 * Paginate through all joined subreddits and followed users.
 */
export async function fetchAllSubscriptions({ onProgress, preferredBase, signal } = {}) {
  const orderedBases = preferredBase
    ? [preferredBase, ...REDDIT_BASES.filter((b) => b !== preferredBase)]
    : REDDIT_BASES;

  let activeBase = orderedBases[0];
  let lastError = null;

  // Probe page 1 with fallback across www/old
  let firstJson = null;
  for (const base of orderedBases) {
    try {
      firstJson = await fetchJsonWithRetry(
        `${base}/subreddits/mine/subscriber.json?limit=${PAGE_LIMIT}&raw_json=1`,
        { signal },
        2
      );
      activeBase = base;
      break;
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      if (err instanceof RedditApiError && err.status === 401) {
        throw new RedditAuthError("Please sign in to Reddit to load your subscriptions.");
      }
      lastError = err;
    }
  }

  if (!firstJson) {
    throw lastError || new RedditApiError("Failed to fetch subscriptions from Reddit.");
  }

  const seenFullnames = new Set();
  const seenCursors = new Set();
  const items = [];
  let modhash = typeof firstJson?.data?.modhash === "string" ? firstJson.data.modhash : "";

  const ingestPage = (listing, pageNumber) => {
    const children = Array.isArray(listing?.data?.children) ? listing.data.children : [];
    for (const child of children) {
      const item = normalizeSubscriptionItem(child);
      if (item && !seenFullnames.has(item.fullname)) {
        seenFullnames.add(item.fullname);
        items.push(item);
      }
    }
    if (!modhash && typeof listing?.data?.modhash === "string" && listing.data.modhash) {
      modhash = listing.data.modhash;
    }
    if (typeof onProgress === "function") {
      onProgress({ page: pageNumber, loadedCount: items.length });
    }
  };

  ingestPage(firstJson, 1);

  let after = firstJson?.data?.after || null;
  let page = 1;

  while (after && page < MAX_PAGES) {
    if (seenCursors.has(after)) break;
    seenCursors.add(after);
    page += 1;

    const url = `${activeBase}/subreddits/mine/subscriber.json?limit=${PAGE_LIMIT}&after=${encodeURIComponent(
      after
    )}&raw_json=1`;
    const pageJson = await fetchJsonWithRetry(url, { signal }, 2);
    ingestPage(pageJson, page);
    after = pageJson?.data?.after || null;
  }

  return {
    items,
    modhash,
    base: activeBase
  };
}

/**
 * Subscribe / follow or unsubscribe / unfollow a subreddit or user profile (fullname t5_...).
 */
export async function setSubscription({ fullname, subscribe, modhash, preferredBase }) {
  if (!fullname) {
    throw new RedditApiError("Missing target fullname.");
  }

  let currentModhash = modhash || "";
  if (!currentModhash) {
    const session = await fetchSession();
    if (!session.loggedIn) {
      throw new RedditAuthError("Your Reddit session expired. Please sign in again.");
    }
    currentModhash = session.modhash;
  }

  const orderedBases = preferredBase
    ? [preferredBase, ...REDDIT_BASES.filter((b) => b !== preferredBase)]
    : REDDIT_BASES;

  const attemptPost = async (base, token) => {
    const body = new URLSearchParams();
    body.set("action", subscribe ? "sub" : "unsub");
    body.set("sr", fullname);
    body.set("api_type", "json");
    if (token) {
      body.set("uh", token);
    }

    const headers = {
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8"
    };
    if (token) {
      headers["X-Modhash"] = token;
    }

    const res = await fetch(`${base}/api/subscribe`, {
      method: "POST",
      credentials: "include",
      headers,
      body: body.toString()
    });

    const text = await res.text();
    let parsed = null;
    try {
      parsed = text ? JSON.parse(text) : {};
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const err = new RedditApiError(
        `Reddit returned HTTP ${res.status} while updating subscription.`,
        res.status
      );
      err.payload = parsed;
      throw err;
    }

    const errors = parsed?.json?.errors || parsed?.errors;
    if (Array.isArray(errors) && errors.length > 0) {
      const firstErr = errors[0];
      const code = Array.isArray(firstErr) ? firstErr[0] : String(firstErr);
      const message = Array.isArray(firstErr) && firstErr[1] ? firstErr[1] : code;
      const err = new RedditApiError(message, 400);
      err.code = code;
      throw err;
    }

    return { ok: true, modhash: token, base };
  };

  let lastError = null;
  let refreshedOnce = false;

  for (const base of orderedBases) {
    try {
      return await attemptPost(base, currentModhash);
    } catch (err) {
      lastError = err;
      const maybeStaleToken =
        !refreshedOnce &&
        (err?.status === 403 || err?.code === "BAD_MODHASH" || err?.code === "USER_REQUIRED");

      if (maybeStaleToken) {
        refreshedOnce = true;
        try {
          const freshSession = await fetchSession();
          if (!freshSession.loggedIn) {
            throw new RedditAuthError("Your Reddit session expired. Please sign in again.");
          }
          if (freshSession.modhash && freshSession.modhash !== currentModhash) {
            currentModhash = freshSession.modhash;
            return await attemptPost(base, currentModhash);
          }
        } catch (refreshErr) {
          if (refreshErr instanceof RedditAuthError) throw refreshErr;
          lastError = refreshErr;
        }
      }
    }
  }

  throw lastError || new RedditApiError("Failed to update subscription on Reddit.");
}

/**
 * Lightweight fallback to fetch a followed user's avatar if omitted from subscriber.json.
 */
export async function fetchUserAvatarFallback(username, signal) {
  if (!username) return null;
  try {
    const json = await fetchJsonWithRetry(
      `https://www.reddit.com/user/${encodeURIComponent(username)}/about.json?raw_json=1`,
      { signal },
      0
    );
    const d = json?.data;
    return cleanImageUrl(d?.snoovatar_img) || cleanImageUrl(d?.icon_img) || null;
  } catch {
    return null;
  }
}
