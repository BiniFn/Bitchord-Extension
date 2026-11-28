import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const root = path.resolve(import.meta.dirname, '..');

async function loadTsModule(relPath, extraGlobals = {}) {
  const result = await esbuild.build({
    entryPoints: [path.join(root, relPath)],
    bundle: true,
    write: false,
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    define: { __DISCORD_PRESENCE__: 'true' },
});
  const code = result.outputFiles[0].text;
  const mod = { exports: {} };
  const sandbox = {
    module: mod,
    exports: mod.exports,
    require,
    console,
    crypto: globalThis.crypto,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    Headers,
    Request,
    Response,
    AbortSignal,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    atob,
    btoa,
    navigator: { userAgent: 'Chrome/158.0.0.0', language: 'en-US' },
    ...extraGlobals,
  };
  vm.runInNewContext(code, sandbox);
  return mod.exports;
}

test('Built Chrome and Firefox manifests are valid MV3 and pin exact Chrome ID', () => {
  const chromeManifest = JSON.parse(
    fs.readFileSync('/Users/amela/Visual Studio Code/bitchord-extension-chrome (0.4.4)/manifest.json', 'utf8'),
  );
  const firefoxManifest = JSON.parse(
    fs.readFileSync('/Users/amela/Visual Studio Code/bitchord-extension-firefox (0.4.4)/manifest.json', 'utf8'),
  );
  const webkitManifest = JSON.parse(
    fs.readFileSync(path.join(root, 'dist/webkit/manifest.json'), 'utf8'),
  );

  assert.ok(fs.existsSync('/Users/amela/Visual Studio Code/bitchord-extension-chrome (0.4.4)/tutorial.html'));
  assert.ok(fs.existsSync('/Users/amela/Visual Studio Code/bitchord-extension-firefox (0.4.4)/tutorial.html'));
  assert.ok(fs.existsSync(path.join(root, 'dist/webkit/tutorial.html')));

  // WebKit dedicated manifest omits Chrome-only keys while preserving MAIN-world page-proxy
  assert.equal(webkitManifest.manifest_version, 3);
  assert.equal(webkitManifest.background.service_worker, 'background.js');
  assert.equal(webkitManifest.key, undefined);
  assert.equal(webkitManifest.externally_connectable, undefined);
  // WebKit drops the MAIN-world content script (relay injects page-proxy.js instead)
  // but keeps the isolated relay + tracker and the web-accessible page-proxy resource.
  assert.ok(!webkitManifest.content_scripts.some((cs) => cs.world === 'MAIN'));
  assert.ok(webkitManifest.content_scripts.some((cs) => cs.js.includes('content-scripts/relay.js')));
  assert.ok(webkitManifest.content_scripts.some((cs) => cs.js.includes('content-scripts/tracker.js')));
  assert.ok(
    webkitManifest.web_accessible_resources.some((war) =>
      war.resources.some((r) => r.includes('content-scripts/page-proxy.js')),
    ),
  );

  const replayHtml = fs.readFileSync('/Users/amela/Visual Studio Code/bitchord-extension-chrome (0.4.4)/replay.html', 'utf8');
  assert.match(replayHtml, /replay\.css\?v=/);
  assert.match(replayHtml, /replay\.js\?v=/);
  assert.match(replayHtml, /put-sync-btn/);

  // Chrome must use service_worker, NOT background.scripts
  assert.equal(chromeManifest.manifest_version, 3);
  assert.equal(chromeManifest.background.service_worker, 'background.js');
  assert.equal(chromeManifest.background.scripts, undefined);
  assert.ok(chromeManifest.externally_connectable.matches.includes('https://bitchord-8bw.pages.dev/*'));
  assert.ok(chromeManifest.content_scripts.some((cs) => cs.js.includes('content-scripts/relay.js')));
  assert.ok(chromeManifest.content_scripts.some((cs) => cs.js.includes('content-scripts/page-proxy.js') && cs.world === 'MAIN'));
  assert.ok(chromeManifest.content_scripts.some((cs) => cs.js.includes('content-scripts/tracker.js')));

  // Verify Chrome key produces exact pkddffeebcmhhanjcigilehaeonkkfih
  const der = Buffer.from(chromeManifest.key, 'base64');
  const hex = crypto.createHash('sha256').update(der).digest('hex').slice(0, 32);
  const extId = [...hex].map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');
  assert.equal(extId, 'pkddffeebcmhhanjcigilehaeonkkfih');

  // Firefox must use background.scripts and gecko settings
  assert.equal(firefoxManifest.manifest_version, 3);
  assert.deepEqual(firefoxManifest.background.scripts, ['background.js']);
  assert.equal(firefoxManifest.background.service_worker, undefined);
  assert.equal(firefoxManifest.browser_specific_settings.gecko.id, 'extension@bitchord.kushagrasingh.in');
  assert.ok(firefoxManifest.content_scripts.some((cs) => cs.js.includes('content-scripts/relay.js')));
  assert.ok(firefoxManifest.content_scripts.some((cs) => cs.js.includes('content-scripts/page-proxy.js') && cs.world === 'MAIN'));
  assert.ok(firefoxManifest.content_scripts.some((cs) => cs.js.includes('content-scripts/tracker.js')));
  });

