import {
  BRIDGE_PROTOCOL,
  errorResponse,
  EVENTS_PORT,
  isBridgeRequest,
  okResponse,
  type BridgeErrorCode,
  type BridgeEvent,
  type BridgeRequest,
  type BridgeResponse,
  type Capability,
  type DiscordNowPlaying,
  type DiscordPresenceOptions,
  type HttpRequest,
  type TrackSample,
  type YtFetchParams,
} from '../shared/protocol.ts';
import * as discord from '../lib/discord.ts';
import { ext, IS_FIREFOX, isOwnExtensionSender } from '../lib/ext.ts';
import { grantedOrigins, lyricsFetch, requestOrigins } from '../lib/lyricsFetch.ts';
import {
  buildMergedMobileBackup,
  buildReplaySyncBundle,
  clearMobilePeer,
  getCombinedReplay,
  importMobileBackup,
  updateSyncMeta,
} from '../lib/mobileSync.ts';
import {
  clearLocalBuckets,
  getActivePlayback,
  getTrackerDebugSnapshot,
  getTrackerSettings,
  recordSample,
  recordStopped,
  setOnReplayChanged,
  setTrackerSettings,
  type TrackerSettings,
} from '../lib/replayStore.ts';
import { buildReplayVault, restoreReplayVault } from '../lib/replayVault.ts';
import { ensureRules, installRules } from '../lib/rules.ts';
import * as spotify from '../lib/spotify.ts';
import { authState, invalidateAccounts, isSessionCookie, selectChannel, setConnected } from '../lib/ytAuth.ts';
import { proxyFetch, ytFetch } from '../lib/ytFetch.ts';
import { isAllowedSiteOrigin, isTrackableOrigin, matchPatternsFor, SITE_ORIGINS } from '../site.config.ts';
import type { ReplayPeriod } from '../lib/bucketMath.ts';

const CAPABILITIES: Capability[] = [
  'yt',
  'yt.auth',
  'yt.stats',
  'lyrics',
  'spotify',
  ...(discord.AVAILABLE ? (['discord'] as const) : []),
  'replay',
];

const REPLAY_INTERNAL_METHODS = new Set([
  'replay.sample',
  'replay.stopped',
  'replay.summary',
  'replay.state',
  'replay.rescanTabs',
  'replay.importBackup',
  'replay.exportBackup',
  'replay.exportSyncBundle',
  'replay.clearPeer',
  'replay.clearLocal',
  'replay.updateSettings',
  'replay.updateMeta',
  'replay.readVault',
  'replay.writeVault',
]);

// Cache recent Discord/page track info so BitChord Web tracks without videoId in MediaSession can enrich their ID/album
const recentWebMetadata = new Map<
  string,
  { videoId: string; album: string | null; albumId: string | null; artistId: string | null; artworkUrl: string | null; at: number }
>();

function originOf(sender: chrome.runtime.MessageSender): string | null {
  if (sender.origin && sender.origin !== 'null') return sender.origin;
  const fallbackUrl = sender.url ?? sender.tab?.url;
  try {
    return fallbackUrl ? new URL(fallbackUrl).origin : null;
  } catch {
    return null;
  }
}

function allowed(sender: chrome.runtime.MessageSender, method?: string): boolean {
  if (isOwnExtensionSender(sender)) return true;
  const origin = originOf(sender);
  // Our own content scripts (relay/tracker) always carry our extension id. Trust
  // them even when a WebKit engine fails to populate sender.origin, so Replay
  // sampling and vault sync keep working in Search Browser.
  const ownContentScript = sender.id === ext.runtime.id;
  if (method === 'replay.sample' || method === 'replay.stopped') {
    return ownContentScript || (sender.id === undefined && isTrackableOrigin(origin));
  }
  if (REPLAY_INTERNAL_METHODS.has(method ?? '')) {
    return ownContentScript || isAllowedSiteOrigin(origin);
  }
  return isAllowedSiteOrigin(origin);
}

function failure(id: string, error: unknown): BridgeResponse<never> {
  const known = (error as { code?: string }).code;
  const code: BridgeErrorCode =
    error instanceof spotify.SpotifyAuthError
      ? 'unauthenticated'
      : known === 'forbidden' || known === 'unauthenticated' || known === 'permission'
        ? known
        : error instanceof TypeError
          ? 'network'
          : 'internal';
  return errorResponse(id, code, error instanceof Error ? error.message : String(error));
}

