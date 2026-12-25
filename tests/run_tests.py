#!/usr/bin/env python3
"""
Automated verification suite for SubGrid for Reddit (Manifest V3).

Runs:
1. Static Manifest V3, icon-dimension, security, and privacy audits.
2. Unit & module tests in headless Google Chrome (dnr-rules, background, reddit-api, grid-utils).
3. Full E2E DOM integration test of grid.html + grid.css + grid.js in headless Google Chrome.
"""

import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def find_chrome():
    candidates = [
        os.environ.get("CHROME_BIN", ""),
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        shutil.which("google-chrome") or "",
        shutil.which("chromium") or "",
        shutil.which("chromium-browser") or "",
    ]
    for path in candidates:
        if path and os.path.exists(path):
            return path
    return None


def read_png_dimensions(path: Path):
    data = path.read_bytes()
    assert data[:8] == b"\x89PNG\r\n\x1a\n", f"{path} is not a valid PNG"
    width, height = struct.unpack(">II", data[16:24])
    return width, height


def run_static_audits():
    print("== Running Static MV3 & Security Audits ==")
    manifest_path = ROOT / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    # 1. MV3 structure
    assert manifest.get("manifest_version") == 3, "manifest_version must be 3"
    assert manifest.get("minimum_chrome_version"), "minimum_chrome_version should be set"
    bg = manifest.get("background", {})
    assert bg.get("service_worker") == "background.js", "background.service_worker must be background.js"
    assert bg.get("type") == "module", "service worker must be type: module"
    for forbidden_v2 in ("browser_action", "page_action", "scripts", "page"):
        assert forbidden_v2 not in manifest, f"Forbidden MV2 key in manifest: {forbidden_v2}"
        assert forbidden_v2 not in bg, f"Forbidden MV2 key in background: {forbidden_v2}"

    # 2. Legacy rules.json removed (replaced by extension-scoped dynamic DNR rules)
    assert not (ROOT / "rules.json").exists(), "Legacy static rules.json should not exist"
    assert "declarative_net_request" not in manifest, "Static declarative_net_request rules should not be declared"

    # 3. Permissions least-privilege check
    perms = manifest.get("permissions", [])
    assert "declarativeNetRequestWithHostAccess" in perms, "Requires declarativeNetRequestWithHostAccess"
    assert "storage" in perms, "Requires storage"
    assert "tabs" not in perms, "Should not request broad tabs permission"

    host_perms = manifest.get("host_permissions", [])
    assert host_perms == ["https://www.reddit.com/*", "https://old.reddit.com/*"], (
        f"Unexpected host_permissions: {host_perms}"
    )

    # 4. CSP check
    csp = manifest.get("content_security_policy", {}).get("extension_pages", "")
    for required_dir in (
        "default-src 'none'",
        "script-src 'self'",
        "style-src 'self'",
        "img-src 'self' https:",
        "connect-src https://www.reddit.com https://old.reddit.com",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
        "frame-ancestors 'none'",
    ):
        assert required_dir in csp, f"Missing CSP directive: {required_dir}"
    for forbidden_csp in ("unsafe-eval", "unsafe-inline"):
        assert forbidden_csp not in csp, f"Insecure CSP directive: {forbidden_csp}"

    # 5. Icon existence & exact pixel dimension check
    for section in (manifest.get("icons", {}), manifest.get("action", {}).get("default_icon", {})):
        assert section, "Icons section must not be empty"
        for size_str, rel_path in section.items():
            expected = int(size_str)
            icon_file = ROOT / rel_path
            assert icon_file.exists(), f"Missing icon file: {rel_path}"
            w, h = read_png_dimensions(icon_file)
            assert (w, h) == (expected, expected), f"{rel_path} is {w}x{h}, expected {expected}x{expected}"

    # 6. Source code security & hygiene scan
    js_files = [ROOT / name for name in ("background.js", "dnr-rules.js", "reddit-api.js", "grid-utils.js", "grid.js")]
    for js_file in js_files:
        src = js_file.read_text(encoding="utf-8")
        for pattern, label in (
            (r"\beval\s*\(", "eval()"),
            (r"\bnew\s+Function\s*\(", "new Function()"),
            (r"\.innerHTML\s*=", "innerHTML assignment"),
            (r"\.outerHTML\s*=", "outerHTML assignment"),
            (r"\.insertAdjacentHTML\s*\(", "insertAdjacentHTML()"),
            (r"\bdocument\.write\s*\(", "document.write()"),
            (r"\.then\s*\(", ".then() chain (prefer async/await)"),
            (r"setAttribute\s*\(\s*['\"]style['\"]", "setAttribute('style', ...)"),
        ):
            assert not re.search(pattern, src), f"Forbidden pattern {label} found in {js_file.name}"

    html_src = (ROOT / "grid.html").read_text(encoding="utf-8")
    assert not re.search(r"\son[a-z]+\s*=", html_src, re.IGNORECASE), "Inline event handler found in grid.html"
    assert not re.search(r"\sstyle\s*=", html_src, re.IGNORECASE), "Inline style attribute found in grid.html"
    assert not re.search(r"<script(?![^>]*\bsrc=)[^>]*>", html_src, re.IGNORECASE), "Inline <script> found in grid.html"
    filter_tabs = re.findall(r'<button[^>]*class="filter-tab[^"]*"[^>]*>', html_src)
    assert len(filter_tabs) == 3, f"Expected 3 filter-tab buttons, found {len(filter_tabs)}"
    for tag in filter_tabs:
        assert 'aria-controls="sub-grid"' in tag, f"Missing aria-controls='sub-grid' on filter tab: {tag}"

    # 7. Privacy check: no local personal home paths in repo docs/code
    for check_file in (*js_files, ROOT / "grid.html", ROOT / "grid.css", ROOT / "README.md", manifest_path):
        txt = check_file.read_text(encoding="utf-8")
        assert "/Users/" not in txt and "/home/" not in txt, f"Hardcoded local user path found in {check_file.name}"

    print("PASS: All static MV3, icon, security, and privacy audits passed.")


