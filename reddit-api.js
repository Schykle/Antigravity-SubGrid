export const REDDIT_BASES = ["https://www.reddit.com", "https://old.reddit.com"];
const MAX_PAGES = 100;
const PAGE_LIMIT = 100;
const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;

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

const HTML_ENTITY_MAP = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&#x27;": "'",
  "&nbsp;": " ",
  "&rsquo;": "’",
  "&lsquo;": "‘",
  "&ldquo;": "“",
  "&rdquo;": "”",
  "&mdash;": "—",
  "&ndash;": "–",
  "&hellip;": "…"
};

const REDDIT_MEDIA_HOST_SUFFIXES = [
  "redd.it",
  "redditmedia.com",
  "redditstatic.com",
  "reddit.com"
];

const SAFE_REDDIT_HOSTS = new Set(["www.reddit.com", "old.reddit.com", "reddit.com"]);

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

function isHostWithinSuffixes(hostname, suffixes) {
  const lower = String(hostname || "").toLowerCase();
  return suffixes.some((suffix) => lower === suffix || lower.endsWith(`.${suffix}`));
}

/**
 * Validate that a link points to an HTTPS Reddit origin (defense-in-depth for hrefs).
 */
export function isSafeRedditUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;
  try {
    const parsed = new URL(rawUrl);
    return (
      parsed.protocol === "https:" &&
      !parsed.username &&
      !parsed.password &&
      SAFE_REDDIT_HOSTS.has(parsed.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

/**
 * Decode &amp; entities in Reddit media URLs and enforce HTTPS.
 * Plain http:// URLs are upgraded only for Reddit's own media CDNs; all other
 * non-HTTPS or credential-bearing URLs are rejected.
 */
export function cleanImageUrl(rawUrl) {
  if (typeof rawUrl !== "string") return null;
  let url = rawUrl.trim();
  if (!url) return null;

  // Single-pass decode of ampersand entities that appear in Reddit media query strings.
  url = url.replace(/&(amp|#38|#x26);/gi, "&");

  if (url.startsWith("//")) {
    url = `https:${url}`;
  }

  try {
    const parsed = new URL(url);
    if (parsed.username || parsed.password) {
      return null;
    }

    if (parsed.protocol === "http:") {
      if (!isHostWithinSuffixes(parsed.hostname, REDDIT_MEDIA_HOST_SUFFIXES)) {
        return null;
      }
      parsed.protocol = "https:";
    }

    if (parsed.protocol !== "https:") {
      return null;
    }

    return parsed.href;
  } catch {
    return null;
  }
}

/**
 * Single-pass HTML entity decoder (immune to double-unescaping) + whitespace normalization.
 * Decodes common named entities and safe Unicode scalar numeric character references.
 */
export function cleanText(raw) {
  if (typeof raw !== "string") return "";
  return raw
    .replace(
      /&(amp|lt|gt|quot|#39|#x27|nbsp|rsquo|lsquo|ldquo|rdquo|mdash|ndash|hellip);|&#(\d+);|&#x([0-9a-f]+);/gi,
      (match, named, dec, hex) => {
        if (named) {
          return HTML_ENTITY_MAP[match.toLowerCase()] ?? match;
        }
        const cp = dec ? Number.parseInt(dec, 10) : Number.parseInt(hex, 16);
        if (
          Number.isFinite(cp) &&
          cp >= 0x20 &&
          cp <= 0x10ffff &&
          !(cp >= 0xd800 && cp <= 0xdfff) &&
          !(cp >= 0x7f && cp <= 0x9f)
        ) {
          return String.fromCodePoint(cp);
        }
        return match;
      }
    )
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

/**
 * Parse an HTTP Retry-After header (seconds or HTTP-date) into a clamped delay in ms.
 */
export function parseRetryAfterMs(headerValue, fallbackMs = 2000, nowMs = Date.now()) {
  const MIN_MS = 500;
  const MAX_MS = 15_000;
  const clamp = (ms) => Math.min(MAX_MS, Math.max(MIN_MS, Math.round(ms)));

  if (headerValue !== null && headerValue !== undefined) {
    const trimmed = String(headerValue).trim();
    if (trimmed !== "") {
      if (/^\d+(\.\d+)?$/.test(trimmed)) {
        const seconds = Number(trimmed);
        if (Number.isFinite(seconds) && seconds >= 0) {
          return clamp(seconds * 1000);
        }
      } else {
        const parsedDate = Date.parse(trimmed);
        if (Number.isFinite(parsedDate)) {
          return clamp(parsedDate - nowMs);
        }
      }
    }
  }

  return clamp(fallbackMs);
}

function createAbortError(message = "Aborted") {
  if (typeof DOMException === "function") {
    return new DOMException(message, "AbortError");
  }
  const err = new Error(message);
  err.name = "AbortError";
  return err;
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function isLoginRedirect(res) {
  if (!res?.redirected || typeof res.url !== "string") return false;
  try {
    const pathname = new URL(res.url).pathname.toLowerCase();
    return (
      pathname.startsWith("/login") ||
      pathname.startsWith("/account/login") ||
      pathname.startsWith("/register")
    );
  } catch {
    return false;
  }
}

async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS) {
  const outerSignal = options.signal;
  if (outerSignal?.aborted) {
    throw createAbortError();
  }

  const controller = new AbortController();
  let timedOut = false;

  const onOuterAbort = () => controller.abort();
  outerSignal?.addEventListener("abort", onOuterAbort, { once: true });

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);

  try {
    return await fetch(url, {
      ...options,
      signal: controller.signal
    });
  } catch (err) {
    if (timedOut && !outerSignal?.aborted) {
      throw new RedditApiError("Request to Reddit timed out. Please try again.", 408);
    }
    throw err;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener("abort", onOuterAbort);
  }
}

function looksLikeHtml(text) {
  const trimmed = String(text || "").trimStart();
  return trimmed.startsWith("<");
}

function getOrderedBases(preferredBase) {
  if (preferredBase && REDDIT_BASES.includes(preferredBase)) {
    return [preferredBase, ...REDDIT_BASES.filter((b) => b !== preferredBase)];
  }
  return [...REDDIT_BASES];
}

async function fetchJsonWithRetry(url, options = {}, retries = 2) {
  const headers = {
    Accept: "application/json",
    ...(options.headers || {})
  };

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const res = await fetchWithTimeout(url, {
      credentials: "include",
      cache: "no-store",
      ...options,
      headers
    });

    if (isLoginRedirect(res)) {
      throw new RedditAuthError("Please sign in to Reddit to load your subscriptions.");
    }

    if (res.status === 429 && attempt < retries) {
      const waitMs = parseRetryAfterMs(res.headers?.get("Retry-After"), (attempt + 1) * 2000);
      await sleep(waitMs, options.signal);
      continue;
    }

    const contentType = (res.headers?.get("content-type") || "").toLowerCase();
    const text = await res.text();

    if (res.status === 401) {
      throw new RedditApiError("Reddit rejected request (HTTP 401)", 401);
    }

    if (res.status === 403) {
      throw new RedditApiError(
        "Reddit rejected request (HTTP 403). Your session may need a refresh or Reddit may be throttling requests.",
        403
      );
    }

    if (!res.ok) {
      if (attempt < retries && res.status >= 500) {
        await sleep((attempt + 1) * 1000, options.signal);
        continue;
      }
      throw new RedditApiError(`Reddit returned HTTP ${res.status}`, res.status);
    }

    if (looksLikeHtml(text) || (contentType && !contentType.includes("json") && text.trim() !== "")) {
      throw new RedditApiError("Reddit returned HTML or non-JSON instead of JSON", res.status);
    }

    try {
      return text ? JSON.parse(text) : {};
    } catch {
      throw new RedditApiError("Failed to parse JSON response from Reddit", res.status);
    }
  }

  throw new RedditApiError("Exceeded retry limit while contacting Reddit");
}

function extractNameFromPath(rawUrl) {
  if (typeof rawUrl !== "string") return "";
  const match = rawUrl.match(/^\/(?:r|user|u)\/([^/?#]+)/i);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]).trim();
  } catch {
    return match[1].trim();
  }
}

/**
 * Normalize a Reddit t5 listing child into a SubGrid item.
 */
export function normalizeSubscriptionItem(child) {
  const d = child?.data;
  if (!d || typeof d.name !== "string" || !d.name.trim()) return null;

  const fullname = d.name.trim();
  const rawPrefixed = typeof d.display_name_prefixed === "string" ? d.display_name_prefixed.trim() : "";
  const rawDisplay = typeof d.display_name === "string" ? d.display_name.trim() : "";
  const rawUrl = typeof d.url === "string" ? d.url.trim() : "";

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

  shortName = shortName.trim() || extractNameFromPath(rawUrl);
  if (!shortName || shortName === "." || shortName === ".." || /[\\/]/.test(shortName)) {
    return null;
  }

  const prefixedName = isUser ? `u/${shortName}` : `r/${shortName}`;
  const infoUrl = isUser
    ? `https://www.reddit.com/user/${encodeURIComponent(shortName)}/`
    : `https://www.reddit.com/r/${encodeURIComponent(shortName)}/`;

  const thumbnailSet = new Set();
  const iconSources = isUser
    ? [d.snoovatar_img, d.community_icon, d.icon_img, d.header_img]
    : [d.community_icon, d.icon_img, d.header_img];

  for (const candidate of iconSources) {
    const cleaned = cleanImageUrl(candidate);
    if (cleaned) thumbnailSet.add(cleaned);
  }

  const bannerUrl =
    cleanImageUrl(d.banner_background_image) ||
    cleanImageUrl(d.mobile_banner_image) ||
    cleanImageUrl(d.banner_img) ||
    null;

  const subscribers =
    typeof d.subscribers === "number" && Number.isFinite(d.subscribers) && d.subscribers >= 0
      ? d.subscribers
      : null;

  return {
    id: typeof d.id === "string" && d.id.trim() ? d.id.trim() : fullname,
    fullname,
    kind: isUser ? "user" : "subreddit",
    name: shortName,
    prefixedName,
    title: cleanText(d.title) || prefixedName,
    description: cleanText(d.public_description) || cleanText(d.description),
    subscribers,
    over18: Boolean(d.over18),
    subredditType: typeof d.subreddit_type === "string" && d.subreddit_type ? d.subreddit_type : isUser ? "user" : "public",
    infoUrl,
    thumbnailCandidates: Array.from(thumbnailSet),
    bannerUrl,
    accentColor: pickAccentColor(d.primary_color, d.key_color, shortName)
  };
}

/**
 * Inspect the user's current browser Reddit session across www and old Reddit.
 */
export async function fetchSession(signal) {
  let lastError = null;
  let loggedInResult = null;
  let loggedOutResult = null;

  for (const base of REDDIT_BASES) {
    try {
      const json = await fetchJsonWithRetry(`${base}/api/me.json?raw_json=1`, { signal }, 1);
      const data = json?.data;

      if (!data || typeof data.name !== "string" || !data.name.trim()) {
        // Record logged-out result, but still check the remaining base before giving up.
        loggedOutResult = loggedOutResult || {
          loggedIn: false,
          user: null,
          modhash: "",
          base
        };
        continue;
      }

      const username = data.name.trim();
      const result = {
        loggedIn: true,
        user: {
          name: username,
          prefixedName: `u/${username}`,
          iconUrl: cleanImageUrl(data.snoovatar_img) || cleanImageUrl(data.icon_img),
          profileUrl: `https://www.reddit.com/user/${encodeURIComponent(username)}/`
        },
        modhash: typeof data.modhash === "string" ? data.modhash.trim() : "",
        base
      };

      // If we got a valid modhash, return immediately; otherwise also check old.reddit.com.
      if (result.modhash) {
        if (loggedInResult && !result.user.iconUrl && loggedInResult.user?.iconUrl) {
          result.user.iconUrl = loggedInResult.user.iconUrl;
        }
        return result;
      }
      loggedInResult = loggedInResult || result;
    } catch (err) {
      if (err?.name === "AbortError") throw err;
      if (err instanceof RedditAuthError || (err instanceof RedditApiError && err.status === 401)) {
        loggedOutResult = loggedOutResult || {
          loggedIn: false,
          user: null,
          modhash: "",
          base
        };
        continue;
      }
      lastError = err;
    }
  }

  if (loggedInResult) {
    return loggedInResult;
  }

  if (loggedOutResult) {
    return loggedOutResult;
  }

  throw lastError || new RedditApiError("Unable to reach Reddit. Check your internet connection.");
}

/**
 * Paginate through all joined subreddits and followed users.
 */
export async function fetchAllSubscriptions({ onProgress, preferredBase, signal } = {}) {
  const orderedBases = getOrderedBases(preferredBase);

  let activeBase = orderedBases[0];
  let lastError = null;

  // Probe page 1 with fallback across www/old
  let firstJson = null;
  for (const base of orderedBases) {
    try {
      const candidate = await fetchJsonWithRetry(
        `${base}/subreddits/mine/subscriber.json?limit=${PAGE_LIMIT}&raw_json=1`,
        { signal },
        2
      );
      if (!candidate?.data || !Array.isArray(candidate.data.children)) {
        throw new RedditApiError("Unexpected subscription response format from Reddit.");
      }
      firstJson = candidate;
      activeBase = base;
      break;
    } catch (err) {
      if (err?.name === "AbortError" || err instanceof RedditAuthError) throw err;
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
  let modhash = typeof firstJson?.data?.modhash === "string" ? firstJson.data.modhash.trim() : "";

  const ingestPage = (listing, pageNumber) => {
    const children = Array.isArray(listing?.data?.children) ? listing.data.children : [];
    for (const child of children) {
      const item = normalizeSubscriptionItem(child);
      if (item && !seenFullnames.has(item.fullname)) {
        seenFullnames.add(item.fullname);
        items.push(item);
      }
    }
    if (!modhash && typeof listing?.data?.modhash === "string" && listing.data.modhash.trim()) {
      modhash = listing.data.modhash.trim();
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

    const pageBases = [activeBase, ...orderedBases.filter((b) => b !== activeBase)];
    let pageJson = null;
    let pageError = null;

    for (const base of pageBases) {
      const url = `${base}/subreddits/mine/subscriber.json?limit=${PAGE_LIMIT}&after=${encodeURIComponent(
        after
      )}&raw_json=1`;

      try {
        const candidate = await fetchJsonWithRetry(url, { signal }, 2);
        if (!candidate?.data || !Array.isArray(candidate.data.children)) {
          throw new RedditApiError("Unexpected subscription response format from Reddit.");
        }
        pageJson = candidate;
        activeBase = base;
        break;
      } catch (err) {
        if (err?.name === "AbortError" || err instanceof RedditAuthError) {
          throw err;
        }
        if (err instanceof RedditApiError && err.status === 401) {
          throw new RedditAuthError("Your Reddit session expired while loading subscriptions.");
        }
        pageError = err;
      }
    }

    if (!pageJson) {
      throw pageError || new RedditApiError("Failed to fetch subscriptions page from Reddit.");
    }

    ingestPage(pageJson, page);
    after = pageJson?.data?.after || null;
  }

  return {
    items,
    modhash,
    base: activeBase,
    truncated: Boolean(after && page >= MAX_PAGES)
  };
}

/**
 * Subscribe / follow or unsubscribe / unfollow a subreddit or user profile (fullname t5_...).
 */
export async function setSubscription({ fullname, subscribe, modhash, preferredBase, signal }) {
  const trimmedFullname = typeof fullname === "string" ? fullname.trim() : "";
  if (!/^t5_[a-z0-9_-]+$/i.test(trimmedFullname)) {
    throw new RedditApiError("Invalid target fullname.");
  }

  let currentModhash = typeof modhash === "string" ? modhash.trim() : "";
  if (!currentModhash) {
    const session = await fetchSession(signal);
    if (!session.loggedIn) {
      throw new RedditAuthError("Your Reddit session expired. Please sign in again.");
    }
    currentModhash = session.modhash;
  }

  const orderedBases = getOrderedBases(preferredBase);

  const attemptPost = async (base, token) => {
    const body = new URLSearchParams();
    body.set("action", subscribe ? "sub" : "unsub");
    body.set("sr", trimmedFullname);
    body.set("api_type", "json");
    if (token) {
      body.set("uh", token);
    }

    const headers = {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
      "X-Requested-With": "XMLHttpRequest"
    };
    if (token) {
      headers["X-Modhash"] = token;
    }

    for (let attempt = 0; attempt <= 1; attempt += 1) {
      const res = await fetchWithTimeout(`${base}/api/subscribe`, {
        method: "POST",
        credentials: "include",
        cache: "no-store",
        headers,
        body: body.toString(),
        signal
      });

      if (isLoginRedirect(res)) {
        throw new RedditAuthError("Your Reddit session expired. Please sign in again.");
      }

      if (res.status === 429 && attempt < 1) {
        const waitMs = parseRetryAfterMs(res.headers?.get("Retry-After"), 2000);
        await sleep(waitMs, signal);
        continue;
      }

      if (res.status >= 500 && attempt < 1) {
        await sleep(1000, signal);
        continue;
      }

      const contentType = (res.headers?.get("content-type") || "").toLowerCase();
      const text = await res.text();
      let parsed = null;
      let parseFailed = false;

      if (text.trim() !== "") {
        if (looksLikeHtml(text)) {
          parseFailed = true;
        } else {
          try {
            parsed = JSON.parse(text);
          } catch {
            parseFailed = true;
          }
        }
      } else {
        parsed = {};
      }

      if (res.status === 401) {
        throw new RedditAuthError("Your Reddit session expired. Please sign in again.");
      }

      if (!res.ok) {
        const err = new RedditApiError(
          `Reddit returned HTTP ${res.status} while updating subscription.`,
          res.status
        );
        err.payload = parsed;
        throw err;
      }

      if (parseFailed || (contentType && !contentType.includes("json") && text.trim() !== "")) {
        throw new RedditApiError(
          "Reddit returned an unexpected non-JSON response while updating subscription.",
          res.status
        );
      }

      const errors = parsed?.json?.errors || parsed?.errors;
      if (Array.isArray(errors) && errors.length > 0) {
        const firstErr = errors[0];
        const code = Array.isArray(firstErr) ? String(firstErr[0]) : String(firstErr);
        const message = Array.isArray(firstErr) && firstErr[1] ? String(firstErr[1]) : code;
        const err = new RedditApiError(message, 400);
        err.code = code;
        throw err;
      }

      return { ok: true, modhash: token, base };
    }

    throw new RedditApiError("Exceeded retry limit while updating subscription.");
  };

  let lastError = null;
  let refreshedOnce = false;
  let sawUserRequired = false;

  for (const base of orderedBases) {
    try {
      return await attemptPost(base, currentModhash);
    } catch (err) {
      if (err?.name === "AbortError" || err instanceof RedditAuthError) throw err;
      if (err?.code === "USER_REQUIRED") {
        sawUserRequired = true;
      }
      lastError = err;

      const maybeStaleToken =
        !refreshedOnce &&
        (err?.status === 403 || err?.code === "BAD_MODHASH" || err?.code === "USER_REQUIRED");

      if (maybeStaleToken) {
        refreshedOnce = true;
        try {
          const freshSession = await fetchSession(signal);
          if (!freshSession.loggedIn) {
            throw new RedditAuthError("Your Reddit session expired. Please sign in again.");
          }
          if (freshSession.modhash && freshSession.modhash !== currentModhash) {
            currentModhash = freshSession.modhash;
            return await attemptPost(base, currentModhash);
          }
        } catch (refreshErr) {
          if (refreshErr?.name === "AbortError" || refreshErr instanceof RedditAuthError) {
            throw refreshErr;
          }
          if (refreshErr?.code === "USER_REQUIRED") {
            sawUserRequired = true;
          }
          lastError = refreshErr;
        }
      }
    }
  }

  if (sawUserRequired && lastError?.code === "USER_REQUIRED") {
    throw new RedditAuthError("Your Reddit session expired. Please sign in again.");
  }

  throw lastError || new RedditApiError("Failed to update subscription on Reddit.");
}

/**
 * Lightweight fallback to fetch a followed user's avatar if omitted from subscriber.json.
 * Returns { avatarUrl, rateLimited } so callers can stop immediately if Reddit returns HTTP 429.
 */
export async function fetchUserAvatarFallback(username, signal, preferredBase) {
  if (typeof username !== "string" || !username.trim()) {
    return { avatarUrl: null, rateLimited: false };
  }

  const base = preferredBase && REDDIT_BASES.includes(preferredBase) ? preferredBase : REDDIT_BASES[0];

  try {
    const json = await fetchJsonWithRetry(
      `${base}/user/${encodeURIComponent(username.trim())}/about.json?raw_json=1`,
      { signal },
      0
    );
    const d = json?.data;
    const avatarUrl =
      cleanImageUrl(d?.snoovatar_img) ||
      cleanImageUrl(d?.icon_img) ||
      cleanImageUrl(d?.subreddit?.community_icon) ||
      cleanImageUrl(d?.subreddit?.icon_img) ||
      null;
    return { avatarUrl, rateLimited: false };
  } catch (err) {
    if (err?.name === "AbortError") throw err;
    return {
      avatarUrl: null,
      rateLimited: err instanceof RedditApiError && err.status === 429
    };
  }
}