test('BucketMath primaryArtist, plusBucket, minusBucket, and computeSummary match mobile logic', async () => {
  const bm = await loadTsModule('src/lib/bucketMath.ts');

  assert.equal(bm.primaryArtist('Ado'), 'Ado');
  assert.equal(bm.primaryArtist('Cheema Y & Gur Sidhu'), 'Cheema Y');
  assert.equal(bm.primaryArtist('Artist A feat. Artist B'), 'Artist A');
  assert.equal(bm.primaryArtist('Florence and the Machine'), 'Florence and the Machine');

  const b1 = bm.emptyBucket('2026-11');
  b1.tracks.push({
    id: 'vid12345678',
    title: 'Raven Sky',
    artist: 'Ado',
    album: 'Single',
    albumId: 'MPREb_1',
    artistId: 'UC_1',
    art: 'https://example.com/1.jpg',
    ms: 180000,
    plays: 2,
    last: 1000,
    days: { '2026-11-28': { ms: 180000, plays: 2 } },
});
  b1.artists.push({
    name: 'Ado',
    sub: null,
    art: null,
    id: 'UC_1',
    ms: 180000,
    plays: 2,
    key: 'ado',
    days: { '2026-11-28': { ms: 180000, plays: 2 } },
});
  b1.hours[14] = 180000;
  b1.days['28'] = 180000;

  const b2 = bm.emptyBucket('2026-11');
  b2.tracks.push({
    id: 'vid12345678',
    title: 'Raven Sky',
    artist: 'Ado',
    album: 'Single',
    albumId: 'MPREb_1',
    artistId: 'UC_1',
    art: null,
    ms: 60000,
    plays: 1,
    last: 2000,
    days: { '2026-11-28': { ms: 60000, plays: 1 } },
});
  b2.artists.push({
    name: 'Ado',
    sub: null,
    art: null,
    id: 'UC_1',
    ms: 60000,
    plays: 1,
    key: 'ado',
    days: { '2026-11-28': { ms: 60000, plays: 1 } },
});
  b2.hours[15] = 60000;
  b2.days['28'] = 60000;

  const summed = bm.plusBucket(b1, b2);
  assert.equal(summed.tracks[0].ms, 240000);
  assert.equal(summed.tracks[0].plays, 3);
  assert.equal(summed.days['28'], 240000);

  const diff = bm.minusBucket(summed, b2);
  assert.equal(diff.tracks[0].ms, 180000);
  assert.equal(diff.tracks[0].plays, 2);

  assert.equal(bm.bucketSupersetOf([summed], [b2]), true);
  assert.equal(bm.bucketSupersetOf([b2], [summed]), false);

  const summary = bm.computeSummary([summed], 'THIS_MONTH', new Date(2026, 10, 28));
  assert.equal(summary.totalMs, 240000);
  assert.equal(summary.totalPlays, 3);
  assert.equal(summary.songs[0].title, 'Raven Sky');
  assert.equal(summary.artists[0].title, 'Ado');
  assert.equal(summary.busiestDay, '2026-11-28');
  });

