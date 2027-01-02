import {
  ARCHIVE_SCHEMA_VERSION,
  SYMMETRIC_UNIVERSE_LINK_RELATIONS,
  type EntityType,
} from '@/domain/schemas';
import {
  ALL_STORE_NAMES,
  ENTITY_REGISTRY,
  ENTITY_STORE_NAMES,
  V1_ALL_STORE_NAMES,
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
  kind: 'missing' | 'trashed' | 'cross_universe' | 'self_reference';
  message: string;
}

export interface StructuralIntegrityIssue {
  kind: 'duplicate_link' | 'cycle' | 'self_reference' | 'cross_universe';
  store: EntityStoreName;
  ids: string[];
  message: string;
}

export interface DuplicateArchiveCodeIssue {
  store: EntityStoreName;
  archiveCode: string;
  ids: string[];
  message: string;
}

export interface V1BackupMigrationResult {
  stores: BackupStoresData;
  warnings: string[];
  legacyEntriesCount: number;
  migratedUniverse: {
    id: string;
    archiveCode: string;
    codeWasRemapped: boolean;
    idWasRemapped: boolean;
    reusedExistingContainer: boolean;
  } | null;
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
    const map = new Map<string, { deletedAt: string | null; universeId: string | null }>();
    for (const raw of stores[name] ?? []) {
      const id = raw.id;
      if (typeof id === 'string') {
        map.set(id, {
          deletedAt: typeof raw.deletedAt === 'string' ? raw.deletedAt : null,
          universeId: typeof raw.universeId === 'string' && raw.universeId ? raw.universeId : null,
        });
      }
    }
    return map;
  };

  const indices: Record<
    EntityStoreName,
    Map<string, { deletedAt: string | null; universeId: string | null }>
  > = {
    ideas: indexStore('ideas'),
    universes: indexStore('universes'),
    universeEntries: indexStore('universeEntries'),
    universeLinks: indexStore('universeLinks'),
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
  ): { deletedAt: string | null; universeId: string | null } | null => {
    if (typeof targetId !== 'string' || !targetId) return null;
    const sourceDeleted = typeof source.deletedAt === 'string';
    const target = indices[targetStore].get(targetId) ?? null;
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
      return null;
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
    return target;
  };

  const isEntityType = (val: unknown): val is EntityType =>
    typeof val === 'string' && Object.prototype.hasOwnProperty.call(ENTITY_REGISTRY, val);

  for (const idea of stores.ideas ?? []) {
    checkRef('ideas', idea, 'universeId', 'universes', idea.universeId);
  }

  for (const entry of stores.universeEntries ?? []) {
    const sourceDeleted = typeof entry.deletedAt === 'string';
    const sourceId = typeof entry.id === 'string' ? entry.id : 'unknown';
    const sourceArchiveCode = typeof entry.archiveCode === 'string' ? entry.archiveCode : '';
    const entryUniverseId =
      typeof entry.universeId === 'string' && entry.universeId ? entry.universeId : null;

    checkRef('universeEntries', entry, 'universeId', 'universes', entryUniverseId);

    if (typeof entry.parentEntryId === 'string' && entry.parentEntryId) {
      if (entry.parentEntryId === sourceId) {
        issues.push({
          sourceStore: 'universeEntries',
          sourceId,
          sourceArchiveCode,
          sourceDeleted,
          field: 'parentEntryId',
          targetStore: 'universeEntries',
          targetId: entry.parentEntryId,
          kind: 'self_reference',
          message: `${sourceArchiveCode || sourceId} cannot set itself as its own parentEntryId.`,
        });
      } else {
        const parent = checkRef(
          'universeEntries',
          entry,
          'parentEntryId',
          'universeEntries',
          entry.parentEntryId,
        );
        if (!sourceDeleted && parent && entryUniverseId && parent.universeId !== entryUniverseId) {
          issues.push({
            sourceStore: 'universeEntries',
            sourceId,
            sourceArchiveCode,
            sourceDeleted,
            field: 'parentEntryId',
            targetStore: 'universeEntries',
            targetId: entry.parentEntryId,
            kind: 'cross_universe',
            message: `${sourceArchiveCode || sourceId} references parentEntryId "${entry.parentEntryId}" in a different universe.`,
          });
        }
      }
    }

    if (typeof entry.supersededByEntryId === 'string' && entry.supersededByEntryId) {
      if (entry.supersededByEntryId === sourceId) {
        issues.push({
          sourceStore: 'universeEntries',
          sourceId,
          sourceArchiveCode,
          sourceDeleted,
          field: 'supersededByEntryId',
          targetStore: 'universeEntries',
          targetId: entry.supersededByEntryId,
          kind: 'self_reference',
          message: `${sourceArchiveCode || sourceId} cannot supersede itself.`,
        });
      } else {
        const replacement = checkRef(
          'universeEntries',
          entry,
          'supersededByEntryId',
          'universeEntries',
          entry.supersededByEntryId,
        );
        if (
          !sourceDeleted &&
          replacement &&
          entryUniverseId &&
          replacement.universeId !== entryUniverseId
        ) {
          issues.push({
            sourceStore: 'universeEntries',
            sourceId,
            sourceArchiveCode,
            sourceDeleted,
            field: 'supersededByEntryId',
            targetStore: 'universeEntries',
            targetId: entry.supersededByEntryId,
            kind: 'cross_universe',
            message: `${sourceArchiveCode || sourceId} references supersededByEntryId "${entry.supersededByEntryId}" in a different universe.`,
          });
        }
      }
    }
  }

  for (const link of stores.universeLinks ?? []) {
    const sourceDeleted = typeof link.deletedAt === 'string';
    const linkId = typeof link.id === 'string' ? link.id : 'unknown';
    const linkCode = typeof link.archiveCode === 'string' ? link.archiveCode : '';
    const linkUniverseId =
      typeof link.universeId === 'string' && link.universeId ? link.universeId : null;
    const isCrossUniverse = link.isCrossUniverse === true;
    const targetUniverseId =
      typeof link.targetUniverseId === 'string' && link.targetUniverseId
        ? link.targetUniverseId
        : null;

    checkRef('universeLinks', link, 'universeId', 'universes', linkUniverseId);

    if (isCrossUniverse) {
      if (!targetUniverseId || targetUniverseId === linkUniverseId) {
        issues.push({
          sourceStore: 'universeLinks',
          sourceId: linkId,
          sourceArchiveCode: linkCode,
          sourceDeleted,
          field: 'targetUniverseId',
          targetStore: 'universes',
          targetId: targetUniverseId ?? 'missing',
          kind: 'cross_universe',
          message: `${linkCode || linkId} is marked cross-universe but requires a distinct valid targetUniverseId.`,
        });
      } else {
        checkRef('universeLinks', link, 'targetUniverseId', 'universes', targetUniverseId);
      }
    } else if (targetUniverseId !== null) {
      issues.push({
        sourceStore: 'universeLinks',
        sourceId: linkId,
        sourceArchiveCode: linkCode,
        sourceDeleted,
        field: 'targetUniverseId',
        targetStore: 'universes',
        targetId: targetUniverseId,
        kind: 'cross_universe',
        message: `${linkCode || linkId} specifies targetUniverseId without isCrossUniverse enabled.`,
      });
    }

    const srcType = link.sourceEntityType;
    const tgtType = link.targetEntityType;
    const srcId = typeof link.sourceId === 'string' ? link.sourceId : '';
    const tgtId = typeof link.targetId === 'string' ? link.targetId : '';

    if (isEntityType(srcType) && isEntityType(tgtType) && srcType === tgtType && srcId && srcId === tgtId) {
      issues.push({
        sourceStore: 'universeLinks',
        sourceId: linkId,
        sourceArchiveCode: linkCode,
        sourceDeleted,
        field: 'targetId',
        targetStore: ENTITY_REGISTRY[tgtType].storeName,
        targetId: tgtId,
        kind: 'self_reference',
        message: `${linkCode || linkId} cannot link a record to itself.`,
      });
    }

    if (isEntityType(srcType)) {
      const srcStore = ENTITY_REGISTRY[srcType].storeName;
      const srcTarget = checkRef('universeLinks', link, 'sourceId', srcStore, srcId);
      if (
        !sourceDeleted &&
        srcTarget &&
        linkUniverseId &&
        srcTarget.universeId !== null &&
        srcTarget.universeId !== linkUniverseId
      ) {
        issues.push({
          sourceStore: 'universeLinks',
          sourceId: linkId,
          sourceArchiveCode: linkCode,
          sourceDeleted,
          field: 'sourceId',
          targetStore: srcStore,
          targetId: srcId,
          kind: 'cross_universe',
          message: `${linkCode || linkId} source "${srcId}" belongs to universe "${srcTarget.universeId}", not "${linkUniverseId}".`,
        });
      }
    }

    if (isEntityType(tgtType)) {
      const tgtStore = ENTITY_REGISTRY[tgtType].storeName;
      const tgtTarget = checkRef('universeLinks', link, 'targetId', tgtStore, tgtId);
      if (!sourceDeleted && tgtTarget && linkUniverseId) {
        if (isCrossUniverse) {
          if (tgtTarget.universeId === null || tgtTarget.universeId !== targetUniverseId) {
            issues.push({
              sourceStore: 'universeLinks',
              sourceId: linkId,
              sourceArchiveCode: linkCode,
              sourceDeleted,
              field: 'targetId',
              targetStore: tgtStore,
              targetId: tgtId,
              kind: 'cross_universe',
              message: `${linkCode || linkId} cross-universe target "${tgtId}" does not belong to targetUniverseId "${targetUniverseId}".`,
            });
          }
        } else if (tgtTarget.universeId !== null && tgtTarget.universeId !== linkUniverseId) {
          // Unassigned entities (`universeId === null`, e.g., Stage 3 Ideas) are allowed.
          issues.push({
            sourceStore: 'universeLinks',
            sourceId: linkId,
            sourceArchiveCode: linkCode,
            sourceDeleted,
            field: 'targetId',
            targetStore: tgtStore,
            targetId: tgtId,
            kind: 'cross_universe',
            message: `${linkCode || linkId} target "${tgtId}" belongs to another universe ("${tgtTarget.universeId}"). Enable isCrossUniverse to link across universes.`,
          });
        }
      }
    }
  }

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

