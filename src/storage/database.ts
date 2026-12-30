import Dexie, { type EntityTable } from 'dexie';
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
} from '@/domain/schemas';
import { ARCHIVE_SCHEMA_VERSION } from '@/domain/schemas';

export const DATABASE_NAME = 'tia_studio_archive_v1';

/**
 * Local-first IndexedDB database powered by Dexie.
 * Schema v1 provisions 12 object stores: 9 data module stores (Command Center
 * aggregates from them and has no store of its own) plus 3 supporting stores
 * for append-only revisions, lightweight activity events, and studio metadata.
 *
 * Soft-delete invariant: module records keep `deletedAt: string | null`.
 * Active queries filter strictly where `deletedAt === null`.
 */
export class TiaStudioDatabase extends Dexie {
  ideas!: EntityTable<IdeaRecord, 'id'>;
  universeEntries!: EntityTable<UniverseEntryRecord, 'id'>;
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

  constructor() {
    super(DATABASE_NAME);

    this.version(ARCHIVE_SCHEMA_VERSION).stores({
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
    });
  }
}

export const db = new TiaStudioDatabase();