test('Mobile backup import, merge, and round-trip deduplication preserve mobile settings and prevent double counting', async () => {
  const storage = {};
  const mockChrome = {
    runtime: {
      id: 'pkddffeebcmhhanjcigilehaeonkkfih',
      getManifest: () => ({ version: '0.5.0' }),
    },
    storage: {
      local: {
        get: async (keys) => {
          if (typeof keys === 'string') return { [keys]: storage[keys] };
          const out = {};
          for (const k of keys) out[k] = storage[k];
          return out;
        },
        set: async (obj) => Object.assign(storage, obj),
        remove: async (keys) => {
          for (const k of Array.isArray(keys) ? keys : [keys]) delete storage[k];
        },
      },
    },
  };

  const sync = await loadTsModule('src/lib/mobileSync.ts', { chrome: mockChrome   });
  const store = await loadTsModule('src/lib/replayStore.ts', { chrome: mockChrome   });
  const bm = await loadTsModule('src/lib/bucketMath.ts');

  // Seed browser local bucket with 1 song (2 min, 1 play)
  const browserBucket = bm.emptyBucket('2026-11');
  browserBucket.tracks.push({
    id: 'webTrack001',
    title: 'Web Song',
    artist: 'Web Artist',
    album: null,
    albumId: null,
    artistId: null,
    art: null,
    ms: 120000,
    plays: 1,
    last: 1000,
    days: { '2026-11-28': { ms: 120000, plays: 1 } },
});
  browserBucket.artists.push({
    name: 'Web Artist',
    sub: null,
    art: null,
    id: null,
    ms: 120000,
    plays: 1,
    key: 'web artist',
    days: { '2026-11-28': { ms: 120000, plays: 1 } },
});
  browserBucket.days['28'] = 120000;
  storage['replay.local.months'] = ['2026-11'];
  storage['replay.local.month.2026-11'] = browserBucket;

  // Phone backup Day 1: 1 phone song (3 min, 2 plays) + mobile setting
  const phoneBackupDay1 = {
    app: 'bitchord',
    version: 1,
    versionName: '1.9.2',
    exportedAt: '2026-11-28T10:00:00Z',
    settings: { theme_mode: { type: 'string', value: 'dark' } },
    listening: [
      {
        ...bm.emptyBucket('2026-11'),
        tracks: [
          {
            id: 'phoneTrack1',
            title: 'Raven Sky',
            artist: 'Ado',
            album: null,
            albumId: null,
            artistId: null,
            art: null,
            ms: 180000,
            plays: 2,
            last: 900,
            days: { '2026-11-28': { ms: 180000, plays: 2 } },
          },
        ],
        artists: [
          {
            name: 'Ado',
            sub: null,
            art: null,
            id: null,
            ms: 180000,
            plays: 2,
            key: 'ado',
            days: { '2026-11-28': { ms: 180000, plays: 2 } },
          },
        ],
        days: { '28': 180000 },
      },
    ],
  };

  await sync.importMobileBackup(JSON.stringify(phoneBackupDay1), 'day1.json');
  const combined1 = await sync.getCombinedReplay('ALL_TIME', 'combined');
  assert.equal(combined1.summary.totalMs, 300000);
  assert.equal(combined1.summary.totalPlays, 3);

  // Export merged backup -> phone imports this (300000 ms, 3 plays)
  const mergedExport = await sync.buildMergedMobileBackup();
  assert.equal(mergedExport.backup.app, 'bitchord');
  assert.equal(JSON.stringify(mergedExport.backup.settings), JSON.stringify({ theme_mode: { type: 'string', value: 'dark' } }));
  assert.equal(mergedExport.backup.listening[0].tracks.length, 2);

  // Day 2: Phone played +1 min on Raven Sky (now 240000ms) while still holding Web Song (120000ms)
  const phoneBackupDay2 = JSON.parse(mergedExport.json);
  phoneBackupDay2.listening[0].tracks[0].ms += 60000;
  phoneBackupDay2.listening[0].tracks[0].plays += 1;

  const imp2 = await sync.importMobileBackup(JSON.stringify(phoneBackupDay2), 'day2.json');
  assert.equal(imp2.autoDetectedPreviousMerge, true);

  const combined2 = await sync.getCombinedReplay('ALL_TIME', 'combined');
  // Should be 240000 (phone) + 120000 (browser) = 360000ms, NOT 480000ms!
  assert.equal(combined2.summary.totalMs, 360000);
  assert.equal(combined2.summary.totalPlays, 4);
  assert.equal(combined2.subtractedPreviousMerge, true);
  assert.ok(store);
  });