function findDirectedCycles(adjacency: Map<string, string[]>): string[][] {
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=done
  const stack: string[] = [];
  const cycles: string[][] = [];
  const seenSignatures = new Set<string>();

  const dfs = (node: string) => {
    color.set(node, 1);
    stack.push(node);

    for (const next of adjacency.get(node) ?? []) {
      const state = color.get(next) ?? 0;
      if (state === 1) {
        const startIdx = stack.indexOf(next);
        if (startIdx !== -1) {
          const cycleNodes = stack.slice(startIdx);
          const signature = [...cycleNodes].sort().join('|');
          if (!seenSignatures.has(signature)) {
            seenSignatures.add(signature);
            cycles.push([...cycleNodes, next]);
          }
        }
      } else if (state === 0) {
        dfs(next);
      }
    }

    stack.pop();
    color.set(node, 2);
  };

  for (const node of adjacency.keys()) {
    if ((color.get(node) ?? 0) === 0) {
      dfs(node);
    }
  }
  return cycles;
}

/**
 * Validates universe structural invariants beyond simple target existence:
 * - No cycles in active `parentEntryId` hierarchies.
 * - No cycles in active `supersededByEntryId` chains.
 * - No cycles in active `relationType: 'supersedes'` links.
 * - No duplicate active `universeLinks` (directed tuples, AND reversed pairs
 *   for symmetric relations: associated_with, opposes, contradicts).
 */
