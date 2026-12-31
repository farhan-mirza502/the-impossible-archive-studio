import { ARCHIVE_SCHEMA_VERSION } from '@/domain/schemas';
import {
  ALL_STORE_NAMES,
  ENTITY_REGISTRY,
  ENTITY_STORE_NAMES,
  getStorePrimaryKey,
  type AllStoreName,
  type AnyEntityRecord,
  type EntityStoreName,
} from './entityRegistry';

export const BACKUP_FORMAT_ID = 'tia-studio-backup' as const;
export const BACKUP_FORMAT_VERSION = 1 as const;
export const BACKUP_INTEGRITY_ALGORITHM = 'SHA-256' as const;
export const BACKUP_CANONICALIZATION = 'sorted-keys-json-v1' as const;
export const APP_VERSION = '0.1.0' as const;

export const MAX_BACKUP_FILE_BYTES = 25 * 1024 * 1024; // 25 MB
export const MAX_RECORDS_PER_STORE = 10_000;
export const MAX_TOTAL_RECORDS = 50_000;
export const MAX_RECORD_JSON_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_JSON_DEPTH = 32;

const DANGEROUS_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export type BackupStoresData = Record<AllStoreName, Record<string, unknown>[]>;
export type BackupStoreCounts = Record<AllStoreName, number>;

export interface BackupIntegrity {
  algorithm: typeof BACKUP_INTEGRITY_ALGORITHM;
  canonicalization: typeof BACKUP_CANONICALIZATION;
  digest: string;
}

export interface BackupPayloadWithoutIntegrity {
  format: typeof BACKUP_FORMAT_ID;
  formatVersion: typeof BACKUP_FORMAT_VERSION;
  appVersion: string;
  schemaVersion: number;
  exportedAt: string;
  storeCounts: BackupStoreCounts;
  totalRecords: number;
  stores: BackupStoresData;
}

export interface BackupEnvelope extends BackupPayloadWithoutIntegrity {
  integrity: BackupIntegrity;
}

export interface RelationshipIssue {
  sourceStore: EntityStoreName;
  sourceId: string;
  sourceArchiveCode: string;
  sourceDeleted: boolean;
  field: string;
  targetStore: EntityStoreName;
  targetId: string;
  kind: 'missing' | 'trashed';
  message: string;
}

export interface DuplicateArchiveCodeIssue {
  store: EntityStoreName;
  archiveCode: string;
  ids: string[];
  message: string;
}

/**
 * Deterministic recursive JSON canonicalizer.
 * Sorts object keys by UTF-16 code units, omits object properties with
 * `undefined`, normalizes `-0` to `0`, and throws on circular/deep graphs.
 */
export function canonicalizeJson(value: unknown, depth = 0, seen = new WeakSet<object>()): string {
  if (depth > MAX_JSON_DEPTH) {
    throw new Error('Data nesting exceeds the maximum allowed depth.');
  }
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('Non-finite numbers cannot be serialized in a canonical backup.');
    }
    return Object.is(value, -0) ? '0' : JSON.stringify(value);
  }
  if (t === 'string') return JSON.stringify(value);
  if (t === 'bigint' || t === 'function' || t === 'symbol' || t === 'undefined') {
    return 'null';
  }

  const obj = value as object;
  if (seen.has(obj)) {
    throw new Error('Circular reference detected while canonicalizing JSON.');
  }
  seen.add(obj);

  try {
    if (Array.isArray(obj)) {
      const items = obj.map((item) => canonicalizeJson(item, depth + 1, seen));
      return `[${items.join(',')}]`;
    }

    const record = obj as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((k) => record[k] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const entries = keys.map((k) => `${JSON.stringify(k)}:${canonicalizeJson(record[k], depth + 1, seen)}`);
    return `{${entries.join(',')}}`;
  } finally {
    seen.delete(obj);
  }
}

/**
 * Recursively detects prototype-pollution keys anywhere in parsed JSON input.
 */
