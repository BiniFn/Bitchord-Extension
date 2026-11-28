import {
  BRIDGE_CHANNEL,
  BRIDGE_PROTOCOL,
  TRACKER_BRIDGE_CHANNEL,
  type TrackerMainSnapshot,
  type TrackSample,
} from '../shared/protocol.ts';
import { ext } from '../lib/ext.ts';

declare global {
  interface Window {
    __bitchordTrackerLoaded?: boolean;
  }
}

const SAMPLE_MS = 3_000;
const YT_ID_RE = /^[A-Za-z0-9_-]{11}$/;

let mainSnapshot: { data: TrackerMainSnapshot; at: number } | null = null;

function isYouTubeMusicHost(): boolean {
  return location.hostname === 'music.youtube.com';
}

function extractVideoIdFromUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const parsed = new URL(url, location.href);
    const v = parsed.searchParams.get('v');
    if (v && YT_ID_RE.test(v)) return v;
    const match = parsed.pathname.match(/\/vi(?:_webp)?\/([A-Za-z0-9_-]{11})\//);
    if (match?.[1]) return match[1];
  } catch {
    // ignore
  }
  return null;
}

function findPlayingMediaElement(): HTMLMediaElement | null {
  const media = [...document.querySelectorAll('audio, video')] as HTMLMediaElement[];
  for (const el of media) {
    if (!el.paused && !el.ended && el.readyState >= 2) return el;
  }
  return null;
}

function readYouTubeMusicTrack(media: HTMLMediaElement | null): TrackSample | null {
  const bar = document.querySelector('ytmusic-player-bar');
  const ms = navigator.mediaSession?.metadata;

  const titleEl = bar?.querySelector('.title.ytmusic-player-bar, yt-formatted-string.title');
  const title = (titleEl?.textContent?.trim() || ms?.title || mainSnapshot?.data.title || '').trim();
  if (!title) return null;

  let artist = (ms?.artist || mainSnapshot?.data.artist || '').trim();
  let album: string | null = (ms?.album || mainSnapshot?.data.album || '').trim() || null;
  let artistId: string | null = null;
  let albumId: string | null = null;

  const links = [...(bar?.querySelectorAll('.byline a, .subtitle a') ?? [])] as HTMLAnchorElement[];
  const artistNames: string[] = [];
  for (const link of links) {
    const href = link.getAttribute('href') ?? '';
    const txt = link.textContent?.trim() ?? '';
    if (!txt) continue;
    if (href.includes('browse/UC') || href.includes('/channel/UC')) {
      const m = href.match(/(UC[A-Za-z0-9_-]+)/);
      if (m?.[1] && !artistId) artistId = m[1];
      artistNames.push(txt);
    } else if (href.includes('browse/MPREb_')) {
      const m = href.match(/(MPREb_[A-Za-z0-9_-]+)/);
      if (m?.[1] && !albumId) albumId = m[1];
      if (!album) album = txt;
    }
  }
  if (!artist && artistNames.length) artist = artistNames.join(', ');
  if (!artist) {
    const byline = bar?.querySelector('.byline, .subtitle')?.textContent?.trim() ?? '';
    const parts = byline.split(/\s*[•·]\s*/).map((s) => s.trim()).filter(Boolean);
    if (parts[0]) artist = parts[0];
    if (!album && parts[1] && !/^\d{4}$/.test(parts[1]) && !/plays|views/i.test(parts[1])) {
      album = parts[1];
    }
  }

  const artImg = bar?.querySelector('img.image, .thumbnail-image-wrapper img') as HTMLImageElement | null;
  const msArt = ms?.artwork?.at(-1)?.src ?? ms?.artwork?.[0]?.src ?? mainSnapshot?.data.artworkUrl ?? null;
  const rawArt = artImg?.src || msArt || null;
  const artworkUrl = rawArt && (rawArt.startsWith('https://') || rawArt.startsWith('http://')) ? rawArt : null;

  const watchLink = bar?.querySelector('a.ytp-title-link, a[href*="watch?v="]') as HTMLAnchorElement | null;
  const videoId =
    extractVideoIdFromUrl(watchLink?.href) ??
    extractVideoIdFromUrl(location.href) ??
    extractVideoIdFromUrl(rawArt) ??
    `ytm:${title.toLowerCase()}|${artist.toLowerCase()}`;

  const durationMs =
    media && Number.isFinite(media.duration) && media.duration > 0 ? Math.round(media.duration * 1000) : 0;
  const positionMs = media && Number.isFinite(media.currentTime) ? Math.round(media.currentTime * 1000) : 0;

  return {
    id: videoId,
    title,
    artist,
    album,
    albumId,
    artistId,
    artworkUrl,
    durationMs,
    positionMs,
    source: 'youtube-music',
  };
}

