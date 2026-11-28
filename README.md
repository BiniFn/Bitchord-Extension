<div align="center">

<img src="public/icon/128.png" width="84" height="84" alt="BitChord Extension Icon" />

# BitChord Extension Suite (Fan-Made)

**Multi-browser companion extension, Search Browser / WebKit bridge, Replay Analytics dashboard, and Android Sync tools for BitChord.**

[![Release](https://img.shields.io/github/v/release/BiniFn/Bitchord-Extension?style=flat-square&color=d60017)](https://github.com/BiniFn/Bitchord-Extension/releases)
[![Browsers](https://img.shields.io/badge/Browsers-Chrome%20%7C%20Search%20Browser%20%7C%20Firefox-1f6feb?style=flat-square)](https://github.com/BiniFn/Bitchord-Extension/releases)
[![License](https://img.shields.io/badge/License-Contribute--Back%20Free-248a3d?style=flat-square)](./LICENSE)
[![Fan Project](https://img.shields.io/badge/Status-Fan--Made%20%E2%80%A2%20Unaffiliated-5c5c66?style=flat-square)](#disclaimer--credits)

[Download Latest Release](https://github.com/BiniFn/Bitchord-Extension/releases) · [BitChord Web Player](https://bitchord-8bw.pages.dev/home) · [BitChord Official Landing](https://bitchord.kushagrasingh.in/) · [Upstream BitChord](https://github.com/kushagrasinghx/BitChord)

</div>

---

> **Disclaimer / Non-Affiliation Notice:**
> I am **not affiliated with, endorsed by, or officially connected** to the official BitChord project or its creator ([kushagrasinghx](https://github.com/kushagrasinghx/BitChord)).
> This is an independent **fan-made project** built around BitChord's public extension bridge protocol, web player ([bitchord-8bw.pages.dev/home](https://bitchord-8bw.pages.dev/home)), landing site ([bitchord.kushagrasingh.in](https://bitchord.kushagrasingh.in/)), and Android Replay backup format.

---

## Which Extension Build Should I Use?

Pre-built ZIP packages are published on the [**Releases**](https://github.com/BiniFn/Bitchord-Extension/releases) page for all three browser targets:

| Browser | Release ZIP | Target Folder | Highlights |
| :--- | :--- | :--- | :--- |
| **Search Browser (macOS WebKit)** | `bitchord-extension-webkit-v0.5.5.zip` | `dist/webkit` | Clean WebKit MV3 manifest (no Chrome-only keys), MAIN-world `page-proxy` at `document_start`, persistent Replay vault, Home feed shelf sanitizer |
| **Google Chrome / Chromium** | `bitchord-extension-chrome-v0.5.5.zip` | `dist/chrome` | MV3 service worker + pinned Chrome ID + `externally_connectable` fast-path |
| **Mozilla Firefox (128+)** | `bitchord-extension-firefox-v0.5.5.zip` | `dist/firefox` | MV3 `background.scripts` + Gecko `browser_specific_settings` |

---

## Key Features

### 1. Search Browser (`searchbrowser.app` / WebKit) & Cross-Browser Fixes
- **Dedicated `webkit` Build Target (`bitchord-extension-webkit`):** Strips Chrome-specific manifest fields (`key`, `externally_connectable`) and enables the background CORS proxy from frame 0, avoiding WebKit `declarativeNetRequest` `Load failed` errors.
- **WebKit Replay Tracking Fix:** The WebKit build keeps the `MAIN`-world `page-proxy` content script at `document_start` so the fetch proxy is installed before the web player's first home-feed request (no blank page), and the background allowlist now trusts the extension's own content scripts for Replay sampling even when WebKit omits `sender.origin` — so tracks record in Search Browser.
- **Persistent Replay Vault (survives reinstall):** Browser Replay history is mirrored into the BitChord site's own `localStorage` (`bitchord.replay.vault` on `bitchord-8bw.pages.dev`), which is **not** wiped when you remove/reinstall the extension. On the next visit after a reinstall, the extension automatically restores your history — no more lost stats. Mirroring runs in the background while a BitChord tab is open (on load, tab focus, and periodically).
- **Anonymous `proxy.fetch` Fallback (`page-proxy.content.ts` + `ytFetch.ts`):** Routes page fetches for `www.youtube.com/sw.js_data`, `s/player/*`, `youtubei`, search suggestions, and `googlevideo.com` audio segments cleanly through extension permissions (`credentials: 'omit'`).
- **Home Feed Shelf Sanitizer (`sanitizeHomeBrowseJson`):** Unwraps/strips YouTube Music `itemSectionRenderer` promo or unsupported-browser banners inside `FEmusic_home` so YouTube.js does not fail with `Expected node of any type MusicCarouselShelf, MusicTasteBuildersShelf, got ItemSection`.
- **Resilient Cache Busting & Stale-Worker Recovery:** Version-stamped `.css` / `.js` asset links + one-click **Reload Extension Worker** banner inside Replay & Tutorial pages.

### 2. BitChord Web Integrations (`protocol: 1`)
- **YouTube Music Session & Channels:** Multi-account/brand channel detection, `SAPISIDHASH` / `SAPISID1PHASH` / `SAPISID3PHASH` signing, and instant account state sync.
- **Spotify Integration:** Reads anonymous `open.spotify.com` client credentials & user library/playlists/tracks/Canvas metadata.
- **Discord Rich Presence:** Connects Discord presence cleanly (`discord.html`) with live track metadata, album art, and progress timestamps.
- **Lyrics Fetcher:** Permission-gated cross-origin lyric provider bridge (`grant.html`).

### 3. Upgraded Replay Dashboard (`replay.html`)
- **Tracks Automatically in the Background:** Plays on [`bitchord-8bw.pages.dev/home`](https://bitchord-8bw.pages.dev/home) (via `MAIN`-world `HTMLMediaElement` + `MediaSession` hooks) and [`music.youtube.com`](https://music.youtube.com/) record **automatically** even when `replay.html` and the popup are closed, and are mirrored to the persistent **Replay Vault** so they survive an extension reinstall.
- **Apple Music-Inspired Analytics:**
  - Blurred-artwork **Hero Cards** for Total Listening Time (Web vs. Phone split bar), `#1 Song`, `#1 Artist`, and `#1 Album` with direct BitChord Web links.
  - **KPI Strip:** Active Days, Longest & Current Streaks, Peak Listening Hour & Listener Persona (*Night Owl*, *Early Bird*, *Afternoon Flow*, *Evening Prime*), Busiest Day (with `#1 Song` of that day), Catalog Depth, and Avg Play Duration.
  - **Visualizations:** 24-Hour Listening Rhythm, Weekly Rhythm (Mon–Sun), 56-Day Activity Heatmap, and Browser vs. Phone Monthly Timeline.
  - **Interactive Tools:** Fullscreen **Play Story** slideshow (`ArrowLeft` / `ArrowRight` / `Esc`), high-DPI **Save Poster PNG** exporter, searchable & sortable Top 10 / Top 50 charts, and clean handling of local Android `file://` artwork URIs via public YouTube thumbnails.
- **Live Browser Tracking Debugger:** Toggle **Live Tracker Log** inside `replay.html` to inspect running worker version, open music tabs, active track timer, and timestamped recording events, plus **Sync Open Tabs**.

### 4. Android ↔ Browser Two-Way Replay Sync
Does browser Replay stay synced without keeping `replay.html` open?
- **Browser listening -> Extension Replay:** **Yes, always automatic.** Open music tabs save to local extension storage automatically.
- **Browser ↔ Android Phone transfer:** BitChord Android stores stats locally on-device with no central server, so `replay.html` is only opened when exchanging `.json` files:
  1. On **BitChord Android**, go to **Settings → Your data → Export data** and transfer the `.json` file to your computer.
  2. Open **Replay & Sync** from the extension popup and click **Put Phone Sync File (.json)** (or drag and drop the `.json` file).
  3. Phone and Browser stats merge with **smart deduplication** (previously merged browser plays are subtracted automatically).
  4. Click **Export Merged Backup for Phone (.json)** and import that file on Android via **Settings → Your data → Import data**.

### 5. Interactive Setup & Health Check Page (`tutorial.html`)
Opens automatically on install (and linked from **Setup Guide** in the popup / **Tutorial** in Replay) with a live worker, YouTube Music, Spotify, and tab connection check plus browser-specific setup guides.

---

## Installation Guide

1. Go to [**Releases**](https://github.com/BiniFn/Bitchord-Extension/releases) and download the ZIP for your browser (`webkit`, `chrome`, or `firefox`).
2. Extract the ZIP into a permanent folder.
3. Load the unpacked folder in your browser:
   - **Search Browser (macOS):** Extensions → Load **`bitchord-extension-webkit`** folder. After any update, toggle BitChord Off/On or click **Reload Extension Worker** inside `tutorial.html` / `replay.html`.
   - **Google Chrome:** Visit `chrome://extensions` → enable **Developer mode** → click **Load unpacked** → pick the unzipped Chrome folder.
   - **Mozilla Firefox:** Visit `about:debugging#/runtime/this-firefox` → click **Load Temporary Add-on…** → select `manifest.json` inside the unzipped Firefox folder.

---

## Building & Testing From Source

Requires **Node.js 22+**.

```bash
npm install
npm run typecheck
npm run build
npm test
```

Builds are emitted into `dist/chrome`, `dist/firefox`, and `dist/webkit`.

<details>
<summary>Project Structure</summary>

- `src/entrypoints/background.ts` — Extension service worker / background script, bridge router, metadata enricher, and tab injector
- `src/entrypoints/page-proxy.content.ts` — `MAIN`-world CORS `window.fetch` proxy (`proxy.fetch`) & detached audio tracker
- `src/entrypoints/relay.content.ts` — Content script relay + fallback `<script>` injector
- `src/entrypoints/tracker.content.ts` — Playback sampler for BitChord Web & YouTube Music
- `src/entrypoints/replay/` — Replay dashboard, analytics, Story slideshow, PNG poster generator, debugger, and Android sync UI
- `src/entrypoints/tutorial/` — Live connection check & multi-browser setup tutorial
- `src/entrypoints/popup/`, `discord/`, `grant/` — Toolbar popup, Discord connect window, lyrics permission grant window
- `src/lib/` — `bucketMath.ts`, `replayStore.ts`, `replayVault.ts`, `mobileSync.ts`, `ytAuth.ts`, `ytFetch.ts`, `spotify.ts`, `discord.ts`, `rules.ts`, `lyricsFetch.ts`, `cookies.ts`, `ext.ts`
- `tests/extension.test.mjs` — Automated unit & integration tests across Chrome, Firefox, and WebKit builds

</details>

---

## Disclaimer & Credits

- **Fan Extension Maintainer & Enhancements — [BiniFn](https://github.com/BiniFn):** Search Browser / WebKit dedicated port (`bitchord-extension-webkit`, `proxy.fetch` fallback, `FEmusic_home` shelf normalizer), Replay analytics overhaul, Live Tracker Debugger, Story & PNG Poster features, two-way Android backup deduplication UI, and `tutorial.html` setup/health page.
- **Original App & Web Player Creator — [kushagrasinghx](https://github.com/kushagrasinghx/BitChord):** Creator of the BitChord Android app, BitChord Web player ([bitchord-8bw.pages.dev/home](https://bitchord-8bw.pages.dev/home)), [bitchord.kushagrasingh.in](https://bitchord.kushagrasingh.in/), the extension bridge protocol, and Android Replay storage schema.
- **Non-Affiliation:** This repository is a fan-made extension fork/companion by BiniFn and is not affiliated with or endorsed by the official BitChord project.

---

## License

Licensed under the **BitChord Fan Extension Contribute-Back Free License** ([LICENSE](./LICENSE)):

- You **can** use, study, fork, modify, customize, and run your own local instance of this repository for personal use.
- You **can** contribute improvements, modifications, and custom source changes back to this repository.
- You **cannot** sell, redistribute, publish, share, or otherwise distribute copies or modified versions of this repository, including builds, compiled versions, or customized versions created or stored on your own machine or device.
- You **cannot** distribute your own builds, forks, or modified instances to other people, whether for free or for payment.
- Any modifications, improvements, or custom source changes made to your local instance must be contributed back to [BiniFn/BitChord-Extension](https://github.com/BiniFn/Bitchord-Extension). Keeping modified forks or custom source changes private without contributing them back is not permitted.
- Upstream [kushagrasinghx/BitChord](https://github.com/kushagrasinghx/BitChord) notices and its **GPL-3.0** licensing requirements must remain respected and properly credited.

This license does not grant permission to sell or distribute copies of the project or any derivative builds.
