import {
  RedditAuthError,
  fetchAllSubscriptions,
  fetchSession,
  fetchUserAvatarFallback,
  setSubscription
} from "./reddit-api.js";

const STORAGE_THEME_KEY = "subgrid_theme";

const state = {
  items: [],
  user: null,
  modhash: "",
  activeBase: "https://www.reddit.com",
  filter: "all", // 'all' | 'subreddit' | 'user'
  search: "",
  sort: "name-asc",
  hideNsfw: false,
  isLoading: false,
  abortController: null,
  pendingFullnames: new Set()
};

const els = {
  summarySubtitle: document.getElementById("summary-subtitle"),
  accountPill: document.getElementById("account-pill"),
  accountAvatar: document.getElementById("account-avatar"),
  accountName: document.getElementById("account-name"),
  refreshBtn: document.getElementById("refresh-btn"),
  themeBtn: document.getElementById("theme-btn"),
  themeIconSun: document.getElementById("theme-icon-sun"),
  themeIconMoon: document.getElementById("theme-icon-moon"),
  controlsBar: document.getElementById("controls-bar"),
  filterTabs: Array.from(document.querySelectorAll(".filter-tab")),
  countAll: document.getElementById("count-all"),
  countSubreddits: document.getElementById("count-subreddits"),
  countUsers: document.getElementById("count-users"),
  searchInput: document.getElementById("search-input"),
  searchClear: document.getElementById("search-clear"),
  nsfwToggleWrap: document.getElementById("nsfw-toggle-wrap"),
  hideNsfwCheckbox: document.getElementById("hide-nsfw-checkbox"),
  sortSelect: document.getElementById("sort-select"),
  loadingBanner: document.getElementById("loading-banner"),
  loadingText: document.getElementById("loading-text"),
  statePanel: document.getElementById("state-panel"),
  stateIcon: document.getElementById("state-icon"),
  stateTitle: document.getElementById("state-title"),
  stateMessage: document.getElementById("state-message"),
  stateActions: document.getElementById("state-actions"),
  skeletonGrid: document.getElementById("skeleton-grid"),
  subGrid: document.getElementById("sub-grid"),
  toastRegion: document.getElementById("toast-region")
};

/* ---------- Theme ---------- */

async function readSavedTheme() {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      const result = await chrome.storage.local.get(STORAGE_THEME_KEY);
      return result[STORAGE_THEME_KEY] || null;
    }
  } catch {
    // Fallback to localStorage below
  }
  try {
    return localStorage.getItem(STORAGE_THEME_KEY);
  } catch {
    return null;
  }
}

async function saveTheme(theme) {
  try {
    if (typeof chrome !== "undefined" && chrome.storage?.local) {
      await chrome.storage.local.set({ [STORAGE_THEME_KEY]: theme });
      return;
    }
  } catch {
    // Fallback below
  }
  try {
    localStorage.setItem(STORAGE_THEME_KEY, theme);
  } catch {
    // Ignore storage errors
  }
}

function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const isLight = theme === "light";
  els.themeIconSun.classList.toggle("hidden", isLight);
  els.themeIconMoon.classList.toggle("hidden", !isLight);
}