export function hasDangerousKey(value: unknown, depth = 0): string | null {
  if (depth > MAX_JSON_DEPTH) {
    return 'MAX_DEPTH_EXCEEDED';
  }
  if (value === null || typeof value !== 'object') return null;

  if (Array.isArray(value)) {
    for (const item of value) {
      const found = hasDangerousKey(item, depth + 1);
      if (found) return found;
    }
    return null;
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    if (DANGEROUS_KEYS.has(key)) {
      return key;
    }
    const found = hasDangerousKey((value as Record<string, unknown>)[key], depth + 1);
    if (found) return found;
  }
  return null;
}

/**
 * Cryptographic SHA-256 hex digest using the standard Web Crypto API.
 * Throws explicitly if SubtleCrypto is unavailable — never falls back to a weak checksum.
 */
export async function sha256Hex(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new Error(
      'Cryptographic SHA-256 verification (Web Crypto API) is unavailable in this browser context. Use HTTPS or localhost.',
    );
  }
  const bytes = new TextEncoder().encode(text);
  const hashBuffer = await subtle.digest('SHA-256', bytes);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function validateRecordSafety(storeName: AllStoreName, record: Record<string, unknown>): string | null {
  if (storeName === 'assets') {
    const driveUrl = record.driveUrl;
    if (typeof driveUrl !== 'string' || !isSafeHttpUrl(driveUrl)) {
      return 'Asset driveUrl must use http:// or https://.';
    }
  }

  if (storeName === 'characters') {
    const refUrl = record.driveReferenceUrl;
    if (typeof refUrl === 'string' && refUrl.trim() !== '' && !isSafeHttpUrl(refUrl)) {
      return 'Character driveReferenceUrl must use http:// or https://.';
    }
  }

  if (storeName === 'publishingRecords') {
    const pubUrl = record.publishedUrl;
    if (typeof pubUrl === 'string' && pubUrl.trim() !== '' && !isSafeHttpUrl(pubUrl)) {
      return 'Publishing publishedUrl must use http:// or https://.';
    }
  }

  if (storeName === 'revisions') {
    const snapshotJson = record.snapshotJson;
    if (typeof snapshotJson !== 'string') {
      return 'Revision snapshotJson must be a JSON string.';
    }
    try {
      const parsed: unknown = JSON.parse(snapshotJson);
      const badKey = hasDangerousKey(parsed);
      if (badKey) {
        return `Revision snapshotJson contains disallowed key "${badKey}".`;
      }
    } catch {
      return 'Revision snapshotJson is not valid JSON.';
    }
  }

  return null;
}

export function buildBackupFilename(exportedAtIso: string): string {
  const datePart = exportedAtIso.slice(0, 10);
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(datePart) ? datePart : 'undated';
  return `TIA-Studio-Backup-${safeDate}.json`;
}

export function computeStoreCounts(stores: BackupStoresData): {
  storeCounts: BackupStoreCounts;
  totalRecords: number;
} {
  const storeCounts = {} as BackupStoreCounts;
  let totalRecords = 0;

  for (const storeName of ALL_STORE_NAMES) {
    const count = stores[storeName].length;
    storeCounts[storeName] = count;
    totalRecords += count;
  }

  return { storeCounts, totalRecords };
}

export function extractPayloadWithoutIntegrity(envelope: BackupEnvelope): BackupPayloadWithoutIntegrity {
  return {
    format: envelope.format,
    formatVersion: envelope.formatVersion,
    appVersion: envelope.appVersion,
    schemaVersion: envelope.schemaVersion,
    exportedAt: envelope.exportedAt,
    storeCounts: envelope.storeCounts,
    totalRecords: envelope.totalRecords,
    stores: envelope.stores,
  };
}

