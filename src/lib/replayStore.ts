import type { TrackSample } from '../shared/protocol.ts';
import {
  albumKey,
  cloneBucket,
  emptyBucket,
  formatDateIso,
  formatYearMonth,
  primaryArtist,
  sanitizeArtworkUrl,
  type StoredBucket,
} from './bucketMath.ts';
import { ext } from './ext.ts';

const LOCAL_INDEX_KEY = 'replay.local.months';
const LOCAL_MONTH_PREFIX = 'replay.local.month.';
const NOW_PLAYING_KEY = 'replay.nowPlaying';
const TRACKER_SETTINGS_KEY = 'replay.settings';

const MAX_STEP_MS = 8_000;
const PLAY_FLOOR_MS = 30_000;
const PLAY_CEILING_MS = 4 * 60_000;
const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{11}$/;
const KEEP_MONTHS = 36;
const MAX_TRACKS = 600;
const MAX_NAMES = 400;

export interface TrackerSettings {
  enabled: boolean;
  trackYouTubeMusic: boolean;
  trackBitChordWeb: boolean;
  enrichMetadata: boolean;
}

const DEFAULT_TRACKER_SETTINGS: TrackerSettings = {
  enabled: true,
  trackYouTubeMusic: true,
  trackBitChordWeb: true,
  enrichMetadata: true,
};

export interface ActivePlaybackState {
  track: TrackSample;
  updatedAt: number;
  playing: boolean;
}

interface TrackLinks {
  artistId: string | null;
  albumId: string | null;
  albumName: string | null;
  art: string | null;
}

const linkCache = new Map<string, TrackLinks>();
const linkInFlight = new Set<string>();

interface RecorderSession {
  key: string;
  track?: TrackSample;
  lastSampleAt: number;
  playedThisTrack: number;
  playCounted: boolean;
}

export interface TrackerLogEntry {
  at: number;
  event: string;
  detail: string;
}

export interface TrackerDebugSnapshot {
  sessions: Array<{
    tabId: number;
    key: string;
    title: string;
    source: string;
    playedThisTrack: number;
    playCounted: boolean;
    lastSampleAt: number;
  }>;
  logs: TrackerLogEntry[];
}

const SESSIONS_KEY = 'replay.sessions';
const sessions = new Map<number, RecorderSession>(); // tabId -> session
const trackerLogs: TrackerLogEntry[] = [];
let sessionsHydrated: Promise<void> | null = null;
let openBucket: StoredBucket | null = null;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let writeQueue: Promise<void> = Promise.resolve();
let onReplayChanged: ((summary: { totalMs: number; totalPlays: number }) => void) | null = null;

function pushTrackerLog(event: string, detail: string): void {
  trackerLogs.unshift({ at: Date.now(), event, detail });
  if (trackerLogs.length > 25) trackerLogs.length = 25;
}

export async function getTrackerDebugSnapshot(): Promise<TrackerDebugSnapshot> {
  await ensureSessionsLoaded();
  return {
    sessions: [...sessions.entries()].map(([tabId, s]) => ({
      tabId,
      key: s.key,
      title: s.track?.title ?? s.key,
      source: s.track?.source ?? 'browser',
      playedThisTrack: s.playedThisTrack,
      playCounted: s.playCounted,
      lastSampleAt: s.lastSampleAt,
    })),
    logs: [...trackerLogs],
  };
}

async function ensureSessionsLoaded(): Promise<void> {
  if (!sessionsHydrated) {
    sessionsHydrated = (async () => {
      try {
        const sessionStore = ext.storage.session;
        if (!sessionStore) return;
        const stored = (await sessionStore.get(SESSIONS_KEY))[SESSIONS_KEY] as Record<string, RecorderSession> | undefined;
        if (!stored) return;
        const now = Date.now();
        for (const [k, s] of Object.entries(stored)) {
          if (now - s.lastSampleAt < 5 * 60_000) {
            sessions.set(Number(k), s);
          }
        }
      } catch {
        // storage.session unavailable in test environment
      }
    })();
  }
  return sessionsHydrated;
}

function persistSessions(): void {
  try {
    const sessionStore = ext.storage.session;
    if (!sessionStore) return;
    const obj: Record<string, RecorderSession> = {};
    for (const [k, v] of sessions.entries()) obj[String(k)] = v;
    void sessionStore.set({ [SESSIONS_KEY]: obj }).catch(() => undefined);
  } catch {
    // ignore
  }
}

