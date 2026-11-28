export interface DayStats {
  ms: number;
  plays: number;
}

export interface TrackEntry {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  albumId: string | null;
  artistId: string | null;
  art: string | null;
  ms: number;
  plays: number;
  last: number;
  days: Record<string, DayStats>;
}

export interface NameEntry {
  name: string;
  sub: string | null;
  art: string | null;
  id: string | null;
  ms: number;
  plays: number;
  key: string | null;
  days: Record<string, DayStats>;
}

export interface StoredBucket {
  version: number;
  month: string;
  tracks: TrackEntry[];
  artists: NameEntry[];
  albums: NameEntry[];
  hours: number[];
  days: Record<string, number>;
  trackDays?: Record<string, DayStats> | null;
  artistDays?: Record<string, DayStats> | null;
  albumDays?: Record<string, DayStats> | null;
}

export type ReplayPeriod = 'THIS_WEEK' | 'THIS_MONTH' | 'THIS_YEAR' | 'ALL_TIME';

export interface RankedSong {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  albumId: string | null;
  artistId: string | null;
  art: string | null;
  ms: number;
  plays: number;
}

export interface RankedEntry {
  title: string;
  subtitle: string | null;
  artworkUrl: string | null;
  browseId: string | null;
  ms: number;
  plays: number;
}

export interface MonthTotal {
  month: string;
  ms: number;
  plays: number;
}

export interface ReplaySummary {
  period: ReplayPeriod;
  label: string;
  totalMs: number;
  totalPlays: number;
  songs: RankedSong[];
  artists: RankedEntry[];
  albums: RankedEntry[];
  hourOfDay: number[];
  dayMs: Record<string, number>;
  weekdayMs: number[];
  monthlyBreakdown: MonthTotal[];
  activeDays: number;
  avgDailyMs: number;
  longestStreakDays: number;
  currentStreakDays: number;
  peakHour: number | null;
  busiestDay: string | null;
  busiestDayMs: number;
  busiestDaySong: RankedSong | null;
  distinctSongs: number;
  distinctArtists: number;
  distinctAlbums: number;
  topArtistSharePct: number;
  topSongSharePct: number;
  avgSessionPerPlayMs: number;
  since: string | null;
}

const SEPARATOR = String.fromCharCode(31);
const CREDIT_SEPARATORS = /\s*,\s*|\s+&\s+|\s+x\s+|\s+feat\.?\s+|\s+ft\.?\s+|\s+featuring\s+/i;
const YT_VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;

/**
 * Strips local Android/device URIs like `file:///data/user/0/...` or `content://...`
 * that cause `Not allowed to load local resource` console errors in browsers, and
 * falls back to a public YouTube thumbnail when an 11-char videoId is known.
 */
