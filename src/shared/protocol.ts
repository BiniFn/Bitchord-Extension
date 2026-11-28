export const BRIDGE_PROTOCOL = 1;
export const BRIDGE_CHANNEL = 'bitchord-bridge';
export const TRACKER_BRIDGE_CHANNEL = 'bitchord-tracker-bridge';
export const EVENTS_PORT = 'bitchord-events';

export type Capability = 'yt' | 'yt.auth' | 'yt.stats' | 'addon' | 'lyrics' | 'spotify' | 'discord' | 'replay';
export type BrowserFamily = 'chromium' | 'firefox';

export interface HttpRequest {
  url: string;
  method?: 'GET' | 'POST' | 'HEAD';
  headers?: Record<string, string>;
  body?: string;
  bodyEncoding?: 'text' | 'base64';
}

export interface HttpResponse {
  status: number;
  headers: Record<string, string>;
  body: string;
  bodyEncoding: 'text' | 'base64';
  url: string;
}

export interface YtChannel {
  id: string;
  name: string;
  handle: string | null;
  avatarUrl: string | null;
  brand: boolean;
}

export interface YtAccount {
  authUser: string;
  name: string;
  email: string | null;
  avatarUrl: string | null;
  channels: YtChannel[];
}

export interface YtAuthState {
  browserSignedIn: boolean;
  connected: boolean;
  signedIn: boolean;
  accounts: YtAccount[];
  active: (YtChannel & { authUser: string }) | null;
  problem: string | null;
}

export interface SpotifyAuthState {
  browserSignedIn: boolean;
  connected: boolean;
  signedIn: boolean;
  user: { name: string; avatarUrl: string | null } | null;
  problem: string | null;
}

export interface SpotifyPlaylist {
  id: string;
  name: string;
  owner: string | null;
  imageUrl: string | null;
}

export interface SpotifyTrack {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  durationMs: number;
  imageUrl: string | null;
}

export interface SpotifyPage<T> {
  items: T[];
  total: number;
  raw: number;
}

export interface DiscordState {
  available: boolean;
  connected: boolean;
  enabled: boolean;
  user: { name: string; username: string; avatarUrl: string | null } | null;
  gateway: 'off' | 'connecting' | 'ready' | 'error';
  problem: string | null;
}

export interface DiscordPresenceOptions {
  activityType: 'listening' | 'playing' | 'watching' | 'competing';
  status: 'online' | 'idle' | 'dnd' | 'invisible';
  useDetails: boolean;
  activityName: string;
  button1Text: string;
  button1Visible: boolean;
  button2Text: string;
  button2Visible: boolean;
}

export interface DiscordNowPlaying {
  videoId: string;
  title: string;
  artist: string;
  album: string | null;
  artworkUrl: string | null;
  positionMs: number;
  durationMs: number;
  playbackRate: number;
}

export interface YtFetchParams extends HttpRequest {
  auth?: boolean;
}

export interface TrackSample {
  id: string;
  title: string;
  artist: string;
  album: string | null;
  albumId: string | null;
  artistId: string | null;
  artworkUrl: string | null;
  durationMs: number;
  positionMs: number;
  source: 'bitchord-web' | 'youtube-music';
}

export interface TrackerMainSnapshot {
  channel: typeof TRACKER_BRIDGE_CHANNEL;
  playing: boolean;
  durationMs: number;
  positionMs: number;
  title: string;
  artist: string;
  album: string | null;
  artworkUrl: string | null;
}

export type BridgeEvent =
  | { event: 'yt.authState'; data: YtAuthState }
  | { event: 'spotify.authState'; data: SpotifyAuthState }
  | { event: 'discord.state'; data: DiscordState }
  | { event: 'replay.updated'; data: { totalMs: number; totalPlays: number } };

export interface BridgeEventMessage {
  channel: typeof BRIDGE_CHANNEL;
  direction: 'event';
  payload: BridgeEvent;
}

export type BridgeErrorCode =
  | 'unsupported'
  | 'forbidden'
  | 'protocol'
  | 'network'
  | 'unauthenticated'
  | 'permission'
  | 'internal';

export interface BridgeError {
  code: BridgeErrorCode;
  message: string;
}

export interface BridgeRequest {
  channel: typeof BRIDGE_CHANNEL;
  protocol: number;
  direction: 'to-extension';
  id: string;
  method: string;
  params: Record<string, unknown>;
}

export type BridgeResponse<T = unknown> = {
  channel: typeof BRIDGE_CHANNEL;
  protocol: number;
  direction: 'to-page';
  id: string;
} & ({ ok: true; result: T } | { ok: false; error: BridgeError });

export function isBridgeRequest(value: unknown): value is BridgeRequest {
  const v = value as Partial<BridgeRequest> | null;
  return (
    typeof v === 'object' &&
    v !== null &&
    v.channel === BRIDGE_CHANNEL &&
    v.direction === 'to-extension' &&
    typeof v.id === 'string' &&
    typeof v.method === 'string'
  );
}

export function okResponse<T>(id: string, result: T): BridgeResponse<T> {
  return { channel: BRIDGE_CHANNEL, protocol: BRIDGE_PROTOCOL, direction: 'to-page', id, ok: true, result };
}

export function errorResponse(id: string, code: BridgeErrorCode, message: string): BridgeResponse<never> {
  return { channel: BRIDGE_CHANNEL, protocol: BRIDGE_PROTOCOL, direction: 'to-page', id, ok: false, error: { code, message } };
}
