import { ext } from './ext.ts';

/**
 * Finds the best matching cookie value across URLs, domain queries, cookie stores,
 * and partitioned (CHIPS) cookie jars when supported by the browser.
 */
export async function findCookieValues(
  names: readonly string[],
  urls: readonly string[],
  domain: string,
): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const tryRecord = (name: string, cookie: chrome.cookies.Cookie | null | undefined) => {
    if (cookie?.value && !found.has(name)) found.set(name, cookie.value);
  };

  for (const name of names) {
    for (const url of urls) {
      const c = await ext.cookies.get({ url, name }).catch(() => null);
      tryRecord(name, c);
      if (found.has(name)) break;
    }
  }
  if (found.size === names.length) return found;

  // Fallback 1: query by domain (catches cookies scoped across subdomains or non-default paths)
  for (const name of names) {
    if (found.has(name)) continue;
    const list = await ext.cookies.getAll({ domain, name }).catch(() => []);
    for (const c of list) tryRecord(name, c);
  }
  if (found.size === names.length) return found;

  // Fallback 2: query partitioned cookies (CHIPS) if supported by the browser
  for (const name of names) {
    if (found.has(name)) continue;
    try {
      const query = { domain, name, partitionKey: {} } as chrome.cookies.GetAllDetails;
      const list = await ext.cookies.getAll(query).catch(() => []);
      for (const c of list) tryRecord(name, c);
    } catch {
      // Browser does not support partitionKey filter
    }
  }
  if (found.size === names.length) return found;

  // Fallback 3: check other cookie stores (e.g., Firefox containers or multi-store profiles)
  try {
    const stores = await ext.cookies.getAllCookieStores();
    for (const store of stores) {
      for (const name of names) {
        if (found.has(name)) continue;
        const list = await ext.cookies.getAll({ domain, name, storeId: store.id }).catch(() => []);
        for (const c of list) tryRecord(name, c);
      }
    }
  } catch {
    // Ignore store enumeration errors
  }

  return found;
}
