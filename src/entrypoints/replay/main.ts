import { sanitizeArtworkUrl, type ReplayPeriod, type ReplaySummary } from '../../lib/bucketMath.ts';
import { ext, sendRuntimeMessageWithRetry } from '../../lib/ext.ts';
import type { CombinedReplayState } from '../../lib/mobileSync.ts';
import type { ActivePlaybackState, TrackerDebugSnapshot, TrackerSettings } from '../../lib/replayStore.ts';
import { BRIDGE_CHANNEL, BRIDGE_PROTOCOL, type BridgeResponse } from '../../shared/protocol.ts';
import { WEB_PLAYER_URL, PAGES_ORIGIN } from '../../site.config.ts';

interface OpenTabInfo {
  tabId: number;
  title: string;
  url: string;
  site: string;
}

async function call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const response = await sendRuntimeMessageWithRetry<BridgeResponse<T>>({
    channel: BRIDGE_CHANNEL,
    protocol: BRIDGE_PROTOCOL,
    direction: 'to-extension',
    id: `replay-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    method,
    params,
  });
  if (!response.ok) throw new Error(response.error.message);
  return response.result;
}

let currentPeriod: ReplayPeriod = 'ALL_TIME';
let currentSource: 'combined' | 'browser' | 'mobile' = 'combined';
let currentSort: 'ms' | 'plays' = 'ms';
let searchQuery = '';
const expandedCharts = new Set<string>();
let lastCombined: CombinedReplayState | null = null;
let storyIndex = 0;

function byId(id: string): HTMLElement | null {
  return document.getElementById(id);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function normalizeSummary(raw: Partial<ReplaySummary> | null | undefined): ReplaySummary {
  const s = raw ?? {};
  return {
    period: s.period ?? currentPeriod,
    label: s.label ?? 'All time',
    totalMs: Number(s.totalMs ?? 0),
    totalPlays: Number(s.totalPlays ?? 0),
    songs: Array.isArray(s.songs) ? s.songs : [],
    artists: Array.isArray(s.artists) ? s.artists : [],
    albums: Array.isArray(s.albums) ? s.albums : [],
    hourOfDay: Array.isArray(s.hourOfDay) && s.hourOfDay.length === 24 ? s.hourOfDay : Array(24).fill(0),
    dayMs: s.dayMs && typeof s.dayMs === 'object' ? s.dayMs : {},
    weekdayMs: Array.isArray(s.weekdayMs) && s.weekdayMs.length === 7 ? s.weekdayMs : Array(7).fill(0),
    monthlyBreakdown: Array.isArray(s.monthlyBreakdown) ? s.monthlyBreakdown : [],
    activeDays: Number(s.activeDays ?? 0),
    avgDailyMs: Number(s.avgDailyMs ?? 0),
    longestStreakDays: Number(s.longestStreakDays ?? 0),
    currentStreakDays: Number(s.currentStreakDays ?? 0),
    peakHour: typeof s.peakHour === 'number' ? s.peakHour : null,
    busiestDay: s.busiestDay ?? null,
    busiestDayMs: Number(s.busiestDayMs ?? 0),
    busiestDaySong: s.busiestDaySong ?? null,
    distinctSongs: Number(s.distinctSongs ?? (Array.isArray(s.songs) ? s.songs.length : 0)),
    distinctArtists: Number(s.distinctArtists ?? (Array.isArray(s.artists) ? s.artists.length : 0)),
    distinctAlbums: Number(s.distinctAlbums ?? (Array.isArray(s.albums) ? s.albums.length : 0)),
    topArtistSharePct: Number(s.topArtistSharePct ?? 0),
    topSongSharePct: Number(s.topSongSharePct ?? 0),
    avgSessionPerPlayMs: Number(s.avgSessionPerPlayMs ?? 0),
    since: s.since ?? null,
  };
}

function fmtDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms <= 0) return '0m';
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return `${totalSec}s`;
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const rem = min % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

function fmtHour(h: number | null): string {
  if (h === null || h < 0 || h > 23) return '—';
  const start = new Date(2026, 0, 1, h, 0).toLocaleTimeString('en-US', { hour: 'numeric' });
  const end = new Date(2026, 0, 1, (h + 1) % 24, 0).toLocaleTimeString('en-US', { hour: 'numeric' });
  return `${start} – ${end}`;
}

function listenerPersona(peakHour: number | null): string {
  if (peakHour === null) return 'Balanced Listener';
  if (peakHour >= 22 || peakHour < 5) return 'Night Owl';
  if (peakHour < 12) return 'Early Bird';
  if (peakHour < 17) return 'Afternoon Flow';
  return 'Evening Prime';
}

function fmtDayLabel(iso: string | null): string {
  if (!iso) return '—';
  const dt = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

function safeArt(url: string | null | undefined, id?: string | null): string | null {
  return sanitizeArtworkUrl(url, id);
}

function artNode(url: string | null, circle = false, fallbackGlyph = '♪'): HTMLElement {
  const wrap = el('div', `row-art-wrap${circle ? ' circle' : ''}`);
  if (url) {
    const img = el('img', 'row-art') as HTMLImageElement;
    img.src = url;
    img.alt = '';
    img.loading = 'lazy';
    img.referrerPolicy = 'no-referrer';
    img.onerror = () => {
      img.remove();
      wrap.textContent = fallbackGlyph;
    };
    wrap.append(img);
  } else {
    wrap.textContent = fallbackGlyph;
  }
  return wrap;
}

function ytWatchLink(id: string): string | null {
  return /^[A-Za-z0-9_-]{11}$/.test(id) ? `${PAGES_ORIGIN}/watch?v=${encodeURIComponent(id)}` : null;
}

function ytBrowseLink(kind: 'artist' | 'album', browseId: string | null): string | null {
  if (!browseId) return null;
  if (kind === 'artist' && browseId.startsWith('UC')) {
    return `${PAGES_ORIGIN}/artist/${encodeURIComponent(browseId)}`;
  }
  if (kind === 'album' && browseId.startsWith('MPREb_')) {
    return `${PAGES_ORIGIN}/album/${encodeURIComponent(browseId)}`;
  }
  return null;
}

function renderLiveBanner(active: ActivePlaybackState | null, openMusicTabs: number): void {
  const banner = byId('live-banner');
  const art = byId('live-art') as HTMLImageElement | null;
  const title = byId('live-title');
  const sub = byId('live-sub');
  if (!banner || !title || !sub) return;

  banner.classList.remove('active', 'ready');
  if (active?.playing) {
    banner.classList.add('active');
    const url = safeArt(active.track.artworkUrl, active.track.id);
    if (art) {
      if (url) {
        art.src = url;
        art.classList.remove('hidden');
        art.onerror = () => art.classList.add('hidden');
      } else {
        art.classList.add('hidden');
      }
    }
    const srcName = active.track.source === 'youtube-music' ? 'YouTube Music' : 'BitChord Web';
    title.textContent = `Live tracking: ${active.track.title}`;
    sub.textContent = `${active.track.artist || srcName}${active.track.album ? ` · ${active.track.album}` : ''} · via ${srcName}`;
  } else if (openMusicTabs > 0) {
    banner.classList.add('ready');
    art?.classList.add('hidden');
    title.textContent = `${openMusicTabs} browser music tab${openMusicTabs === 1 ? '' : 's'} connected`;
    sub.textContent = 'Press Play in BitChord Web or YouTube Music — listens sync here within seconds.';
  } else {
    art?.classList.add('hidden');
    title.textContent = 'Ready to track browser listening';
    sub.textContent = 'Open bitchord-8bw.pages.dev/home or music.youtube.com in a tab to record browser listens.';
  }
}

function renderDebugger(openTabsList: OpenTabInfo[], debugSnapshot: TrackerDebugSnapshot | undefined, workerVersion: string | null): void {
  const metaEl = byId('debug-meta');
  const tabsEl = byId('debug-tabs');
  const logsEl = byId('debug-logs');
  const manifestVer = ext.runtime.getManifest().version;
  if (metaEl) {
    metaEl.textContent =
      `UI v${manifestVer} · Worker ${workerVersion ? `v${workerVersion}` : 'checking…'} · ` +
      `${openTabsList.length} music tab(s) open · ${debugSnapshot?.sessions.length ?? 0} active playback session(s)`;
  }

  if (tabsEl) {
    const items: HTMLElement[] = [];
    for (const s of debugSnapshot?.sessions ?? []) {
      const li = el('li', 'debug-item');
      li.append(
        el('span', '', `▶ ${s.title} (${s.source})`),
        el('span', 'debug-time', `${Math.round(s.playedThisTrack / 1000)}s${s.playCounted ? ' · +1 play' : ''}`),
      );
      items.push(li);
    }
    for (const tab of openTabsList) {
      const li = el('li', 'debug-item');
      li.append(el('span', '', `${tab.site}: ${tab.title || tab.url}`), el('span', 'debug-time', `#${tab.tabId}`));
      items.push(li);
    }
    if (!items.length) {
      items.push(el('li', 'debug-item', 'No BitChord Web or YouTube Music tabs detected right now.'));
    }
    tabsEl.replaceChildren(...items);
  }

  if (logsEl) {
    const logs = debugSnapshot?.logs ?? [];
    if (!logs.length) {
      logsEl.replaceChildren(
        el('li', 'debug-item', 'Waiting for playback events (play a song on BitChord Web or YouTube Music).'),
      );
    } else {
      logsEl.replaceChildren(
        ...logs.map((entry) => {
          const li = el('li', 'debug-item');
          li.append(
            el('span', '', `${entry.event}: ${entry.detail}`),
            el('span', 'debug-time', new Date(entry.at).toLocaleTimeString()),
          );
          return li;
        }),
      );
    }
  }
}