function readBitChordWebTrack(media: HTMLMediaElement | null): TrackSample | null {
  const snap = mainSnapshot && Date.now() - mainSnapshot.at < 15_000 ? mainSnapshot.data : null;
  const ms = navigator.mediaSession?.metadata;
  const region = document.querySelector('[role="region"][aria-label="Player"]');

  // Fallback DOM extraction from Lcd title/artist links if mediaSession isn't visible across sandbox
  const lcdButtons = [...(region?.querySelectorAll('a[href^="/"], button') ?? [])].filter(
    (el) => !el.getAttribute('aria-label') && (el.textContent?.trim().length ?? 0) > 0,
  );
  const domTitle = lcdButtons[0]?.textContent?.trim() ?? '';
  const domArtist = lcdButtons.slice(1).map((n) => n.textContent?.trim() ?? '').filter(Boolean).join(', ');

  const title = (snap?.title || ms?.title || domTitle).trim();
  if (!title) return null;

  const artist = (snap?.artist || ms?.artist || domArtist).trim();
  const album = (snap?.album || ms?.album || '').trim() || null;
  const rawArt = snap?.artworkUrl ?? ms?.artwork?.at(-1)?.src ?? ms?.artwork?.[0]?.src ?? null;
  const artworkUrl = rawArt && (rawArt.startsWith('https://') || rawArt.startsWith('http://')) ? rawArt : null;

  const albumLink = region?.querySelector('a[href*="/album/"]') as HTMLAnchorElement | null;
  const artistLink = region?.querySelector('a[href*="/artist/"]') as HTMLAnchorElement | null;
  const albumId = albumLink?.getAttribute('href')?.split('/album/')[1]?.split(/[?#]/)[0] ?? null;
  const artistId = artistLink?.getAttribute('href')?.split('/artist/')[1]?.split(/[?#]/)[0] ?? null;

  const videoId =
    extractVideoIdFromUrl(rawArt) ??
    `web:${title.toLowerCase()}|${artist.toLowerCase()}`;

  const durationMs =
    media && Number.isFinite(media.duration) && media.duration > 0
      ? Math.round(media.duration * 1000)
      : snap?.durationMs ?? 0;
  const positionMs =
    media && Number.isFinite(media.currentTime) ? Math.round(media.currentTime * 1000) : snap?.positionMs ?? 0;

  return {
    id: videoId,
    title,
    artist,
    album,
    albumId,
    artistId,
    artworkUrl,
    durationMs,
    positionMs,
    source: 'bitchord-web',
  };
}

function sendInternal(method: 'replay.sample' | 'replay.stopped', params: Record<string, unknown>): void {
  try {
    void Promise.resolve(
      ext.runtime.sendMessage({
        channel: BRIDGE_CHANNEL,
        protocol: BRIDGE_PROTOCOL,
        direction: 'to-extension',
        id: `tracker-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 5)}`,
        method,
        params,
      }),
    ).catch(() => undefined);
  } catch {
    // Extension context invalidated during reload
  }
}

function isYtmBarPlaying(): boolean {
  const btn = document.querySelector('ytmusic-player-bar #play-pause-button');
  if (!btn) return false;
  const label = `${btn.getAttribute('title') ?? ''} ${btn.getAttribute('aria-label') ?? ''}`.toLowerCase();
  return label.includes('pause');
}

function startTracker(): void {
  if (window.__bitchordTrackerLoaded) return;
  window.__bitchordTrackerLoaded = true;

  let wasPlaying = false;

  const tick = () => {
    const media = findPlayingMediaElement();
    const freshMain = mainSnapshot && Date.now() - mainSnapshot.at < 15_000 ? mainSnapshot.data : null;
    const sessionPlaying = navigator.mediaSession?.playbackState === 'playing';
    const domPauseBtn = Boolean(document.querySelector('[role="region"][aria-label="Player"] button[aria-label="Pause"]'));

    const playing = isYouTubeMusicHost()
      ? Boolean(media) || (sessionPlaying && isYtmBarPlaying()) || isYtmBarPlaying()
      : Boolean(media) || Boolean(freshMain?.playing) || sessionPlaying || domPauseBtn;

    if (!playing) {
      if (wasPlaying) {
        wasPlaying = false;
        sendInternal('replay.stopped', {});
      }
      return;
    }

    const track = isYouTubeMusicHost() ? readYouTubeMusicTrack(media) : readBitChordWebTrack(media);
    if (!track) return;

    wasPlaying = true;
    sendInternal('replay.sample', { track });
  };

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const msg = event.data as TrackerMainSnapshot | null;
    if (!msg || typeof msg !== 'object' || msg.channel !== TRACKER_BRIDGE_CHANNEL) return;
    const prevPlaying = mainSnapshot?.data.playing ?? false;
    const prevTitle = mainSnapshot?.data.title ?? '';
    mainSnapshot = { data: msg, at: Date.now() };
    if (msg.playing !== prevPlaying || (msg.playing && msg.title !== prevTitle)) {
      tick();
    }
  });

  // Trigger poll immediately if background injected tracker mid-song
  window.dispatchEvent(new CustomEvent('bitchord-tracker-poll'));
  setTimeout(tick, 400);

  const timer = setInterval(tick, SAMPLE_MS);
  document.addEventListener('play', tick, true);
  document.addEventListener('pause', tick, true);
  document.addEventListener('ended', tick, true);
  window.addEventListener('pagehide', () => {
    clearInterval(timer);
    if (wasPlaying) sendInternal('replay.stopped', {});
  });
}

startTracker();