export function sanitizeArtworkUrl(url: string | null | undefined, id?: string | null): string | null {
  const trimmed = url?.trim();
  if (trimmed && (/^https?:\/\//i.test(trimmed) || /^data:image\//i.test(trimmed))) {
    return trimmed;
  }
  if (id && YT_VIDEO_ID_RE.test(id)) {
    return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
  }
  return null;
}

function preferArtwork(existing: string | null | undefined, incoming: string | null | undefined): string | null {
  const eHttp = existing && /^https?:\/\//i.test(existing.trim()) ? existing.trim() : null;
  if (eHttp) return eHttp;
  const iHttp = incoming && /^https?:\/\//i.test(incoming.trim()) ? incoming.trim() : null;
  if (iHttp) return iHttp;
  return existing || incoming || null;
}

export function primaryArtist(credit: string): string | null {
  const parts = credit.split(CREDIT_SEPARATORS);
  const first = parts.find((p) => p.trim().length > 0)?.trim() ?? '';
  return first.length > 0 ? first : null;
}

export function albumNameKey(name: string, artist: string): string {
  return `${name.toLowerCase()}${SEPARATOR}${artist.toLowerCase()}`;
}

export function albumKey(albumId: string | null | undefined, name: string, artist: string): string {
  return albumId || albumNameKey(name, artist);
}

export function artistKeyOf(name: string): string {
  return (primaryArtist(name) ?? name).toLowerCase();
}

export function mergeTrackKey(entry: Pick<TrackEntry, 'id' | 'title' | 'artist'>): string {
  if (entry.id.startsWith('content://') || entry.id.startsWith('file://')) {
    return `local${SEPARATOR}${albumNameKey(entry.title, entry.artist)}`;
  }
  return entry.id;
}

export function emptyBucket(month: string): StoredBucket {
  return {
    version: 1,
    month,
    tracks: [],
    artists: [],
    albums: [],
    hours: Array(24).fill(0),
    days: {},
    trackDays: {},
    artistDays: {},
    albumDays: {},
  };
}

function cloneDayMap(src?: Record<string, DayStats> | null): Record<string, DayStats> {
  if (!src) return {};
  const out: Record<string, DayStats> = {};
  for (const [k, v] of Object.entries(src)) {
    out[k] = { ms: v.ms ?? 0, plays: v.plays ?? 0 };
  }
  return out;
}

function cloneTrack(t: TrackEntry): TrackEntry {
  return {
    id: t.id,
    title: t.title ?? '',
    artist: t.artist ?? '',
    album: t.album ?? null,
    albumId: t.albumId ?? null,
    artistId: t.artistId ?? null,
    art: t.art ?? null,
    ms: t.ms ?? 0,
    plays: t.plays ?? 0,
    last: t.last ?? 0,
    days: cloneDayMap(t.days),
  };
}

function cloneName(n: NameEntry): NameEntry {
  return {
    name: n.name ?? '',
    sub: n.sub ?? null,
    art: n.art ?? null,
    id: n.id ?? null,
    ms: n.ms ?? 0,
    plays: n.plays ?? 0,
    key: n.key ?? null,
    days: cloneDayMap(n.days),
  };
}

export function cloneBucket(b: StoredBucket): StoredBucket {
  return {
    version: b.version ?? 1,
    month: b.month,
    tracks: (b.tracks ?? []).map(cloneTrack),
    artists: (b.artists ?? []).map(cloneName),
    albums: (b.albums ?? []).map(cloneName),
    hours: Array.from({ length: 24 }, (_, i) => b.hours?.[i] ?? 0),
    days: { ...(b.days ?? {}) },
    trackDays: b.trackDays ? cloneDayMap(b.trackDays) : {},
    artistDays: b.artistDays ? cloneDayMap(b.artistDays) : {},
    albumDays: b.albumDays ? cloneDayMap(b.albumDays) : {},
  };
}

function absorbDays(target: Record<string, DayStats>, source?: Record<string, DayStats> | null): void {
  if (!source) return;
  for (const [day, st] of Object.entries(source)) {
    const existing = target[day];
    if (existing) {
      existing.ms += st.ms ?? 0;
      existing.plays += st.plays ?? 0;
    } else {
      target[day] = { ms: st.ms ?? 0, plays: st.plays ?? 0 };
    }
  }
}

export function absorbTrack(target: TrackEntry, other: TrackEntry): void {
  target.ms += other.ms ?? 0;
  target.plays += other.plays ?? 0;
  target.last = Math.max(target.last ?? 0, other.last ?? 0);
  if (!target.album && other.album) target.album = other.album;
  if (!target.albumId && other.albumId) target.albumId = other.albumId;
  if (!target.artistId && other.artistId) target.artistId = other.artistId;
  target.art = preferArtwork(target.art, other.art);
  if (!target.days) target.days = {};
  absorbDays(target.days, other.days);
}

export function absorbName(target: NameEntry, other: NameEntry): void {
  target.ms += other.ms ?? 0;
  target.plays += other.plays ?? 0;
  target.art = preferArtwork(target.art, other.art);
  if (!target.id && other.id) target.id = other.id;
  if (!target.days) target.days = {};
  absorbDays(target.days, other.days);
}

function subtractDays(
  from: Record<string, DayStats> | undefined,
  take: Record<string, DayStats> | undefined,
): Record<string, DayStats> {
  if (!from) return {};
  const out: Record<string, DayStats> = {};
  for (const [day, st] of Object.entries(from)) {
    const old = take?.[day];
    const ms = Math.max(0, (st.ms ?? 0) - (old?.ms ?? 0));
    const plays = Math.max(0, (st.plays ?? 0) - (old?.plays ?? 0));
    if (ms > 0 || plays > 0) out[day] = { ms, plays };
  }
  return out;
}

function addDayMaps(
  a?: Record<string, DayStats> | null,
  b?: Record<string, DayStats> | null,
): Record<string, DayStats> | null {
  if (!a && !b) return null;
  const out = cloneDayMap(a);
  absorbDays(out, b);
  return out;
}

export function plusBucket(a: StoredBucket, b: StoredBucket): StoredBucket {
  const tracksMap = new Map<string, TrackEntry>();
  for (const t of [...(a.tracks ?? []), ...(b.tracks ?? [])]) {
    const k = mergeTrackKey(t);
    const existing = tracksMap.get(k);
    if (existing) absorbTrack(existing, t);
    else tracksMap.set(k, cloneTrack(t));
  }

  const artistsMap = new Map<string, NameEntry>();
  for (const ar of [...(a.artists ?? []), ...(b.artists ?? [])]) {
    const normalized = { ...cloneName(ar), name: primaryArtist(ar.name) ?? ar.name };
    const k = normalized.name.toLowerCase();
    const existing = artistsMap.get(k);
    if (existing) absorbName(existing, normalized);
    else artistsMap.set(k, { ...normalized, key: k });
  }

  const albumsMap = new Map<string, NameEntry>();
  for (const al of [...(a.albums ?? []), ...(b.albums ?? [])]) {
    const k = albumKey(al.id, al.name, al.sub ?? '');
    const existing = albumsMap.get(k);
    if (existing) absorbName(existing, al);
    else albumsMap.set(k, { ...cloneName(al), key: k });
  }

  const days: Record<string, number> = { ...(a.days ?? {}) };
  for (const [d, ms] of Object.entries(b.days ?? {})) {
    days[d] = (days[d] ?? 0) + ms;
  }

  return {
    version: 1,
    month: a.month,
    tracks: [...tracksMap.values()],
    artists: [...artistsMap.values()],
    albums: [...albumsMap.values()],
    hours: Array.from({ length: 24 }, (_, i) => (a.hours?.[i] ?? 0) + (b.hours?.[i] ?? 0)),
    days,
    trackDays: addDayMaps(a.trackDays, b.trackDays),
    artistDays: addDayMaps(a.artistDays, b.artistDays),
    albumDays: addDayMaps(a.albumDays, b.albumDays),
  };
}

export function minusBucket(a: StoredBucket, b: StoredBucket): StoredBucket {
  const oldTracks = new Map<string, TrackEntry>();
  for (const t of b.tracks ?? []) oldTracks.set(mergeTrackKey(t), t);

  const tracks: TrackEntry[] = [];
  for (const t of a.tracks ?? []) {
    const old = oldTracks.get(mergeTrackKey(t));
    if (!old) {
      tracks.push(cloneTrack(t));
      continue;
    }
    const ms = Math.max(0, (t.ms ?? 0) - (old.ms ?? 0));
    const plays = Math.max(0, (t.plays ?? 0) - (old.plays ?? 0));
    if (ms > 0 || plays > 0) {
      tracks.push({
        ...cloneTrack(t),
        ms,
        plays,
        days: subtractDays(t.days, old.days),
      });
    }
  }

  const oldArtists = new Map<string, NameEntry>();
  for (const ar of b.artists ?? []) oldArtists.set(artistKeyOf(ar.name), ar);

  const artists: NameEntry[] = [];
  for (const ar of a.artists ?? []) {
    const old = oldArtists.get(artistKeyOf(ar.name));
    if (!old) {
      artists.push(cloneName(ar));
      continue;
    }
    const ms = Math.max(0, (ar.ms ?? 0) - (old.ms ?? 0));
    const plays = Math.max(0, (ar.plays ?? 0) - (old.plays ?? 0));
    if (ms > 0 || plays > 0) {
      artists.push({ ...cloneName(ar), ms, plays, days: subtractDays(ar.days, old.days) });
    }
  }

  const oldAlbums = new Map<string, NameEntry>();
  for (const al of b.albums ?? []) oldAlbums.set(albumKey(al.id, al.name, al.sub ?? ''), al);

  const albums: NameEntry[] = [];
  for (const al of a.albums ?? []) {
    const old = oldAlbums.get(albumKey(al.id, al.name, al.sub ?? ''));
    if (!old) {
      albums.push(cloneName(al));
      continue;
    }
    const ms = Math.max(0, (al.ms ?? 0) - (old.ms ?? 0));
    const plays = Math.max(0, (al.plays ?? 0) - (old.plays ?? 0));
    if (ms > 0 || plays > 0) {
      albums.push({ ...cloneName(al), ms, plays, days: subtractDays(al.days, old.days) });
    }
  }

  const days: Record<string, number> = {};
  for (const [d, ms] of Object.entries(a.days ?? {})) {
    const left = ms - (b.days?.[d] ?? 0);
    if (left > 0) days[d] = left;
  }

  return {
    version: 1,
    month: a.month,
    tracks,
    artists,
    albums,
    hours: Array.from({ length: 24 }, (_, i) => Math.max(0, (a.hours?.[i] ?? 0) - (b.hours?.[i] ?? 0))),
    days,
    trackDays: a.trackDays ? subtractDays(a.trackDays, b.trackDays ?? undefined) : null,
    artistDays: a.artistDays ? subtractDays(a.artistDays, b.artistDays ?? undefined) : null,
    albumDays: a.albumDays ? subtractDays(a.albumDays, b.albumDays ?? undefined) : null,
  };
}

export function isBucketEmpty(bucket: StoredBucket): boolean {
  return (
    bucket.tracks.length === 0 &&
    bucket.hours.every((h) => h === 0) &&
    Object.values(bucket.days).every((v) => v === 0)
  );
}

export function mergeBucketLists(lists: StoredBucket[][]): StoredBucket[] {
  const byMonth = new Map<string, StoredBucket>();
  for (const list of lists) {
    for (const bucket of list) {
      if (!/^\d{4}-\d{2}$/.test(bucket.month)) continue;
      const existing = byMonth.get(bucket.month);
      if (existing) byMonth.set(bucket.month, plusBucket(existing, bucket));
      else byMonth.set(bucket.month, cloneBucket(bucket));
    }
  }
  return [...byMonth.values()].sort((a, b) => a.month.localeCompare(b.month));
}

export function bucketSupersetOf(superset: StoredBucket[], subset: StoredBucket[]): boolean {
  if (subset.length === 0) return false;
  const superByMonth = new Map(superset.map((b) => [b.month, b]));
  for (const sub of subset) {
    if (isBucketEmpty(sub)) continue;
    const sup = superByMonth.get(sub.month);
    if (!sup) return false;
    const supTracks = new Map(sup.tracks.map((t) => [mergeTrackKey(t), t]));
    for (const t of sub.tracks) {
      if (t.ms <= 0 && t.plays <= 0) continue;
      const match = supTracks.get(mergeTrackKey(t));
      if (!match || match.ms + 2000 < t.ms || match.plays < t.plays) return false;
    }
  }
  return true;
}

export function formatDateIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function formatYearMonth(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}

function parseIsoDayNumber(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y || 1970, (m || 1) - 1, d || 1) / 86_400_000);
}