def run_chrome_dom_test(chrome_bin: str, html_file: Path, pre_id: str, pass_marker: str, label: str):
    profile = tempfile.mkdtemp(prefix="subgrid-chrome-test-")
    try:
        cmd = [
            chrome_bin,
            "--headless=new",
            "--no-sandbox",
            "--disable-gpu",
            "--allow-file-access-from-files",
            f"--user-data-dir={profile}",
            "--no-first-run",
            "--no-default-browser-check",
            "--virtual-time-budget=10000",
            "--dump-dom",
            html_file.as_uri(),
        ]
        proc = subprocess.run(cmd, capture_output=True, text=True, timeout=30)
        dom = proc.stdout
        m = re.search(rf'<pre[^>]*id="{re.escape(pre_id)}"[^>]*>(.*?)</pre>', dom, re.DOTALL)
        pre_text = m.group(1).strip() if m else ""
        if not pre_text.startswith(pass_marker):
            print(f"FAIL: {label}")
            print(pre_text or dom[-2000:])
            sys.exit(1)
        print(pre_text)
    finally:
        shutil.rmtree(profile, ignore_errors=True)


def run_e2e_grid_test(chrome_bin: str):
    print("== Running E2E DOM Integration Test (grid.html + grid.css + grid.js) ==")
    # Build a temporary E2E HTML file inside tests/ that injects mocked chrome & fetch BEFORE grid.js runs
    grid_html = (ROOT / "grid.html").read_text(encoding="utf-8")
    # Rebase relative asset links from repo root to ../
    grid_html = (
        grid_html.replace('href="icons/', 'href="../icons/')
        .replace('src="icons/', 'src="../icons/')
        .replace('href="grid.css"', 'href="../grid.css"')
        .replace('src="grid.js"', 'src="../grid.js"')
    )

    mock_and_runner = """
    <pre id="e2e-result" style="display:none">RUNNING</pre>
    <script>
      window.__e2e = {
        storage: {},
        dnrCalls: 0,
        subscribeRequests: [],
        forceSubscribeHtmlFailure: false,
        subscribeDelayMs: 0,
        mockLargeBatch: false
      };

      window.chrome = {
        runtime: { id: "e2eext1234567890" },
        storage: {
          local: {
            async get(key) {
              return { [key]: window.__e2e.storage[key] };
            },
            async set(obj) {
              Object.assign(window.__e2e.storage, obj);
            }
          }
        },
        declarativeNetRequest: {
          async updateDynamicRules() {
            window.__e2e.dnrCalls += 1;
          }
        }
      };

      const MOCK_SUBS = [
        {
          data: {
            id: "s1",
            name: "t5_s1",
            display_name: "javascript",
            display_name_prefixed: "r/javascript",
            title: "JavaScript Community",
            public_description: "All about JS &amp; Web APIs",
            subscribers: 2400000,
            over18: false,
            primary_color: "#0079D3",
            community_icon: "https://styles.redditmedia.com/js.png?w=64&amp;s=1"
          }
        },
        {
          data: {
            id: "s2",
            name: "t5_s2",
            display_name: "nsfw_art",
            display_name_prefixed: "r/nsfw_art",
            title: "Adult Art",
            public_description: "18+ artwork",
            subscribers: 50000,
            over18: true,
            primary_color: "#EA0027"
          }
        },
        {
          data: {
            id: "u1",
            name: "t5_u1",
            subreddit_type: "user",
            display_name: "u_alice",
            display_name_prefixed: "u/alice",
            title: "Alice",
            public_description: "Creator profile",
            subscribers: 1200,
            over18: false,
            primary_color: "#000000"
          }
        }
      ];

      function makeJsonRes(body, status = 200, contentType = "application/json") {
        const map = new Map([["content-type", contentType]]);
        return {
          ok: status >= 200 && status < 300,
          status,
          redirected: false,
          url: "https://www.reddit.com/api/mock",
          headers: { get: (k) => map.get(String(k).toLowerCase()) ?? null },
          async text() {
            return typeof body === "string" ? body : JSON.stringify(body);
          }
        };
      }

      window.fetch = async (url, opts = {}) => {
        if (url.includes("/api/me.json")) {
          return makeJsonRes({
            data: {
              name: "tester",
              modhash: "mh_e2e",
              icon_img: "https://styles.redditmedia.com/tester.png"
            }
          });
        }
        if (url.includes("/subreddits/mine/subscriber.json")) {
          if (window.__e2e.mockLargeBatch) {
            const batch = Array.from({ length: 85 }, (_, i) => ({
              data: {
                id: `b${i}`,
                name: `t5_b${i}`,
                display_name: `sub_${String(i).padStart(3, "0")}`,
                display_name_prefixed: `r/sub_${String(i).padStart(3, "0")}`,
                title: `Batch Sub ${i}`,
                subscribers: 1000 + i,
                over18: false
              }
            }));
            return makeJsonRes({
              kind: "Listing",
              data: { after: null, modhash: "mh_e2e", children: batch }
            });
          }
          return makeJsonRes({
            kind: "Listing",
            data: { after: null, modhash: "mh_e2e", children: MOCK_SUBS }
          });
        }
        if (url.includes("/user/alice/about.json")) {
          return makeJsonRes({
            data: { snoovatar_img: "https://i.redd.it/alice_snoo.png" }
          });
        }
        if (url.includes("/api/subscribe")) {
          window.__e2e.subscribeRequests.push(opts.body);
          if (window.__e2e.subscribeDelayMs > 0) {
            await new Promise((r) => setTimeout(r, window.__e2e.subscribeDelayMs));
          }
          if (window.__e2e.forceSubscribeHtmlFailure) {
            return makeJsonRes("<html><body>Blocked</body></html>", 200, "text/html");
          }
          return makeJsonRes({}, 200);
        }
        return makeJsonRes({}, 404);
      };
    </script>
    """

    e2e_verifier = """
    <script type="module">
      const out = document.getElementById("e2e-result");
      const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
      function assert(cond, msg) {
        if (!cond) throw new Error("E2E FAIL: " + msg);
      }
      async function waitFor(fn, label = "condition", timeout = 3000) {
        const start = Date.now();
        while (Date.now() - start < timeout) {
          const v = fn();
          if (v) return v;
          await sleep(25);
        }
        throw new Error("E2E TIMEOUT waiting for: " + label);
      }

      try {
        // 1. Wait for cards to render
        await waitFor(() => document.querySelectorAll(".sub-card").length === 3, "initial 3 cards");
        assert(window.__e2e.dnrCalls >= 1, "DNR rules ensured on boot");
        assert(document.getElementById("account-name").textContent === "u/tester", "account name rendered");
        assert(document.getElementById("count-all").textContent === "3", "count all = 3");
        assert(document.getElementById("count-subreddits").textContent === "2", "count subs = 2");
        assert(document.getElementById("count-users").textContent === "1", "count users = 1");

        // 2. Verify accent color bug fix (#0079D3 -> rgba(0, 121, 211, 0.28)) and referrerPolicy
        const jsCard = document.querySelector('[data-fullname="t5_s1"]');
        assert(
          jsCard.style.getPropertyValue("--card-accent-soft").trim() === "rgba(0, 121, 211, 0.28)",
          "exact rgba for #0079D3 (00 red channel preserved)"
        );
        const imgs = Array.from(document.querySelectorAll("img")).filter((i) =>
          i.src.startsWith("https://")
        );
        assert(imgs.length >= 1, "external images present");
        for (const img of imgs) {
          assert(img.referrerPolicy === "no-referrer", "external img has no-referrer");
        }

        // 3. Keyboard navigation on filter tablist
        const allTab = document.querySelector('.filter-tab[data-filter="all"]');
        allTab.focus();
        allTab.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
        assert(document.querySelectorAll(".sub-card").length === 2, "ArrowRight -> Subreddits (2 cards)");
        const subTab = document.querySelector('.filter-tab[data-filter="subreddit"]');
        assert(subTab.getAttribute("aria-selected") === "true" && subTab.tabIndex === 0, "roving tabindex active");
        assert(allTab.tabIndex === -1, "inactive tabIndex = -1");
        subTab.dispatchEvent(new KeyboardEvent("keydown", { key: "Home", bubbles: true }));
        assert(document.querySelectorAll(".sub-card").length === 3, "Home -> All (3 cards)");

        // 4. Hide 18+ toggle
        const nsfwBox = document.getElementById("hide-nsfw-checkbox");
        nsfwBox.checked = true;
        nsfwBox.dispatchEvent(new Event("change"));
        assert(document.querySelectorAll(".sub-card").length === 2, "Hide 18+ hides NSFW card");
        nsfwBox.checked = false;
        nsfwBox.dispatchEvent(new Event("change"));
        assert(document.querySelectorAll(".sub-card").length === 3, "Uncheck 18+ restores cards");

        // 5. `/` shortcut ignored inside <select>, works from document
        const sortSelect = document.getElementById("sort-select");
        sortSelect.focus();
        sortSelect.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
        assert(document.activeElement === sortSelect, "/ does not hijack focus from select");
        document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true }));
        assert(document.activeElement === document.getElementById("search-input"), "/ focuses search input");

        // 6. Theme toggle updates data-theme, aria-label, and chrome.storage.local
        const themeBtn = document.getElementById("theme-btn");
        const initialTheme = document.documentElement.dataset.theme;
        themeBtn.click();
        await sleep(30);
        const nextTheme = document.documentElement.dataset.theme;
        assert(nextTheme !== initialTheme, "theme toggled");
        assert(window.__e2e.storage.subgrid_theme === nextTheme, "theme persisted to chrome.storage.local");
        assert(
          themeBtn.getAttribute("aria-label") === (nextTheme === "light" ? "Switch to dark theme" : "Switch to light theme"),
          "theme aria-label synced"
        );

        // 7. Failed unsubscribe across all Reddit hosts (HTTP 200 HTML) keeps card and shows role=alert error toast
        window.__e2e.forceSubscribeHtmlFailure = true;
        const failCard = document.querySelector('[data-fullname="t5_s2"]');
        failCard.querySelector(".btn-unsub").click();
        await waitFor(() => document.querySelector('.toast[role="alert"]'), "error toast role=alert");
        window.__e2e.forceSubscribeHtmlFailure = false;
        assert(document.querySelector('[data-fullname="t5_s2"]'), "card preserved when Reddit returns HTML");
        assert(failCard.querySelector(".btn-unsub").disabled === false, "button re-enabled after failure");
        document.querySelector('.toast[role="alert"] .toast-close').click();
        assert(!document.querySelector('.toast[role="alert"]'), "toast close button dismisses toast");

        // 8. Successful unsubscribe removes card, shows role=status toast, and Undo restores card
        const targetCard = document.querySelector('[data-fullname="t5_s1"]');
        targetCard.querySelector(".btn-unsub").click();
        await waitFor(() => document.querySelector('.toast[role="status"] .toast-action'), "undo toast");
        await waitFor(() => !document.querySelector('[data-fullname="t5_s1"]'), "card removed after unsub");
        assert(document.getElementById("count-all").textContent === "2", "count updated to 2");

        // Click Undo
        document.querySelector('.toast[role="status"] .toast-action').click();
        await waitFor(() => document.querySelector('[data-fullname="t5_s1"]'), "card restored by undo");
        assert(document.getElementById("count-all").textContent === "3", "Undo restored count to 3");
        assert(
          window.__e2e.subscribeRequests.some((b) => b.includes("action=sub") && b.includes("sr=t5_s1")),
          "Undo sent action=sub for t5_s1"
        );

        // 9. Batched rAF rendering for large subscription lists (> 60 cards)
        window.__e2e.mockLargeBatch = true;
        document.getElementById("refresh-btn").click();
        await waitFor(() => document.querySelectorAll(".sub-card").length === 85, "batched 85 cards");
        assert(document.getElementById("count-all").textContent === "85", "count updated to 85");

        // 10. Search clear cancels pending 80ms debounce timer
        const searchInput = document.getElementById("search-input");
        searchInput.value = "zzzzz_no_match";
        searchInput.dispatchEvent(new Event("input", { bubbles: true }));
        document.getElementById("search-clear").click();
        await sleep(120);
        assert(searchInput.value === "", "search input remains empty after debounce window");
        assert(document.querySelectorAll(".sub-card").length === 85, "all 85 cards remain visible after clearing search");

        // 11. Re-render during in-flight failed unsubscribe restores live card's button
        window.__e2e.forceSubscribeHtmlFailure = true;
        window.__e2e.subscribeDelayMs = 120;
        const targetFullname = "t5_b0";
        const initialTargetCard = document.querySelector(`[data-fullname="${targetFullname}"]`);
        initialTargetCard.querySelector(".btn-unsub").click();
        // Trigger sort change while unsubscribe is in flight to rebuild DOM nodes
        const sortEl = document.getElementById("sort-select");
        sortEl.value = "name-desc";
        sortEl.dispatchEvent(new Event("change", { bubbles: true }));
        await waitFor(() => document.querySelector('.toast[role="alert"]'), "error toast after re-render");
        window.__e2e.forceSubscribeHtmlFailure = false;
        window.__e2e.subscribeDelayMs = 0;
        const liveTargetBtn = document.querySelector(`[data-fullname="${targetFullname}"] .btn-unsub`);
        assert(liveTargetBtn && liveTargetBtn.disabled === false, "live button re-enabled after re-render failure");
        assert(liveTargetBtn.textContent.trim() === "Unsubscribe", "live button label restored to Unsubscribe");

        // 12. Toast stacking cap (<= 4 visible toasts)
        window.__e2e.forceSubscribeHtmlFailure = true;
        for (let i = 1; i <= 6; i += 1) {
          const btn = document.querySelector(`[data-fullname="t5_b${i}"] .btn-unsub`);
          btn.click();
        }
        await waitFor(() => document.querySelectorAll(".toast").length >= 4, "toasts appeared");
        await sleep(60);
        window.__e2e.forceSubscribeHtmlFailure = false;
        const toastCount = document.getElementById("toast-region").children.length;
        assert(toastCount <= 4, `expected <= 4 visible toasts, got ${toastCount}`);

        out.textContent = "E2E_GRID_TESTS_PASSED (12 integration checks)";
      } catch (err) {
        out.textContent = "E2E_GRID_TESTS_FAILED: " + (err?.stack || err);
      }
    </script>
    """

    # Inject mock before grid.js and verifier after grid.js
    marker = '<script type="module" src="../grid.js"></script>'
    assert marker in grid_html, "Could not locate grid.js script tag"
    e2e_html = grid_html.replace(marker, mock_and_runner + "\n" + marker + "\n" + e2e_verifier)

    tmp_html = ROOT / "tests" / "_tmp_e2e_runner.html"
    try:
        tmp_html.write_text(e2e_html, encoding="utf-8")
        run_chrome_dom_test(chrome_bin, tmp_html, "e2e-result", "E2E_GRID_TESTS_PASSED", "E2E Grid DOM Integration")
    finally:
        if tmp_html.exists():
            tmp_html.unlink()


def main():
    run_static_audits()

    chrome_bin = find_chrome()
    if not chrome_bin:
        print("ERROR: Google Chrome/Chromium not found; cannot run browser tests.", file=sys.stderr)
        sys.exit(1)

    print("== Running Unit & Module Test Suite in Headless Chrome ==")
    run_chrome_dom_test(chrome_bin, ROOT / "tests" / "test_suite.html", "test-result", "UNIT_SUITE_PASSED", "Unit & Module Suite")

    run_e2e_grid_test(chrome_bin)
    print("== ALL SUBGRID TESTS PASSED ==")


if __name__ == "__main__":
    main()