export function setOnReplayChanged(cb: ((summary: { totalMs: number; totalPlays: number }) => void) | null): void {
  onReplayChanged = cb;
}

export async function getTrackerSettings(): Promise<TrackerSettings> {
  const stored = (await ext.storage.local.get(TRACKER_SETTINGS_KEY))[TRACKER_SETTINGS_KEY] as Partial<TrackerSettings> | undefined;
  return { ...DEFAULT_TRACKER_SETTINGS, ...stored };
}

export async function setTrackerSettings(change: Partial<TrackerSettings>): Promise<TrackerSettings> {
  const next = { ...(await getTrackerSettings()), ...change };
  await ext.storage.local.set({ [TRACKER_SETTINGS_KEY]: next });
  return next;
}

export async function getActivePlayback(): Promise<ActivePlaybackState | null> {
  const stored = (await ext.storage.local.get(NOW_PLAYING_KEY))[NOW_PLAYING_KEY] as ActivePlaybackState | undefined;
  if (!stored) return null;
  if (Date.now() - stored.updatedAt > 30_000) return null;
  return stored;
}

async function setActivePlayback(state: ActivePlaybackState | null): Promise<void> {
  if (!state) {
    await ext.storage.local.remove(NOW_PLAYING_KEY);
  } else {
    await ext.storage.local.set({ [NOW_PLAYING_KEY]: state });
  }
}

async function loadLocalMonthKeys(): Promise<string[]> {
  const stored = (await ext.storage.local.get(LOCAL_INDEX_KEY))[LOCAL_INDEX_KEY] as string[] | undefined;
  return Array.isArray(stored) ? [...stored].sort() : [];
}

async function loadBucket(month: string): Promise<StoredBucket> {
  if (openBucket?.month === month) return openBucket;
  const key = `${LOCAL_MONTH_PREFIX}${month}`;
  const stored = (await ext.storage.local.get(key))[key] as StoredBucket | undefined;
  openBucket = stored ? cloneBucket(stored) : emptyBucket(month);
  return openBucket;
}

function trimBucket(bucket: StoredBucket): void {
  if (bucket.tracks.length > MAX_TRACKS) {
    bucket.tracks.sort((a, b) => b.ms - a.ms);
    bucket.tracks.length = MAX_TRACKS;
  }
  if (bucket.artists.length > MAX_NAMES) {
    bucket.artists.sort((a, b) => b.ms - a.ms);
    bucket.artists.length = MAX_NAMES;
  }
  if (bucket.albums.length > MAX_NAMES) {
    bucket.albums.sort((a, b) => b.ms - a.ms);
    bucket.albums.length = MAX_NAMES;
  }
}

async function persistOpenBucket(): Promise<void> {
  if (!openBucket) return;
  const snapshot = cloneBucket(openBucket);
  trimBucket(snapshot);
  const month = snapshot.month;
  const keys = await loadLocalMonthKeys();
  const nextKeys = [...new Set([...keys, month])].sort();
  const dropped: string[] = [];
  while (nextKeys.length > KEEP_MONTHS) {
    const oldest = nextKeys.shift();
    if (oldest) dropped.push(`${LOCAL_MONTH_PREFIX}${oldest}`);
  }
  await ext.storage.local.set({
    [LOCAL_INDEX_KEY]: nextKeys,
    [`${LOCAL_MONTH_PREFIX}${month}`]: snapshot,
  });
  if (dropped.length) await ext.storage.local.remove(dropped);

  const totalMs = snapshot.tracks.reduce((sum, t) => sum + t.ms, 0);
  const totalPlays = snapshot.tracks.reduce((sum, t) => sum + t.plays, 0);
  onReplayChanged?.({ totalMs, totalPlays });
}

function scheduleFlush(immediate = false): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  if (immediate) {
    writeQueue = writeQueue.then(() => persistOpenBucket()).catch((err) => console.warn('BitChord replay flush:', err));
    return;
  }
  flushTimer = setTimeout(() => {
    flushTimer = null;
    writeQueue = writeQueue.then(() => persistOpenBucket()).catch((err) => console.warn('BitChord replay flush:', err));
  }, 2_000);
}