export function checkUniverseStructuralIntegrity(
  stores: Partial<BackupStoresData>,
): StructuralIntegrityIssue[] {
  const issues: StructuralIntegrityIssue[] = [];

  const activeEntries = (stores.universeEntries ?? []).filter(
    (row) => typeof row.deletedAt !== 'string',
  );

  // 1. parentEntryId cycles
  const parentAdj = new Map<string, string[]>();
  for (const entry of activeEntries) {
    const id = typeof entry.id === 'string' ? entry.id : '';
    const parentId = typeof entry.parentEntryId === 'string' ? entry.parentEntryId : '';
    if (id && parentId) {
      const list = parentAdj.get(id) ?? [];
      list.push(parentId);
      parentAdj.set(id, list);
    }
  }
  for (const cycle of findDirectedCycles(parentAdj)) {
    const uniqueIds = Array.from(new Set(cycle));
    issues.push({
      kind: 'cycle',
      store: 'universeEntries',
      ids: uniqueIds,
      message: `Parent hierarchy cycle detected among universe entries: ${cycle.join(' → ')}.`,
    });
  }

  // 2. supersededByEntryId cycles
  const supersededAdj = new Map<string, string[]>();
  for (const entry of activeEntries) {
    const id = typeof entry.id === 'string' ? entry.id : '';
    const nextId = typeof entry.supersededByEntryId === 'string' ? entry.supersededByEntryId : '';
    if (id && nextId) {
      const list = supersededAdj.get(id) ?? [];
      list.push(nextId);
      supersededAdj.set(id, list);
    }
  }
  for (const cycle of findDirectedCycles(supersededAdj)) {
    const uniqueIds = Array.from(new Set(cycle));
    issues.push({
      kind: 'cycle',
      store: 'universeEntries',
      ids: uniqueIds,
      message: `Supersede chain cycle detected among universe entries: ${cycle.join(' → ')}.`,
    });
  }

  const activeLinks = (stores.universeLinks ?? []).filter(
    (row) => typeof row.deletedAt !== 'string',
  );

  // 3. Duplicate active links (directed + symmetric)
  const seenLinks = new Map<string, string>();
  for (const link of activeLinks) {
    const id = typeof link.id === 'string' ? link.id : 'unknown';
    const srcType = typeof link.sourceEntityType === 'string' ? link.sourceEntityType : '';
    const srcId = typeof link.sourceId === 'string' ? link.sourceId : '';
    const tgtType = typeof link.targetEntityType === 'string' ? link.targetEntityType : '';
    const tgtId = typeof link.targetId === 'string' ? link.targetId : '';
    const rel = typeof link.relationType === 'string' ? link.relationType : '';
    if (!srcType || !srcId || !tgtType || !tgtId || !rel) continue;

    const a = `${srcType}:${srcId}`;
    const b = `${tgtType}:${tgtId}`;
    const isSymmetric = SYMMETRIC_UNIVERSE_LINK_RELATIONS.has(rel);
    const key = isSymmetric
      ? a <= b
        ? `${a}|${rel}|${b}`
        : `${b}|${rel}|${a}`
      : `${a}|${rel}|${b}`;

    const prevId = seenLinks.get(key);
    if (prevId) {
      issues.push({
        kind: 'duplicate_link',
        store: 'universeLinks',
        ids: [prevId, id].sort(),
        message: isSymmetric
          ? `Duplicate symmetric "${rel}" relationship between ${a} and ${b} (links: ${prevId}, ${id}).`
          : `Duplicate "${rel}" relationship from ${a} to ${b} (links: ${prevId}, ${id}).`,
      });
    } else {
      seenLinks.set(key, id);
    }
  }

  // 4. relationType === 'supersedes' cycles
  const supersedesLinkAdj = new Map<string, string[]>();
  const supersedesLinkIds = new Map<string, string[]>();
  for (const link of activeLinks) {
    if (link.relationType !== 'supersedes') continue;
    const id = typeof link.id === 'string' ? link.id : 'unknown';
    const srcKey = `${String(link.sourceEntityType)}:${String(link.sourceId)}`;
    const tgtKey = `${String(link.targetEntityType)}:${String(link.targetId)}`;
    const list = supersedesLinkAdj.get(srcKey) ?? [];
    list.push(tgtKey);
    supersedesLinkAdj.set(srcKey, list);

    const edgeIds = supersedesLinkIds.get(`${srcKey}->${tgtKey}`) ?? [];
    edgeIds.push(id);
    supersedesLinkIds.set(`${srcKey}->${tgtKey}`, edgeIds);
  }
  for (const cycle of findDirectedCycles(supersedesLinkAdj)) {
    const involvedIds = new Set<string>();
    for (let i = 0; i < cycle.length - 1; i += 1) {
      for (const lid of supersedesLinkIds.get(`${cycle[i]}->${cycle[i + 1]}`) ?? []) {
        involvedIds.add(lid);
      }
    }
    issues.push({
      kind: 'cycle',
      store: 'universeLinks',
      ids: Array.from(involvedIds).sort(),
      message: `Circular "supersedes" relationship chain detected: ${cycle.join(' → ')}.`,
    });
  }

  return issues;
}

