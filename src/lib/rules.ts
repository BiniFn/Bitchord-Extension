import { ext } from './ext.ts';

declare const __WEBKIT_BUILD__: boolean;
const IS_WEBKIT_BUILD = typeof __WEBKIT_BUILD__ !== 'undefined' && __WEBKIT_BUILD__;

type Rule = chrome.declarativeNetRequest.Rule;
type HeaderInfo = chrome.declarativeNetRequest.ModifyHeaderInfo;
type ResourceType = chrome.declarativeNetRequest.ResourceType;
type HeaderOp = chrome.declarativeNetRequest.HeaderOperation;
type ActionType = chrome.declarativeNetRequest.RuleActionType;

const XHR_TYPE = 'xmlhttprequest' as ResourceType;
const MEDIA_TYPE = 'media' as ResourceType;
const MODIFY_HEADERS = 'modifyHeaders' as ActionType;
const OP_SET = 'set' as HeaderOp;
const OP_REMOVE = 'remove' as HeaderOp;

const XHR: ResourceType[] = [XHR_TYPE];
const XHR_AND_MEDIA: ResourceType[] = [XHR_TYPE, MEDIA_TYPE];

const set = (header: string, value: string): HeaderInfo => ({ header, operation: OP_SET, value });
const remove = (header: string): HeaderInfo => ({ header, operation: OP_REMOVE });

const CORS_RESPONSE: HeaderInfo[] = [
  set('Access-Control-Allow-Origin', '*'),
  set('Access-Control-Expose-Headers', '*'),
];

function impersonate(origin: string, includeXOrigin = true): HeaderInfo[] {
  const headers = [set('Origin', origin), set('Referer', `${origin}/`)];
  if (includeXOrigin) headers.push(set('X-Origin', origin));
  return headers;
}

export function youtubeRules(
  initiatorDomains: string[],
  options: { includeXOrigin?: boolean; includeResponseHeaders?: boolean } = {},
): Rule[] {
  const { includeXOrigin = true, includeResponseHeaders = true } = options;
  const rule = (
    id: number,
    urlFilter: string,
    requestHeaders: HeaderInfo[] | null,
    resourceTypes: ResourceType[] = XHR,
    priority = 1,
  ): Rule => ({
    id,
    priority,
    condition: { urlFilter, initiatorDomains, resourceTypes },
    action: {
      type: MODIFY_HEADERS,
      ...(requestHeaders && { requestHeaders }),
      ...(includeResponseHeaders && { responseHeaders: CORS_RESPONSE }),
    },
  });

  return [
    rule(1, '||music.youtube.com/youtubei/', impersonate('https://music.youtube.com', includeXOrigin)),
    rule(2, '||www.youtube.com/youtubei/', impersonate('https://www.youtube.com', includeXOrigin)),
    rule(3, '||www.youtube.com/sw.js_data', null),
    rule(4, '||www.youtube.com/iframe_api', null),
    rule(5, '||www.youtube.com/s/player/', null),
    rule(6, '||googlevideo.com/', impersonate('https://www.youtube.com', false), XHR_AND_MEDIA),
    rule(7, '||googlevideo.com/*c=VISIONOS', [remove('Origin'), remove('Referer')], XHR_AND_MEDIA, 2),
  ].filter((r) => (r.action.requestHeaders?.length ?? 0) > 0 || (r.action.responseHeaders?.length ?? 0) > 0);
}

export const RULE_IDS = Array.from({ length: 99 }, (_, i) => i + 1);

export function initiatorDomainsFor(origins: string[]): string[] {
  return [...new Set(origins.map((o) => new URL(o).hostname))];
}

/**
 * Installs session DNR rules resiliently: WebKit / Search Browser may reject
 * `tabIds: [-1]` or `responseHeaders` on certain rule combinations, so retry
 * without them before giving up cleanly.
 */
export async function applySessionRulesSafe(removeRuleIds: number[], addRules: Rule[]): Promise<void> {
  if (!ext.declarativeNetRequest?.updateSessionRules) return;
  const portable = addRules.map((rule) => {
    const { tabIds: _tabIds, ...restCondition } = rule.condition;
    return { ...rule, condition: restCondition };
  });
  if (!IS_WEBKIT_BUILD) {
    try {
      await ext.declarativeNetRequest.updateSessionRules({ removeRuleIds, addRules });
      return;
    } catch {
      // Retry without tabIds: [-1] for engines that restrict negative tabIds
    }
  }
  try {
    await ext.declarativeNetRequest.updateSessionRules({ removeRuleIds, addRules: portable });
  } catch {
    // Non-fatal: background fetch with host_permissions bypasses CORS on WebKit anyway
  }
}

let dynamicRulesReady: Promise<void> | null = null;

