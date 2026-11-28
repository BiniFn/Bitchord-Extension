import type { HttpRequest, HttpResponse, YtFetchParams } from '../shared/protocol.ts';
import { installExtensionFetchRule } from './rules.ts';
import { activeIdentity, signedFetch, SignedOutError } from './ytAuth.ts';

const ALLOWED = [/^https:\/\/www\.youtube\.com\/api\/jnn\//];
const ALLOWED_SIGNED = [/^https:\/\/(music|www)\.youtube\.com\/youtubei\/v1\//];
const STATS = /^https:\/\/(s|music|www)\.youtube\.com\/api\/stats\/(playback|watchtime|atr)(\?|$)/;
const MUSIC_ORIGIN = 'https://music.youtube.com';
const IDENTITY_HEADERS = ['authorization', 'cookie', 'x-goog-authuser', 'x-goog-pageid', 'x-origin', 'origin', 'referer'];

const PROXY_HOSTS = new Set([
  'www.youtube.com',
  'music.youtube.com',
  'youtube.com',
  's.youtube.com',
  'i.ytimg.com',
  'yt3.ggpht.com',
  'yt3.googleusercontent.com',
  'lh3.googleusercontent.com',
]);

let ruleReady: Promise<void> | null = null;

function ensureFetchRule(): Promise<void> {
  ruleReady ??= installExtensionFetchRule().catch(() => undefined);
  return ruleReady;
}

export function isProxyTargetAllowed(rawUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (PROXY_HOSTS.has(url.hostname)) return true;
  return url.hostname === 'googlevideo.com' || url.hostname.endsWith('.googlevideo.com');
}

function toBytes(base64: string): Uint8Array {
  return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

function forbidden(url: string, feature = 'yt.fetch'): Error {
  let label = url;
  try {
    const parsed = new URL(url);
    label = `${parsed.origin}${parsed.pathname}`;
  } catch {
    // keep raw string
  }
  return Object.assign(new Error(`${feature} doesn't serve ${label}`), { code: 'forbidden' });
}

function decodeBody(request: HttpRequest): BodyInit | undefined {
  if (request.body === undefined) return undefined;
  return request.bodyEncoding === 'base64' ? (toBytes(request.body) as BodyInit) : request.body;
}

export async function ytFetch(request: YtFetchParams): Promise<HttpResponse> {
  if (request.auth) return signedYtFetch(request);
  if (!ALLOWED.some((pattern) => pattern.test(request.url))) throw forbidden(request.url);
  await ensureFetchRule();

  const response = await fetch(request.url, {
    method: request.method ?? 'GET',
    headers: request.headers ?? {},
    body: decodeBody(request),
    credentials: 'omit',
  });
  return serialise(response, request.method);
}

/**
 * Anonymous CORS-free proxy for WebKit / Search Browser when declarativeNetRequest
 * cannot rewrite page-level fetch headers or inject Access-Control-Allow-Origin.
 */
export async function proxyFetch(request: HttpRequest): Promise<HttpResponse> {
  if (!isProxyTargetAllowed(request.url)) throw forbidden(request.url, 'proxy.fetch');
  const method = (request.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'POST' && method !== 'HEAD') {
    throw Object.assign(new Error(`proxy.fetch doesn't allow method ${method}`), { code: 'forbidden' });
  }
  await ensureFetchRule();

  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(request.headers ?? {})) {
    if (!IDENTITY_HEADERS.includes(key.toLowerCase())) headers[key] = value;
  }

  const parsed = new URL(request.url);
  const visionOs = parsed.searchParams.get('c') === 'VISIONOS';
  const response = await fetch(request.url, {
    method,
    headers,
    body: method === 'GET' || method === 'HEAD' ? undefined : decodeBody(request),
    credentials: 'omit',
    referrerPolicy: visionOs ? 'no-referrer' : 'origin',
    signal: AbortSignal.timeout(45_000),
  });
  return serialise(response, method);
}

async function signedYtFetch(request: YtFetchParams): Promise<HttpResponse> {
  const stats = STATS.test(request.url) && (request.method ?? 'GET') === 'GET';
  if (!stats && !ALLOWED_SIGNED.some((pattern) => pattern.test(request.url))) throw forbidden(request.url);
  const identity = await activeIdentity();
  if (!identity) throw new SignedOutError('Not signed in to YouTube Music.');
  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(request.headers ?? {})) {
    if (!IDENTITY_HEADERS.includes(key.toLowerCase())) headers[key] = value;
  }
  const response = await signedFetch(
    request.url,
    { method: request.method ?? 'GET', headers, body: decodeBody(request) },
    identity,
    stats ? MUSIC_ORIGIN : undefined,
  );
  return serialise(response, request.method);
}

async function serialise(response: Response, method = 'GET'): Promise<HttpResponse> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => (headers[key] = value));
  if (method === 'HEAD' || response.status === 101 || response.status === 204 || response.status === 205 || response.status === 304) {
    return {
      status: response.status,
      headers,
      url: response.url,
      bodyEncoding: 'text',
      body: '',
    };
  }
  const type = response.headers.get('content-type') ?? '';
  const textual = /json|text|javascript|xml/.test(type);
  return {
    status: response.status,
    headers,
    url: response.url,
    bodyEncoding: textual ? 'text' : 'base64',
    body: textual ? await response.text() : toBase64(new Uint8Array(await response.arrayBuffer())),
  };
}
