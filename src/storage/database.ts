import Dexie, { type EntityTable, type Transaction } from 'dexie';
import type {
  ActivityEventRecord,
  AnalyticsRecord,
  AssetRecord,
  CharacterRecord,
  EpisodeRecord,
  IdeaRecord,
  PromptRecord,
  PublishingRecord,
  RevisionSnapshotRecord,
  ScriptRecord,
  StudioMetaRecord,
  UniverseEntryRecord,
  UniverseLinkRecord,
  UniverseRecord,
} from '@/domain/schemas';

export const DATABASE_NAME = 'tia_studio_archive_v1';
export const MIGRATED_V1_UNIVERSE_ID = 'unv-migrated-v1';
export const MIGRATED_V1_UNIVERSE_CODE = 'UNV-001';

export const V1_STORE_DEFINITIONS = {
  ideas: 'id, archiveCode, status, rating, updatedAt, deletedAt',
  universeEntries: 'id, archiveCode, category, approvalStatus, updatedAt, deletedAt',
  characters: 'id, archiveCode, approvalStatus, name, updatedAt, deletedAt',
  scripts: 'id, archiveCode, episodeId, approvalStatus, updatedAt, deletedAt',
  episodes: 'id, archiveCode, stage, approvalStatus, targetPublishDate, updatedAt, deletedAt',
  assets: 'id, archiveCode, assetType, driveFileId, updatedAt, deletedAt',
  prompts: 'id, archiveCode, category, updatedAt, deletedAt',
  publishingRecords: 'id, archiveCode, episodeId, platform, uploadStatus, publishDate, updatedAt, deletedAt',
  analyticsRecords: 'id, archiveCode, episodeId, platform, recordedForDate, updatedAt, deletedAt',
  revisions: 'id, [entityType+entityId], entityType, entityId, createdAt',
  activity: 'id, entityType, entityId, action, createdAt',
  studioMeta: 'key',
} as const;

export const V2_STORE_DEFINITIONS = {
  ideas: 'id, archiveCode, universeId, status, rating, updatedAt, deletedAt',
  universes: 'id, archiveCode, status, updatedAt, deletedAt',
  universeEntries:
    'id, archiveCode, universeId, category, canonStatus, approvalStatus, parentEntryId, chronologySortKey, updatedAt, deletedAt',
  universeLinks:
    'id, archiveCode, universeId, targetUniverseId, [sourceEntityType+sourceId], [targetEntityType+targetId], relationType, canonStatus, updatedAt, deletedAt',
  characters: 'id, archiveCode, approvalStatus, name, updatedAt, deletedAt',
  scripts: 'id, archiveCode, episodeId, approvalStatus, updatedAt, deletedAt',
  episodes: 'id, archiveCode, stage, approvalStatus, targetPublishDate, updatedAt, deletedAt',
  assets: 'id, archiveCode, assetType, driveFileId, updatedAt, deletedAt',
  prompts: 'id, archiveCode, category, updatedAt, deletedAt',
  publishingRecords: 'id, archiveCode, episodeId, platform, uploadStatus, publishDate, updatedAt, deletedAt',
  analyticsRecords: 'id, archiveCode, episodeId, platform, recordedForDate, updatedAt, deletedAt',
  revisions: 'id, [entityType+entityId], entityType, entityId, createdAt',
  activity: 'id, entityType, entityId, action, createdAt',
  studioMeta: 'key',
} as const;

export interface DatabaseUpgradeEventState {
  blocked: boolean;
  versionChangeReceived: boolean;
  message: string | null;
}

type UpgradeListener = (state: DatabaseUpgradeEventState) => void;

let upgradeState: DatabaseUpgradeEventState = {
  blocked: false,
  versionChangeReceived: false,
  message: null,
};
const upgradeListeners = new Set<UpgradeListener>();

function emitUpgradeState(next: DatabaseUpgradeEventState): void {
  upgradeState = next;
  for (const listener of upgradeListeners) {
    listener(next);
  }
}

