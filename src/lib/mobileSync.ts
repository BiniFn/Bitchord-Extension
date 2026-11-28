import {
  bucketSupersetOf,
  cloneBucket,
  formatDateIso,
  mergeBucketLists,
  minusBucket,
  type ReplayPeriod,
  type ReplaySummary,
  type StoredBucket,
  computeSummary,
} from './bucketMath.ts';
import { ext } from './ext.ts';
import { exportLocalBuckets } from './replayStore.ts';

export interface PrefValue {
  type: string;
  value?: string | null;
  values?: string[];
}

export interface BackupFile {
  app: string;
  version: number;
  versionName: string;
  exportedAt: string;
  settings: Record<string, PrefValue>;
  listening: StoredBucket[];
}

export interface MobilePeerState {
  deviceId: string;
  deviceName: string;
  importedAt: number;
  fileName: string;
  versionName: string;
  exportedAt: string;
  settings: Record<string, PrefValue>;
  listening: StoredBucket[];
}

export interface SyncMeta {
  browserDeviceId: string;
  browserDeviceName: string;
  deduplicateMerged: boolean;
  lastMergedExportAt: number | null;
  lastExportedBrowser: StoredBucket[];
}

const PEER_KEY = 'replay.mobile.peer';
const META_KEY = 'replay.sync.meta';
const APP_TAG = 'bitchord';
const SCHEMA_VERSION = 1;

export async function getSyncMeta(): Promise<SyncMeta> {
  const stored = (await ext.storage.local.get(META_KEY))[META_KEY] as Partial<SyncMeta> | undefined;
  const meta: SyncMeta = {
    browserDeviceId: stored?.browserDeviceId ?? crypto.randomUUID(),
    browserDeviceName: stored?.browserDeviceName ?? 'BitChord Browser',
    deduplicateMerged: stored?.deduplicateMerged ?? true,
    lastMergedExportAt: stored?.lastMergedExportAt ?? null,
    lastExportedBrowser: stored?.lastExportedBrowser ?? [],
  };
  if (!stored?.browserDeviceId) {
    await ext.storage.local.set({ [META_KEY]: meta });
  }
  return meta;
}

export async function updateSyncMeta(change: Partial<SyncMeta>): Promise<SyncMeta> {
  const next = { ...(await getSyncMeta()), ...change };
  await ext.storage.local.set({ [META_KEY]: next });
  return next;
}

export async function getMobilePeer(): Promise<MobilePeerState | null> {
  return ((await ext.storage.local.get(PEER_KEY))[PEER_KEY] as MobilePeerState | undefined) ?? null;
}

export async function setMobilePeer(peer: MobilePeerState): Promise<void> {
  await ext.storage.local.set({ [PEER_KEY]: peer });
}

export async function clearMobilePeer(): Promise<void> {
  await ext.storage.local.remove(PEER_KEY);
}

export function parseMobileBackupJson(rawText: string, fileName = 'bitchord-backup.json'): BackupFile {
  let parsed: Partial<BackupFile>;
  try {
    parsed = JSON.parse(rawText) as Partial<BackupFile>;
  } catch {
    throw new Error("That file isn't valid JSON.");
  }
  if (parsed.app !== APP_TAG) {
    throw new Error("That doesn't look like a BitChord mobile backup (missing app: 'bitchord').");
  }
  if (typeof parsed.version === 'number' && parsed.version > SCHEMA_VERSION) {
    throw new Error(`Backup schema v${parsed.version} is newer than supported v${SCHEMA_VERSION}.`);
  }
  if (!Array.isArray(parsed.listening)) {
    throw new Error('The backup file contains no listening history array.');
  }
  return {
    app: APP_TAG,
    version: parsed.version ?? 1,
    versionName: parsed.versionName ?? '',
    exportedAt: parsed.exportedAt ?? new Date().toISOString(),
    settings: parsed.settings ?? {},
    listening: parsed.listening.filter((b) => b && typeof b.month === 'string').map(cloneBucket),
  };
}

export async function importMobileBackup(rawText: string, fileName: string): Promise<{
  peer: MobilePeerState;
  autoDetectedPreviousMerge: boolean;
}> {
  const backup = parseMobileBackupJson(rawText, fileName);
  const meta = await getSyncMeta();
  const autoDetectedPreviousMerge =
    meta.lastExportedBrowser.length > 0 && bucketSupersetOf(backup.listening, meta.lastExportedBrowser);

  const peer: MobilePeerState = {
    deviceId: 'android-mobile',
    deviceName: 'BitChord Android',
    importedAt: Date.now(),
    fileName,
    versionName: backup.versionName,
    exportedAt: backup.exportedAt,
    settings: backup.settings,
    listening: backup.listening,
  };
  await ext.storage.local.set({ [PEER_KEY]: peer });
  if (autoDetectedPreviousMerge) {
    await updateSyncMeta({ deduplicateMerged: true });
  }
  return { peer, autoDetectedPreviousMerge };
}