export async function createBackupEnvelope(
  stores: BackupStoresData,
  options?: { exportedAt?: string; appVersion?: string; schemaVersion?: number },
): Promise<BackupEnvelope> {
  const exportedAt = options?.exportedAt ?? new Date().toISOString();
  const appVersion = options?.appVersion ?? APP_VERSION;
  const schemaVersion = options?.schemaVersion ?? ARCHIVE_SCHEMA_VERSION;
  const { storeCounts, totalRecords } = computeStoreCounts(stores);

  const payload: BackupPayloadWithoutIntegrity = {
    format: BACKUP_FORMAT_ID,
    formatVersion: BACKUP_FORMAT_VERSION,
    appVersion,
    schemaVersion,
    exportedAt,
    storeCounts,
    totalRecords,
    stores,
  };

  const canonical = canonicalizeJson(payload);
  const digest = await sha256Hex(canonical);

  return {
    ...payload,
    integrity: {
      algorithm: BACKUP_INTEGRITY_ALGORITHM,
      canonicalization: BACKUP_CANONICALIZATION,
      digest,
    },
  };
}

export async function verifyBackupIntegrity(
  envelope: BackupEnvelope,
): Promise<{ valid: boolean; expected: string; actual: string }> {
  const payload = extractPayloadWithoutIntegrity(envelope);
  const canonical = canonicalizeJson(payload);
  const actual = await sha256Hex(canonical);
  return {
    valid: actual === envelope.integrity.digest,
    expected: envelope.integrity.digest,
    actual,
  };
}

/**
 * Checks entity cross-references across a snapshot of all stores.
 * Reports both missing IDs and references pointing to soft-deleted (Trash) records.
 */
export function checkRelationshipIntegrity(
  stores: Partial<BackupStoresData>,
): RelationshipIssue[] {
  const issues: RelationshipIssue[] = [];

  const indexStore = (name: EntityStoreName) => {
    const map = new Map<string, { deletedAt: string | null }>();
    for (const raw of stores[name] ?? []) {
      const id = raw.id;
      if (typeof id === 'string') {
        map.set(id, { deletedAt: typeof raw.deletedAt === 'string' ? raw.deletedAt : null });
      }
    }
    return map;
  };

  const indices: Record<EntityStoreName, Map<string, { deletedAt: string | null }>> = {
    ideas: indexStore('ideas'),
    universeEntries: indexStore('universeEntries'),
    characters: indexStore('characters'),
    scripts: indexStore('scripts'),
    episodes: indexStore('episodes'),
    assets: indexStore('assets'),
    prompts: indexStore('prompts'),
    publishingRecords: indexStore('publishingRecords'),
    analyticsRecords: indexStore('analyticsRecords'),
  };

  const checkRef = (
    sourceStore: EntityStoreName,
    source: Record<string, unknown>,
    field: string,
    targetStore: EntityStoreName,
    targetId: unknown,
  ) => {
    if (typeof targetId !== 'string' || !targetId) return;
    // Ignore refs originating from soft-deleted records when checking live links,
    // except note them clearly if target is missing outright.
    const sourceDeleted = typeof source.deletedAt === 'string';
    const target = indices[targetStore].get(targetId);
    const sourceId = typeof source.id === 'string' ? source.id : 'unknown';
    const sourceArchiveCode = typeof source.archiveCode === 'string' ? source.archiveCode : '';

    if (!target) {
      issues.push({
        sourceStore,
        sourceId,
        sourceArchiveCode,
        sourceDeleted,
        field,
        targetStore,
        targetId,
        kind: 'missing',
        message: sourceDeleted
          ? `Trashed ${sourceArchiveCode || sourceId} references missing ${targetStore} ID "${targetId}" (${field}).`
          : `${sourceArchiveCode || sourceId} references missing ${targetStore} ID "${targetId}" (${field}).`,
      });
    } else if (!sourceDeleted && target.deletedAt !== null) {
      issues.push({
        sourceStore,
        sourceId,
        sourceArchiveCode,
        sourceDeleted,
        field,
        targetStore,
        targetId,
        kind: 'trashed',
        message: `${sourceArchiveCode || sourceId} references trashed ${targetStore} ID "${targetId}" (${field}).`,
      });
    }
  };

  for (const ep of stores.episodes ?? []) {
    checkRef('episodes', ep, 'ideaId', 'ideas', ep.ideaId);
    checkRef('episodes', ep, 'scriptId', 'scripts', ep.scriptId);
    const scenes = Array.isArray(ep.scenes) ? ep.scenes : [];
    for (const scene of scenes) {
      if (scene && typeof scene === 'object') {
        const assetIds = Array.isArray((scene as Record<string, unknown>).assetIds)
          ? ((scene as Record<string, unknown>).assetIds as unknown[])
          : [];
        for (const aid of assetIds) {
          checkRef('episodes', ep, 'scenes.assetIds', 'assets', aid);
        }
      }
    }
  }

  for (const script of stores.scripts ?? []) {
    checkRef('scripts', script, 'episodeId', 'episodes', script.episodeId);
  }

  for (const char of stores.characters ?? []) {
    const rels = Array.isArray(char.relationships) ? char.relationships : [];
    for (const rel of rels) {
      if (rel && typeof rel === 'object') {
        checkRef(
          'characters',
          char,
          'relationships.targetCharacterId',
          'characters',
          (rel as Record<string, unknown>).targetCharacterId,
        );
      }
    }
  }

  for (const asset of stores.assets ?? []) {
    const epIds = Array.isArray(asset.linkedEpisodeIds) ? asset.linkedEpisodeIds : [];
    for (const eid of epIds) checkRef('assets', asset, 'linkedEpisodeIds', 'episodes', eid);
    const charIds = Array.isArray(asset.linkedCharacterIds) ? asset.linkedCharacterIds : [];
    for (const cid of charIds) checkRef('assets', asset, 'linkedCharacterIds', 'characters', cid);
  }

  for (const pub of stores.publishingRecords ?? []) {
    checkRef('publishingRecords', pub, 'episodeId', 'episodes', pub.episodeId);
  }

  for (const analytics of stores.analyticsRecords ?? []) {
    checkRef('analyticsRecords', analytics, 'episodeId', 'episodes', analytics.episodeId);
  }

  return issues;
}