export function getDatabaseUpgradeState(): DatabaseUpgradeEventState {
  return upgradeState;
}

export function subscribeDatabaseUpgradeState(listener: UpgradeListener): () => void {
  upgradeListeners.add(listener);
  return () => {
    upgradeListeners.delete(listener);
  };
}

export function clearDatabaseUpgradeState(): void {
  emitUpgradeState({
    blocked: false,
    versionChangeReceived: false,
    message: null,
  });
}

function pickBoundaryTimestamp(values: unknown[], mode: 'min' | 'max'): string {
  const valid: Array<{ ms: number; iso: string }> = [];
  for (const value of values) {
    if (typeof value !== 'string') continue;
    const ms = Date.parse(value);
    if (Number.isFinite(ms)) {
      valid.push({ ms, iso: value });
    }
  }
  if (valid.length === 0) {
    return new Date().toISOString();
  }
  valid.sort((a, b) => (mode === 'min' ? a.ms - b.ms : b.ms - a.ms));
  return valid[0].iso;
}

/**
 * Atomic v1 → v2 IndexedDB upgrade executed inside IndexedDB's native
 * `versionchange` transaction. If any error is thrown, IndexedDB rolls back
 * the entire transaction and leaves the database untouched at v1.
 *
 * Invariants:
 * - Creates ZERO universes when `universeEntries` is empty.
 * - Preserves ALL existing IDs, archiveCodes, timestamps, revision numbers,
 *   deletedAt states, approvalStatus values, revisions, and activity records.
 * - ALWAYS sets legacy `universeEntries.canonStatus` to `'provisional'`
 *   (never infers `'confirmed_canon'` from `approvalStatus`).
 */
export async function upgradeDatabaseV1ToV2(
  tx: Transaction,
  options?: { _injectErrorBeforeComplete?: boolean },
): Promise<void> {
  const universeEntriesTable = tx.table('universeEntries');
  const existingEntries = (await universeEntriesTable.toArray()) as Array<Record<string, unknown>>;

  if (existingEntries.length > 0) {
    const earliestCreatedAt = pickBoundaryTimestamp(
      existingEntries.map((r) => r.createdAt),
      'min',
    );
    const latestUpdatedAt = pickBoundaryTimestamp(
      existingEntries.map((r) => r.updatedAt),
      'max',
    );

    const legacyUniverse: UniverseRecord = {
      id: MIGRATED_V1_UNIVERSE_ID,
      archiveCode: MIGRATED_V1_UNIVERSE_CODE,
      name: 'Migrated v1 Universe',
      description:
        'Created automatically during schema v1→v2 upgrade to hold pre-existing Universe Bible entries.',
      genre: '',
      subgenre: '',
      corePremise: '',
      themes: [],
      atmosphere: '',
      identityNotes: 'Auto-created from schema v1 universeEntries; rename or reorganize anytime.',
      status: 'active',
      createdAt: earliestCreatedAt,
      updatedAt: latestUpdatedAt,
      deletedAt: null,
      revision: 1,
    };

    await tx.table('universes').put(legacyUniverse);

    await universeEntriesTable.toCollection().modify((record: Record<string, unknown>) => {
      if (typeof record.universeId !== 'string' || !record.universeId.trim()) {
        record.universeId = MIGRATED_V1_UNIVERSE_ID;
      }
      // Never infer permanent canon from editorial approvalStatus.
      record.canonStatus = 'provisional';
      if (typeof record.subtype !== 'string') record.subtype = '';
      if (record.chronologySortKey === undefined) record.chronologySortKey = null;
      if (record.parentEntryId === undefined) record.parentEntryId = null;
      if (typeof record.limitations !== 'string') record.limitations = '';
      if (typeof record.objectives !== 'string') record.objectives = '';
      if (record.continuityKind === undefined) record.continuityKind = null;
      if (record.resolutionStatus === undefined) record.resolutionStatus = null;
      if (typeof record.decisionReason !== 'string') record.decisionReason = '';
      if (record.supersededByEntryId === undefined) record.supersededByEntryId = null;
    });
  }

  const studioMetaTable = tx.table('studioMeta');
  const existingMeta = (await studioMetaTable.get('primary')) as StudioMetaRecord | undefined;
  if (existingMeta) {
    await studioMetaTable.put({
      ...existingMeta,
      schemaVersion: 2,
    });
  }

  if (options?._injectErrorBeforeComplete) {
    throw new Error('Simulated v1→v2 migration failure.');
  }
}