function makeBackdropCard(className: string, artUrl: string | null, buildBody: () => HTMLElement[]): HTMLElement {
  const card = el('article', `hero-card ${className}`);
  if (artUrl) {
    const bg = el('img', 'hero-bg') as HTMLImageElement;
    bg.src = artUrl;
    bg.alt = '';
    bg.referrerPolicy = 'no-referrer';
    bg.onerror = () => bg.remove();
    card.append(bg);
  }
  const content = el('div', 'hero-content');
  content.append(...buildBody());
  card.append(content);
  return card;
}

function renderHero(combined: CombinedReplayState, s: ReplaySummary): void {
  const grid = byId('hero-grid');
  if (!grid) return;
  const totalMin = Math.round(s.totalMs / 60_000);
  const hours = (s.totalMs / 3_600_000).toFixed(s.totalMs >= 36_000_000 ? 0 : 1);
  const since = s.since ? `${s.since.slice(5)}/${s.since.slice(2, 4)}` : '—';

  const combinedTotal = Math.max(1, combined.browserTotalMs + combined.mobileTotalMs);
  const webPct = combined.browserTotalMs + combined.mobileTotalMs > 0 ? Math.round((combined.browserTotalMs / combinedTotal) * 100) : 0;
  const phonePct = combined.browserTotalMs + combined.mobileTotalMs > 0 ? 100 - webPct : 0;

  const cards: HTMLElement[] = [];

  cards.push(
    makeBackdropCard('', null, () => {
      const top = el('div', '');
      top.append(
        el('div', 'hero-kicker', 'Total Listening Time'),
        el('div', 'hero-value', s.totalMs >= 3_600_000 ? `${hours} hrs` : `${totalMin} min`),
        el('div', 'hero-sub', `${totalMin.toLocaleString()} minutes · ${s.totalPlays.toLocaleString()} plays`),
      );
      const mid = el('div', 'split-bar');
      mid.title = `Browser ${webPct}% · Phone ${phonePct}%`;
      const webBar = el('div', 'split-web');
      webBar.style.width = `${webPct}%`;
      const phoneBar = el('div', 'split-phone');
      phoneBar.style.width = `${phonePct}%`;
      mid.append(webBar, phoneBar);

      const foot = el('div', 'hero-foot');
      foot.append(
        el('span', '', `Web ${fmtDuration(combined.browserTotalMs)} · Phone ${fmtDuration(combined.mobileTotalMs)}`),
        el('span', '', `Since ${since}`),
      );
      return [top, mid, foot];
    }),
  );

  const topSong = s.songs[0];
  const topSongArt = topSong ? safeArt(topSong.art, topSong.id) : null;
  cards.push(
    makeBackdropCard('card-song', topSongArt, () => {
      if (!topSong) {
        return [
          el('div', 'hero-kicker', 'Top Song'),
          el('div', 'hero-value', '—'),
          el('div', 'hero-foot', 'Play tracks to unlock your #1 song'),
        ];
      }
      const header = el('div', 'hero-top');
      const left = el('div', '');
      left.style.minWidth = '0';
      left.append(
        el('div', 'hero-kicker', '#1 Song'),
        el('div', 'hero-value', topSong.title),
        el('div', 'hero-sub', `${topSong.artist || 'Unknown'}${topSong.album ? ` · ${topSong.album}` : ''}`),
      );
      header.append(left);
      if (topSongArt) {
        const thumb = el('img', 'hero-thumb') as HTMLImageElement;
        thumb.src = topSongArt;
        thumb.alt = '';
        thumb.referrerPolicy = 'no-referrer';
        thumb.onerror = () => thumb.remove();
        header.append(thumb);
      }
      const foot = el('div', 'hero-foot');
      foot.append(el('span', '', `${topSong.plays} plays · ${fmtDuration(topSong.ms)} (${s.topSongSharePct}%)`));
      const linkUrl = ytWatchLink(topSong.id);
      if (linkUrl) {
        const a = el('a', 'hero-link', 'Play ↗') as HTMLAnchorElement;
        a.href = linkUrl;
        a.target = '_blank';
        foot.append(a);
      }
      return [header, foot];
    }),
  );

  const topArtist = s.artists[0];
  const topArtistArt = topArtist ? safeArt(topArtist.artworkUrl) : null;
  cards.push(
    makeBackdropCard('card-artist', topArtistArt, () => {
      if (!topArtist) {
        return [
          el('div', 'hero-kicker', 'Top Artist'),
          el('div', 'hero-value', '—'),
          el('div', 'hero-foot', 'Play tracks to unlock your #1 artist'),
        ];
      }
      const header = el('div', 'hero-top');
      const left = el('div', '');
      left.style.minWidth = '0';
      left.append(
        el('div', 'hero-kicker', '#1 Artist'),
        el('div', 'hero-value', topArtist.title),
        el('div', 'hero-sub', `${fmtDuration(topArtist.ms)} listened · ${s.topArtistSharePct}% of total`),
      );
      header.append(left);
      if (topArtistArt) {
        const thumb = el('img', 'hero-thumb circle') as HTMLImageElement;
        thumb.src = topArtistArt;
        thumb.alt = '';
        thumb.referrerPolicy = 'no-referrer';
        thumb.onerror = () => thumb.remove();
        header.append(thumb);
      }
      const foot = el('div', 'hero-foot');
      foot.append(el('span', '', `${topArtist.plays} plays · ${s.distinctArtists} artists total`));
      const url = ytBrowseLink('artist', topArtist.browseId);
      if (url) {
        const a = el('a', 'hero-link', 'Artist ↗') as HTMLAnchorElement;
        a.href = url;
        a.target = '_blank';
        foot.append(a);
      }
      return [header, foot];
    }),
  );

  const topAlbum = s.albums[0];
  const topAlbumArt = topAlbum ? safeArt(topAlbum.artworkUrl) : null;
  cards.push(
    makeBackdropCard('card-album', topAlbumArt, () => {
      if (!topAlbum) {
        return [
          el('div', 'hero-kicker', 'Top Album'),
          el('div', 'hero-value', '—'),
          el('div', 'hero-foot', 'Albums appear as metadata resolves'),
        ];
      }
      const header = el('div', 'hero-top');
      const left = el('div', '');
      left.style.minWidth = '0';
      left.append(
        el('div', 'hero-kicker', '#1 Album'),
        el('div', 'hero-value', topAlbum.title),
        el('div', 'hero-sub', `${topAlbum.subtitle || 'Album'}`),
      );
      header.append(left);
      if (topAlbumArt) {
        const thumb = el('img', 'hero-thumb') as HTMLImageElement;
        thumb.src = topAlbumArt;
        thumb.alt = '';
        thumb.referrerPolicy = 'no-referrer';
        thumb.onerror = () => thumb.remove();
        header.append(thumb);
      }
      const foot = el('div', 'hero-foot');
      foot.append(el('span', '', `${fmtDuration(topAlbum.ms)} · ${topAlbum.plays} plays · ${s.distinctAlbums} albums`));
      const url = ytBrowseLink('album', topAlbum.browseId);
      if (url) {
        const a = el('a', 'hero-link', 'Album ↗') as HTMLAnchorElement;
        a.href = url;
        a.target = '_blank';
        foot.append(a);
      }
      return [header, foot];
    }),
  );

  grid.replaceChildren(...cards);
}

