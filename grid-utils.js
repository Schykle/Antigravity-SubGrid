export function normalizeSavedTheme(value) {
  return value === "light" || value === "dark" ? value : null;
}

export function formatMembers(count, kind) {
  if (typeof count !== "number" || !Number.isFinite(count) || count < 0) {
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

export function getMonogram(name) {
  const cleaned = String(name || "?").replace(/[^a-zA-Z0-9]/g, "");
  if (!cleaned) return "?";
  return cleaned.slice(0, 2).toUpperCase();
}

/**
 * Convert a 3- or 6-digit hex color into an rgba() string without misparsing
 * 0x00 channels as falsy.
 */
export function hexToSoftRgba(hex, alpha = 0.26) {
  const raw = typeof hex === "string" ? hex.trim() : "";
  const match = raw.match(/^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/);
  const normalized = match ? match[1] : "ff4500";
  const full =
    normalized.length === 3
      ? normalized
          .split("")
          .map((c) => c + c)
          .join("")
      : normalized;

  const r = parseInt(full.slice(0, 2), 16);
  const g = parseInt(full.slice(2, 4), 16);
  const b = parseInt(full.slice(4, 6), 16);

  if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) {
    return `rgba(255, 69, 0, ${alpha})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export function filterAndSortItems(items, { filter = "all", search = "", sort = "name-asc", hideNsfw = false } = {}) {
  const query = String(search || "").trim().toLowerCase();

  const filtered = items.filter((item) => {
    if (filter !== "all" && item.kind !== filter) return false;
    if (hideNsfw && item.over18) return false;
    if (!query) return true;

    return (
      item.prefixedName.toLowerCase().includes(query) ||
      item.name.toLowerCase().includes(query) ||
      item.title.toLowerCase().includes(query) ||
      item.description.toLowerCase().includes(query)
    );
  });

  const compareNames = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });

  filtered.sort((a, b) => {
    switch (sort) {
      case "name-desc":
        return compareNames(b, a);
      case "members-desc":
        return (b.subscribers ?? -1) - (a.subscribers ?? -1) || compareNames(a, b);
      case "members-asc":
        return (
          (a.subscribers ?? Number.MAX_SAFE_INTEGER) - (b.subscribers ?? Number.MAX_SAFE_INTEGER) ||
          compareNames(a, b)
        );
      case "name-asc":
      default:
        return compareNames(a, b);
    }
  });

  return filtered;
}

export function isEditableTarget(target) {
  if (!target || typeof target !== "object") return false;
  if (target.isContentEditable) return true;
  const tag = typeof target.tagName === "string" ? target.tagName.toUpperCase() : "";
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}
