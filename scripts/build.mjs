import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const VERSION = pkg.version;
const devPublicKey = fs.readFileSync(path.join(root, 'dev-key/public-key.txt'), 'utf8').trim();

const SITE_MATCHES = [
  'https://bitchord.in/*',
  'https://bitchord-8bw.pages.dev/*',
  'https://*.bitchord-8bw.pages.dev/*',
  'https://bitchord.kushagrasingh.in/*',
  'http://localhost/*',
  'http://127.0.0.1/*',
];

const TRACKER_MATCHES = [
  ...SITE_MATCHES,
  'https://music.youtube.com/*',
];

const LYRIC_HOST_PATTERNS = [
  'https://lrc.red/*',
  'https://lyrics-api.binimum.org/*',
  'https://lyrics-api.boidu.dev/*',
  'https://unison.boidu.dev/*',
  'https://lyrics.paxsenix.org/*',
  'https://api.paxsenix.org/*',
  'https://lyricsplus.prjktla.my.id/*',
  'https://lyricsplus.atomix.one/*',
  'https://lyricsplus.binimum.org/*',
  'https://lyricsplus.prjktla.workers.dev/*',
  'https://lyricsplus-seven.vercel.app/*',
  'https://lyrics-plus-backend.vercel.app/*',
  'https://lrclib.net/*',
  'https://mobileservice.kugou.com/*',
  'https://lyrics.kugou.com/*',
  'https://apic.musixmatch.com/*',
  'https://www.musixmatch.com/*',
  'https://genius.com/*',
  'https://music.apple.com/*',
  'https://amp-api.music.apple.com/*',
];

function createManifest(browser) {
  const base = {
    manifest_version: 3,
    name: 'BitChord',
    description: 'Connects the BitChord web player to YouTube Music, Spotify, Discord, and Replay mobile sync.',
    version: VERSION,
    icons: {
      16: 'icon/16.png',
      32: 'icon/32.png',
      48: 'icon/48.png',
      96: 'icon/96.png',
      128: 'icon/128.png',
    },
    homepage_url: 'https://bitchord.in',
    permissions: ['storage', 'declarativeNetRequest', 'cookies', 'scripting', 'tabs'],
    host_permissions: [
      'https://music.youtube.com/*',
      'https://www.youtube.com/*',
      'https://*.youtube.com/*',
      'https://*.googlevideo.com/*',
      'https://suggestqueries-clients6.youtube.com/*',
      'https://suggestqueries.google.com/*',
      'https://open.spotify.com/*',
      'https://accounts.spotify.com/*',
      'https://api-partner.spotify.com/*',
      'https://clienttoken.spotify.com/*',
      'https://open.spotifycdn.com/*',
      ...SITE_MATCHES,
    ],
    optional_host_permissions: [...LYRIC_HOST_PATTERNS, 'https://discord.com/*'],
    action: {
      default_title: 'BitChord',
      default_popup: 'popup.html',
    },
    web_accessible_resources: [
      {
        resources: ['content-scripts/page-proxy.js'],
        matches: SITE_MATCHES,
      },
    ],
    content_scripts: [
      {
        matches: SITE_MATCHES,
        run_at: 'document_start',
        world: 'MAIN',
        js: ['content-scripts/page-proxy.js'],
      },
      {
        matches: SITE_MATCHES,
        run_at: 'document_start',
        js: ['content-scripts/relay.js'],
      },
      {
        matches: TRACKER_MATCHES,
        run_at: 'document_idle',
        js: ['content-scripts/tracker.js'],
      },
    ],
  };

  if (browser === 'firefox') {
    return {
      ...base,
      browser_specific_settings: {
        gecko: {
          id: 'extension@bitchord.kushagrasingh.in',
          strict_min_version: '128.0',
          data_collection_permissions: { required: ['none'] },
        },
      },
      background: {
        scripts: ['background.js'],
      },
    };
  }

  if (browser === 'webkit') {
    // Dedicated clean MV3 manifest for Search Browser & Safari WebKit.
    // Keeps the MAIN-world page-proxy content script at document_start so the
    // fetch proxy is installed BEFORE the BitChord web player's first home-feed
    // request (otherwise the page renders blank). Replay tracking on WebKit is
    // fixed in the background allowlist instead (trust own content scripts).
    return {
      ...base,
      background: {
        service_worker: 'background.js',
      },
    };
  }

  return {
    ...base,
    externally_connectable: {
      matches: SITE_MATCHES,
    },
    key: devPublicKey,
    background: {
      service_worker: 'background.js',
    },
  };
}

function copyDir(src, dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name);
    const d = path.join(dest, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else fs.copyFileSync(s, d);
  }
}