function renderKpis(s: ReplaySummary): void {
  const grid = byId('kpi-grid');
  if (!grid) return;
  const items = [
    {
      label: 'Active Days',
      val: `${s.activeDays}`,
      sub: s.avgDailyMs > 0 ? `${fmtDuration(s.avgDailyMs)} avg / day` : 'No active days yet',
    },
    {
      label: 'Listening Streak',
      val: `${s.longestStreakDays} day${s.longestStreakDays === 1 ? '' : 's'}`,
      sub: s.currentStreakDays > 0 ? `Current: ${s.currentStreakDays}d active` : 'Longest consecutive run',
    },
    {
      label: 'Peak Hour',
      val: fmtHour(s.peakHour),
      sub: listenerPersona(s.peakHour),
    },
    {
      label: 'Busiest Day',
      val: s.busiestDay ? fmtDayLabel(s.busiestDay) : '—',
      sub: s.busiestDaySong
        ? `${fmtDuration(s.busiestDayMs)} · Top: ${s.busiestDaySong.title}`
        : fmtDuration(s.busiestDayMs),
    },
    {
      label: 'Catalog Depth',
      val: `${s.distinctSongs} songs`,
      sub: `${s.distinctArtists} artists · ${s.distinctAlbums} albums`,
    },
    {
      label: 'Avg Per Play',
      val: fmtDuration(s.avgSessionPerPlayMs),
      sub: s.distinctSongs > 0 ? `${(s.totalPlays / s.distinctSongs).toFixed(1)} plays / track` : 'Waiting for plays',
    },
  ];

  grid.replaceChildren(
    ...items.map((item) => {
      const card = el('div', 'kpi-card');
      card.append(el('div', 'kpi-label', item.label), el('div', 'kpi-val', item.val), el('div', 'kpi-sub', item.sub));
      return card;
    }),
  );
}

