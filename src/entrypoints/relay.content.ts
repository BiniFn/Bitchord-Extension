import {
  BRIDGE_CHANNEL,
  BRIDGE_PROTOCOL,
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
const VAULT_KEY = 'bitchord.replay.vault';
const VAULT_SYNC_MS = 20_000;

let mainProxyInjected = false;

function injectPageProxyScript(): void {
  if (mainProxyInjected) return;
  const root = document.documentElement;
  if (!root) return;
  if (root.dataset.bitchordFetchProxy === '1' || root.dataset.bitchordProxyFallback === '1') {
    mainProxyInjected = true;
    return;
  }
  root.dataset.bitchordProxyFallback = '1';
  mainProxyInjected = true;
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

function ensureMainPageProxyInjected(): void {
  if (mainProxyInjected) return;
  injectPageProxyScript();
  if (mainProxyInjected) return;
  // documentElement may not exist yet at document_start in some engines (WebKit).
  document.addEventListener('DOMContentLoaded', injectPageProxyScript, { once: true });
  let tries = 0;
  const poll = setInterval(() => {
    injectPageProxyScript();
    if (mainProxyInjected || ++tries > 20) clearInterval(poll);
  }, 250);
}

function readLocalVault(): string | null {
  try {
    return window.localStorage.getItem(VAULT_KEY);
  } catch {
    return null;
  }
}

function writeLocalVault(raw: string): void {
  try {
    window.localStorage.setItem(VAULT_KEY, raw);
  } catch {
    // localStorage full or unavailable (private mode) — ignore.
  }
}

function vaultRequest(method: 'replay.readVault' | 'replay.writeVault', params: Record<string, unknown>): Promise<BridgeResponse> {
  return sendRuntimeMessageWithRetry<BridgeResponse>(
    {
      channel: BRIDGE_CHANNEL,
      protocol: BRIDGE_PROTOCOL,
      direction: 'to-extension',
      id: `vault-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      method,
      params,
    },
    3,
    150,
  );
}

let vaultBusy = false;
async function syncVault(): Promise<void> {
  if (vaultBusy) return;
  vaultBusy = true;
  try {
    const local = readLocalVault();
    const res = await vaultRequest('replay.readVault', {});
    if (!res || !res.ok) return;
    const { hasData, json: vault } = res.result as { hasData: boolean; json: string | null };

    if (!hasData) {
      // Fresh install (extension storage empty): restore from the origin vault.
      if (local) {
        const write = await vaultRequest('replay.writeVault', { raw: local });
        if (write && write.ok && (write.result as { restored?: boolean }).restored) {
          // Restored successfully; nothing else to mirror this round.
        }
      }
      return;
    }

    // Extension has data: persist the latest snapshot down to the origin vault.
    if (vault && vault !== local) {
      writeLocalVault(vault);
    }
  } catch {
    // Extension context invalidated (reload/uninstall) — try again next tick.
  } finally {
    vaultBusy = false;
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
    if (!document.hidden) {
      connect();
      void syncVault();
    }
  });
  window.addEventListener('pagehide', () => {
    void syncVault();
  });
  connect();

  // Mirror Replay history to the origin vault (survives extension reinstall).
  void syncVault();
  setInterval(() => void syncVault(), VAULT_SYNC_MS);
}

main();