function computeStreaks(dayMs: Record<string, number>, now: Date): { longest: number; current: number } {
  const dayNums = Object.entries(dayMs)
    .filter(([, ms]) => ms > 0)
    .map(([iso]) => parseIsoDayNumber(iso))
    .sort((a, b) => a - b);
  if (!dayNums.length) return { longest: 0, current: 0 };

  let longest = 1;
  let run = 1;
  for (let i = 1; i < dayNums.length; i++) {
    if (dayNums[i] === dayNums[i - 1]) continue;
    if (dayNums[i] === dayNums[i - 1]! + 1) {
      run += 1;
      if (run > longest) longest = run;
    } else {
      run = 1;
    }
  }

  const todayNum = parseIsoDayNumber(formatDateIso(now));
  const lastDay = dayNums[dayNums.length - 1]!;
  if (todayNum - lastDay > 1) return { longest, current: 0 };

  let current = 1;
  for (let i = dayNums.length - 1; i > 0; i--) {
    if (dayNums[i] === dayNums[i - 1]) continue;
    if (dayNums[i]! - dayNums[i - 1]! === 1) current += 1;
    else break;
  }
  return { longest, current };
}

function weekBounds(today: Date): [string, string] {
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  const dayOfWeek = (start.getDay() + 6) % 7; // Monday = 0
  start.setDate(start.getDate() - dayOfWeek);
  return [formatDateIso(start), formatDateIso(today)];
}