function renderInsights(combined: CombinedReplayState, s: ReplaySummary): void {
  const grid = byId('insights-grid');
  if (!grid) return;

  // 1. 24-Hour Listening Rhythm
  const hrCard = el('section', 'chart-card');
  const hrHead = el('div', 'card-header');
  hrHead.append(el('h3', '', '24-Hour Rhythm'), el('span', 'card-meta', `Peak: ${fmtHour(s.peakHour)}`));
  const maxHr = Math.max(1, ...s.hourOfDay);
  const bars = el('div', 'hours-bars');
  for (let h = 0; h < 24; h++) {
    const val = s.hourOfDay[h] ?? 0;
    const bar = el('div', `hour-bar${h === s.peakHour && val > 0 ? ' peak' : ''}`);
    bar.style.height = `${Math.max(4, Math.round((val / maxHr) * 100))}%`;
    const pct = s.totalMs > 0 ? Math.round((val / s.totalMs) * 1000) / 10 : 0;
    bar.title = `${String(h).padStart(2, '0')}:00 · ${fmtDuration(val)} (${pct}%)`;
    bars.append(bar);
  }
  const axis = el('div', 'hours-axis');
  axis.append(el('span', '', '12am'), el('span', '', '6am'), el('span', '', '12pm'), el('span', '', '6pm'), el('span', '', '11pm'));
  hrCard.append(hrHead, bars, axis);

  // 2. Weekday Rhythm (Mon-Sun)
  const wdCard = el('section', 'chart-card');
  const wdNames = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const maxWd = Math.max(1, ...s.weekdayMs);
  const bestWdIdx = s.weekdayMs.indexOf(maxWd);
  const wdHead = el('div', 'card-header');
  wdHead.append(
    el('h3', '', 'Weekly Rhythm'),
    el('span', 'card-meta', s.activeDays > 0 ? `Top day: ${wdNames[bestWdIdx]}` : 'No day data'),
  );
  const wdList = el('div', 'weekday-list');
  for (let i = 0; i < 7; i++) {
    const val = s.weekdayMs[i] ?? 0;
    const row = el('div', `wd-row${i === bestWdIdx && val > 0 ? ' best' : ''}`);
    row.append(el('span', '', wdNames[i]!));
    const track = el('div', 'wd-track');
    const fill = el('div', 'wd-fill');
    fill.style.width = `${Math.round((val / maxWd) * 100)}%`;
    track.append(fill);
    row.append(track, el('span', 'wd-val', fmtDuration(val)));
    wdList.append(row);
  }
  wdCard.append(wdHead, wdList);

  // 3. Recent 56-Day Activity Heatmap
  const heatCard = el('section', 'chart-card');
  const heatHead = el('div', 'card-header');
  heatHead.append(el('h3', '', 'Recent 8-Week Activity'), el('span', 'card-meta', `${s.activeDays} active days`));
  const wrap = el('div', 'heatmap-wrap');
  const gridCells = el('div', 'heatmap-grid');
  const today = new Date();
  const recentDates: string[] = [];
  for (let i = 55; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() - i);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    recentDates.push(`${y}-${m}-${day}`);
  }
  const maxHeat = Math.max(1, ...recentDates.map((d) => s.dayMs[d] ?? 0));
  for (const iso of recentDates) {
    const ms = s.dayMs[iso] ?? 0;
    const ratio = ms / maxHeat;
    const level = ms <= 0 ? '' : ratio > 0.75 ? 'l4' : ratio > 0.45 ? 'l3' : ratio > 0.2 ? 'l2' : 'l1';
    const cell = el('div', `heat-cell ${level}`.trim());
    cell.title = `${iso}: ${fmtDuration(ms)}`;
    gridCells.append(cell);
  }
  const legend = el('div', 'heatmap-legend');
  legend.append(el('span', '', '56 days ago'));
  const lgCells = el('div', 'legend-cells');
  lgCells.append(el('span', 'heat-cell'), el('span', 'heat-cell l1'), el('span', 'heat-cell l2'), el('span', 'heat-cell l3'), el('span', 'heat-cell l4'));
  legend.append(lgCells, el('span', '', 'Today'));
  wrap.append(gridCells, legend);
  heatCard.append(heatHead, wrap);

  // 4. Device Split + Monthly Timeline
  const devCard = el('section', 'chart-card');
  const devHead = el('div', 'card-header');
  devHead.append(el('h3', '', 'Browser vs Phone & Monthly Trend'), el('span', 'card-meta', `${s.monthlyBreakdown.length} active month(s)`));
  const totalAll = Math.max(1, combined.browserTotalMs + combined.mobileTotalMs);
  const bPct = combined.browserTotalMs > 0 ? Math.round((combined.browserTotalMs / totalAll) * 100) : 0;
  const mPct = combined.mobileTotalMs > 0 ? Math.round((combined.mobileTotalMs / totalAll) * 100) : 0;

  const devBars = el('div', 'device-bars');
  for (const rowData of [
    {
      label: 'Browser (BitChord Web & YouTube Music)',
      val: `${fmtDuration(combined.browserTotalMs)} · ${combined.browserTotalPlays} plays (${bPct}%)`,
      pct: bPct,
      cls: 'web',
    },
    {
      label: combined.peer ? `Phone (${combined.peer.deviceName})` : 'Phone (Android Backup)',
      val: `${fmtDuration(combined.mobileTotalMs)} · ${combined.mobileTotalPlays} plays (${mPct}%)`,
      pct: mPct,
      cls: 'phone',
    },
  ]) {
    const r = el('div', 'dev-row');
    const h = el('div', 'dev-head');
    h.append(el('span', '', rowData.label), el('strong', '', rowData.val));
    const tr = el('div', 'dev-track');
    const fl = el('div', `dev-fill ${rowData.cls}`);
    fl.style.width = `${rowData.pct}%`;
    tr.append(fl);
    r.append(h, tr);
    devBars.append(r);
  }

  if (s.monthlyBreakdown.length > 0) {
    const mList = el('div', 'month-bars');
    const maxM = Math.max(1, ...s.monthlyBreakdown.map((m) => m.ms));
    for (const m of s.monthlyBreakdown.slice(-6).reverse()) {
      const r = el('div', 'wd-row');
      r.append(el('span', '', m.month.slice(2)));
      const tr = el('div', 'wd-track');
      const fl = el('div', 'wd-fill');
      fl.style.width = `${Math.round((m.ms / maxM) * 100)}%`;
      tr.append(fl);
      r.append(tr, el('span', 'wd-val', fmtDuration(m.ms)));
      mList.append(r);
    }
    devCard.append(devHead, devBars, mList);
  } else {
    devCard.append(devHead, devBars);
  }

  grid.replaceChildren(hrCard, wdCard, heatCard, devCard);
}

