import {
  BRIDGE_CHANNEL,
  BRIDGE_PROTOCOL,
  type BridgeResponse,
  type DiscordState,
  type SpotifyAuthState,
  type YtAuthState,
} from '../../shared/protocol.ts';
import { sanitizeArtworkUrl } from '../../lib/bucketMath.ts';
import { ext, sendRuntimeMessageWithRetry } from '../../lib/ext.ts';
import type { CombinedReplayState } from '../../lib/mobileSync.ts';
import type { ActivePlaybackState } from '../../lib/replayStore.ts';
import { LANDING_ORIGIN, WEB_PLAYER_URL } from '../../site.config.ts';

async function call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const response = await sendRuntimeMessageWithRetry<BridgeResponse<T>>({
    channel: BRIDGE_CHANNEL,
    protocol: BRIDGE_PROTOCOL,
    direction: 'to-extension',
    id: `popup-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    method,
    params,
  });
  if (!response.ok) throw new Error(response.error.message);
  return response.result;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function simpleRow(name: string, detail: string, actionNode?: HTMLElement): HTMLLIElement {
  const row = el('li', 'row');
  row.append(el('span', 'title', name));
  if (actionNode) {
    const right = el('span', '');
    right.style.display = 'flex';
    right.style.alignItems = 'center';
    right.style.gap = '8px';
    right.append(el('span', 'value', detail), actionNode);
    row.append(right);
  } else {
    row.append(el('span', 'value', detail));
  }
  return row;
}

function avatarOf(url: string | null | undefined): HTMLElement {
  if (!url) return el('span', 'avatar');
  const image = el('img', 'avatar');
  image.alt = '';
  image.referrerPolicy = 'no-referrer';
  image.src = url;
  return image;
}

function button(text: string, onClick: () => void, title?: string): HTMLButtonElement {
  const action = el('button', 'action', text);
  if (title) action.title = title;
  action.onclick = onClick;
  return action;
}

type YtOutcome = { state: YtAuthState; error?: undefined } | { state?: undefined; error: string } | null;
type SpotifyOutcome = { state: SpotifyAuthState; error?: undefined } | { state?: undefined; error: string } | null;
type DiscordOutcome = { state: DiscordState; error?: undefined } | { state?: undefined; error: string } | null;

let ytOutcome: YtOutcome = null;
let spotifyOutcome: SpotifyOutcome = null;
let discordOutcome: DiscordOutcome = null;
let replayOutcome: { combined: CombinedReplayState; active: ActivePlaybackState | null } | null = null;

function youtubeRows(): HTMLLIElement[] {
  if (!ytOutcome) return [simpleRow('YouTube Music', 'Checking…')];
  if ('error' in ytOutcome && ytOutcome.error !== undefined) {
    const retry = button('Retry', () => void loadYouTube(true));
    return [simpleRow('YouTube Music', 'Bridge retry failed', retry), el('li', 'row problem', ytOutcome.error)];
  }
  const state = ytOutcome.state!;
  const row = el('li', 'row account');
  let avatar: HTMLElement = el('span', 'avatar');
  const who = el('span', 'who');
  let action: HTMLElement;

  if (!state.browserSignedIn) {
    who.append(el('span', 'title', 'YouTube Music'), el('span', 'detail', 'Not signed in in this browser'));
    const link = el('a', 'action', 'Sign in');
    link.href = 'https://music.youtube.com/';
    link.target = '_blank';
    action = link;
  } else if (!state.connected || !state.active) {
    const detail = el('span', 'detail', state.connected ? 'Couldn’t read your account' : 'Disconnected');
    if (state.problem) detail.title = state.problem;
    who.append(el('span', 'title', 'YouTube Music'), detail);
    if (state.connected) {
      action = button('Retry', () => void loadYouTube(true));
    } else {
      action = button('Connect', () => void call<YtAuthState>('yt.setConnected', { connected: true }).then((s) => {
        ytOutcome = { state: s };
        render();
      }));
    }
  } else {
    if (state.active.avatarUrl) {
      const image = el('img', 'avatar');
      image.alt = '';
      image.referrerPolicy = 'no-referrer';
      image.src = state.active.avatarUrl;
      avatar = image;
    }
    who.append(el('span', 'title', state.active.name), el('span', 'detail', state.active.handle ?? 'YouTube Music'));
    action = button(
      'Disconnect',
      () => void call<YtAuthState>('yt.setConnected', { connected: false }).then((s) => {
        ytOutcome = { state: s };
        render();
      }),
      'Stop using this account in BitChord. You stay signed in to YouTube.',
    );
  }
  row.append(avatar, who, action);
  if (state.problem) {
    return [row, el('li', 'row problem', state.problem)];
  }
  return [row];
}

function spotifyRow(): HTMLLIElement {
  if (!spotifyOutcome) return simpleRow('Spotify', 'Checking…');
  if ('error' in spotifyOutcome && spotifyOutcome.error !== undefined) {
    return simpleRow('Spotify', 'Retry', button('Retry', () => void loadSpotify(true)));
  }
  const state = spotifyOutcome.state!;
  const row = el('li', 'row account');
  const who = el('span', 'who');
  let action: HTMLElement;
  if (!state.browserSignedIn) {
    who.append(el('span', 'title', 'Spotify'), el('span', 'detail', 'Not signed in in this browser'));
    action = button('Sign in', () => void call('spotify.signIn', {}));
  } else if (!state.connected) {
    who.append(el('span', 'title', 'Spotify'), el('span', 'detail', 'Disconnected'));
    action = button('Connect', () => void call<SpotifyAuthState>('spotify.setConnected', { connected: true }).then((s) => {
      spotifyOutcome = { state: s };
      render();
    }));
  } else if (!state.signedIn) {
    const detail = el('span', 'detail', 'Couldn’t read your account');
    if (state.problem) detail.title = state.problem;
    who.append(el('span', 'title', 'Spotify'), detail);
    action = button('Retry', () => void loadSpotify(true));
  } else {
    who.append(el('span', 'title', state.user?.name ?? 'Spotify'), el('span', 'detail', 'Spotify'));
    action = button(
      'Disconnect',
      () => void call<SpotifyAuthState>('spotify.setConnected', { connected: false }).then((s) => {
        spotifyOutcome = { state: s };
        render();
      }),
      'Stop using this account in BitChord. You stay signed in to Spotify.',
    );
  }
  row.append(avatarOf(state.user?.avatarUrl), who, action);
  return row;
}

function discordRow(): HTMLLIElement | null {
  if (!discordOutcome) return simpleRow('Discord', 'Checking…');
  if ('error' in discordOutcome && discordOutcome.error !== undefined) {
    return simpleRow('Discord', 'Unavailable');
  }
  const state = discordOutcome.state!;
  if (!state.available) return null;
  const row = el('li', 'row account');
  const who = el('span', 'who');
  let action: HTMLElement;
  if (!state.connected || !state.user) {
    who.append(el('span', 'title', 'Discord'), el('span', 'detail', 'Not connected'));
    action = button('Connect', () => void call('discord.connect', {}).then(() => window.close()));
  } else {
    const detail =
      state.gateway === 'ready'
        ? 'Showing what you play'
        : state.gateway === 'connecting'
          ? 'Connecting…'
          : state.gateway === 'error'
            ? (state.problem ?? 'Couldn’t connect')
            : state.enabled
              ? 'On, waiting for a song'
              : 'Presence off';
    who.append(el('span', 'title', state.user.name), el('span', 'detail', detail));
    action = button(
      'Disconnect',
      () => void call<DiscordState>('discord.disconnect', {}).then((s) => {
        discordOutcome = { state: s };
        render();
      }),
      'Forget this Discord account.',
    );
  }
  row.append(avatarOf(state.user?.avatarUrl), who, action);
  return row;
}

function renderNowPlaying(): void {
  const box = document.getElementById('now-playing')!;
  const active = replayOutcome?.active;
  if (!active || !active.playing) {
    box.classList.add('hidden');
    box.replaceChildren();
    return;
  }
  box.classList.remove('hidden');
  const artUrl = sanitizeArtworkUrl(active.track.artworkUrl, active.track.id);
  const art = artUrl
    ? Object.assign(el('img', 'np-art'), { src: artUrl, alt: '', referrerPolicy: 'no-referrer' })
    : el('span', 'np-art');
  const who = el('span', 'who');
  who.append(
    el('span', 'title', active.track.title),
    el('span', 'detail', active.track.artist || (active.track.source === 'youtube-music' ? 'YouTube Music' : 'BitChord Web')),
  );
  const badge = el('span', 'np-badge', '● Live');
  box.replaceChildren(art, who, badge);
}

function compactDur(ms: number): string {
  const min = Math.round(ms / 60_000);
  if (min < 60) return `${min}m`;
  const h = Math.floor(min / 60);
  const rem = min % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

function renderReplayCard(): void {
  const card = document.getElementById('replay-card')!;
  const openBtn = button('Replay & Sync', () => {
    void ext.tabs.create({ url: ext.runtime.getURL('/replay.html') });
  });
  if (!replayOutcome) {
    card.replaceChildren(simpleRow('Replay', 'Loading…', openBtn));
    return;
  }
  const { combined } = replayOutcome;
  const totalLabel = compactDur(combined.summary.totalMs);
  const browserLabel = compactDur(combined.browserTotalMs);
  const mobileLabel = compactDur(combined.mobileTotalMs);

  const row = el('div', 'row account');
  const icon = el('span', 'avatar');
  icon.style.display = 'grid';
  icon.style.placeItems = 'center';
  icon.style.fontWeight = '700';
  icon.style.color = 'var(--key)';
  icon.textContent = '▶';
  const who = el('span', 'who');
  who.append(
    el('span', 'title', `Replay · ${totalLabel} · ${combined.summary.totalPlays.toLocaleString()} plays`),
    el(
      'span',
      'detail',
      combined.peer
        ? `Web ${browserLabel} · Phone ${mobileLabel}`
        : `Browser ${browserLabel} · Tap to sync phone`,
    ),
  );
  row.append(icon, who, openBtn);
  card.replaceChildren(row);
}

const list = document.getElementById('integrations')!;

function render(): void {
  renderNowPlaying();
  const discord = discordRow();
  list.replaceChildren(
    ...youtubeRows(),
    spotifyRow(),
    ...(discord ? [discord] : []),
  );
  renderReplayCard();
}

async function loadYouTube(refresh = false): Promise<void> {
  if (refresh) {
    ytOutcome = null;
    render();
  }
  try {
    const state = await call<YtAuthState>('yt.authState', { refresh });
    ytOutcome = { state };
  } catch (err) {
    ytOutcome = { error: err instanceof Error ? err.message : String(err) };
  }
  render();
}

async function loadSpotify(refresh = false): Promise<void> {
  if (refresh) {
    spotifyOutcome = null;
    render();
  }
  try {
    const state = await call<SpotifyAuthState>('spotify.authState', { refresh });
    spotifyOutcome = { state };
  } catch (err) {
    spotifyOutcome = { error: err instanceof Error ? err.message : String(err) };
  }
  render();
}

async function loadDiscord(): Promise<void> {
  try {
    const state = await call<DiscordState>('discord.state', {});
    discordOutcome = { state };
  } catch (err) {
    discordOutcome = { error: err instanceof Error ? err.message : String(err) };
  }
  render();
}

async function loadReplay(): Promise<void> {
  try {
    replayOutcome = await call<{ combined: CombinedReplayState; active: ActivePlaybackState | null }>('replay.state', {});
  } catch {
    // ignore
  }
  render();
}

document.getElementById('version')!.textContent = `v${ext.runtime.getManifest().version}`;
(document.getElementById('site') as HTMLAnchorElement).href = WEB_PLAYER_URL;
(document.getElementById('site') as HTMLAnchorElement).title = `BitChord Web Player (${LANDING_ORIGIN})`;
const tutEl = document.getElementById('open-tutorial') as HTMLAnchorElement | null;
if (tutEl) tutEl.href = ext.runtime.getURL('/tutorial.html');

render();
void loadYouTube(false);
void loadSpotify(false);
void loadDiscord();
void loadReplay();

ext.storage?.onChanged?.addListener((changes, area) => {
  if (area === 'local' && Object.keys(changes).some((k) => k.startsWith('replay.'))) {
    void loadReplay();
  }
});