async function handle(request: BridgeRequest, sender: chrome.runtime.MessageSender): Promise<BridgeResponse> {
  if (request.protocol !== BRIDGE_PROTOCOL) {
    return errorResponse(
      request.id,
      'protocol',
      `The page speaks bridge protocol ${request.protocol}; this extension speaks ${BRIDGE_PROTOCOL}. Update whichever is older.`,
    );
  }
  const params = (request.params ?? {}) as Record<string, unknown>;
  try {
    switch (request.method) {
      case 'ping':
        await ensureRules(SITE_ORIGINS).catch(() => undefined);
        return okResponse(request.id, {
          version: ext.runtime.getManifest().version,
          protocol: BRIDGE_PROTOCOL,
          browser: IS_FIREFOX ? 'firefox' : 'chromium',
          capabilities: CAPABILITIES,
        });
      case 'proxy.fetch': {
        await ensureRules(SITE_ORIGINS).catch(() => undefined);
        return okResponse(request.id, await proxyFetch(params as unknown as HttpRequest));
      }
      case 'yt.fetch': {
        await ensureRules(SITE_ORIGINS).catch(() => undefined);
        const res = await ytFetch(params as unknown as YtFetchParams);
        if (typeof params.url === 'string' && res.status === 200 && res.bodyEncoding === 'text') {
          if (params.url.includes('/youtubei/v1/player')) {
            try {
              const parsed = JSON.parse(res.body) as {
                videoDetails?: {
                  videoId?: string;
                  title?: string;
                  author?: string;
                  channelId?: string;
                  thumbnail?: { thumbnails?: Array<{ url?: string }> };
                };
              };
              const vd = parsed.videoDetails;
              if (vd?.videoId && vd?.title) {
                const artist = (vd.author ?? '').replace(/ - Topic$/, '');
                const entry = {
                  videoId: vd.videoId,
                  album: null as string | null,
                  albumId: null as string | null,
                  artistId: vd.channelId?.startsWith('UC') ? vd.channelId : null,
                  artworkUrl: vd.thumbnail?.thumbnails?.at(-1)?.url ?? null,
                  at: Date.now(),
                };
                const existing = recentWebMetadata.get(`${vd.title.toLowerCase()}|${artist.toLowerCase()}`);
                const merged = existing ? { ...existing, ...entry, album: existing.album, albumId: existing.albumId } : entry;
                recentWebMetadata.set(`${vd.title.toLowerCase()}|${artist.toLowerCase()}`, merged);
                recentWebMetadata.set(`title:${vd.title.toLowerCase()}`, merged);
              }
            } catch {
              // ignore non-JSON
            }
          } else if (params.url.includes('/youtubei/v1/next')) {
            try {
              const bodyObj = typeof params.body === 'string' ? (JSON.parse(params.body) as { videoId?: string }) : null;
              const videoId = bodyObj?.videoId;
              if (videoId) {
                const text = res.body;
                const albumMatch = text.match(/"browseId"\s*:\s*"(MPREb_[A-Za-z0-9_-]+)"/);
                const artistMatch = text.match(/"browseId"\s*:\s*"(UC[A-Za-z0-9_-]+)"/);
                for (const [, item] of recentWebMetadata) {
                  if (item.videoId === videoId) {
                    if (albumMatch?.[1]) item.albumId = albumMatch[1];
                    if (artistMatch?.[1]) item.artistId = artistMatch[1];
                  }
                }
              }
            } catch {
              // ignore non-JSON
            }
          }
        }
        return okResponse(request.id, res);
      }
      case 'yt.authState':
        return okResponse(request.id, await authState(params.refresh === true));
      case 'yt.selectChannel': {
        const state = await selectChannel(String(params.channelId ?? ''));
        broadcast({ event: 'yt.authState', data: state });
        return okResponse(request.id, state);
      }
      case 'yt.setConnected': {
        const state = await setConnected(params.connected === true);
        broadcast({ event: 'yt.authState', data: state });
        return okResponse(request.id, state);
      }
      case 'lyrics.fetch':
        return okResponse(request.id, await lyricsFetch(params as unknown as HttpRequest));
      case 'lyrics.permissions':
        return okResponse(request.id, {
          granted: await grantedOrigins((params.origins as string[]) ?? []),
        });
      case 'lyrics.requestPermissions':
        await requestOrigins((params.origins as string[]) ?? []);
        return okResponse(request.id, {});
      case 'spotify.authState':
        if (params.refresh) spotify.invalidateSession();
        return okResponse(request.id, await spotify.authState());
      case 'spotify.setConnected': {
        const state = await spotify.setConnected(params.connected === true);
        broadcast({ event: 'spotify.authState', data: state });
        return okResponse(request.id, state);
      }
      case 'spotify.signIn':
        await ext.tabs.create({ url: 'https://accounts.spotify.com/login?continue=https%3A%2F%2Fopen.spotify.com%2F' });
        return okResponse(request.id, {});
      case 'spotify.playlists':
        return okResponse(request.id, await spotify.playlists(Number(params.offset ?? 0)));
      case 'spotify.tracks':
        return okResponse(request.id, await spotify.tracks(String(params.playlistId ?? ''), Number(params.offset ?? 0)));
      case 'spotify.playlist':
        return okResponse(request.id, await spotify.playlistInfo(String(params.playlistId ?? '')));
      case 'spotify.searchTracks':
        return okResponse(request.id, await spotify.searchTracks(String(params.query ?? '')));
      case 'spotify.canvas':
        return okResponse(request.id, { url: await spotify.canvas(String(params.trackId ?? '')) });
      case 'discord.state':
        return okResponse(request.id, await discord.discordState());
      case 'discord.connect':
        if (!discord.AVAILABLE) return errorResponse(request.id, 'unsupported', 'This build leaves Discord out.');
        await discord.openConnectPage();
        return okResponse(request.id, {});
      case 'discord.disconnect':
        return okResponse(request.id, await discord.disconnect());
      case 'discord.setEnabled':
        return okResponse(request.id, await discord.setEnabled(params.enabled === true));
      case 'discord.presence': {
        const track = (params.track as DiscordNowPlaying | null) ?? null;
        const options = params.options as DiscordPresenceOptions;
        if (track?.videoId && track.title) {
          const metaKey = `${track.title.toLowerCase()}|${track.artist.toLowerCase()}`;
          recentWebMetadata.set(metaKey, {
            videoId: track.videoId,
            album: track.album ?? null,
            albumId: null,
            artistId: null,
            artworkUrl: track.artworkUrl ?? null,
            at: Date.now(),
          });
          recentWebMetadata.set(`title:${track.title.toLowerCase()}`, {
            videoId: track.videoId,
            album: track.album ?? null,
            albumId: null,
            artistId: null,
            artworkUrl: track.artworkUrl ?? null,
            at: Date.now(),
          });
        }
        await discord.setPresence(track, options);
        return okResponse(request.id, {});
      }

      // ---- Replay & Mobile Sync ----
      case 'replay.sample': {
        const raw = params.track as TrackSample;
        const tabId = sender.tab?.id ?? -1;
        const metaKey = `${raw.title.toLowerCase()}|${raw.artist.toLowerCase()}`;
        const cached = recentWebMetadata.get(metaKey) ?? recentWebMetadata.get(`title:${raw.title.toLowerCase()}`);
        const enriched: TrackSample = cached && Date.now() - cached.at < 3_600_000
          ? {
              ...raw,
              id: raw.id.startsWith('web:') ? cached.videoId : raw.id,
              album: raw.album ?? cached.album,
              albumId: raw.albumId ?? cached.albumId,
              artistId: raw.artistId ?? cached.artistId,
              artworkUrl: raw.artworkUrl ?? cached.artworkUrl,
            }
          : raw;
        await recordSample(tabId, enriched);
        return okResponse(request.id, {});
      }
      case 'replay.stopped': {
        const tabId = sender.tab?.id ?? -1;
        await recordStopped(tabId);
        return okResponse(request.id, {});
      }
      case 'replay.rescanTabs': {
        const tabsFound = await injectIntoExistingMusicTabs();
        return okResponse(request.id, { tabsFound });
      }
      case 'replay.state': {
        const [combined, active, settings, openTabsList, trackerDebug] = await Promise.all([
          getCombinedReplay('ALL_TIME', 'combined'),
          getActivePlayback(),
          getTrackerSettings(),
          listOpenMusicTabs(),
          getTrackerDebugSnapshot(),
        ]);
        return okResponse(request.id, {
          combined,
          active,
          settings,
          openMusicTabs: openTabsList.length,
          openTabsList,
          trackerDebug,
        });
      }
      case 'replay.summary': {
        const period = (params.period as ReplayPeriod | undefined) ?? 'ALL_TIME';
        const source = (params.source as 'combined' | 'browser' | 'mobile' | undefined) ?? 'combined';
        const [combined, active, settings, openTabsList, trackerDebug] = await Promise.all([
          getCombinedReplay(period, source),
          getActivePlayback(),
          getTrackerSettings(),
          listOpenMusicTabs(),
          getTrackerDebugSnapshot(),
        ]);
        return okResponse(request.id, {
          combined,
          active,
          settings,
          openMusicTabs: openTabsList.length,
          openTabsList,
          trackerDebug,
        });
      }
      case 'replay.importBackup': {
        const result = await importMobileBackup(String(params.rawText ?? ''), String(params.fileName ?? 'bitchord-backup.json'));
        return okResponse(request.id, result);
      }
      case 'replay.exportBackup': {
        return okResponse(request.id, await buildMergedMobileBackup());
      }
      case 'replay.exportSyncBundle': {
        return okResponse(request.id, await buildReplaySyncBundle());
      }
      case 'replay.clearPeer': {
        await clearMobilePeer();
        return okResponse(request.id, {});
      }
      case 'replay.clearLocal': {
        await clearLocalBuckets();
        return okResponse(request.id, {});
      }
      case 'replay.updateSettings': {
        const updated = await setTrackerSettings(params as Partial<TrackerSettings>);
        return okResponse(request.id, updated);
      }
      case 'replay.updateMeta': {
        const updated = await updateSyncMeta(params as { browserDeviceName?: string; deduplicateMerged?: boolean });
        return okResponse(request.id, updated);
      }
      case 'replay.readVault': {
        const snapshot = await buildReplayVault();
        return okResponse(request.id, snapshot);
      }
      case 'replay.writeVault': {
        const result = await restoreReplayVault(String(params.raw ?? ''));
        if (result.restored) {
          broadcast({ event: 'replay.updated', data: { totalMs: 0, totalPlays: 0 } });
        }
        return okResponse(request.id, result);
      }
      default:
        return errorResponse(request.id, 'unsupported', `${request.method} isn't available in this version of the extension.`);
    }
  } catch (error) {
    return failure(request.id, error);
  }
}