interface ChartItem {
  title: string;
  subtitle: string;
  art: string | null;
  plays: number;
  ms: number;
  href: string | null;
}

function buildChartCard(id: string, heading: string, rawRows: ChartItem[], circle = false, fallbackGlyph = '♪'): HTMLElement {
  const q = searchQuery.trim().toLowerCase();
  const filtered = q
    ? rawRows.filter((r) => r.title.toLowerCase().includes(q) || r.subtitle.toLowerCase().includes(q))
    : rawRows;
  const sorted = [...filtered].sort((a, b) =>
    currentSort === 'plays' ? b.plays - a.plays || b.ms - a.ms : b.ms - a.ms || b.plays - a.plays,
  );

  const card = el('section', 'chart-card');
  const head = el('div', 'card-header');
  head.append(el('h3', '', heading), el('span', 'card-meta', `${sorted.length} total`));
  card.append(head);

  if (!sorted.length) {
    card.append(
      el(
        'p',
        'empty',
        q ? 'No matches for this filter.' : 'No listening data yet. Play music in BitChord Web / YouTube Music or put your Android backup file below!',
      ),
    );
    return card;
  }

  const maxMetric = Math.max(1, ...sorted.map((r) => (currentSort === 'plays' ? r.plays : r.ms)));
  const limit = expandedCharts.has(id) ? Math.min(sorted.length, 50) : Math.min(sorted.length, 10);
  const ul = el('ul', 'chart-list');

  for (let i = 0; i < limit; i++) {
    const r = sorted[i]!;
    const li = el('li', 'chart-row');
    li.append(el('span', `rank${i < 3 ? ' top3' : ''}`, String(i + 1)));
    li.append(artNode(r.art, circle, fallbackGlyph));

    const meta = el('div', 'row-meta');
    const titleEl = r.href
      ? Object.assign(el('a', 'row-title', r.title), { href: r.href, target: '_blank', rel: 'noopener' })
      : el('span', 'row-title', r.title);
    const bar = el('div', 'row-bar');
    const fill = el('div', 'row-bar-fill');
    const val = currentSort === 'plays' ? r.plays : r.ms;
    fill.style.width = `${Math.max(4, Math.round((val / maxMetric) * 100))}%`;
    bar.append(fill);
    meta.append(titleEl, el('span', 'row-sub', r.subtitle), bar);

    const right = el('div', 'row-right');
    right.append(
      el('span', 'row-plays', `${r.plays.toLocaleString()} play${r.plays === 1 ? '' : 's'}`),
      el('span', 'row-time', fmtDuration(r.ms)),
    );
    li.append(meta, right);
    ul.append(li);
  }
  card.append(ul);

  if (sorted.length > 10) {
    const toggleBtn = el(
      'button',
      'btn btn-ghost btn-sm',
      expandedCharts.has(id) ? 'Show top 10' : `Show top ${Math.min(sorted.length, 50)}`,
    );
    toggleBtn.onclick = () => {
      if (expandedCharts.has(id)) expandedCharts.delete(id);
      else expandedCharts.add(id);
      if (lastCombined) renderCharts(normalizeSummary(lastCombined.summary));
    };
    card.append(toggleBtn);
  }
  return card;
}

function renderCharts(s: ReplaySummary): void {
  const songRows: ChartItem[] = s.songs.map((song) => ({
    title: song.title,
    subtitle: `${song.artist || 'Unknown'}${song.album ? ` · ${song.album}` : ''}`,
    art: safeArt(song.art, song.id),
    plays: song.plays,
    ms: song.ms,
    href: ytWatchLink(song.id),
  }));
  const artistRows: ChartItem[] = s.artists.map((ar) => ({
    title: ar.title,
    subtitle: `${ar.plays} plays · ${fmtDuration(ar.ms)}`,
    art: safeArt(ar.artworkUrl),
    plays: ar.plays,
    ms: ar.ms,
    href: ytBrowseLink('artist', ar.browseId),
  }));
  const albumRows: ChartItem[] = s.albums.map((al) => ({
    title: al.title,
    subtitle: `${al.subtitle || 'Album'}`,
    art: safeArt(al.artworkUrl),
    plays: al.plays,
    ms: al.ms,
    href: ytBrowseLink('album', al.browseId),
  }));

  const q = searchQuery.trim().toLowerCase();
  const countBadge = byId('search-count');
  if (countBadge) {
    if (q) {
      const matchCount = [...songRows, ...artistRows, ...albumRows].filter(
        (r) => r.title.toLowerCase().includes(q) || r.subtitle.toLowerCase().includes(q),
      ).length;
      countBadge.textContent = `${matchCount} match${matchCount === 1 ? '' : 'es'}`;
    } else {
      countBadge.textContent = '';
    }
  }

  byId('charts')?.replaceChildren(
    buildChartCard('songs', 'Top Songs', songRows, false, '♪'),
    buildChartCard('artists', 'Top Artists', artistRows, true, '🎤'),
    buildChartCard('albums', 'Top Albums', albumRows, false, '💿'),
  );
}

// ---- Story Mode ----

