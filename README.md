# BitChord Extension Suite (Fan-Made)

> **Disclaimer / Non-Affiliation Notice:**
> I am **not affiliated with, endorsed by, or officially connected** to the official BitChord project or its creator ([kushagrasinghx/BitChord](https://github.com/kushagrasinghx/BitChord)).
> This is an independent **fan-made project** built to expand and fix browser compatibility around BitChord's official extension bridge, web player ([https://bitchord-8bw.pages.dev/home](https://bitchord-8bw.pages.dev/home)), landing site ([https://bitchord.kushagrasingh.in/](https://bitchord.kushagrasingh.in/)), and Android Replay backup format.

---

## Features

### 1. Multi-Browser Compatibility (Search Browser / Chrome / Firefox)
- **Google Chrome (MV3 Service Worker)** — Pinned extension ID (`pkddffeebcmhhanjcigilehaeonkkfih`) for seamless `externally_connectable` detection on BitChord Web.
- **Search Browser (`searchbrowser.app` / macOS WebKit `WKWebExtension`)** — Includes WebKit-safe `declarativeNetRequest` fallbacks and an automatic `MAIN`-world `window.fetch` CORS proxy fallback (`proxy.fetch`) so Home feeds, Search, Player metadata, and GoogleVideo audio streams work without `TypeError: Load failed` errors.
- **Mozilla Firefox (MV3 `background.scripts` + `gecko`)** — Full manifest v3 build tailored for Firefox 128+.
- **Stale Service Worker Guard & Cache Busting** — Versioned `?v=` asset links prevent mixed cached UI/scripts, and Replay/Tutorial automatically detect if a browser kept an old background worker alive and provide a one-click **Reload Extension Worker** button.

### 2. Core BitChord Web Bridges (`protocol: 1`)
- **YouTube Music Session & Multi-Channel Switching** (`yt.authState`, `yt.selectChannel`, `yt.setConnected`, `yt.fetch` with `SAPISIDHASH` / `SAPISID1PHASH` / `SAPISID3PHASH` signing).
- **Spotify Integration** (anonymous `open.spotify.com` TOTP web-player extraction, user library playlists/tracks, search, Canvas video lookup).
- **Discord Rich Presence** (Discord gateway & token helper window `discord.html` with live track/album/artwork updates).
- **Lyrics Fetcher** (`lyricsFetch.ts` + optional permission prompt window `grant.html`).

### 3. Upgraded Replay Dashboard (`replay.html`)
- **Automatic Browser Playback Tracking** across both **BitChord Web (`bitchord-8bw.pages.dev/home`)** (including detached `new Audio()` elements hooked in `MAIN` world) and **YouTube Music (`music.youtube.com`)**.
- **Rich Stats & Analytics:**
  - Blurred-artwork **Hero Cards** for Total Listening Time (with Web vs. Phone split bar), `#1 Song`, `#1 Artist`, and `#1 Album` with direct links to open in BitChord Web.
  - **KPI Strip:** Active Days, Longest & Current Listening Streaks, Peak Hour + Listener Persona (*Night Owl*, *Early Bird*, *Afternoon Flow*, *Evening Prime*), Busiest Day (with top song on that day), Catalog Depth, and Average Play Duration.
  - **Charts & Visualizations:** 24-Hour Rhythm bar chart, Mon–Sun Weekly Rhythm, 56-Day Activity Heatmap, Browser vs. Phone & Monthly Trend breakdown.
  - **Interactive Experience:** Fullscreen **Play Story** slideshow (`ArrowLeft` / `ArrowRight` / `Esc`), high-DPI **Save Poster PNG** exporter, searchable & sortable Top 10/50 charts.
- **Live Browser Tracking Debugger:** Toggle **Live Tracker Log** inside `replay.html` to see the running worker version, open BitChord Web / YouTube Music tabs, active track session seconds, play count threshold progress, and the last 25 timestamped tracker events — plus a **Sync Open Tabs** button.
- **Zero Local File Warnings:** Automatically sanitizes local Android `file:///data/user/0/...` artwork paths and substitutes public YouTube artwork thumbnails (`i.ytimg.com`) in browser views while preserving Android URIs inside exported backups.

### 4. Android ↔ Browser Replay Sync
Sync your listening stats between your Android phone and desktop browser locally without any cloud server:
1. In **BitChord Android**, open **Settings → Your data → Export data** and transfer the `.json` backup file to your computer.
2. Open **Replay & Sync** from the extension popup and click **Put Phone Sync File (.json)** (or drag and drop the `.json` file into the dropzone).
3. Your Phone + Browser listening buckets merge instantly with **automatic deduplication** of plays previously synced to Android.
4. Click **Export Merged Backup for Phone (.json)**, send the downloaded file back to your Android phone, and choose **Settings → Your data → Import data**.

### 5. Interactive Setup & Troubleshooting Page (`tutorial.html`)
- Automatically opens on fresh install and is linked from both the extension popup (**Setup Guide**) and the Replay header (**Tutorial**).
- Includes a **Live Extension Connection Check** (`ping`, YouTube Music auth, Spotify auth, Replay tab counter), browser-specific setup tabs (**Search Browser**, **Google Chrome**, **Mozilla Firefox**), and quick troubleshooting steps.

---

## Installation (From Releases)

Download the pre-built `.zip` from the [**Releases**](https://github.com/BiniFn/Bitchord-Extension/releases) page:

- **Chrome & Search Browser (macOS):**
  1. Download `bitchord-extension-chrome-v0.5.1.zip` and unzip it into a folder.
  2. **Chrome:** Go to `chrome://extensions`, turn on **Developer mode**, click **Load unpacked**, and select the unzipped folder.
  3. **Search Browser:** Open Search Browser → **Extensions**, enable developer/unpacked extensions, and load the unzipped folder. After updates, toggle BitChord **Off → On** (or click **Reload Extension Worker** inside `tutorial.html` / `replay.html`) so WebKit refreshes the background worker.
- **Firefox:**
  1. Download `bitchord-extension-firefox-v0.5.1.zip` and unzip it.
  2. Open `about:debugging#/runtime/this-firefox`.
  3. Click **Load Temporary Add-on…** and select `manifest.json` inside the unzipped folder.

---

## Building & Testing From Source

Requires **Node.js 22+**.

```bash
npm install
npm run typecheck
npm run build
npm test
```

Outputs are generated under `dist/chrome` and `dist/firefox` (built with `esbuild`).

### Project Layout
- `src/entrypoints/background.ts` — Extension service worker / background script, external + relay bridge router, metadata enrichment, and tab injector
- `src/entrypoints/page-proxy.content.ts` — `MAIN`-world CORS `window.fetch` fallback (`proxy.fetch`) + detached `HTMLMediaElement` & `MediaSession` monitor
- `src/entrypoints/relay.content.ts` — Content script bridge + `<script>` fallback injector
- `src/entrypoints/tracker.content.ts` — BitChord Web & YouTube Music playback sampler
- `src/entrypoints/replay/` — Upgraded Replay dashboard, story viewer, poster exporter, debugger, and Android sync panel
- `src/entrypoints/tutorial/` — Interactive setup, health check, and phone sync guide
- `src/entrypoints/popup/`, `discord/`, `grant/` — Extension popup, Discord helper, and lyrics permissions UI
- `src/lib/` — Modular helpers (`bucketMath.ts`, `replayStore.ts`, `mobileSync.ts`, `ytAuth.ts`, `ytFetch.ts`, `spotify.ts`, `discord.ts`, `rules.ts`, `lyricsFetch.ts`, `cookies.ts`, `ext.ts`)
- `tests/extension.test.mjs` — Node test suite covering manifests, Replay math, deduplication, artwork sanitization, background bridge, WebKit DNR fallback, and `proxy.fetch`

---

## License & Contributing

This repository is licensed under the **BitChord Fan Extension Contribute-Back Free License** (see [LICENSE](./LICENSE)):
- You **can** use, modify, fork, contribute to this repository, customize your own instances, and **sell** builds or services using it.
- You **must contribute back** any changes, fixes, or modifications made to your instance or derivative work to [https://github.com/BiniFn/Bitchord-Extension](https://github.com/BiniFn/Bitchord-Extension) (private modifications withheld without contributing back are not permitted).
- Upstream BitChord belongs to [kushagrasinghx/BitChord](https://github.com/kushagrasinghx/BitChord) (`GPL-3.0`); this fan extension project is completely independent and unaffiliated.