function pickBoundaryIso(values: unknown[], mode: 'min' | 'max'): string {
  const valid: Array<{ ms: number; iso: string }> = [];
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) valid.push({ ms, iso: value });
  }
  if (valid.length === 0) return new Date().toISOString();
  valid.sort((a, b) => (mode === 'min' ? a.ms - b.ms : b.ms - a.ms));
  return valid[0].iso;
}

/**
 * Pure, deterministic v1 (12-store) → v2 (14-store) backup migration.
 * MUST only be called AFTER the original raw v1 SHA-256 integrity digest
 * has been verified and v1 record schemas have passed.
 *
 * Guarantees:
 * - Never overwrites an existing local universe (active OR soft-deleted).
 * - Re-importing the exact same verified v1 backup is idempotent (digest marker).
 * - Preserves all v1 IDs, archiveCodes, timestamps, deletedAt, approvalStatus,
 *   revisions (verbatim), activity, and studioMeta.
 * - ALWAYS sets legacy universeEntries.canonStatus to 'provisional'.
 */
export function migrateBackupV1ToV2(
  v1Stores: Partial<BackupStoresData>,
  rawV1Digest: string,
  localExistingUniverses: ReadonlyArray<Record<string, unknown>> = [],
): V1BackupMigrationResult {
  const warnings: string[] = [];
  const rawEntries = (v1Stores.universeEntries ?? []).map((row) => ({ ...row }));
  const legacyEntriesCount = rawEntries.length;

  const baseStores = {} as BackupStoresData;
  for (const storeName of V1_ALL_STORE_NAMES) {
    if (storeName === 'universeEntries') continue;
    baseStores[storeName] = (v1Stores[storeName] ?? []).map((row) => ({ ...row }));
  }

  baseStores.universes = [];
  baseStores.universeLinks = [];

  if (legacyEntriesCount === 0) {
    baseStores.universeEntries = [];
    warnings.push(
      'Verified legacy v1 backup (original SHA-256 valid) — migrated 12 → 14 stores with zero fabricated universes.',
    );
    return {
      stores: baseStores,
      warnings,
      legacyEntriesCount: 0,
      migratedUniverse: null,
    };
  }

  const digestMarker = `migrated-from-sha256:${rawV1Digest}`;
  const existingSameMigration = localExistingUniverses.find(
    (u) => typeof u.identityNotes === 'string' && u.identityNotes.includes(digestMarker),
  );

  let chosenContainer: Record<string, unknown>;
  let codeWasRemapped = false;
  let idWasRemapped = false;
  let reusedExistingContainer = false;

  if (existingSameMigration) {
    // Re-importing the exact same v1 backup is idempotent.
    chosenContainer = { ...existingSameMigration };
    reusedExistingContainer = true;
  } else {
    // Check BOTH active and soft-deleted local universes for ID and archiveCode collisions.
    const existingIds = new Set(
      localExistingUniverses.map((u) => String(u.id ?? '')).filter(Boolean),
    );
    const existingCodes = new Set(
      localExistingUniverses
        .map((u) => (typeof u.archiveCode === 'string' ? u.archiveCode.trim().toUpperCase() : ''))
        .filter(Boolean),
    );

    const baseId = `unv-migrated-v1-${rawV1Digest.slice(0, 8)}`;
    let chosenId = baseId;
    let suffix = 2;
    while (existingIds.has(chosenId)) {
      chosenId = `${baseId}-${suffix}`;
      suffix += 1;
      idWasRemapped = true;
    }

    let chosenCode = 'UNV-001';
    if (existingCodes.has(chosenCode)) {
      codeWasRemapped = true;
      let migNum = 1;
      while (existingCodes.has(`UNV-MIG-${String(migNum).padStart(3, '0')}`)) {
        migNum += 1;
      }
      chosenCode = `UNV-MIG-${String(migNum).padStart(3, '0')}`;
    }

    const earliestCreatedAt = pickBoundaryIso(
      rawEntries.map((r) => r.createdAt),
      'min',
    );
    const latestUpdatedAt = pickBoundaryIso(
      rawEntries.map((r) => r.updatedAt),
      'max',
    );

    chosenContainer = {
      id: chosenId,
      archiveCode: chosenCode,
      name: 'Migrated v1 Universe',
      description:
        'Created during import of a verified legacy v1 backup to hold pre-existing Universe Bible entries.',
      genre: '',
      subgenre: '',
      corePremise: '',
      themes: [],
      atmosphere: '',
      identityNotes: `Auto-created from legacy v1 backup (${digestMarker}).`,
      status: 'active',
      createdAt: earliestCreatedAt,
      updatedAt: latestUpdatedAt,
      deletedAt: null,
      revision: 1,
    };
  }

  const chosenUniverseId = String(chosenContainer.id);
  const chosenArchiveCode = String(chosenContainer.archiveCode);

  baseStores.universes = [chosenContainer];
  baseStores.universeEntries = rawEntries.map((entry) => ({
    ...entry,
    universeId: chosenUniverseId,
    subtype: typeof entry.subtype === 'string' ? entry.subtype : '',
    canonStatus: 'provisional', // Never infer permanent canon from approvalStatus.
    chronologySortKey:
      typeof entry.chronologySortKey === 'number' && Number.isFinite(entry.chronologySortKey)
        ? entry.chronologySortKey
        : null,
    parentEntryId: typeof entry.parentEntryId === 'string' ? entry.parentEntryId : null,
    limitations: typeof entry.limitations === 'string' ? entry.limitations : '',
    objectives: typeof entry.objectives === 'string' ? entry.objectives : '',
    continuityKind: typeof entry.continuityKind === 'string' ? entry.continuityKind : null,
    resolutionStatus: typeof entry.resolutionStatus === 'string' ? entry.resolutionStatus : null,
    decisionReason: typeof entry.decisionReason === 'string' ? entry.decisionReason : '',
    supersededByEntryId:
      typeof entry.supersededByEntryId === 'string' ? entry.supersededByEntryId : null,
  }));

  warnings.push(
    `Verified legacy v1 backup (original SHA-256 valid) — migrating 12 → 14 stores; ${legacyEntriesCount} legacy Universe Bible ${legacyEntriesCount === 1 ? 'entry defaulted' : 'entries defaulted'} to Provisional canon (original approvalStatus preserved).`,
  );
  if (reusedExistingContainer) {
    warnings.push(
      `Reused previously migrated legacy universe "${chosenArchiveCode}" (${chosenUniverseId}) for idempotent re-import.`,
    );
  } else if (codeWasRemapped) {
    warnings.push(
      `Migrated legacy universe assigned code "${chosenArchiveCode}" (UNV-001 already exists locally, active or in Trash).`,
    );
  }

  return {
    stores: baseStores,
    warnings,
    legacyEntriesCount,
    migratedUniverse: {
      id: chosenUniverseId,
      archiveCode: chosenArchiveCode,
      codeWasRemapped,
      idWasRemapped,
      reusedExistingContainer,
    },
  };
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