test('Background handles popup & bitchord-8bw.pages.dev ping, yt.authState cookie lookup, and replay sampling', async () => {
  const storage = {};
  const listeners = {};
  const cookiesList = [
    { name: 'SAPISID', value: 'test_sapisid_value', domain: '.youtube.com' },
    { name: '__Secure-3PAPISID', value: 'test_3papisid_value', domain: '.youtube.com' },
  ];
  const mockChrome = {
    runtime: {
      id: 'pkddffeebcmhhanjcigilehaeonkkfih',
      getURL: (p) => `chrome-extension://pkddffeebcmhhanjcigilehaeonkkfih${p}`,
      getManifest: () => ({ version: '0.5.0' }),
      onInstalled: { addListener: (fn) => { listeners.onInstalled = fn; } },
      onStartup: { addListener: (fn) => { listeners.onStartup = fn; } },
      onMessageExternal: { addListener: (fn) => { listeners.onMessageExternal = fn; } },
      onConnectExternal: { addListener: (fn) => { listeners.onConnectExternal = fn; } },
      onMessage: { addListener: (fn) => { listeners.onMessage = fn; } },
      onConnect: { addListener: (fn) => { listeners.onConnect = fn; } },
    },
    cookies: {
      onChanged: { addListener: () => {} },
      get: async ({ name }) => cookiesList.find((c) => c.name === name) ?? null,
      getAll: async ({ name }) => cookiesList.filter((c) => c.name === name),
      getAllCookieStores: async () => [{ id: '0' }],
    },
    storage: {
      local: {
        get: async (keys) => {
          if (typeof keys === 'string') return { [keys]: storage[keys] };
          const out = {};
          for (const k of keys) out[k] = storage[k];
          return out;
        },
        set: async (obj) => Object.assign(storage, obj),
        remove: async (keys) => {
          for (const k of Array.isArray(keys) ? keys : [keys]) delete storage[k];
        },
        onChanged: { addListener: () => {} },
      },
      onChanged: { addListener: () => {} },
    },
    declarativeNetRequest: {
      updateDynamicRules: async () => {},
      updateSessionRules: async () => {},
    },
    tabs: {
      onRemoved: { addListener: () => {} },
    },
  };

  let authHeadersSeen = null;
  const mockFetch = async (url, init) => {
    if (String(url).includes('account_menu')) {
      authHeadersSeen = init.headers.get('Authorization');
      if (init.headers.get('X-Goog-AuthUser') === '0') {
        return new Response(
          JSON.stringify({
            actions: [
              {
                openPopupAction: {
                  popup: {
                    multiPageMenuRenderer: {
                      header: {
                        activeAccountHeaderRenderer: {
                          accountName: { runs: [{ text: 'Binifn' }] },
                          email: { runs: [{ text: 'binifn@example.com' }] },
                        },
                      },
                    },
                  },
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 403   });
    }
    if (String(url).includes('accounts_list')) {
      return new Response('{}', { status: 200, headers: { 'content-type': 'application/json' }   });
    }
    return new Response('<html>"SESSION_INDEX":"0"</html>', { status: 200   });
  };

  await loadTsModule('src/entrypoints/background.ts', {
    chrome: mockChrome,
    fetch: mockFetch,
});

  const call = (fn, req, sender) =>
    new Promise((resolve) => {
      const keepOpen = fn(req, sender, resolve);
      assert.equal(keepOpen, true);
  });

  // 1. External ping from bitchord-8bw.pages.dev
  const pingRes = await call(
    listeners.onMessageExternal,
    { channel: 'bitchord-bridge', protocol: 1, direction: 'to-extension', id: 'p1', method: 'ping', params: {} },
    { origin: 'https://bitchord-8bw.pages.dev', url: 'https://bitchord-8bw.pages.dev/home' },
  );
  assert.equal(pingRes.ok, true);
  assert.equal(pingRes.result.version, '0.5.0');
  assert.ok(pingRes.result.capabilities.includes('replay'));

  // 2. Relay ping via onMessage from bitchord-8bw.pages.dev
  const relayPingRes = await call(
    listeners.onMessage,
    { channel: 'bitchord-bridge', protocol: 1, direction: 'to-extension', id: 'p2', method: 'ping', params: {} },
    { id: 'pkddffeebcmhhanjcigilehaeonkkfih', origin: 'https://bitchord-8bw.pages.dev', url: 'https://bitchord-8bw.pages.dev/home' },
  );
  assert.equal(relayPingRes.ok, true);

  // 3. Popup yt.authState (note even with chrome-extension:// URL.origin returning 'null' in Node, isOwnExtensionSender allows it!)
  const ytRes = await call(
    listeners.onMessage,
    { channel: 'bitchord-bridge', protocol: 1, direction: 'to-extension', id: 'p3', method: 'yt.authState', params: {} },
    { id: 'pkddffeebcmhhanjcigilehaeonkkfih', origin: 'chrome-extension://pkddffeebcmhhanjcigilehaeonkkfih', url: 'chrome-extension://pkddffeebcmhhanjcigilehaeonkkfih/popup.html' },
  );
  assert.equal(ytRes.ok, true);
  assert.equal(ytRes.result.signedIn, true);
  assert.equal(ytRes.result.active.name, 'Binifn');
  assert.ok(authHeadersSeen.includes('SAPISIDHASH '));
  assert.ok(authHeadersSeen.includes('SAPISID3PHASH '));

  // 4. Replay sampling from YouTube Music tab
  const sample1 = await call(
    listeners.onMessage,
    {
      channel: 'bitchord-bridge',
      protocol: 1,
      direction: 'to-extension',
      id: 's1',
      method: 'replay.sample',
      params: {
        track: {
          id: 'dQw4w9WgXcQ',
          title: 'Raven Sky',
          artist: 'Ado',
          album: 'Single',
          albumId: 'MPREb_abc',
          artistId: 'UC_abc',
          artworkUrl: 'https://example.com/art.jpg',
          durationMs: 180000,
          positionMs: 5000,
          source: 'youtube-music',
        },
      },
    },
    { id: 'pkddffeebcmhhanjcigilehaeonkkfih', origin: 'https://music.youtube.com', url: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ', tab: { id: 42 } },
  );
  assert.equal(sample1.ok, true);

  // 5. Forbidden origin rejected
  let forbiddenResp = null;
  listeners.onMessageExternal(
    { channel: 'bitchord-bridge', protocol: 1, direction: 'to-extension', id: 'p4', method: 'ping', params: {} },
    { origin: 'https://evil.example.com', url: 'https://evil.example.com/' },
    (r) => {
      forbiddenResp = r;
    },
  );
  assert.equal(forbiddenResp.ok, false);
  assert.equal(forbiddenResp.error.code, 'forbidden');

  // 6. Test proxy.fetch via background + sender without explicit sender.origin (using tab.url fallback for WebKit)
  const proxyRes = await call(
    listeners.onMessage,
    {
      channel: 'bitchord-bridge',
      protocol: 1,
      direction: 'to-extension',
      id: 'px1',
      method: 'proxy.fetch',
      params: { url: 'https://www.youtube.com/sw.js_data', method: 'GET' },
    },
    { tab: { id: 99, url: 'https://bitchord-8bw.pages.dev/home' } },
  );
  assert.equal(proxyRes.ok, true);
  assert.equal(proxyRes.result.status, 200);

  // 7. Replay summary includes openTabsList & trackerDebug
  const summaryRes = await call(
    listeners.onMessage,
    {
      channel: 'bitchord-bridge',
      protocol: 1,
      direction: 'to-extension',
      id: 'sum1',
      method: 'replay.summary',
      params: { period: 'ALL_TIME', source: 'combined' },
    },
    {
      id: 'pkddffeebcmhhanjcigilehaeonkkfih',
      origin: 'chrome-extension://pkddffeebcmhhanjcigilehaeonkkfih',
      url: 'chrome-extension://pkddffeebcmhhanjcigilehaeonkkfih/replay.html',
    },
  );
  assert.equal(summaryRes.ok, true);
  assert.ok(Array.isArray(summaryRes.result.openTabsList));
  assert.ok(Array.isArray(summaryRes.result.trackerDebug?.logs));
  });

test('Replay vault mirrors history and restores after reinstall without double counting', async () => {
  const storage = {};
  const mockChrome = {
    runtime: { id: 'pkddffeebcmhhanjcigilehaeonkkfih', getManifest: () => ({ version: '0.5.3' }) },
    storage: {
      local: {
        get: async (keys) => {
          if (typeof keys === 'string') return { [keys]: storage[keys] };
          const out = {};
          for (const k of keys) out[k] = storage[k];
          return out;
        },
        set: async (obj) => Object.assign(storage, obj),
        remove: async (keys) => {
          for (const k of Array.isArray(keys) ? keys : [keys]) delete storage[k];
        },
      },
    },
  };

  const vault = await loadTsModule('src/lib/replayVault.ts', { chrome: mockChrome });
  const bm = await loadTsModule('src/lib/bucketMath.ts');

  // Empty extension has no data to mirror.
  const empty = await vault.buildReplayVault();
  assert.equal(empty.hasData, false);

  // Seed one browser month bucket directly into extension storage.
  const b = bm.emptyBucket('2026-11');
  b.tracks.push({
    id: 'vid12345678',
    title: 'Vault Song',
    artist: 'Ado',
    album: null,
    albumId: null,
    artistId: null,
    art: null,
    ms: 120000,
    plays: 1,
    last: 1000,
    days: { '2026-11-28': { ms: 120000, plays: 1 } },
  });
  b.days['28'] = 120000;
  storage['replay.local.months'] = ['2026-11'];
  storage['replay.local.month.2026-11'] = b;

  const snap = await vault.buildReplayVault();
  assert.equal(snap.hasData, true);
  const parsed = JSON.parse(snap.json);
  assert.equal(parsed.buckets.length, 1);
  assert.equal(parsed.buckets[0].tracks[0].title, 'Vault Song');

  // Simulate extension removal: wipe extension storage (origin vault json survives).
  for (const k of Object.keys(storage)) delete storage[k];
  assert.equal((await vault.buildReplayVault()).hasData, false);

  // Restore from the saved snapshot.
  const res = await vault.restoreReplayVault(snap.json);
  assert.equal(res.restored, true);
  assert.equal(res.months, 1);
  const restored = await vault.buildReplayVault();
  assert.equal(JSON.parse(restored.json).buckets[0].tracks[0].ms, 120000);

  // Restoring again must not clobber or double-count existing data.
  const res2 = await vault.restoreReplayVault(snap.json);
  assert.equal(res2.restored, false);
  assert.equal(res2.reason, 'existing-data');

  // Malformed input is rejected safely.
  const bad = await vault.restoreReplayVault('not json');
  assert.equal(bad.restored, false);
  assert.equal(bad.reason, 'invalid-json');
});

test('sanitizeArtworkUrl blocks local Android file:// URIs and computeSummary returns streaks & habits', async () => {
  const bm = await loadTsModule('src/lib/bucketMath.ts');

  assert.equal(
    bm.sanitizeArtworkUrl('file:///data/user/0/com.music.bitchord/files/download-artwork/abc.jpg', 'dQw4w9WgXcQ'),
    'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
  );
  assert.equal(
    bm.sanitizeArtworkUrl('file:///data/user/0/com.music.bitchord/files/download-artwork/abc.jpg', 'web:local'),
    null,
  );
  assert.equal(bm.sanitizeArtworkUrl('https://lh3.googleusercontent.com/cover.jpg', 'dQw4w9WgXcQ'), 'https://lh3.googleusercontent.com/cover.jpg');

  const b = bm.emptyBucket('2026-11');
  b.tracks.push({
    id: 'dQw4w9WgXcQ',
    title: 'Never Gonna Give You Up',
    artist: 'Rick Astley',
    album: 'Whenever You Need Somebody',
    albumId: null,
    artistId: null,
    art: 'file:///data/user/0/com.music.bitchord/files/download-artwork/local.jpg',
    ms: 300_000,
    plays: 2,
    last: 5000,
    days: {
      '2026-11-26': { ms: 100_000, plays: 1 },
      '2026-11-27': { ms: 120_000, plays: 1 },
      '2026-11-28': { ms: 80_000, plays: 0 },
    },
});
  b.artists.push({
    name: 'Rick Astley',
    sub: null,
    art: 'file:///data/user/0/local.jpg',
    id: null,
    ms: 300_000,
    plays: 2,
    key: 'rick astley',
    days: {},
});
  b.days['26'] = 100_000;
  b.days['27'] = 120_000;
  b.days['28'] = 80_000;
  b.hours[21] = 220_000;

  const summary = bm.computeSummary([b], 'THIS_MONTH', new Date(2026, 10, 28));
  assert.equal(summary.songs[0].art, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
  assert.equal(summary.artists[0].artworkUrl, 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg');
  assert.equal(summary.activeDays, 3);
  assert.equal(summary.longestStreakDays, 3);
  assert.equal(summary.currentStreakDays, 3);
  assert.equal(summary.peakHour, 21);
  assert.equal(summary.busiestDay, '2026-11-27');
  assert.equal(summary.busiestDaySong?.title, 'Never Gonna Give You Up');
  assert.ok(summary.weekdayMs.some((v) => v > 0));
  });

test('proxyFetch enforces YouTube/GoogleVideo allowlist, omits credentials, and rules tolerate WebKit rejections', async () => {
  const seenFetches = [];
  const mockChrome = {
    runtime: { id: 'pkddffeebcmhhanjcigilehaeonkkfih' },
    declarativeNetRequest: {
      updateDynamicRules: async ({ addRules }) => {
        // Simulate WebKit rejecting X-Origin or responseHeaders
        if (addRules.some((r) => r.action.requestHeaders?.some((h) => h.header === 'X-Origin'))) {
          throw new Error('WebKit rejected X-Origin');
        }
      },
      updateSessionRules: async ({ addRules }) => {
        if (addRules.some((r) => Array.isArray(r.condition.tabIds))) {
          throw new Error('WebKit rejected tabIds: -1');
        }
      },
    },
  };

  const mockFetch = async (url, init) => {
    seenFetches.push({ url: String(url), init   });
    if (String(url).includes('googlevideo.com')) {
      return new Response(new Uint8Array([1, 2, 3, 4]), {
        status: 200,
        headers: { 'content-type': 'audio/mp4' },
    });
    }
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
  });
  };

  const rulesMod = await loadTsModule('src/lib/rules.ts', { chrome: mockChrome   });
  await rulesMod.installRules(['https://bitchord-8bw.pages.dev']);
  await rulesMod.installExtensionFetchRule();

  const ytFetchMod = await loadTsModule('src/lib/ytFetch.ts', {
    chrome: mockChrome,
    fetch: mockFetch,
});

  assert.equal(ytFetchMod.isProxyTargetAllowed('https://www.youtube.com/sw.js_data'), true);
  assert.equal(ytFetchMod.isProxyTargetAllowed('https://rr3---sn-4g5e6ns7.googlevideo.com/videoplayback'), true);
  assert.equal(ytFetchMod.isProxyTargetAllowed('https://evil.example.com/steal'), false);

  const jsonRes = await ytFetchMod.proxyFetch({
    url: 'https://www.youtube.com/sw.js_data',
    method: 'GET',
    headers: { Cookie: 'SAPISID=secret', Authorization: 'Bearer nope', Accept: '*/*' },
});
  assert.equal(jsonRes.status, 200);
  assert.equal(jsonRes.bodyEncoding, 'text');
  assert.equal(seenFetches[0].init.credentials, 'omit');
  assert.equal(seenFetches[0].init.headers.Cookie, undefined);
  assert.equal(seenFetches[0].init.headers.Authorization, undefined);

  const mediaRes = await ytFetchMod.proxyFetch({
    url: 'https://rr1---sn.googlevideo.com/videoplayback?c=VISIONOS',
    method: 'GET',
});
  assert.equal(mediaRes.status, 200);
  assert.equal(mediaRes.bodyEncoding, 'base64');
  assert.equal(seenFetches[1].init.referrerPolicy, 'no-referrer');

  await assert.rejects(() => ytFetchMod.proxyFetch({ url: 'https://evil.example.com/' }), { code: 'forbidden' });

  // Home browse normalizer drops unsupported ItemSection banners on FEmusic_home without losing carousels
  const rawHomeJson = JSON.stringify({
    contents: {
      singleColumnBrowseResultsRenderer: {
        tabs: [
          {
            tabRenderer: {
              endpoint: { browseEndpoint: { browseId: 'FEmusic_home' } },
              content: {
                sectionListRenderer: {
                  contents: [
                    { itemSectionRenderer: { contents: [{ messageRenderer: { text: { runs: [{ text: 'Banner' }] } } }] } },
                    { itemSectionRenderer: { contents: [{ musicCarouselShelfRenderer: { header: { title: 'Hoisted' } } }] } },
                    { musicCarouselShelfRenderer: { header: { title: 'Main Shelf' } } },
                  ],
                },
              },
            },
          },
        ],
      },
    },
  });
  const sanitized = JSON.parse(ytFetchMod.sanitizeHomeBrowseJson(rawHomeJson, JSON.stringify({ browseId: 'FEmusic_home' })));
  const shelves = sanitized.contents.singleColumnBrowseResultsRenderer.tabs[0].tabRenderer.content.sectionListRenderer.contents;
  assert.equal(shelves.length, 2);
  assert.equal(shelves[0].musicCarouselShelfRenderer.header.title, 'Hoisted');
  assert.equal(shelves[1].musicCarouselShelfRenderer.header.title, 'Main Shelf');
});