function listener(
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: BridgeResponse) => void,
): boolean {
  if (!isBridgeRequest(message)) return false;
  if (!allowed(sender, message.method)) {
    sendResponse(errorResponse(message.id, 'forbidden', `Origin ${originOf(sender) ?? 'unknown'} isn't allowed.`));
    return false;
  }
  handle(message, sender)
    .catch((error: unknown) => errorResponse(message.id, 'internal', String(error)))
    .then(sendResponse);
  return true;
}

const ports = new Set<chrome.runtime.Port>();

function broadcast(event: BridgeEvent): void {
  for (const port of ports) {
    try {
      port.postMessage(event);
    } catch {
      ports.delete(port);
    }
  }
}

let lastPortTimer: ReturnType<typeof setTimeout> | undefined;

function acceptPort(port: chrome.runtime.Port): void {
  if (port.name !== EVENTS_PORT || !port.sender || !allowed(port.sender)) {
    port.disconnect();
    return;
  }
  ports.add(port);
  port.onDisconnect.addListener(() => {
    ports.delete(port);
    clearTimeout(lastPortTimer);
    if (!ports.size) lastPortTimer = setTimeout(() => !ports.size && discord.allPagesClosed(), 30_000);
  });
}

let cookieTimer: ReturnType<typeof setTimeout> | undefined;
let spotifyCookieTimer: ReturnType<typeof setTimeout> | undefined;
function onCookieChanged({ cookie }: chrome.cookies.CookieChangeInfo): void {
  if (spotify.isSessionCookie(cookie)) {
    spotify.invalidateSession();
    clearTimeout(spotifyCookieTimer);
    spotifyCookieTimer = setTimeout(() => {
      spotify
        .authState()
        .then((data) => broadcast({ event: 'spotify.authState', data }))
        .catch((error: unknown) => console.warn('BitChord: reading the Spotify session failed', error));
    }, 1000);
    return;
  }
  if (!isSessionCookie(cookie)) return;
  invalidateAccounts();
  clearTimeout(cookieTimer);
  cookieTimer = setTimeout(() => {
    authState(true)
      .then((data) => broadcast({ event: 'yt.authState', data }))
      .catch((error: unknown) => console.warn('BitChord: reading the YouTube session failed', error));
  }, 1000);
}