export async function exportLocalBuckets(): Promise<StoredBucket[]> {
  await writeQueue;
  await persistOpenBucket();
  const keys = await loadLocalMonthKeys();
  if (!keys.length) return [];
  const raw = await ext.storage.local.get(keys.map((k) => `${LOCAL_MONTH_PREFIX}${k}`));
  const out: StoredBucket[] = [];
  for (const k of keys) {
    const b = raw[`${LOCAL_MONTH_PREFIX}${k}`] as StoredBucket | undefined;
    if (b) out.push(cloneBucket(b));
  }
  return out;
}

export async function clearLocalBuckets(): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  openBucket = null;
  sessions.clear();
  persistSessions();
  const keys = await loadLocalMonthKeys();
  await ext.storage.local.remove([LOCAL_INDEX_KEY, ...keys.map((k) => `${LOCAL_MONTH_PREFIX}${k}`)]);
}

/**
 * Replaces the entire stored browser Replay history with the supplied buckets.
 * Used to restore from the persistent page-origin vault after a reinstall.
 */
export async function replaceLocalBuckets(buckets: StoredBucket[]): Promise<void> {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  const clean = (Array.isArray(buckets) ? buckets : [])
    .filter((b) => b && typeof b.month === 'string' && /^\d{4}-\d{2}$/.test(b.month))
    .map(cloneBucket)
    .sort((a, b) => a.month.localeCompare(b.month))
    .slice(-KEEP_MONTHS);

  const prevKeys = await loadLocalMonthKeys();
  const removeKeys = [LOCAL_INDEX_KEY, ...prevKeys.map((k) => `${LOCAL_MONTH_PREFIX}${k}`)];
  if (removeKeys.length) await ext.storage.local.remove(removeKeys);

  const setObj: Record<string, unknown> = {};
  const nextKeys: string[] = [];
  for (const b of clean) {
    trimBucket(b);
    setObj[`${LOCAL_MONTH_PREFIX}${b.month}`] = b;
    nextKeys.push(b.month);
  }
  setObj[LOCAL_INDEX_KEY] = nextKeys;
  openBucket = null;
  await ext.storage.local.set(setObj);

  const totalMs = clean.reduce((sum, b) => sum + b.tracks.reduce((s, t) => s + (t.ms ?? 0), 0), 0);
  const totalPlays = clean.reduce((sum, b) => sum + b.tracks.reduce((s, t) => s + (t.plays ?? 0), 0), 0);
  onReplayChanged?.({ totalMs, totalPlays });
}

