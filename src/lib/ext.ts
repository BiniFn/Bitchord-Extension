/**
 * Unified WebExtension API handle for Chromium (`chrome`) and Firefox (`browser`).
 */
export const ext: typeof chrome = (
  (globalThis as { browser?: typeof chrome }).browser?.runtime?.id
    ? (globalThis as { browser?: typeof chrome }).browser!
    : chrome
);

export const IS_FIREFOX =
  typeof (globalThis as { browser?: { runtime?: { getBrowserInfo?: unknown } } }).browser?.runtime?.getBrowserInfo === 'function' ||
  /\bFirefox\//i.test(navigator.userAgent);

/**
 * Checks whether a sender URL belongs to this extension's own pages (popup, replay, discord, grant).
 * Avoids `new URL('chrome-extension://...').origin` inconsistencies across runtimes.
 */
export function isOwnExtensionSender(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== ext.runtime.id) return false;
  const base = ext.runtime.getURL('/');
  if (sender.url?.startsWith(base)) return true;
  if (sender.origin && base.startsWith(sender.origin)) return true;
  return false;
}

/**
 * Sends a runtime message with automatic retry for cold MV3 service worker wakeup.
 */
export async function sendRuntimeMessageWithRetry<T = unknown>(
  message: unknown,
  attempts = 3,
  delayMs = 150,
): Promise<T> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const response = (await ext.runtime.sendMessage(message)) as T | undefined;
      if (response !== undefined) return response;
      lastError = new Error('Extension background worker returned an empty response');
    } catch (error) {
      lastError = error;
    }
    if (i < attempts - 1) {
      await new Promise((r) => setTimeout(r, delayMs * (i + 1)));
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}
