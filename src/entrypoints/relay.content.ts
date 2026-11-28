import {
  BRIDGE_CHANNEL,
  errorResponse,
  EVENTS_PORT,
  isBridgeRequest,
  type BridgeEvent,
  type BridgeEventMessage,
  type BridgeResponse,
} from '../shared/protocol.ts';
import { ext, sendRuntimeMessageWithRetry } from '../lib/ext.ts';

declare global {
  interface Window {
    __bitchordRelayLoaded?: boolean;
  }
}

const RECONNECT_MS = 2_000;

function ensureMainPageProxyInjected(): void {
  const root = document.documentElement;
  if (!root || root.dataset.bitchordFetchProxy === '1' || root.dataset.bitchordProxyFallback === '1') return;
  root.dataset.bitchordProxyFallback = '1';
  try {
    const script = document.createElement('script');
    script.src = ext.runtime.getURL('content-scripts/page-proxy.js');
    script.async = false;
    script.onload = () => script.remove();
    script.onerror = () => script.remove();
    root.prepend(script);
  } catch {
    // ignore if engine blocks script element creation
  }
}

function main(): void {
  if (window.__bitchordRelayLoaded) return;
  window.__bitchordRelayLoaded = true;

  ensureMainPageProxyInjected();

  window.addEventListener('message', (event: MessageEvent) => {
    if (event.source !== window || event.origin !== location.origin) return;
    if (!isBridgeRequest(event.data)) return;
    const request = event.data;
    const retries = request.method === 'proxy.fetch' ? 1 : 3;
    sendRuntimeMessageWithRetry<BridgeResponse>(request, retries, 120)
      .then((response) => {
        window.postMessage(response, location.origin);
      })
      .catch((error: unknown) => {
        window.postMessage(
          errorResponse(request.id, 'internal', error instanceof Error ? error.message : String(error)),
          location.origin,
        );
      });
  });

  let port: chrome.runtime.Port | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const connect = () => {
    if (port || document.hidden) return;
    try {
      port = ext.runtime.connect({ name: EVENTS_PORT });
    } catch {
      timer = setTimeout(connect, RECONNECT_MS);
      return;
    }
    port.onMessage.addListener((payload: BridgeEvent) => {
      const message: BridgeEventMessage = { channel: BRIDGE_CHANNEL, direction: 'event', payload };
      window.postMessage(message, location.origin);
    });
    port.onDisconnect.addListener(() => {
      void ext.runtime.lastError;
      port = null;
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(connect, RECONNECT_MS);
    });
  };

  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) connect();
  });
  connect();
}

main();