function buildStorySlides(combined: CombinedReplayState): HTMLElement[] {
  const s = normalizeSummary(combined.summary);
  const totalMin = Math.round(s.totalMs / 60_000);
  const slides: HTMLElement[] = [];

  slides.push(
    (() => {
      const box = el('div', 'story-stage');
      box.append(
        el('div', 'story-kicker', s.label),
        el('div', 'story-big', `${totalMin.toLocaleString()} min`),
        el(
          'div',
          'story-sub',
          `You spun ${s.distinctSongs} unique tracks across ${s.distinctArtists} artists (${s.totalPlays.toLocaleString()} plays).`,
        ),
      );
      return box;
    })(),
  );

  if (s.songs[0]) {
    const t = s.songs[0];
    const art = safeArt(t.art, t.id);
    const box = el('div', 'story-stage');
    if (art) {
      const img = el('img', 'story-art') as HTMLImageElement;
      img.src = art;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => img.remove();
      box.append(img);
    }
    box.append(
      el('div', 'story-kicker', 'Your #1 Track'),
      el('div', 'story-big', t.title),
      el('div', 'story-sub', `${t.artist} · Played ${t.plays} times (${fmtDuration(t.ms)})`),
    );
    slides.push(box);
  }

  if (s.songs.length > 1) {
    const box = el('div', 'story-stage');
    box.append(el('div', 'story-kicker', 'Top 5 Tracks'));
    const list = el('div', 'story-top5');
    for (let i = 0; i < Math.min(5, s.songs.length); i++) {
      const t = s.songs[i]!;
      const row = el('div', 'story-top5-row');
      row.append(el('strong', '', `#${i + 1}`));
      const art = safeArt(t.art, t.id);
      if (art) {
        const img = el('img', '') as HTMLImageElement;
        img.src = art;
        img.alt = '';
        img.referrerPolicy = 'no-referrer';
        img.onerror = () => img.remove();
        row.append(img);
      }
      const txt = el('div', '');
      txt.style.minWidth = '0';
      txt.style.flex = '1';
      txt.append(
        el('div', 'row-title', t.title),
        el('div', 'row-sub', `${t.artist || 'Unknown'} · ${t.plays} plays (${fmtDuration(t.ms)})`),
      );
      row.append(txt);
      list.append(row);
    }
    box.append(list);
    slides.push(box);
  }

  if (s.artists[0]) {
    const ar = s.artists[0];
    const art = safeArt(ar.artworkUrl);
    const box = el('div', 'story-stage');
    if (art) {
      const img = el('img', 'story-art circle') as HTMLImageElement;
      img.src = art;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.onerror = () => img.remove();
      box.append(img);
    }
    box.append(
      el('div', 'story-kicker', 'Top Artist'),
      el('div', 'story-big', ar.title),
      el('div', 'story-sub', `${fmtDuration(ar.ms)} of playtime — ${s.topArtistSharePct}% of your ${s.label.toLowerCase()} listening.`),
    );
    slides.push(box);
  }

  slides.push(
    (() => {
      const box = el('div', 'story-stage');
      box.append(
        el('div', 'story-kicker', 'Listening Style'),
        el('div', 'story-big', listenerPersona(s.peakHour)),
        el(
          'div',
          'story-sub',
          `Most active around ${fmtHour(s.peakHour)} · Longest streak: ${s.longestStreakDays} days` +
            (s.busiestDay ? ` · Biggest day: ${fmtDayLabel(s.busiestDay)} (${fmtDuration(s.busiestDayMs)})` : ''),
        ),
      );
      return box;
    })(),
  );

  return slides;
}

function renderStoryModal(): void {
  if (!lastCombined) return;
  const slides = buildStorySlides(lastCombined);
  if (!slides.length) return;
  storyIndex = Math.max(0, Math.min(storyIndex, slides.length - 1));

  byId('story-progress')?.replaceChildren(
    ...slides.map((_, i) => el('div', `story-seg${i < storyIndex ? ' done' : i === storyIndex ? ' active' : ''}`)),
  );
  byId('story-stage')?.replaceChildren(...slides[storyIndex]!.childNodes);
  const counter = byId('story-counter');
  if (counter) counter.textContent = `${storyIndex + 1} / ${slides.length}`;
  const prevBtn = byId('story-prev') as HTMLButtonElement | null;
  if (prevBtn) prevBtn.disabled = storyIndex === 0;
  const nextBtn = byId('story-next') as HTMLButtonElement | null;
  if (nextBtn) nextBtn.textContent = storyIndex === slides.length - 1 ? 'Done' : 'Next →';
}

// ---- Shareable PNG Poster Generator ----

function downloadBlobUrl(filename: string, url: string): void {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
}

function exportPosterPng(combined: CombinedReplayState): void {
  const s = normalizeSummary(combined.summary);
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const grad = ctx.createLinearGradient(0, 0, 1080, 1350);
  grad.addColorStop(0, '#4f131b');
  grad.addColorStop(0.45, '#191422');
  grad.addColorStop(1, '#0e1118');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1080, 1350);

  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  ctx.font = '700 28px "DM Sans", system-ui, sans-serif';
  ctx.fillText(`BITCHORD REPLAY · ${s.label.toUpperCase()}`, 76, 104);

  const mins = Math.round(s.totalMs / 60_000);
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 96px "DM Sans", system-ui, sans-serif';
  ctx.fillText(`${mins.toLocaleString()} min`, 76, 214);

  ctx.fillStyle = 'rgba(255,255,255,0.78)';
  ctx.font = '500 30px "DM Sans", system-ui, sans-serif';
  ctx.fillText(
    `${s.totalPlays.toLocaleString()} plays  ·  ${s.distinctSongs} songs  ·  ${s.activeDays} active days  ·  ${s.longestStreakDays}d streak`,
    76,
    268,
  );

  ctx.fillStyle = '#fa586a';
  ctx.font = '700 24px "DM Sans", system-ui, sans-serif';
  ctx.fillText('TOP SONGS', 76, 360);

  let y = 415;
  for (let i = 0; i < Math.min(5, s.songs.length); i++) {
    const song = s.songs[i]!;
    ctx.fillStyle = '#fa586a';
    ctx.font = '700 32px "DM Sans", system-ui, sans-serif';
    ctx.fillText(`${i + 1}`, 76, y);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 32px "DM Sans", system-ui, sans-serif';
    ctx.fillText(song.title.slice(0, 40), 132, y);

    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.font = '500 24px "DM Sans", system-ui, sans-serif';
    ctx.fillText(`${song.artist || 'Unknown'}  ·  ${song.plays} plays (${fmtDuration(song.ms)})`, 132, y + 34);
    y += 96;
  }

  ctx.fillStyle = '#60a5fa';
  ctx.font = '700 24px "DM Sans", system-ui, sans-serif';
  ctx.fillText('TOP ARTISTS', 76, 945);

  y = 995;
  for (let i = 0; i < Math.min(5, s.artists.length); i++) {
    const ar = s.artists[i]!;
    ctx.fillStyle = '#60a5fa';
    ctx.font = '700 28px "DM Sans", system-ui, sans-serif';
    ctx.fillText(`${i + 1}`, 76, y);

    ctx.fillStyle = '#ffffff';
    ctx.font = '700 28px "DM Sans", system-ui, sans-serif';
    ctx.fillText(`${ar.title.slice(0, 32)}`, 132, y);

    ctx.fillStyle = 'rgba(255,255,255,0.65)';
    ctx.font = '500 24px "DM Sans", system-ui, sans-serif';
    ctx.fillText(`${fmtDuration(ar.ms)} · ${ar.plays} plays`, 660, y);
    y += 54;
  }

  ctx.fillStyle = 'rgba(255,255,255,0.48)';
  ctx.font = '500 22px "DM Sans", system-ui, sans-serif';
  ctx.fillText(`Peak hour: ${fmtHour(s.peakHour)} (${listenerPersona(s.peakHour)})  ·  bitchord-8bw.pages.dev`, 76, 1286);

  const url = canvas.toDataURL('image/png');
  downloadBlobUrl(`bitchord-replay-${currentPeriod.toLowerCase()}.png`, url);
}