async function initTheme() {
  const saved = await readSavedTheme();
  const preferred =
    saved || (window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark");
  applyTheme(preferred);
}

/* ---------- Formatting Helpers ---------- */

function formatMembers(count, kind) {
  if (typeof count !== "number" || count < 0) {
    return kind === "user" ? "Followed user" : "Community";
  }
  if (kind === "user" && count === 0) {
    return "Followed user";
  }

  let formatted;
  if (count >= 1_000_000) {
    formatted = `${(count / 1_000_000).toFixed(count >= 10_000_000 ? 0 : 1)}M`;
  } else if (count >= 1_000) {
    formatted = `${(count / 1_000).toFixed(count >= 100_000 ? 0 : 1)}K`;
  } else {
    formatted = String(count);
  }

  return kind === "user"
    ? `${formatted} ${count === 1 ? "follower" : "followers"}`
    : `${formatted} ${count === 1 ? "member" : "members"}`;
}

function getMonogram(name) {
  const cleaned = String(name || "?").replace(/[^a-zA-Z0-9]/g, "");
  if (!cleaned) return "?";
  return cleaned.slice(0, 2).toUpperCase();
}

function hexToSoftRgba(hex, alpha = 0.26) {
  const clean = String(hex || "#ff4500").replace("#", "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean.padEnd(6, "0");
  const r = parseInt(full.slice(0, 2), 16) || 255;
  const g = parseInt(full.slice(2, 4), 16) || 69;
  const b = parseInt(full.slice(4, 6), 16) || 0;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function createSvgIcon(paths, size = 14) {
  const svgNS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(svgNS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");

  for (const def of paths) {
    const el = document.createElementNS(svgNS, def.tag);
    for (const [k, v] of Object.entries(def.attrs)) {
      el.setAttribute(k, v);
    }
    svg.appendChild(el);
  }
  return svg;
}

function externalLinkIcon() {
  return createSvgIcon([
    { tag: "path", attrs: { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" } },
    { tag: "polyline", attrs: { points: "15 3 21 3 21 9" } },
    { tag: "line", attrs: { x1: "10", y1: "14", x2: "21", y2: "3" } }
  ]);
}

function unsubIcon() {
  return createSvgIcon([
    { tag: "circle", attrs: { cx: "12", cy: "12", r: "9" } },
    { tag: "line", attrs: { x1: "8", y1: "12", x2: "16", y2: "12" } }
  ]);
}

/* ---------- Toasts ---------- */

function showToast({ message, actionLabel, onAction, isError = false, durationMs = 7000 }) {
  const toast = document.createElement("div");
  toast.className = `toast${isError ? " is-error" : ""}`;

  const msgEl = document.createElement("span");
  msgEl.textContent = message;
  toast.appendChild(msgEl);

  let timerId = null;
  const dismiss = () => {
    if (timerId) clearTimeout(timerId);
    toast.remove();
  };

  if (actionLabel && typeof onAction === "function") {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "toast-action";
    btn.textContent = actionLabel;
    btn.addEventListener("click", async () => {
      btn.disabled = true;
      btn.textContent = "Working…";
      try {
        await onAction();
      } finally {
        dismiss();
      }
    });
    toast.appendChild(btn);
  }

  els.toastRegion.appendChild(toast);
  timerId = setTimeout(dismiss, durationMs);
}

/* ---------- State Panels & Skeletons ---------- */

function renderSkeletons(count = 12) {
  const frag = document.createDocumentFragment();
  for (let i = 0; i < count; i += 1) {
    const skel = document.createElement("div");
    skel.className = "skeleton-card";
    frag.appendChild(skel);
  }
  els.skeletonGrid.replaceChildren(frag);
}

function showStatePanel({ iconText, title, message, actions = [] }) {
  els.stateIcon.textContent = iconText;
  els.stateTitle.textContent = title;
  els.stateMessage.textContent = message;

  const frag = document.createDocumentFragment();
  for (const act of actions) {
    let node;
    if (act.href) {
      node = document.createElement("a");
      node.href = act.href;
      node.target = "_blank";
      node.rel = "noopener noreferrer";
    } else {
      node = document.createElement("button");
      node.type = "button";
      node.addEventListener("click", act.onClick);
    }
    node.className = act.primary ? "btn-primary" : "btn-secondary";
    node.textContent = act.label;
    frag.appendChild(node);
  }
  els.stateActions.replaceChildren(frag);

  els.statePanel.classList.remove("hidden");
  els.subGrid.classList.add("hidden");
  els.skeletonGrid.classList.add("hidden");
}

function hideStatePanel() {
  els.statePanel.classList.add("hidden");
}

/* ---------- Account Header ---------- */

function renderAccount(user) {
  if (!user) {
    els.accountPill.classList.add("hidden");
    return;
  }

  els.accountPill.href = user.profileUrl;
  els.accountName.textContent = user.prefixedName;
  els.accountAvatar.replaceChildren();

  if (user.iconUrl) {
    const img = document.createElement("img");
    img.src = user.iconUrl;
    img.alt = "";
    img.addEventListener("error", () => {
      els.accountAvatar.textContent = getMonogram(user.name);
    });
    els.accountAvatar.appendChild(img);
  } else {
    els.accountAvatar.textContent = getMonogram(user.name);
  }

  els.accountPill.classList.remove("hidden");
}

/* ---------- Filtering, Sorting & Counts ---------- */

function getFilteredSortedItems() {
  const query = state.search.trim().toLowerCase();

  const filtered = state.items.filter((item) => {
    if (state.filter !== "all" && item.kind !== state.filter) return false;
    if (state.hideNsfw && item.over18) return false;
    if (!query) return true;

    return (
      item.prefixedName.toLowerCase().includes(query) ||
      item.name.toLowerCase().includes(query) ||
      item.title.toLowerCase().includes(query) ||
      item.description.toLowerCase().includes(query)
    );
  });

  filtered.sort((a, b) => {
    switch (state.sort) {
      case "name-desc":
        return b.name.localeCompare(a.name, undefined, { sensitivity: "base" });
      case "members-desc":
        return (b.subscribers ?? -1) - (a.subscribers ?? -1) || a.name.localeCompare(b.name);
      case "members-asc":
        return (a.subscribers ?? Number.MAX_SAFE_INTEGER) - (b.subscribers ?? Number.MAX_SAFE_INTEGER) ||
          a.name.localeCompare(b.name);
      case "name-asc":
      default:
        return a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
    }
  });

  return filtered;
}

function updateCountsAndSummary() {
  const total = state.items.length;
  let subreddits = 0;
  let users = 0;
  let hasNsfw = false;

  for (const item of state.items) {
    if (item.kind === "user") users += 1;
    else subreddits += 1;
    if (item.over18) hasNsfw = true;
  }

  els.countAll.textContent = String(total);
  els.countSubreddits.textContent = String(subreddits);
  els.countUsers.textContent = String(users);
  els.nsfwToggleWrap.classList.toggle("hidden", !hasNsfw);

  const subWord = subreddits === 1 ? "subreddit" : "subreddits";
  const userWord = users === 1 ? "user" : "users";
  els.summarySubtitle.textContent = `${total} total · ${subreddits} ${subWord} · ${users} followed ${userWord}`;
}

/* ---------- Card Creation ---------- */

function buildThumbnailElement(item) {
  const link = document.createElement("a");
  link.className = `thumb-link${item.kind === "user" ? " is-user" : ""}`;
  link.href = item.infoUrl;
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  link.title = `Open ${item.prefixedName} in a new tab`;

  const showMonogram = () => {
    const mono = document.createElement("span");
    mono.className = "thumb-monogram";
    mono.textContent = getMonogram(item.name);
    link.replaceChildren(mono);
  };

  if (item.thumbnailCandidates.length > 0) {
    let idx = 0;
    const img = document.createElement("img");
    img.className = "thumb-img";
    img.loading = "lazy";
    img.decoding = "async";
    img.alt = `${item.prefixedName} thumbnail`;
    img.src = item.thumbnailCandidates[idx];
    img.addEventListener("error", () => {
      idx += 1;
      if (idx < item.thumbnailCandidates.length) {
        img.src = item.thumbnailCandidates[idx];
      } else {
        showMonogram();
      }
    });
    link.appendChild(img);
  } else {
    showMonogram();
  }

  return link;
}

function buildCardElement(item) {
  const card = document.createElement("article");
  card.className = "sub-card";
  card.dataset.fullname = item.fullname;
  card.style.setProperty("--card-accent", item.accentColor);
  card.style.setProperty("--card-accent-soft", hexToSoftRgba(item.accentColor, 0.28));

  // Media / Thumbnail Header
  const media = document.createElement("div");
  media.className = "card-media";

  if (item.bannerUrl) {
    const banner = document.createElement("img");
    banner.className = "card-banner";
    banner.src = item.bannerUrl;
    banner.alt = "";
    banner.loading = "lazy";
    banner.decoding = "async";
    banner.addEventListener("error", () => banner.remove());
    media.appendChild(banner);
  }

  const badges = document.createElement("div");
  badges.className = "card-badges";

  const kindBadge = document.createElement("span");
  kindBadge.className = `kind-badge${item.kind === "user" ? " is-user" : ""}`;
  kindBadge.textContent = item.kind === "user" ? "u/ User" : "r/ Subreddit";
  badges.appendChild(kindBadge);

  if (item.over18) {
    const nsfwBadge = document.createElement("span");
    nsfwBadge.className = "nsfw-badge";
    nsfwBadge.textContent = "18+";
    badges.appendChild(nsfwBadge);
  }

  media.appendChild(badges);
  media.appendChild(buildThumbnailElement(item));
  card.appendChild(media);

  // Body
  const body = document.createElement("div");
  body.className = "card-body";

  const nameEl = document.createElement("h2");
  nameEl.className = "card-name";
  nameEl.textContent = item.prefixedName;
  nameEl.title = item.title && item.title !== item.prefixedName
    ? `${item.prefixedName} — ${item.title}`
    : item.prefixedName;
  body.appendChild(nameEl);

  const metaEl = document.createElement("p");
  metaEl.className = "card-meta";
  metaEl.textContent = formatMembers(item.subscribers, item.kind);
  body.appendChild(metaEl);

  const descEl = document.createElement("p");
  descEl.className = "card-desc";
  const summaryLine = item.description || (item.title !== item.prefixedName ? item.title : "");
  descEl.textContent = summaryLine || (item.kind === "user" ? "Reddit user profile" : "Reddit community");
  if (summaryLine) {
    descEl.title = summaryLine;
  }
  body.appendChild(descEl);

  card.appendChild(body);

  // Two Simple Action Buttons
  const actions = document.createElement("div");
  actions.className = "card-actions";

  // 1. Open in new tab for info
  const infoBtn = document.createElement("a");
  infoBtn.className = "btn-card btn-info";
  infoBtn.href = item.infoUrl;
  infoBtn.target = "_blank";
  infoBtn.rel = "noopener noreferrer";
  infoBtn.title = `Open ${item.prefixedName} in a new tab`;
  infoBtn.appendChild(externalLinkIcon());
  const infoLabel = document.createElement("span");
  infoLabel.textContent = "Info";
  infoBtn.appendChild(infoLabel);
  actions.appendChild(infoBtn);

  // 2. Unsubscribe / Unfollow
  const unsubBtn = document.createElement("button");
  unsubBtn.type = "button";
  unsubBtn.className = "btn-card btn-unsub";
  const actionVerb = item.kind === "user" ? "Unfollow" : "Unsubscribe";
  unsubBtn.title = `${actionVerb} ${item.prefixedName}`;
  unsubBtn.appendChild(unsubIcon());
  const unsubLabel = document.createElement("span");
  unsubLabel.textContent = actionVerb;
  unsubBtn.appendChild(unsubLabel);

  if (state.pendingFullnames.has(item.fullname)) {
    unsubBtn.disabled = true;
    unsubLabel.textContent = item.kind === "user" ? "Unfollowing…" : "Leaving…";
  }

  unsubBtn.addEventListener("click", () => handleUnsubscribe(item, card, unsubBtn));
  actions.appendChild(unsubBtn);

  card.appendChild(actions);
  return card;
}

function renderGrid() {
  updateCountsAndSummary();

  if (state.items.length === 0) {
    els.controlsBar.classList.add("hidden");
    showStatePanel({
      iconText: "🧭",
      title: "No subscriptions found",
      message: "You aren't subscribed to any subreddits or following any users on this Reddit account yet.",
      actions: [
        { label: "Explore Reddit", href: "https://www.reddit.com/subreddits/", primary: true },
        { label: "Refresh", onClick: () => loadSubscriptions() }
      ]
    });
    return;
  }

  els.controlsBar.classList.remove("hidden");
  const visible = getFilteredSortedItems();

  if (visible.length === 0) {
    showStatePanel({
      iconText: "🔍",
      title: "No matches",
      message: "No communities or users match your current filter and search.",
      actions: [
        {
          label: "Reset filters",
          primary: true,
          onClick: () => {
            state.filter = "all";
            state.search = "";
            state.hideNsfw = false;
            els.searchInput.value = "";
            els.searchClear.classList.add("hidden");
            els.hideNsfwCheckbox.checked = false;
            syncFilterTabUI();
            renderGrid();
          }
        }
      ]
    });
    return;
  }

  hideStatePanel();
  els.skeletonGrid.classList.add("hidden");
  els.subGrid.classList.remove("hidden");

  const frag = document.createDocumentFragment();
  for (const item of visible) {
    frag.appendChild(buildCardElement(item));
  }
  els.subGrid.replaceChildren(frag);
}

/* ---------- Unsubscribe / Unfollow + Undo ---------- */

async function handleUnsubscribe(item, cardEl, btnEl) {
  if (state.pendingFullnames.has(item.fullname)) return;
  state.pendingFullnames.add(item.fullname);

  const originalChildren = Array.from(btnEl.childNodes);
  btnEl.disabled = true;
  const spinner = document.createElement("span");
  spinner.className = "spinner";
  const label = document.createElement("span");
  label.textContent = item.kind === "user" ? "Unfollowing…" : "Leaving…";
  btnEl.replaceChildren(spinner, label);

  try {
    const result = await setSubscription({
      fullname: item.fullname,
      subscribe: false,
      modhash: state.modhash,
      preferredBase: state.activeBase
    });
    if (result.modhash) state.modhash = result.modhash;
    if (result.base) state.activeBase = result.base;

    const removedIndex = state.items.findIndex((entry) => entry.fullname === item.fullname);
    if (removedIndex !== -1) {
      state.items.splice(removedIndex, 1);
    }

    cardEl.classList.add("is-removing");
    setTimeout(() => {
      cardEl.remove();
      updateCountsAndSummary();
      if (state.items.length === 0 || els.subGrid.children.length === 0) {
        renderGrid();
      }
    }, 200);

    const pastVerb = item.kind === "user" ? "Unfollowed" : "Unsubscribed from";
    showToast({
      message: `${pastVerb} ${item.prefixedName}`,
      actionLabel: "Undo",
      onAction: async () => {
        try {
          const undoRes = await setSubscription({
            fullname: item.fullname,
            subscribe: true,
            modhash: state.modhash,
            preferredBase: state.activeBase
          });
          if (undoRes.modhash) state.modhash = undoRes.modhash;
          if (!state.items.some((entry) => entry.fullname === item.fullname)) {
            state.items.push(item);
          }
          renderGrid();
          showToast({
            message: `${item.kind === "user" ? "Re-followed" : "Re-subscribed to"} ${item.prefixedName}`,
            durationMs: 3200
          });
        } catch (undoErr) {
          showToast({
            message: `Could not undo for ${item.prefixedName}: ${undoErr.message}`,
            isError: true
          });
        }
      }
    });
  } catch (err) {
    btnEl.disabled = false;
    btnEl.replaceChildren(...originalChildren);
    showToast({
      message: `Failed to ${item.kind === "user" ? "unfollow" : "unsubscribe from"} ${item.prefixedName}: ${err.message}`,
      isError: true
    });
  } finally {
    state.pendingFullnames.delete(item.fullname);
  }
}

/* ---------- Lazy Avatar Enrichment for Followed Users ---------- */

async function enrichMissingUserAvatars(items, signal) {
  const targets = items.filter(
    (item) => item.kind === "user" && item.thumbnailCandidates.length === 0
  );
  if (targets.length === 0) return;

  const CONCURRENCY = 3;
  let cursor = 0;

  async function worker() {
    while (cursor < targets.length) {
      if (signal?.aborted) return;
      const item = targets[cursor];
      cursor += 1;

      const avatarUrl = await fetchUserAvatarFallback(item.name, signal);
      if (signal?.aborted || !avatarUrl) continue;

      item.thumbnailCandidates.push(avatarUrl);
      const card = els.subGrid.querySelector(`[data-fullname="${CSS.escape(item.fullname)}"]`);
      const thumbLink = card?.querySelector(".thumb-link");
      if (thumbLink) {
        const img = document.createElement("img");
        img.className = "thumb-img";
        img.loading = "lazy";
        img.decoding = "async";
        img.alt = `${item.prefixedName} thumbnail`;
        img.src = avatarUrl;
        img.addEventListener("error", () => {
          const mono = document.createElement("span");
          mono.className = "thumb-monogram";
          mono.textContent = getMonogram(item.name);
          thumbLink.replaceChildren(mono);
        });
        thumbLink.replaceChildren(img);
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, targets.length) }, worker));
}

/* ---------- Main Data Loader ---------- */

async function loadSubscriptions() {
  if (state.abortController) {
    state.abortController.abort();
  }
  const controller = new AbortController();
  state.abortController = controller;
  state.isLoading = true;

  els.refreshBtn.disabled = true;
  els.refreshBtn.classList.add("spinning");
  els.loadingBanner.classList.remove("hidden");
  els.loadingText.textContent = "Checking your Reddit session…";
  els.summarySubtitle.textContent = "Syncing with Reddit…";
  hideStatePanel();

  if (state.items.length === 0) {
    renderSkeletons(12);
    els.skeletonGrid.classList.remove("hidden");
    els.subGrid.classList.add("hidden");
  }

  try {
    const session = await fetchSession(controller.signal);
    if (controller.signal.aborted) return;

    if (!session.loggedIn) {
      state.items = [];
      state.user = null;
      state.modhash = "";
      renderAccount(null);
      els.controlsBar.classList.add("hidden");
      els.summarySubtitle.textContent = "Not signed in to Reddit";
      showStatePanel({
        iconText: "🔒",
        title: "Sign in to Reddit",
        message:
          "SubGrid reads your active Chrome Reddit session so you don't need API keys. Sign in to Reddit in a tab, then click Refresh.",
        actions: [
          { label: "Sign in on Reddit", href: "https://www.reddit.com/login/", primary: true },
          { label: "Check again", onClick: () => loadSubscriptions() }
        ]
      });
      return;
    }

    state.user = session.user;
    state.modhash = session.modhash || "";
    state.activeBase = session.base || "https://www.reddit.com";
    renderAccount(session.user);

    els.loadingText.textContent = "Loading your communities and followed users…";
    const result = await fetchAllSubscriptions({
      preferredBase: state.activeBase,
      signal: controller.signal,
      onProgress: ({ page, loadedCount }) => {
        els.loadingText.textContent = `Loading subscriptions (page ${page}, ${loadedCount} found so far)…`;
      }
    });

    if (controller.signal.aborted) return;

    state.items = result.items;
    if (result.modhash) state.modhash = result.modhash;
    if (result.base) state.activeBase = result.base;

    renderGrid();

    // Quietly enrich followed user avatars if any lacked icon_img in subscriber.json
    enrichMissingUserAvatars(state.items, controller.signal);
  } catch (err) {
    if (err?.name === "AbortError") return;

    if (err instanceof RedditAuthError) {
      state.items = [];
      renderAccount(null);
      els.controlsBar.classList.add("hidden");
      els.summarySubtitle.textContent = "Sign in required";
      showStatePanel({
        iconText: "🔒",
        title: "Sign in to Reddit",
        message: err.message,
        actions: [
          { label: "Sign in on Reddit", href: "https://www.reddit.com/login/", primary: true },
          { label: "Retry", onClick: () => loadSubscriptions() }
        ]
      });
    } else {
      els.summarySubtitle.textContent = "Could not load subscriptions";
      showStatePanel({
        iconText: "⚠️",
        title: "Unable to load subscriptions",
        message: `${err?.message || "Unexpected error while contacting Reddit."} Make sure you are signed in to Reddit and try again.`,
        actions: [
          { label: "Retry", primary: true, onClick: () => loadSubscriptions() },
          { label: "Open Reddit", href: "https://www.reddit.com/" }
        ]
      });
    }
  } finally {
    if (state.abortController === controller) {
      state.isLoading = false;
      els.refreshBtn.disabled = false;
      els.refreshBtn.classList.remove("spinning");
      els.loadingBanner.classList.add("hidden");
    }
  }
}

/* ---------- Event Listeners ---------- */

function syncFilterTabUI() {
  for (const tab of els.filterTabs) {
    const active = tab.dataset.filter === state.filter;
    tab.classList.toggle("active", active);
    tab.setAttribute("aria-selected", String(active));
  }
}

function wireEvents() {
  els.refreshBtn.addEventListener("click", () => loadSubscriptions());

  els.themeBtn.addEventListener("click", async () => {
    const next = document.documentElement.dataset.theme === "light" ? "dark" : "light";
    applyTheme(next);
    await saveTheme(next);
  });

  for (const tab of els.filterTabs) {
    tab.addEventListener("click", () => {
      state.filter = tab.dataset.filter || "all";
      syncFilterTabUI();
      renderGrid();
    });
  }

  let searchTimer = null;
  els.searchInput.addEventListener("input", () => {
    const value = els.searchInput.value;
    els.searchClear.classList.toggle("hidden", value.length === 0);
    if (searchTimer) clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.search = value;
      renderGrid();
    }, 80);
  });

  els.searchClear.addEventListener("click", () => {
    els.searchInput.value = "";
    els.searchClear.classList.add("hidden");
    state.search = "";
    renderGrid();
    els.searchInput.focus();
  });

  els.sortSelect.addEventListener("change", () => {
    state.sort = els.sortSelect.value;
    renderGrid();
  });

  els.hideNsfwCheckbox.addEventListener("change", () => {
    state.hideNsfw = els.hideNsfwCheckbox.checked;
    renderGrid();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "/" && document.activeElement !== els.searchInput && !event.metaKey && !event.ctrlKey) {
      if (!els.controlsBar.classList.contains("hidden")) {
        event.preventDefault();
        els.searchInput.focus();
      }
    } else if (event.key === "Escape" && document.activeElement === els.searchInput) {
      els.searchInput.value = "";
      els.searchClear.classList.add("hidden");
      state.search = "";
      renderGrid();
      els.searchInput.blur();
    }
  });
}

/* ---------- Boot ---------- */

async function init() {
  await initTheme();
  wireEvents();
  await loadSubscriptions();
}

init();