const TRACKER_TAB_URLS = [...matchPatternsFor(SITE_ORIGINS), 'https://music.youtube.com/*'];

interface OpenMusicTabInfo {
  tabId: number;
  title: string;
  url: string;
  site: 'BitChord Web' | 'YouTube Music';
}

async function listOpenMusicTabs(): Promise<OpenMusicTabInfo[]> {
  try {
    const tabs = await ext.tabs?.query({ url: TRACKER_TAB_URLS });
    if (!tabs) return [];
    return tabs
      .filter((t) => t.id != null)
      .map((t) => {
        const url = t.url ?? '';
        const site: 'BitChord Web' | 'YouTube Music' = url.includes('music.youtube.com') ? 'YouTube Music' : 'BitChord Web';
        return { tabId: t.id!, title: t.title ?? url, url, site };
      });
  } catch {
    return [];
  }
}

async function injectIntoExistingMusicTabs(): Promise<number> {
  try {
    const tabs = await ext.tabs?.query({ url: TRACKER_TAB_URLS });
    if (!tabs?.length) return 0;
    for (const tab of tabs) {
      if (tab.id == null) continue;
      let isSite = false;
      try {
        isSite = tab.url ? isAllowedSiteOrigin(new URL(tab.url).origin) : false;
      } catch {
        // ignore
      }
      if (isSite && ext.scripting?.executeScript) {
        await ext.scripting
          .executeScript({
            target: { tabId: tab.id },
            files: ['content-scripts/page-proxy.js'],
            world: 'MAIN',
          })
          .catch(() => undefined);
        await ext.scripting
          .executeScript({
            target: { tabId: tab.id },
            files: ['content-scripts/relay.js'],
          })
          .catch(() => undefined);
      }
      if (ext.scripting?.executeScript) {
        await ext.scripting
          .executeScript({
            target: { tabId: tab.id },
            files: ['content-scripts/tracker.js'],
          })
          .catch(() => undefined);
      }
    }
    return tabs.length;
  } catch {
    return 0;
  }
}