export function effectiveMobileBuckets(
  peer: MobilePeerState | null,
  meta: SyncMeta,
): { buckets: StoredBucket[]; subtractedExport: boolean } {
  if (!peer) return { buckets: [], subtractedExport: false };
  if (!meta.deduplicateMerged || meta.lastExportedBrowser.length === 0) {
    return { buckets: peer.listening.map(cloneBucket), subtractedExport: false };
  }
  if (!bucketSupersetOf(peer.listening, meta.lastExportedBrowser)) {
    return { buckets: peer.listening.map(cloneBucket), subtractedExport: false };
  }
  const prevByMonth = new Map(meta.lastExportedBrowser.map((b) => [b.month, b]));
  const subtracted = peer.listening.map((b) => {
    const prev = prevByMonth.get(b.month);
    return prev ? minusBucket(b, prev) : cloneBucket(b);
  });
  return { buckets: subtracted, subtractedExport: true };
}

export interface CombinedReplayState {
  summary: ReplaySummary;
  browserTotalMs: number;
  browserTotalPlays: number;
  mobileTotalMs: number;
  mobileTotalPlays: number;
  subtractedPreviousMerge: boolean;
  peer: MobilePeerState | null;
  meta: SyncMeta;
}

export async function getCombinedReplay(
  period: ReplayPeriod,
  sourceFilter: 'combined' | 'browser' | 'mobile' = 'combined',
): Promise<CombinedReplayState> {
  const [browserBuckets, peer, meta] = await Promise.all([
    exportLocalBuckets(),
    getMobilePeer(),
    getSyncMeta(),
  ]);
  const { buckets: mobileBuckets, subtractedExport } = effectiveMobileBuckets(peer, meta);

  const browserAll = computeSummary(browserBuckets, 'ALL_TIME');
  const mobileAll = computeSummary(mobileBuckets, 'ALL_TIME');

  const selectedBuckets =
    sourceFilter === 'browser'
      ? browserBuckets
      : sourceFilter === 'mobile'
        ? mobileBuckets
        : mergeBucketLists([mobileBuckets, browserBuckets]);

  return {
    summary: computeSummary(selectedBuckets, period),
    browserTotalMs: browserAll.totalMs,
    browserTotalPlays: browserAll.totalPlays,
    mobileTotalMs: mobileAll.totalMs,
    mobileTotalPlays: mobileAll.totalPlays,
    subtractedPreviousMerge: subtractedExport,
    peer,
    meta,
  };
}

export async function buildMergedMobileBackup(): Promise<{
  filename: string;
  backup: BackupFile;
  json: string;
}> {
  const [browserBuckets, peer, meta] = await Promise.all([
    exportLocalBuckets(),
    getMobilePeer(),
    getSyncMeta(),
  ]);
  const { buckets: mobileBuckets } = effectiveMobileBuckets(peer, meta);
  const merged = mergeBucketLists([mobileBuckets, browserBuckets]);

  const backup: BackupFile = {
    app: APP_TAG,
    version: SCHEMA_VERSION,
    versionName: peer?.versionName || ext.runtime.getManifest().version,
    exportedAt: new Date().toISOString(),
    settings: peer?.settings ?? {},
    listening: merged,
  };

  await updateSyncMeta({
    lastMergedExportAt: Date.now(),
    lastExportedBrowser: browserBuckets.map(cloneBucket),
  });

  return {
    filename: `bitchord-backup-${formatDateIso(new Date())}.json`,
    backup,
    json: JSON.stringify(backup, null, 2),
  };
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export async function buildReplaySyncBundle(): Promise<{
  manifestName: string;
  manifest: Record<string, unknown>;
  months: Array<{ name: string; data: StoredBucket }>;
}> {
  const [browserBuckets, meta] = await Promise.all([exportLocalBuckets(), getSyncMeta()]);
  const hashes: Record<string, string> = {};
  const months: Array<{ name: string; data: StoredBucket }> = [];
  for (const b of browserBuckets) {
    const canonical = JSON.stringify(b);
    hashes[b.month] = await sha256Hex(canonical);
    months.push({ name: `replay-${meta.browserDeviceId}-${b.month}.json`, data: b });
  }
  const manifest = {
    schema: 1,
    deviceId: meta.browserDeviceId,
    name: meta.browserDeviceName,
    ownerInstall: meta.browserDeviceId,
    updatedAt: Date.now(),
    versionName: `ext-${ext.runtime.getManifest().version}`,
    months: hashes,
    settings: {},
  };
  return {
    manifestName: `device-${meta.browserDeviceId}.json`,
    manifest,
    months,
  };
}