// ---- Main Refresh & Event Wiring ----

function setStatusMsg(text: string, isError = false): void {
  const node = byId('sync-msg');
  if (!node) return;
  node.textContent = text;
  node.className = isError ? 'status-msg error' : 'status-msg';
}

function downloadJson(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  downloadBlobUrl(filename, url);
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

async function importBackupFile(file: File): Promise<void> {
  try {
    const rawText = await file.text();
    const res = await call<{ peer: { listening: unknown[] }; autoDetectedPreviousMerge: boolean }>('replay.importBackup', {
      rawText,
      fileName: file.name,
    });
    setStatusMsg(
      `Imported ${file.name} (${res.peer.listening.length} month buckets).` +
        (res.autoDetectedPreviousMerge ? ' Detected previous merge and prevented double-counting.' : ''),
    );
    await refresh();
  } catch (err) {
    setStatusMsg(err instanceof Error ? err.message : String(err), true);
  }
}

async function refresh(): Promise<void> {
  const [{ combined, active, settings, openMusicTabs, openTabsList, trackerDebug }, pingInfo] = await Promise.all([
    call<{
      combined: CombinedReplayState;
      active: ActivePlaybackState | null;
      settings: TrackerSettings;
      openMusicTabs?: number;
      openTabsList?: OpenTabInfo[];
      trackerDebug?: TrackerDebugSnapshot;
    }>('replay.summary', { period: currentPeriod, source: currentSource }),
    call<{ version?: string }>('ping', {}).catch(() => ({ version: undefined })),
  ]);

  const manifestVersion = ext.runtime.getManifest().version;
  const isStaleWorker =
    (pingInfo.version !== undefined && pingInfo.version !== manifestVersion) ||
    !Array.isArray(combined.summary?.weekdayMs);

  const staleBanner = byId('stale-banner');
  const staleMsg = byId('stale-msg');
  if (staleBanner) {
    if (isStaleWorker) {
      staleBanner.classList.remove('hidden');
      if (staleMsg) {
        staleMsg.textContent =
          `Extension files are v${manifestVersion}, but your browser's background worker is still running ` +
          `${pingInfo.version ? `v${pingInfo.version}` : 'an older version'}. Click Reload Extension once to activate all fixes.`;
      }
    } else {
      staleBanner.classList.add('hidden');
    }
  }

  const s = normalizeSummary(combined.summary);
  lastCombined = { ...combined, summary: s };

  const periodLabelEl = byId('period-label');
  if (periodLabelEl) periodLabelEl.textContent = s.label;
  const subMetaEl = byId('sub-meta');
  if (subMetaEl) {
    subMetaEl.textContent = `${s.distinctSongs.toLocaleString()} songs · ${s.distinctArtists.toLocaleString()} artists · ${s.totalPlays.toLocaleString()} plays`;
  }

  const hasData = s.totalMs > 0 || s.songs.length > 0;
  const storyBtn = byId('play-story') as HTMLButtonElement | null;
  if (storyBtn) storyBtn.disabled = !hasData;
  const posterBtn = byId('save-poster') as HTMLButtonElement | null;
  if (posterBtn) posterBtn.disabled = !hasData;

  renderLiveBanner(active, openMusicTabs ?? 0);
  renderDebugger(openTabsList ?? [], trackerDebug, pingInfo.version ?? null);

  const syncSub = byId('sync-status');
  const snapBadge = byId('snapshot-badge');
  if (syncSub) {
    if (combined.peer) {
      const dt = new Date(combined.peer.importedAt).toLocaleString();
      syncSub.textContent =
        `Phone snapshot loaded (${combined.peer.fileName}, imported ${dt}, ${combined.peer.listening.length} month(s))` +
        (combined.subtractedPreviousMerge ? ' · Auto-deduplicated previous browser merge.' : '.');
    } else {
      syncSub.textContent =
        'No phone backup imported yet. Click "Put Phone Sync File (.json)" or drop your Android backup below.';
    }
  }
  if (snapBadge) {
    if (combined.peer) {
      snapBadge.textContent = `Phone: ${fmtDuration(combined.mobileTotalMs)}`;
      snapBadge.classList.remove('hidden');
    } else {
      snapBadge.classList.add('hidden');
    }
  }

  const dedup = byId('opt-dedup') as HTMLInputElement | null;
  if (dedup) dedup.checked = combined.meta?.deduplicateMerged ?? true;
  const optYtm = byId('opt-ytm') as HTMLInputElement | null;
  if (optYtm) optYtm.checked = settings.trackYouTubeMusic;
  const optWeb = byId('opt-web') as HTMLInputElement | null;
  if (optWeb) optWeb.checked = settings.trackBitChordWeb;
  const optEnrich = byId('opt-enrich') as HTMLInputElement | null;
  if (optEnrich) optEnrich.checked = settings.enrichMetadata;

  renderHero(combined, s);
  renderKpis(s);
  renderInsights(combined, s);
  renderCharts(s);
}

function reloadExtensionWorker(): void {
  try {
    ext.runtime.reload();
  } catch {
    location.reload();
  }
}

// Navigation & Links
const tutLink = byId('open-tutorial') as HTMLAnchorElement | null;
if (tutLink) tutLink.href = ext.runtime.getURL('/tutorial.html');
const syncTutLink = byId('sync-tutorial-link') as HTMLAnchorElement | null;
if (syncTutLink) syncTutLink.href = `${ext.runtime.getURL('/tutorial.html')}#sync`;
const openWeb = byId('open-web-player') as HTMLAnchorElement | null;
if (openWeb) openWeb.href = WEB_PLAYER_URL;

byId('reload-ext-banner')?.addEventListener('click', reloadExtensionWorker);
byId('reload-ext-debug')?.addEventListener('click', reloadExtensionWorker);
byId('toggle-debugger')?.addEventListener('click', () => {
  byId('debug-panel')?.classList.toggle('hidden');
});

byId('period-tabs')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-period]') as HTMLButtonElement | null;
  if (!btn) return;
  currentPeriod = btn.dataset.period as ReplayPeriod;
  for (const b of document.querySelectorAll('#period-tabs button')) b.classList.remove('active');
  btn.classList.add('active');
  void refresh();
});

