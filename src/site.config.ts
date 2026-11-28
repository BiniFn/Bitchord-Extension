export const PAGES_ORIGIN = 'https://bitchord-8bw.pages.dev';
export const WEB_PLAYER_URL = 'https://bitchord-8bw.pages.dev/home';
export const LANDING_ORIGIN = 'https://bitchord.kushagrasingh.in';
export const PRODUCTION_ORIGIN = 'https://bitchord.in';
export const KUSHAGRA_ORIGIN = LANDING_ORIGIN;
export const DEV_ORIGIN = 'http://localhost:5173';
export const DEV_LOOPBACK_ORIGIN = 'http://127.0.0.1:5173';

export const SITE_ORIGINS: string[] = [
  PAGES_ORIGIN,
  LANDING_ORIGIN,
  PRODUCTION_ORIGIN,
  DEV_ORIGIN,
  DEV_LOOPBACK_ORIGIN,
];

const PAGES_PREVIEW_RE = /^https:\/\/[a-z0-9-]+\.bitchord-8bw\.pages\.dev$/;
const YOUTUBE_MUSIC_ORIGIN = 'https://music.youtube.com';

export function isAllowedSiteOrigin(origin: string | null | undefined): boolean {
  if (!origin) return false;
  return SITE_ORIGINS.includes(origin) || PAGES_PREVIEW_RE.test(origin);
}

export function isTrackableOrigin(origin: string | null | undefined): boolean {
  return isAllowedSiteOrigin(origin) || origin === YOUTUBE_MUSIC_ORIGIN;
}

export function matchPatternsFor(origins: string[]): string[] {
  return [
    ...new Set(
      origins.map((o) => {
        const url = new URL(o);
        return `${url.protocol}//${url.hostname}/*`;
      }),
    ),
    'https://*.bitchord-8bw.pages.dev/*',
  ];
}