/**
 * Attaches multi-tab `versionchange` and `blocked` handlers so older open tabs
 * release their v1 connections cleanly and blocked tabs surface clear recovery guidance.
 */
export function attachDatabaseUpgradeHandlers(
  database: Dexie,
  hooks?: {
    onVersionChange?: () => void;
    onBlocked?: () => void;
  },
): void {
  database.on('versionchange', () => {
    hooks?.onVersionChange?.();
    if (!hooks?.onVersionChange) {
      emitUpgradeState({
        blocked: false,
        versionChangeReceived: true,
        message:
          'A newer version of TIA Studio is upgrading local storage in another tab. Reload this tab to continue safely.',
      });
    }
    database.close();
  });

  database.on('blocked', () => {
    hooks?.onBlocked?.();
    if (!hooks?.onBlocked) {
      emitUpgradeState({
        blocked: true,
        versionChangeReceived: false,
        message:
          'Another TIA Studio tab is holding the local database open during upgrade. Close other TIA Studio tabs and tap Retry. Do not clear site storage.',
      });
    }
  });
}

/**
 * Local-first IndexedDB database powered by Dexie.
 * Schema v2 provisions 14 object stores (11 entity stores + 3 supporting stores:
 * revisions, activity, studioMeta) while keeping the original DATABASE_NAME so
 * Stage 1–3 user data upgrades safely in place.
 *
 * Soft-delete invariant: module records keep `deletedAt: string | null`.
 * Active queries filter strictly where `deletedAt === null`.
 */
export class TiaStudioDatabase extends Dexie {
  ideas!: EntityTable<IdeaRecord, 'id'>;
  universes!: EntityTable<UniverseRecord, 'id'>;
  universeEntries!: EntityTable<UniverseEntryRecord, 'id'>;
  universeLinks!: EntityTable<UniverseLinkRecord, 'id'>;
  characters!: EntityTable<CharacterRecord, 'id'>;
  scripts!: EntityTable<ScriptRecord, 'id'>;
  episodes!: EntityTable<EpisodeRecord, 'id'>;
  assets!: EntityTable<AssetRecord, 'id'>;
  prompts!: EntityTable<PromptRecord, 'id'>;
  publishingRecords!: EntityTable<PublishingRecord, 'id'>;
  analyticsRecords!: EntityTable<AnalyticsRecord, 'id'>;
  revisions!: EntityTable<RevisionSnapshotRecord, 'id'>;
  activity!: EntityTable<ActivityEventRecord, 'id'>;
  studioMeta!: EntityTable<StudioMetaRecord, 'key'>;

  constructor(
    name: string = DATABASE_NAME,
    options?: {
      _injectUpgradeErrorBeforeComplete?: boolean;
      attachHandlers?: boolean;
    },
  ) {
    super(name);

    // Preserve literal historical v1 schema definition verbatim so Dexie runs
    // the v1 → v2 upgrade transaction reliably for existing production users.
    this.version(1).stores(V1_STORE_DEFINITIONS);

    this.version(2)
      .stores(V2_STORE_DEFINITIONS)
      .upgrade((tx) =>
        upgradeDatabaseV1ToV2(tx, {
          _injectErrorBeforeComplete: options?._injectUpgradeErrorBeforeComplete,
        }),
      );

    if (options?.attachHandlers !== false) {
      attachDatabaseUpgradeHandlers(this);
    }
  }
}

export const db = new TiaStudioDatabase();