function initBackground(): void {
  const refreshRules = () =>
    installRules(SITE_ORIGINS).catch((error: unknown) => console.error('BitChord: installing rules failed', error));

  ext.runtime.onInstalled.addListener((details) => {
    void refreshRules();
    void injectIntoExistingMusicTabs();
    if (details?.reason === 'install') {
      void ext.tabs?.create({ url: ext.runtime.getURL('/tutorial.html') }).catch(() => undefined);
    }
  });
  ext.runtime.onStartup.addListener(() => {
    void refreshRules();
    void injectIntoExistingMusicTabs();
  });
  void refreshRules();
  void injectIntoExistingMusicTabs();

  ext.runtime.onMessageExternal?.addListener(listener);
  ext.runtime.onConnectExternal?.addListener(acceptPort);

  ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== undefined && sender.id !== ext.runtime.id) return false;
    return listener(message, sender, sendResponse);
  });

  ext.runtime.onConnect.addListener((port) => {
    if (port.sender?.id !== undefined && port.sender.id !== ext.runtime.id) return port.disconnect();
    acceptPort(port);
  });

  ext.cookies.onChanged.addListener(onCookieChanged);

  discord.onDiscordState((data) => broadcast({ event: 'discord.state', data }));
  setOnReplayChanged((summary) => broadcast({ event: 'replay.updated', data: summary }));

  ext.tabs?.onRemoved?.addListener((tabId) => {
    void recordStopped(tabId);
  });

  ext.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !Object.keys(changes).some((key) => key.startsWith('discord.'))) return;
    void discord.discordState().then((data) => broadcast({ event: 'discord.state', data }));
  });
}

initBackground();