byId('source-pills')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-source]') as HTMLButtonElement | null;
  if (!btn) return;
  currentSource = btn.dataset.source as 'combined' | 'browser' | 'mobile';
  for (const b of document.querySelectorAll('#source-pills button')) b.classList.remove('active');
  btn.classList.add('active');
  void refresh();
});

byId('sort-pills')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-sort]') as HTMLButtonElement | null;
  if (!btn) return;
  currentSort = btn.dataset.sort as 'ms' | 'plays';
  for (const b of document.querySelectorAll('#sort-pills button')) b.classList.remove('active');
  btn.classList.add('active');
  if (lastCombined) renderCharts(normalizeSummary(lastCombined.summary));
});

byId('chart-search')?.addEventListener('input', (e) => {
  searchQuery = (e.target as HTMLInputElement).value;
  if (lastCombined) renderCharts(normalizeSummary(lastCombined.summary));
});

byId('rescan-tabs')?.addEventListener('click', async () => {
  try {
    const { tabsFound } = await call<{ tabsFound: number }>('replay.rescanTabs', {});
    setStatusMsg(
      tabsFound > 0
        ? `Attached tracker to ${tabsFound} open music tab(s). Press Play if paused!`
        : 'No open BitChord Web (bitchord-8bw.pages.dev) or YouTube Music tabs found right now.',
    );
    await refresh();
  } catch (err) {
    setStatusMsg(err instanceof Error ? err.message : String(err), true);
  }
});

// Story Modal controls
const storyModal = byId('story-modal');
byId('play-story')?.addEventListener('click', () => {
  if (!lastCombined) return;
  storyIndex = 0;
  renderStoryModal();
  storyModal?.classList.remove('hidden');
});
byId('story-close')?.addEventListener('click', () => storyModal?.classList.add('hidden'));
byId('story-prev')?.addEventListener('click', () => {
  storyIndex = Math.max(0, storyIndex - 1);
  renderStoryModal();
});
byId('story-next')?.addEventListener('click', () => {
  if (!lastCombined) return;
  const total = buildStorySlides(lastCombined).length;
  if (storyIndex >= total - 1) storyModal?.classList.add('hidden');
  else {
    storyIndex += 1;
    renderStoryModal();
  }
});
document.addEventListener('keydown', (e) => {
  if (!storyModal || storyModal.classList.contains('hidden')) return;
  if (e.key === 'Escape') storyModal.classList.add('hidden');
  else if (e.key === 'ArrowRight') byId('story-next')?.click();
  else if (e.key === 'ArrowLeft') byId('story-prev')?.click();
});

byId('save-poster')?.addEventListener('click', () => {
  if (lastCombined) exportPosterPng(lastCombined);
});

// Put / Import File button + drag-and-drop dropzone
const importInput = byId('import-file') as HTMLInputElement | null;
byId('put-sync-btn')?.addEventListener('click', () => importInput?.click());

const dropzone = byId('dropzone');
dropzone?.addEventListener('dragover', (e) => {
  e.preventDefault();
  dropzone.classList.add('dragover');
});
dropzone?.addEventListener('dragleave', () => dropzone.classList.remove('dragover'));
dropzone?.addEventListener('drop', (e) => {
  e.preventDefault();
  dropzone.classList.remove('dragover');
  const file = e.dataTransfer?.files?.[0];
  if (file) void importBackupFile(file);
});

importInput?.addEventListener('change', async () => {
  const file = importInput.files?.[0];
  if (!file) return;
  await importBackupFile(file);
  importInput.value = '';
});

byId('export-backup')?.addEventListener('click', async () => {
  try {
    const res = await call<{ filename: string; json: string }>('replay.exportBackup', {});
    downloadJson(res.filename, res.json);
    setStatusMsg(`Downloaded ${res.filename}. On Android: Settings → Your data → Import data.`);
    await refresh();
  } catch (err) {
    setStatusMsg(err instanceof Error ? err.message : String(err), true);
  }
});

byId('export-sync-bundle')?.addEventListener('click', async () => {
  try {
    const bundle = await call<{
      manifestName: string;
      manifest: Record<string, unknown>;
      months: Array<{ name: string; data: unknown }>;
    }>('replay.exportSyncBundle', {});
    downloadJson(
      `bitchord-replaysync-${new Date().toISOString().slice(0, 10)}.json`,
      JSON.stringify(bundle, null, 2),
    );
    setStatusMsg(`Exported ReplaySync bundle (${bundle.months.length} months).`);
  } catch (err) {
    setStatusMsg(err instanceof Error ? err.message : String(err), true);
  }
});

byId('opt-dedup')?.addEventListener('change', async (e) => {
  const checked = (e.target as HTMLInputElement).checked;
  await call('replay.updateMeta', { deduplicateMerged: checked });
  await refresh();
});

for (const [id, key] of [
  ['opt-ytm', 'trackYouTubeMusic'],
  ['opt-web', 'trackBitChordWeb'],
  ['opt-enrich', 'enrichMetadata'],
] as const) {
  byId(id)?.addEventListener('change', async (e) => {
    const checked = (e.target as HTMLInputElement).checked;
    await call('replay.updateSettings', { [key]: checked });
  });
}

byId('clear-peer')?.addEventListener('click', async () => {
  await call('replay.clearPeer', {});
  setStatusMsg('Removed imported mobile snapshot.');
  await refresh();
});

byId('clear-local')?.addEventListener('click', async () => {
  if (!confirm('Clear all browser-recorded Replay stats?')) return;
  await call('replay.clearLocal', {});
  setStatusMsg('Cleared browser listening stats.');
  await refresh();
});

ext.storage?.onChanged?.addListener((changes, area) => {
  if (area !== 'local') return;
  if (Object.keys(changes).some((k) => k.startsWith('replay.'))) {
    void refresh();
  }
});

void refresh().catch((err) => {
  setStatusMsg(err instanceof Error ? err.message : String(err), true);
});
setInterval(() => void refresh().catch(() => undefined), 4_000);
