import {
  BRIDGE_CHANNEL,
  BRIDGE_PROTOCOL,
  TRACKER_BRIDGE_CHANNEL,
  type BridgeRequest,
  type BridgeResponse,
  type HttpResponse,
  type TrackerMainSnapshot,
} from '../shared/protocol.ts';

declare const __WEBKIT_BUILD__: boolean;
const IS_WEBKIT_BUILD = typeof __WEBKIT_BUILD__ !== 'undefined' && __WEBKIT_BUILD__;

declare global {
  interface Window {
    __bitchordPageProxyLoaded?: boolean;
  }
}

const PROXY_HOSTS = new Set([
  'www.youtube.com',
  'music.youtube.com',
  'youtube.com',
  's.youtube.com',
  'suggestqueries-clients6.youtube.com',
  'suggestqueries.google.com',
  'i.ytimg.com',
  'yt3.ggpht.com',
  'yt3.googleusercontent.com',
  'lh3.googleusercontent.com',
]);

const NULL_BODY_STATUS = new Set([101, 204, 205, 304]);
const STRIP_RESPONSE_HEADERS = new Set(['content-encoding', 'content-length', 'transfer-encoding']);
const PROXY_TIMEOUT_MS = 45_000;

function isProxyEligibleUrl(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl, location.href);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (PROXY_HOSTS.has(url.hostname)) return true;
  return url.hostname === 'googlevideo.com' || url.hostname.endsWith('.googlevideo.com');
}

function looksLikeAppleWebKit(): boolean {
  const ua = navigator.userAgent;
  return /\bAppleWebKit\//i.test(ua) && !/\b(Chrome|Chromium|Edg|Firefox|OPR)\//i.test(ua);
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(base64: string): Uint8Array {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function headersToRecord(init?: HeadersInit | null): Record<string, string> {
  const out: Record<string, string> = {};
  if (!init) return out;
  new Headers(init).forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

async function encodeBody(body: BodyInit | null | undefined): Promise<{ body?: string; bodyEncoding?: 'text' | 'base64' }> {
  if (body == null) return {};
  if (typeof body === 'string') return { body, bodyEncoding: 'text' };
  if (body instanceof URLSearchParams) return { body: body.toString(), bodyEncoding: 'text' };
  if (body instanceof ArrayBuffer) return { body: toBase64(new Uint8Array(body)), bodyEncoding: 'base64' };
  if (ArrayBuffer.isView(body)) {
    return { body: toBase64(new Uint8Array(body.buffer, body.byteOffset, body.byteLength)), bodyEncoding: 'base64' };
  }
  if (body instanceof Blob) {
    return { body: toBase64(new Uint8Array(await body.arrayBuffer())), bodyEncoding: 'base64' };
  }
  return {};
}

interface PendingProxy {
  resolve: (value: HttpResponse) => void;
  reject: (reason: unknown) => void;
  timer: ReturnType<typeof setTimeout>;
  cleanupAbort?: () => void;
}

const pending = new Map<string, PendingProxy>();
let seq = 0;

function ensureMessageListener(): void {
  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const msg = event.data as BridgeResponse<HttpResponse> | null;
    if (!msg || typeof msg !== 'object' || msg.channel !== BRIDGE_CHANNEL || msg.direction !== 'to-page') return;
    const item = pending.get(msg.id);
    if (!item) return;
    pending.delete(msg.id);
    clearTimeout(item.timer);
    item.cleanupAbort?.();
    if (msg.ok) item.resolve(msg.result);
    else if (msg.error?.code === 'unsupported') {
      item.reject(new TypeError('BitChord background worker needs a reload (open Extensions manager or Popup to reload).'));
    } else {
      item.reject(new TypeError(msg.error?.message || 'Extension proxy fetch failed'));
    }
  });
}

function sendProxyRequest(
  url: string,
  method: 'GET' | 'POST' | 'HEAD',
  headers: Record<string, string>,
  encodedBody: { body?: string; bodyEncoding?: 'text' | 'base64' },
  signal?: AbortSignal | null,
): Promise<HttpResponse> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'));
  }
  const id = `bc-proxy-${Date.now().toString(36)}-${++seq}`;
  return new Promise<HttpResponse>((resolve, reject) => {
    const entry: PendingProxy = {
      resolve,
      reject,
      timer: setTimeout(() => {
        if (!pending.delete(id)) return;
        entry.cleanupAbort?.();
        reject(new TypeError('BitChord proxy fetch timed out'));
      }, PROXY_TIMEOUT_MS),
    };
    if (signal) {
      const onAbort = () => {
        if (!pending.delete(id)) return;
        clearTimeout(entry.timer);
        reject(new DOMException('The operation was aborted.', 'AbortError'));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      entry.cleanupAbort = () => signal.removeEventListener('abort', onAbort);
    }
    pending.set(id, entry);
    const req: BridgeRequest = {
      channel: BRIDGE_CHANNEL,
      protocol: BRIDGE_PROTOCOL,
      direction: 'to-extension',
      id,
      method: 'proxy.fetch',
      params: {
        url,
        method,
        headers,
        ...(encodedBody.body !== undefined && { body: encodedBody.body, bodyEncoding: encodedBody.bodyEncoding }),
      },
    };
    window.postMessage(req, location.origin);
  });
}

function toFetchResponse(res: HttpResponse, requestUrl: string, method: string): Response {
  const headers = new Headers();
  for (const [key, value] of Object.entries(res.headers ?? {})) {
    if (STRIP_RESPONSE_HEADERS.has(key.toLowerCase())) continue;
    try {
      headers.append(key, value);
    } catch {
      // skip forbidden/invalid header
    }
  }
  const hasNullBody = method === 'HEAD' || NULL_BODY_STATUS.has(res.status);
  const body = hasNullBody
    ? null
    : res.bodyEncoding === 'base64'
      ? (fromBase64(res.body) as unknown as BodyInit)
      : res.body;
  const response = new Response(body, { status: res.status || 200, headers });
  const resolvedUrl = res.url || requestUrl;
  try {
    Object.defineProperty(response, 'url', { value: resolvedUrl, configurable: true });
  } catch {
    // non-configurable on some engines
  }
  return response;
}