export async function installRules(origins: string[]): Promise<void> {
  const domains = initiatorDomainsFor(origins);
  dynamicRulesReady = (async () => {
    if (!ext.declarativeNetRequest?.updateDynamicRules) return;
    if (IS_WEBKIT_BUILD) {
      // Dedicated WebKit build routes CORS fetches via proxy.fetch; skip Chrome-only response header rules
      try {
        await ext.declarativeNetRequest.updateDynamicRules({
          removeRuleIds: RULE_IDS,
          addRules: youtubeRules(domains, { includeXOrigin: false, includeResponseHeaders: false }),
        });
      } catch {
        // Non-fatal on WebKit
      }
      return;
    }
    try {
      await ext.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: RULE_IDS,
        addRules: youtubeRules(domains, { includeXOrigin: true, includeResponseHeaders: true }),
      });
      return;
    } catch {
      // Retry without X-Origin / responseHeaders for WebKit WKWebExtension compatibility
    }
    try {
      await ext.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: RULE_IDS,
        addRules: youtubeRules(domains, { includeXOrigin: false, includeResponseHeaders: true }),
      });
      return;
    } catch {
      // Fall back to request header rules only; MAIN-world proxy handles CORS on WebKit
    }
    try {
      await ext.declarativeNetRequest.updateDynamicRules({
        removeRuleIds: RULE_IDS,
        addRules: youtubeRules(domains, { includeXOrigin: false, includeResponseHeaders: false }),
      });
    } catch (err) {
      console.warn('BitChord: dynamic DNR rules unavailable in this browser; using proxy fallback', err);
    }
  })();
  return dynamicRulesReady;
}

export async function ensureRules(origins: string[]): Promise<void> {
  if (dynamicRulesReady) return dynamicRulesReady;
  return installRules(origins);
}

export const EXTENSION_FETCH_RULE_ID = 100;
const EXTENSION_MUSIC_FETCH_RULE_ID = 101;
const EXTENSION_STATS_FETCH_RULE_ID = 102;
const EXTENSION_GOOGLEVIDEO_FETCH_RULE_ID = 103;
const EXTENSION_VISIONOS_FETCH_RULE_ID = 104;
const EXTENSION_UA_RULE_ID = 105;
const DESKTOP_CHROME_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export async function installExtensionFetchRule(): Promise<void> {
  const own = (id: number, host: string, origin: string): Rule => ({
    id,
    priority: 1,
    condition: { urlFilter: `||${host}/`, tabIds: [-1], resourceTypes: [XHR_TYPE] },
    action: { type: MODIFY_HEADERS, requestHeaders: impersonate(origin, false) },
  });
  await applySessionRulesSafe(
    [
      EXTENSION_FETCH_RULE_ID,
      EXTENSION_MUSIC_FETCH_RULE_ID,
      EXTENSION_STATS_FETCH_RULE_ID,
      EXTENSION_GOOGLEVIDEO_FETCH_RULE_ID,
      EXTENSION_VISIONOS_FETCH_RULE_ID,
    ],
    [
      own(EXTENSION_FETCH_RULE_ID, 'www.youtube.com', 'https://www.youtube.com'),
      own(EXTENSION_MUSIC_FETCH_RULE_ID, 'music.youtube.com', 'https://music.youtube.com'),
      own(EXTENSION_STATS_FETCH_RULE_ID, 's.youtube.com', 'https://music.youtube.com'),
      own(EXTENSION_GOOGLEVIDEO_FETCH_RULE_ID, 'googlevideo.com', 'https://www.youtube.com'),
      {
        id: EXTENSION_VISIONOS_FETCH_RULE_ID,
        priority: 2,
        condition: { urlFilter: '||googlevideo.com/*c=VISIONOS', tabIds: [-1], resourceTypes: [XHR_TYPE, MEDIA_TYPE] },
        action: { type: MODIFY_HEADERS, requestHeaders: [remove('Origin'), remove('Referer')] },
      },
    ],
  );

  // Best-effort User-Agent normalization on WebKit/Search Browser so YouTube Music serves desktop shelves
  if (IS_WEBKIT_BUILD && ext.declarativeNetRequest?.updateSessionRules) {
    try {
      await ext.declarativeNetRequest.updateSessionRules({
        removeRuleIds: [EXTENSION_UA_RULE_ID],
        addRules: [
          {
            id: EXTENSION_UA_RULE_ID,
            priority: 1,
            condition: { urlFilter: '||music.youtube.com/', resourceTypes: [XHR_TYPE] },
            action: { type: MODIFY_HEADERS, requestHeaders: [set('User-Agent', DESKTOP_CHROME_UA)] },
          },
        ],
      });
    } catch {
      // Non-fatal if engine forbids setting User-Agent
    }
  }
}

const SPOTIFY_RULE_IDS = [300, 301, 302];

export async function installSpotifyFetchRule(): Promise<void> {
  const hosts = ['open.spotify.com', 'api-partner.spotify.com', 'clienttoken.spotify.com'];
  await applySessionRulesSafe(
    SPOTIFY_RULE_IDS,
    hosts.map((host, i) => ({
      id: SPOTIFY_RULE_IDS[i]!,
      priority: 1,
      condition: { urlFilter: `||${host}/`, tabIds: [-1], resourceTypes: [XHR_TYPE] },
      action: { type: MODIFY_HEADERS, requestHeaders: impersonate('https://open.spotify.com', false) },
    })),
  );
}

const DISCORD_RULE_ID = 400;

export async function installDiscordFetchRule(): Promise<void> {
  await applySessionRulesSafe(
    [DISCORD_RULE_ID],
    [
      {
        id: DISCORD_RULE_ID,
        priority: 1,
        condition: { urlFilter: '||discord.com/api/', tabIds: [-1], resourceTypes: [XHR_TYPE] },
        action: { type: MODIFY_HEADERS, requestHeaders: impersonate('https://discord.com', false) },
      },
    ],
  );
}