function monthDateRange(ym: string): [string, string] {
  const [yStr, mStr] = ym.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  const lastDay = new Date(y, m, 0).getDate();
  return [`${ym}-01`, `${ym}-${String(lastDay).padStart(2, '0')}`];
}

function sumDaysInRange(
  days: Record<string, DayStats> | undefined,
  start: string,
  end: string,
  fallbackMs: number,
  fallbackPlays: number,
): [number, number] {
  const entries = days ? Object.entries(days) : [];
  if (entries.length === 0) return [fallbackMs, fallbackPlays];
  let ms = 0;
  let plays = 0;
  for (const [dateStr, st] of entries) {
    if (dateStr >= start && dateStr <= end) {
      ms += st.ms ?? 0;
      plays += st.plays ?? 0;
    }
  }
  return [ms, plays];
}

function foldAlbumsByTitle(albums: NameEntry[]): NameEntry[] {
  const sorted = [...albums].sort((a, b) => Number(!!b.id) - Number(!!a.id) || b.ms - a.ms);
  const folded = new Map<string, NameEntry>();
  for (const entry of sorted) {
    const k = albumNameKey(entry.name, entry.sub ?? '');
    const existing = folded.get(k);
    if (!existing) folded.set(k, cloneName(entry));
    else absorbName(existing, entry);
  }
  return [...folded.values()];
}