function installFetchProxy(): void {
  const nativeFetch = window.fetch.bind(window);
  let preferProxy = IS_WEBKIT_BUILD || looksLikeAppleWebKit();
  ensureMessageListener();

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const rawUrl = input instanceof Request ? input.url : input instanceof URL ? input.href : String(input);
    if (!isProxyEligibleUrl(rawUrl)) {
      return nativeFetch(input, init);
    }

    const methodRaw = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const credentials = init?.credentials ?? (input instanceof Request ? input.credentials : 'omit');
    if (credentials === 'include' || (methodRaw !== 'GET' && methodRaw !== 'POST' && methodRaw !== 'HEAD')) {
      return nativeFetch(input, init);
    }
    const method = methodRaw as 'GET' | 'POST' | 'HEAD';
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);

    const runViaProxy = async (clonedRequest: Request | null): Promise<Response> => {
      const mergedHeaders = {
        ...(input instanceof Request ? headersToRecord(input.headers) : {}),
        ...headersToRecord(init?.headers),
      };
      let encoded: { body?: string; bodyEncoding?: 'text' | 'base64' } = {};
      if (method === 'POST') {
        if (init?.body !== undefined) encoded = await encodeBody(init.body);
        else if (clonedRequest) encoded = await encodeBody(await clonedRequest.arrayBuffer());
      }
      const proxyRes = await sendProxyRequest(rawUrl, method, mergedHeaders, encoded, signal);
      return toFetchResponse(proxyRes, rawUrl, method);
    };

    if (preferProxy) {
      const cloneForProxy = input instanceof Request && init?.body === undefined && method === 'POST' ? input.clone() : null;
      return runViaProxy(cloneForProxy);
    }

    // Clone Request body upfront so if WebKit/Browser blocks native fetch via CORS, we can replay cleanly
    const cloneForFallback = input instanceof Request && init?.body === undefined && method === 'POST' ? input.clone() : null;
    try {
      return await nativeFetch(input, init);
    } catch (error) {
      if (signal?.aborted || !(error instanceof TypeError)) {
        throw error;
      }
      preferProxy = true;
      return runViaProxy(cloneForFallback);
    }
  };
}

function installMediaTrackerBridge(): void {
  const trackedRefs = new Set<WeakRef<HTMLMediaElement>>();
  const boundElements = new WeakSet<HTMLMediaElement>();
  let lastEmitAt = 0;

  const currentMedia = (): HTMLMediaElement | null => {
    for (const ref of trackedRefs) {
      const el = ref.deref();
      if (!el) {
        trackedRefs.delete(ref);
        continue;
      }
      if (!el.paused && !el.ended && el.readyState >= 1) return el;
    }
    for (const el of document.querySelectorAll('audio, video') as NodeListOf<HTMLMediaElement>) {
      if (!el.paused && !el.ended && el.readyState >= 1) return el;
    }
    return null;
  };

  const emitSnapshot = (force = false) => {
    const now = Date.now();
    if (!force && now - lastEmitAt < 1_500) return;
    lastEmitAt = now;

    const media = currentMedia();
    const ms = navigator.mediaSession;
    const meta = ms?.metadata;
    const pauseBtn = document.querySelector('[role="region"][aria-label="Player"] button[aria-label="Pause"]');
    const playing = Boolean(media) || ms?.playbackState === 'playing' || Boolean(pauseBtn);

    const payload: TrackerMainSnapshot = {
      channel: TRACKER_BRIDGE_CHANNEL,
      playing,
      durationMs: media && Number.isFinite(media.duration) && media.duration > 0 ? Math.round(media.duration * 1000) : 0,
      positionMs: media && Number.isFinite(media.currentTime) ? Math.round(media.currentTime * 1000) : 0,
      title: meta?.title?.trim() ?? '',
      artist: meta?.artist?.trim() ?? '',
      album: meta?.album?.trim() || null,
      artworkUrl: meta?.artwork?.at(-1)?.src ?? meta?.artwork?.[0]?.src ?? null,
    };
    window.postMessage(payload, location.origin);
  };

  const bindElement = (el: HTMLMediaElement) => {
    if (boundElements.has(el)) return;
    boundElements.add(el);
    trackedRefs.add(new WeakRef(el));
    el.addEventListener('play', () => emitSnapshot(true));
    el.addEventListener('pause', () => emitSnapshot(true));
    el.addEventListener('ended', () => emitSnapshot(true));
    el.addEventListener('playing', () => emitSnapshot(true));
    el.addEventListener('loadedmetadata', () => emitSnapshot(true));
  };

  const origPlay = HTMLMediaElement.prototype.play;
  HTMLMediaElement.prototype.play = function patchedPlay(this: HTMLMediaElement, ...args: []) {
    bindElement(this);
    emitSnapshot(true);
    return origPlay.apply(this, args);
  };

  window.addEventListener('bitchord-tracker-poll', () => emitSnapshot(true));
  setInterval(() => emitSnapshot(false), 2_000);
}

function main(): void {
  if (window.__bitchordPageProxyLoaded || document.documentElement?.dataset.bitchordFetchProxy === '1') return;
  window.__bitchordPageProxyLoaded = true;
  if (document.documentElement) {
    document.documentElement.dataset.bitchordFetchProxy = '1';
  }
  installFetchProxy();
  installMediaTrackerBridge();
}

main();