function recordIntoBucket(bucket: StoredBucket, track: TrackSample, playedMs: number, countsAsPlay: boolean, nowMs: number): void {
  const at = new Date(nowMs);
  const dayKey = formatDateIso(at);
  const dayNum = String(at.getDate());
  const cleanArt = sanitizeArtworkUrl(track.artworkUrl, track.id);

  let tr = bucket.tracks.find((t) => t.id === track.id);
  if (!tr) {
    tr = {
      id: track.id,
      title: track.title,
      artist: track.artist,
      album: track.album,
      albumId: track.albumId,
      artistId: track.artistId,
      art: cleanArt,
      ms: 0,
      plays: 0,
      last: nowMs,
      days: {},
    };
    bucket.tracks.push(tr);
  }
  tr.ms += playedMs;
  tr.last = nowMs;
  if (!tr.album && track.album) tr.album = track.album;
  if (!tr.albumId && track.albumId) tr.albumId = track.albumId;
  if (!tr.artistId && track.artistId) tr.artistId = track.artistId;
  if (cleanArt && (!tr.art || !/^https?:\/\//i.test(tr.art))) tr.art = cleanArt;
  if (countsAsPlay) tr.plays += 1;
  tr.days[dayKey] = {
    ms: (tr.days[dayKey]?.ms ?? 0) + playedMs,
    plays: (tr.days[dayKey]?.plays ?? 0) + (countsAsPlay ? 1 : 0),
  };

  bucket.trackDays ??= {};
  bucket.trackDays[dayKey] = {
    ms: (bucket.trackDays[dayKey]?.ms ?? 0) + playedMs,
    plays: (bucket.trackDays[dayKey]?.plays ?? 0) + (countsAsPlay ? 1 : 0),
  };

  const lead = primaryArtist(track.artist);
  if (lead) {
    const aKey = lead.toLowerCase();
    let ar = bucket.artists.find((a) => (a.key ?? a.name.toLowerCase()) === aKey);
    if (!ar) {
      ar = {
        name: lead,
        sub: null,
        art: cleanArt,
        id: track.artistId,
        ms: 0,
        plays: 0,
        key: aKey,
        days: {},
      };
      bucket.artists.push(ar);
    }
    ar.ms += playedMs;
    if (countsAsPlay) ar.plays += 1;
    if (!ar.id && track.artistId) ar.id = track.artistId;
    if (cleanArt && (!ar.art || !/^https?:\/\//i.test(ar.art))) ar.art = cleanArt;
    ar.days[dayKey] = {
      ms: (ar.days[dayKey]?.ms ?? 0) + playedMs,
      plays: (ar.days[dayKey]?.plays ?? 0) + (countsAsPlay ? 1 : 0),
    };

    bucket.artistDays ??= {};
    bucket.artistDays[dayKey] = {
      ms: (bucket.artistDays[dayKey]?.ms ?? 0) + playedMs,
      plays: (bucket.artistDays[dayKey]?.plays ?? 0) + (countsAsPlay ? 1 : 0),
    };
  }

  const albumName = track.album?.trim();
  if (albumName) {
    const alKey = albumKey(track.albumId, albumName, track.artist);
    let al = bucket.albums.find((a) => (a.key ?? albumKey(a.id, a.name, a.sub ?? '')) === alKey);
    if (!al) {
      al = {
        name: albumName,
        sub: track.artist,
        art: cleanArt,
        id: track.albumId,
        ms: 0,
        plays: 0,
        key: alKey,
        days: {},
      };
      bucket.albums.push(al);
    }
    al.ms += playedMs;
    if (countsAsPlay) al.plays += 1;
    if (!al.id && track.albumId) al.id = track.albumId;
    if (cleanArt && (!al.art || !/^https?:\/\//i.test(al.art))) al.art = cleanArt;
    al.days[dayKey] = {
      ms: (al.days[dayKey]?.ms ?? 0) + playedMs,
      plays: (al.days[dayKey]?.plays ?? 0) + (countsAsPlay ? 1 : 0),
    };

    bucket.albumDays ??= {};
    bucket.albumDays[dayKey] = {
      ms: (bucket.albumDays[dayKey]?.ms ?? 0) + playedMs,
      plays: (bucket.albumDays[dayKey]?.plays ?? 0) + (countsAsPlay ? 1 : 0),
    };
  }

  const hr = at.getHours();
  bucket.hours[hr] = (bucket.hours[hr] ?? 0) + playedMs;
  bucket.days[dayNum] = (bucket.days[dayNum] ?? 0) + playedMs;
}

function findRuns(root: unknown): Array<{ text?: string; navigationEndpoint?: Record<string, unknown> }> {
  const out: Array<{ text?: string; navigationEndpoint?: Record<string, unknown> }> = [];
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    const rec = node as Record<string, unknown>;
    if (Array.isArray(rec.runs)) {
      for (const r of rec.runs) {
        if (r && typeof r === 'object') out.push(r as { text?: string; navigationEndpoint?: Record<string, unknown> });
      }
    }
    for (const v of Object.values(rec)) visit(v);
  };
  visit(root);
  return out;
}

async function enrichTrack(track: TrackSample): Promise<TrackSample> {
  if (!YOUTUBE_ID_RE.test(track.id)) return track;
  const cached = linkCache.get(track.id);
  if (cached) {
    return {
      ...track,
      artistId: track.artistId ?? cached.artistId,
      albumId: track.albumId ?? cached.albumId,
      album: track.album ?? cached.albumName,
      artworkUrl: track.artworkUrl ?? cached.art,
    };
  }
  if ((!track.album || !track.artistId || !track.albumId) && !linkInFlight.has(track.id)) {
    linkInFlight.add(track.id);
    void fetch('https://music.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        videoId: track.id,
        context: { client: { clientName: 'WEB_REMIX', clientVersion: '1.20251006.03.00', hl: 'en', gl: 'US' } },
      }),
      signal: AbortSignal.timeout(8_000),
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!data) return;
        const runs = findRuns(data);
        let artistId: string | null = null;
        let albumId: string | null = null;
        let albumName: string | null = null;
        for (const r of runs) {
          const ep = r.navigationEndpoint as { browseEndpoint?: { browseId?: string } } | undefined;
          const bId = ep?.browseEndpoint?.browseId;
          if (!bId) continue;
          if (!artistId && bId.startsWith('UC')) artistId = bId;
          if (!albumId && bId.startsWith('MPREb_')) {
            albumId = bId;
            if (r.text) albumName = r.text;
          }
        }
        linkCache.set(track.id, { artistId, albumId, albumName, art: track.artworkUrl });
      })
      .catch(() => undefined)
      .finally(() => linkInFlight.delete(track.id));
  }
  return track;
}

function enqueueTrackStep(track: TrackSample, step: number, countsAsPlay: boolean, atMs: number): void {
  const month = formatYearMonth(new Date(atMs));
  writeQueue = writeQueue
    .then(async () => {
      if (openBucket && openBucket.month !== month) {
        await persistOpenBucket();
        openBucket = null;
      }
      const bucket = await loadBucket(month);
      recordIntoBucket(bucket, track, step, countsAsPlay, atMs);
    })
    .catch((err) => console.warn('BitChord replay record error:', err));
}

function flushPartialSession(prev: RecorderSession, now: number): void {
  if (!prev.track) return;
  const gap = Math.min(Math.max(0, now - prev.lastSampleAt), MAX_STEP_MS);
  if (gap < 500) return;
  prev.playedThisTrack += gap;
  const length = prev.track.durationMs > 0 ? prev.track.durationMs : 0;
  const threshold =
    length > 0 ? Math.max(Math.min(Math.floor(length / 2), PLAY_CEILING_MS), PLAY_FLOOR_MS) : PLAY_FLOOR_MS;
  const countsAsPlay = !prev.playCounted && prev.playedThisTrack >= threshold;
  if (countsAsPlay) prev.playCounted = true;
  enqueueTrackStep(prev.track, gap, countsAsPlay, now);
}

export async function recordSample(tabId: number, rawTrack: TrackSample): Promise<void> {
  const settings = await getTrackerSettings();
  if (!settings.enabled) return;
  if (rawTrack.source === 'youtube-music' && !settings.trackYouTubeMusic) return;
  if (rawTrack.source === 'bitchord-web' && !settings.trackBitChordWeb) return;
  if (!rawTrack.id || !rawTrack.title.trim()) return;

  await ensureSessionsLoaded();
  const track = settings.enrichMetadata ? await enrichTrack(rawTrack) : rawTrack;
  const now = Date.now();
  await setActivePlayback({ track, updatedAt: now, playing: true });

  const sessionKey = `${track.source}:${track.id}`;
  const prev = sessions.get(tabId);
  if (!prev || prev.key !== sessionKey) {
    if (prev && prev.key !== sessionKey) {
      flushPartialSession(prev, now);
      scheduleFlush(true);
    }
    // Anchor clock on first sample of a track (matches ListeningRecorder.kt)
    sessions.set(tabId, { key: sessionKey, track, lastSampleAt: now, playedThisTrack: 0, playCounted: false });
    persistSessions();
    pushTrackerLog('track_start', `${track.title} (${track.source})`);
    return;
  }

  prev.track = track;
  const step = Math.min(Math.max(0, now - prev.lastSampleAt), MAX_STEP_MS);
  prev.lastSampleAt = now;
  if (step <= 0) return;

  prev.playedThisTrack += step;
  const length = track.durationMs > 0 ? track.durationMs : 0;
  const threshold =
    length > 0 ? Math.max(Math.min(Math.floor(length / 2), PLAY_CEILING_MS), PLAY_FLOOR_MS) : PLAY_FLOOR_MS;
  const countsAsPlay = !prev.playCounted && prev.playedThisTrack >= threshold;
  if (countsAsPlay) {
    prev.playCounted = true;
    pushTrackerLog('play_counted', `${track.title} (+1 play after ${Math.round(prev.playedThisTrack / 1000)}s)`);
  } else {
    pushTrackerLog('sample', `${track.title} (+${Math.round(step / 1000)}s, total ${Math.round(prev.playedThisTrack / 1000)}s)`);
  }
  persistSessions();

  enqueueTrackStep(track, step, countsAsPlay, now);
  scheduleFlush(countsAsPlay);
}

export async function recordStopped(tabId: number): Promise<void> {
  await ensureSessionsLoaded();
  const prev = sessions.get(tabId);
  const now = Date.now();
  if (prev) {
    flushPartialSession(prev, now);
    pushTrackerLog('stopped', `${prev.track?.title ?? prev.key} (session saved)`);
  }
  sessions.delete(tabId);
  persistSessions();
  const current = await getActivePlayback();
  if (current) {
    await setActivePlayback({ ...current, updatedAt: now, playing: false });
  }
  scheduleFlush(true);
}