/**
 * Detects duplicate `archiveCode` values among active (non-trashed) records
 * within each entity store.
 */
export function checkDuplicateArchiveCodes(
  stores: Partial<BackupStoresData>,
): DuplicateArchiveCodeIssue[] {
  const issues: DuplicateArchiveCodeIssue[] = [];

  for (const storeName of ENTITY_STORE_NAMES) {
    const byCode = new Map<string, string[]>();
    for (const raw of stores[storeName] ?? []) {
      if (typeof raw.deletedAt === 'string') continue;
      const code = typeof raw.archiveCode === 'string' ? raw.archiveCode.trim() : '';
      const id = typeof raw.id === 'string' ? raw.id : 'unknown';
      if (!code) continue;
      const list = byCode.get(code) ?? [];
      list.push(id);
      byCode.set(code, list);
    }

    for (const [archiveCode, ids] of byCode.entries()) {
      if (ids.length > 1) {
        issues.push({
          store: storeName,
          archiveCode,
          ids: [...ids].sort(),
          message: `Duplicate active archive code "${archiveCode}" in ${storeName} (IDs: ${ids.join(', ')}).`,
        });
      }
    }
  }

  return issues;
}

/**
 * Computes a deterministic SHA-256 fingerprint across all 12 stores, sorting
 * each store's records by primary key so iteration order never causes false drift.
 */
export async function computeDatabaseSnapshotDigest(
  stores: BackupStoresData,
): Promise<string> {
  const normalized = {} as BackupStoresData;
  for (const storeName of ALL_STORE_NAMES) {
    const copy = [...(stores[storeName] ?? [])];
    copy.sort((a, b) => {
      const ka = getStorePrimaryKey(storeName, a);
      const kb = getStorePrimaryKey(storeName, b);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    normalized[storeName] = copy;
  }
  return sha256Hex(canonicalizeJson(normalized));
}

/**
 * Checks whether a single record's outgoing references are valid against a store map.
 * Used during Trash restoration to surface unresolved relationships cleanly.
 */
export function getEntityTitleSafe(entityType: keyof typeof ENTITY_REGISTRY, record: AnyEntityRecord): string {
  try {
    return ENTITY_REGISTRY[entityType].getTitle(record);
  } catch {
    return record.id;
  }
}
