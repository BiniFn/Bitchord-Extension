import { ext, sendRuntimeMessageWithRetry } from '../../lib/ext.ts';
import type { CombinedReplayState } from '../../lib/mobileSync.ts';
import {
  BRIDGE_CHANNEL,
  BRIDGE_PROTOCOL,
  type BridgeResponse,
  type SpotifyAuthState,
  type YtAuthState,
} from '../../shared/protocol.ts';
import { WEB_PLAYER_URL } from '../../site.config.ts';

async function call<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
  const response = await sendRuntimeMessageWithRetry<BridgeResponse<T>>({
    channel: BRIDGE_CHANNEL,
    protocol: BRIDGE_PROTOCOL,
    direction: 'to-extension',
    id: `tut-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    method,
    params,
  });
  if (!response.ok) throw new Error(response.error.message);
  return response.result;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function pill(label: string, value: string, tone: 'ok' | 'warn' | 'err' | '', detail: string): HTMLElement {
  const box = el('div', 'stat-pill');
  box.append(el('span', 'stat-label', label), el('span', `stat-value ${tone}`.trim(), value), el('span', 'stat-detail', detail));
  return box;
}

async function checkStatus(): Promise<void> {
  const grid = document.getElementById('status-grid');
  if (!grid) return;
  const manifestVersion = ext.runtime.getManifest().version;
  const badge = document.getElementById('version-badge');
  if (badge) badge.textContent = `v${manifestVersion}`;

  const [pingRes, ytRes, spotifyRes, replayRes] = await Promise.all([
    call<{ version: string; browser: string }>('ping').catch((e) => ({ error: String(e) })),
    call<YtAuthState>('yt.authState', { refresh: false }).catch((e) => ({ error: String(e) })),
    call<SpotifyAuthState>('spotify.authState', { refresh: false }).catch((e) => ({ error: String(e) })),
    call<{ combined: CombinedReplayState; openMusicTabs?: number }>('replay.state').catch((e) => ({ error: String(e) })),
  ]);

  const cards: HTMLElement[] = [];

  if ('error' in pingRes) {
    cards.push(pill('Extension Worker', 'Unreachable', 'err', pingRes.error));
  } else if (pingRes.version !== manifestVersion) {
    cards.push(pill('Extension Worker', `Stale (${pingRes.version})`, 'warn', `Click Reload Worker to update to v${manifestVersion}`));
  } else {
    cards.push(pill('Extension Worker', `v${pingRes.version} Ready`, 'ok', `Running (${pingRes.browser})`));
  }

  if ('error' in ytRes) {
    cards.push(pill('YouTube Music', 'Error', 'err', ytRes.error));
  } else if (ytRes.signedIn && ytRes.active) {
    cards.push(pill('YouTube Music', ytRes.active.name, 'ok', ytRes.active.handle ?? 'Connected'));
  } else if (ytRes.browserSignedIn) {
    cards.push(pill('YouTube Music', 'Cookie detected', 'warn', ytRes.problem ?? 'Click Connect in popup'));
  } else {
    cards.push(pill('YouTube Music', 'Not signed in', 'warn', 'Sign into music.youtube.com first'));
  }

  if ('error' in spotifyRes) {
    cards.push(pill('Spotify', 'Optional', '', 'Not signed in'));
  } else if (spotifyRes.signedIn && spotifyRes.user) {
    cards.push(pill('Spotify', spotifyRes.user.name, 'ok', 'Connected for Canvas/import'));
  } else {
    cards.push(pill('Spotify', 'Optional / Off', '', spotifyRes.browserSignedIn ? 'Disconnected' : 'Sign in if needed'));
  }

  if ('error' in replayRes) {
    cards.push(pill('Replay & Sync', 'Error', 'err', replayRes.error));
  } else {
    const mins = Math.round((replayRes.combined.summary?.totalMs ?? 0) / 60_000);
    cards.push(
      pill(
        'Replay & Music Tabs',
        `${mins.toLocaleString()} min saved`,
        'ok',
        `${replayRes.openMusicTabs ?? 0} open music tab(s) · ${replayRes.combined.peer ? 'Phone synced' : 'No phone file yet'}`,
      ),
    );
  }

  grid.replaceChildren(...cards);
}

const webBtn = document.getElementById('btn-open-web') as HTMLAnchorElement | null;
if (webBtn) webBtn.href = WEB_PLAYER_URL;
const replayBtn = document.getElementById('btn-open-replay') as HTMLAnchorElement | null;
if (replayBtn) replayBtn.href = ext.runtime.getURL('/replay.html');

document.getElementById('check-status')?.addEventListener('click', () => void checkStatus());
document.getElementById('reload-worker')?.addEventListener('click', () => {
  try {
    ext.runtime.reload();
  } catch {
    location.reload();
  }
});

// Auto-highlight WebKit / Search Browser vs Chrome vs Firefox tab
function selectBrowserTab(name: string): void {
  for (const btn of document.querySelectorAll('#browser-tabs button')) {
    btn.classList.toggle('active', (btn as HTMLButtonElement).dataset.browser === name);
  }
  for (const pane of ['search', 'chrome', 'firefox']) {
    document.getElementById(`pane-${pane}`)?.classList.toggle('hidden', pane !== name);
  }
}

document.getElementById('browser-tabs')?.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button[data-browser]') as HTMLButtonElement | null;
  if (btn?.dataset.browser) selectBrowserTab(btn.dataset.browser);
});

const ua = navigator.userAgent;
if (/Firefox\//i.test(ua)) selectBrowserTab('firefox');
else if (/\bChrome\//i.test(ua) && !/Search/i.test(ua)) selectBrowserTab('chrome');
else selectBrowserTab('search');

void checkStatus();