async function buildTarget(browser, outDirs) {
  const primaryOut = outDirs[0];
  fs.rmSync(primaryOut, { recursive: true, force: true });
  fs.mkdirSync(path.join(primaryOut, 'content-scripts'), { recursive: true });

  await esbuild.build({
    entryPoints: {
      background: path.join(root, 'src/entrypoints/background.ts'),
      popup: path.join(root, 'src/entrypoints/popup/main.ts'),
      replay: path.join(root, 'src/entrypoints/replay/main.ts'),
      tutorial: path.join(root, 'src/entrypoints/tutorial/main.ts'),
      discord: path.join(root, 'src/entrypoints/discord/main.ts'),
      grant: path.join(root, 'src/entrypoints/grant/main.ts'),
      'content-scripts/page-proxy': path.join(root, 'src/entrypoints/page-proxy.content.ts'),
      'content-scripts/relay': path.join(root, 'src/entrypoints/relay.content.ts'),
      'content-scripts/tracker': path.join(root, 'src/entrypoints/tracker.content.ts'),
    },
    outdir: primaryOut,
    bundle: true,
    format: 'iife',
    target: browser === 'firefox' ? ['firefox128'] : browser === 'webkit' ? ['safari17'] : ['chrome116'],
    define: {
      __DISCORD_PRESENCE__: 'true',
      __WEBKIT_BUILD__: browser === 'webkit' ? 'true' : 'false',
    },
    minify: true,
    sourcemap: false,
  });

  // Static HTML + CSS + icons
  copyDir(path.join(root, 'public/icon'), path.join(primaryOut, 'icon'));

  const htmlEntries = [
    ['src/entrypoints/popup/index.html', 'popup.html'],
    ['src/entrypoints/replay/index.html', 'replay.html'],
    ['src/entrypoints/tutorial/index.html', 'tutorial.html'],
    ['src/entrypoints/discord/index.html', 'discord.html'],
    ['src/entrypoints/grant/index.html', 'grant.html'],
  ];
  for (const [srcRel, destName] of htmlEntries) {
    fs.copyFileSync(path.join(root, srcRel), path.join(primaryOut, destName));
  }

  // Write isolated CSS bundles and cache-bust asset hrefs/srcs so WebKit never mixes stale CSS/JS with fresh HTML
  const popupCss = fs.readFileSync(path.join(root, 'src/entrypoints/popup/style.css'), 'utf8');
  const grantCss = fs.readFileSync(path.join(root, 'src/entrypoints/grant/style.css'), 'utf8');
  const replayCss = fs.readFileSync(path.join(root, 'src/entrypoints/replay/style.css'), 'utf8');
  const tutorialCss = fs.readFileSync(path.join(root, 'src/entrypoints/tutorial/style.css'), 'utf8');

  fs.writeFileSync(path.join(primaryOut, 'style.css'), popupCss);
  fs.writeFileSync(path.join(primaryOut, 'popup.css'), popupCss);
  fs.writeFileSync(path.join(primaryOut, 'card.css'), `${popupCss}\n${grantCss}`);
  fs.writeFileSync(path.join(primaryOut, 'replay.css'), replayCss);
  fs.writeFileSync(path.join(primaryOut, 'tutorial.css'), tutorialCss);

  const bust = `${VERSION}-${Date.now().toString(36)}`;
  const assetMap = {
    'popup.html': { css: 'popup.css', js: 'popup.js' },
    'discord.html': { css: 'card.css', js: 'discord.js' },
    'grant.html': { css: 'card.css', js: 'grant.js' },
    'replay.html': { css: 'replay.css', js: 'replay.js' },
    'tutorial.html': { css: 'tutorial.css', js: 'tutorial.js' },
  };
  for (const [htmlFile, { css, js }] of Object.entries(assetMap)) {
    const p = path.join(primaryOut, htmlFile);
    let content = fs.readFileSync(p, 'utf8');
    content = content.replace('href="./style.css"', `href="./${css}?v=${bust}"`);
    content = content.replace(`src="./${js}"`, `src="./${js}?v=${bust}"`);
    fs.writeFileSync(p, content);
  }

  fs.writeFileSync(path.join(primaryOut, 'manifest.json'), JSON.stringify(createManifest(browser), null, 2));

  // Sync to secondary output directories (e.g. user's existing unpacked folders)
  for (const extraDir of outDirs.slice(1)) {
    // Preserve folder path cleanly; replace files while removing stale old assets/chunks
    fs.rmSync(extraDir, { recursive: true, force: true });
    copyDir(primaryOut, extraDir);
  }
}

const localParent = '/Users/amela/Visual Studio Code';
const chromeTargets = [path.join(root, 'dist/chrome')];
const firefoxTargets = [path.join(root, 'dist/firefox')];
const webkitTargets = [path.join(root, 'dist/webkit')];
if (fs.existsSync(localParent)) {
  chromeTargets.push(path.join(localParent, 'bitchord-extension-chrome (0.4.4)'));
  firefoxTargets.push(path.join(localParent, 'bitchord-extension-firefox (0.4.4)'));
  webkitTargets.push(path.join(localParent, `bitchord-extension-webkit (${VERSION})`));
}

await buildTarget('chrome', chromeTargets);
await buildTarget('firefox', firefoxTargets);
await buildTarget('webkit', webkitTargets);

console.log(`Built BitChord extension v${VERSION} for Chrome, Firefox, and WebKit.`);