export function computeSummary(buckets: StoredBucket[], period: ReplayPeriod, now = new Date()): ReplaySummary {
  const currentYm = formatYearMonth(now);
  const currentYear = String(now.getFullYear());
  const [weekStart, weekEnd] = weekBounds(now);
  const needsDayFilter = period === 'THIS_WEEK';

  const matching = buckets.filter((b) => {
    if (period === 'ALL_TIME') return true;
    if (period === 'THIS_YEAR') return b.month.startsWith(`${currentYear}-`);
    if (period === 'THIS_MONTH') return b.month === currentYm;
    const [mStart, mEnd] = monthDateRange(b.month);
    return !(mEnd < weekStart || mStart > weekEnd);
  });

  const tracks = new Map<string, TrackEntry>();
  const artists = new Map<string, NameEntry>();
  const albums = new Map<string, NameEntry>();
  const hours = Array(24).fill(0) as number[];
  const dayMs: Record<string, number> = {};
  const monthMap = new Map<string, { ms: number; plays: number }>();
  let earliest: string | null = null;

  for (const b of matching) {
    let bucketMs = 0;
    let bucketPlays = 0;
    for (const t of b.tracks ?? []) {
      const k = mergeTrackKey(t);
      const existing = tracks.get(k);
      if (existing) absorbTrack(existing, t);
      else tracks.set(k, cloneTrack(t));

      if (needsDayFilter) {
        const [dms, dplays] = sumDaysInRange(t.days, weekStart, weekEnd, t.ms, t.plays);
        bucketMs += dms;
        bucketPlays += dplays;
      } else {
        bucketMs += t.ms ?? 0;
        bucketPlays += t.plays ?? 0;
      }
    }
    if (bucketMs > 0 || bucketPlays > 0) {
      const prevM = monthMap.get(b.month);
      monthMap.set(b.month, { ms: (prevM?.ms ?? 0) + bucketMs, plays: (prevM?.plays ?? 0) + bucketPlays });
    }
    for (const ar of b.artists ?? []) {
      const normalized = { ...cloneName(ar), name: primaryArtist(ar.name) ?? ar.name };
      const k = normalized.name.toLowerCase();
      const existing = artists.get(k);
      if (existing) absorbName(existing, normalized);
      else artists.set(k, normalized);
    }
    for (const al of b.albums ?? []) {
      const k = albumKey(al.id, al.name, al.sub ?? '');
      const existing = albums.get(k);
      if (existing) absorbName(existing, al);
      else albums.set(k, cloneName(al));
    }
    if (!needsDayFilter) {
      for (let i = 0; i < 24; i++) hours[i] += b.hours?.[i] ?? 0;
    }
    for (const [dayKey, ms] of Object.entries(b.days ?? {})) {
      if (ms <= 0) continue;
      const dateStr = dayKey.includes('-') ? dayKey : `${b.month}-${String(dayKey).padStart(2, '0')}`;
      if (!needsDayFilter || (dateStr >= weekStart && dateStr <= weekEnd)) {
        dayMs[dateStr] = (dayMs[dateStr] ?? 0) + ms;
      }
    }
    if (!earliest || b.month < earliest) earliest = b.month;
  }

  // Synthesize missing dayMs entries from track.days if bucket.days was sparse
  if (Object.keys(dayMs).length === 0) {
    for (const t of tracks.values()) {
      for (const [dateStr, st] of Object.entries(t.days ?? {})) {
        if ((st.ms ?? 0) <= 0) continue;
        if (!needsDayFilter || (dateStr >= weekStart && dateStr <= weekEnd)) {
          dayMs[dateStr] = (dayMs[dateStr] ?? 0) + st.ms;
        }
      }
    }
  }

  const rankedSongs: RankedSong[] = [];
  const artByArtist = new Map<string, string>();
  const artByAlbum = new Map<string, string>();

  for (const t of tracks.values()) {
    const [ms, plays] = needsDayFilter ? sumDaysInRange(t.days, weekStart, weekEnd, t.ms, t.plays) : [t.ms, t.plays];
    if (ms > 0) {
      const safeArt = sanitizeArtworkUrl(t.art, t.id);
      if (safeArt) {
        const aKey = artistKeyOf(t.artist);
        if (!artByArtist.has(aKey)) artByArtist.set(aKey, safeArt);
        if (t.album) {
          const alKey = albumNameKey(t.album, t.artist);
          if (!artByAlbum.has(alKey)) artByAlbum.set(alKey, safeArt);
          if (t.albumId && !artByAlbum.has(t.albumId)) artByAlbum.set(t.albumId, safeArt);
        }
      }
      rankedSongs.push({
        id: t.id,
        title: t.title,
        artist: t.artist,
        album: t.album,
        albumId: t.albumId,
        artistId: t.artistId,
        art: safeArt,
        ms,
        plays,
      });
    }
  }
  rankedSongs.sort((a, b) => b.ms - a.ms || b.plays - a.plays);

  const rankedArtists: RankedEntry[] = [];
  for (const ar of artists.values()) {
    const [ms, plays] = needsDayFilter ? sumDaysInRange(ar.days, weekStart, weekEnd, ar.ms, ar.plays) : [ar.ms, ar.plays];
    if (ms > 0) {
      const safeArt = sanitizeArtworkUrl(ar.art) ?? artByArtist.get(ar.name.toLowerCase()) ?? null;
      rankedArtists.push({
        title: ar.name,
        subtitle: ar.sub,
        artworkUrl: safeArt,
        browseId: ar.id,
        ms,
        plays,
      });
    }
  }
  rankedArtists.sort((a, b) => b.ms - a.ms || b.plays - a.plays);

  const rankedAlbums: RankedEntry[] = [];
  for (const al of foldAlbumsByTitle([...albums.values()])) {
    const [ms, plays] = needsDayFilter ? sumDaysInRange(al.days, weekStart, weekEnd, al.ms, al.plays) : [al.ms, al.plays];
    if (ms > 0) {
      const safeArt =
        sanitizeArtworkUrl(al.art) ??
        (al.id ? artByAlbum.get(al.id) : undefined) ??
        artByAlbum.get(albumNameKey(al.name, al.sub ?? '')) ??
        null;
      rankedAlbums.push({
        title: al.name,
        subtitle: al.sub,
        artworkUrl: safeArt,
        browseId: al.id,
        ms,
        plays,
      });
    }
  }
  rankedAlbums.sort((a, b) => b.ms - a.ms || b.plays - a.plays);

  const weekdayMs = Array(7).fill(0) as number[];
  let busiestDay: string | null = null;
  let busiestDayMs = 0;
  let activeDays = 0;
  for (const [d, ms] of Object.entries(dayMs)) {
    if (ms > 0) {
      activeDays += 1;
      const dt = new Date(`${d}T12:00:00`);
      if (!Number.isNaN(dt.getTime())) {
        const idx = (dt.getDay() + 6) % 7; // Mon=0 .. Sun=6
        weekdayMs[idx] = (weekdayMs[idx] ?? 0) + ms;
      }
    }
    if (ms > busiestDayMs) {
      busiestDay = d;
      busiestDayMs = ms;
    }
  }

  let busiestDaySong: RankedSong | null = null;
  if (busiestDay) {
    let bestDayTrackMs = 0;
    for (const t of tracks.values()) {
      const dayStat = t.days?.[busiestDay];
      if (dayStat && dayStat.ms > bestDayTrackMs) {
        bestDayTrackMs = dayStat.ms;
        busiestDaySong = {
          id: t.id,
          title: t.title,
          artist: t.artist,
          album: t.album,
          albumId: t.albumId,
          artistId: t.artistId,
          art: sanitizeArtworkUrl(t.art, t.id),
          ms: dayStat.ms,
          plays: dayStat.plays,
        };
      }
    }
  }

  let peakHour: number | null = null;
  let peakHourMs = 0;
  for (let h = 0; h < 24; h++) {
    const val = hours[h] ?? 0;
    if (val > peakHourMs) {
      peakHourMs = val;
      peakHour = h;
    }
  }

  const totalMs = rankedSongs.reduce((sum, s) => sum + s.ms, 0);
  const totalPlays = rankedSongs.reduce((sum, s) => sum + s.plays, 0);
  const streaks = computeStreaks(dayMs, now);
  const monthlyBreakdown: MonthTotal[] = [...monthMap.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, v]) => ({ month, ms: v.ms, plays: v.plays }));

  const topArtist = rankedArtists[0];
  const topSong = rankedSongs[0];

  const label =
    period === 'THIS_WEEK'
      ? 'This week'
      : period === 'THIS_MONTH'
        ? now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
        : period === 'THIS_YEAR'
          ? currentYear
          : 'All time';

  return {
    period,
    label,
    totalMs,
    totalPlays,
    songs: rankedSongs,
    artists: rankedArtists,
    albums: rankedAlbums,
    hourOfDay: hours,
    dayMs,
    weekdayMs,
    monthlyBreakdown,
    activeDays,
    avgDailyMs: activeDays > 0 ? Math.round(totalMs / activeDays) : 0,
    longestStreakDays: streaks.longest,
    currentStreakDays: streaks.current,
    peakHour,
    busiestDay,
    busiestDayMs,
    busiestDaySong,
    distinctSongs: rankedSongs.length,
    distinctArtists: rankedArtists.length,
    distinctAlbums: rankedAlbums.length,
    topArtistSharePct: totalMs > 0 && topArtist ? Math.round((topArtist.ms / totalMs) * 1000) / 10 : 0,
    topSongSharePct: totalMs > 0 && topSong ? Math.round((topSong.ms / totalMs) * 1000) / 10 : 0,
    avgSessionPerPlayMs: totalPlays > 0 ? Math.round(totalMs / totalPlays) : 0,
    since: earliest,
  };
}
