import { cloneBucket, type StoredBucket } from './bucketMath.ts';
import {
  getSyncMeta,
  getMobilePeer,
  setMobilePeer,
  updateSyncMeta,
  type MobilePeerState,
  type SyncMeta,
} from './mobileSync.ts';
import {
  exportLocalBuckets,
  getTrackerSettings,
  replaceLocalBuckets,
  setTrackerSettings,
  type TrackerSettings,
} from './replayStore.ts';

/**
 * Persistent Replay vault.
 *
 * All Replay history normally lives in `ext.storage.local`, which the browser
 * wipes when the extension is removed/reinstalled. To survive that, the relay
 * content script mirrors a snapshot of the history into the BitChord site's own
 * `localStorage` (keyed by the page origin, e.g. `bitchord-8bw.pages.dev`), which
 * is NOT tied to the extension and therefore survives an uninstall.
 *
 * On a fresh install the background detects it has no local data and restores
 * from that origin vault the next time a BitChord tab is open.
 */

export const VAULT_SCHEMA_VERSION = 1;

export interface ReplayVault {
  v: number;
  buckets: StoredBucket[];
  peer: MobilePeerState | null;
  meta: SyncMeta | null;
  settings: TrackerSettings | null;
}

export interface VaultSnapshot {
  json: string;
  hasData: boolean;
}

/** Builds a stable JSON snapshot of the current Replay state for mirroring. */
export async function buildReplayVault(): Promise<VaultSnapshot> {
  const [buckets, peer, meta, settings] = await Promise.all([
    exportLocalBuckets(),
    getMobilePeer(),
    getSyncMeta(),
    getTrackerSettings(),
  ]);

  const vault: ReplayVault = { v: VAULT_SCHEMA_VERSION, buckets, peer, meta, settings };
  return {
    json: JSON.stringify(vault),
    hasData: buckets.length > 0 || peer !== null,
  };
}

export interface RestoreResult {
  restored: boolean;
  reason: 'restored' | 'existing-data' | 'invalid-json' | 'unsupported' | 'empty';
  months?: number;
}

/**
 * Restores Replay history from an origin vault snapshot. Only restores when the
 * extension currently has no browser history, so it never clobbers newer data or
 * double-counts on repeated syncs.
 */
export async function restoreReplayVault(raw: string): Promise<RestoreResult> {
  let parsed: Partial<ReplayVault> | null;
  try {
    parsed = JSON.parse(raw) as Partial<ReplayVault>;
  } catch {
    return { restored: false, reason: 'invalid-json' };
  }
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.buckets)) {
    return { restored: false, reason: 'unsupported' };
  }

  const existing = await exportLocalBuckets();
  if (existing.length > 0) {
    return { restored: false, reason: 'existing-data' };
  }

  const buckets = parsed.buckets
    .filter((b): b is StoredBucket => Boolean(b) && typeof (b as StoredBucket).month === 'string')
    .map(cloneBucket);

  await replaceLocalBuckets(buckets);

  if (parsed.peer && typeof parsed.peer === 'object') {
    await setMobilePeer(parsed.peer);
  }
  if (parsed.meta && typeof parsed.meta === 'object') {
    const meta = parsed.meta;
    await updateSyncMeta({
      browserDeviceId: meta.browserDeviceId,
      browserDeviceName: meta.browserDeviceName,
      deduplicateMerged: meta.deduplicateMerged,
      lastMergedExportAt: meta.lastMergedExportAt,
      lastExportedBrowser: Array.isArray(meta.lastExportedBrowser) ? meta.lastExportedBrowser.map(cloneBucket) : [],
    });
  }
  if (parsed.settings && typeof parsed.settings === 'object') {
    await setTrackerSettings(parsed.settings);
  }

  if (!buckets.length) {
    return { restored: false, reason: 'empty' };
  }
  return { restored: true, reason: 'restored', months: buckets.length };
}