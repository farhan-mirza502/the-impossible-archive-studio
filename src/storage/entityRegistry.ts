import type { EntityTable } from 'dexie';
import {
  activityEventSchema,
  analyticsRecordSchema,
  assetSchema,
  characterSchema,
  episodeSchema,
  ideaSchema,
  legacyUniverseEntryV1Schema,
  promptSchema,
  publishingRecordSchema,
  revisionSnapshotSchema,
  scriptSchema,
  studioMetaSchema,
  universeEntrySchema,
  universeLinkSchema,
  universeSchema,
  type AnalyticsRecord,
  type AssetRecord,
  type CharacterRecord,
  type EntityType,
  type EpisodeRecord,
  type IdeaRecord,
  type PromptRecord,
  type PublishingRecord,
  type ScriptRecord,
  type UniverseEntryRecord,
  type UniverseLinkRecord,
  type UniverseRecord,
} from '@/domain/schemas';
import type { TiaStudioDatabase } from './database';

export type AnyEntityRecord =
  | IdeaRecord
  | UniverseRecord
  | UniverseEntryRecord
  | UniverseLinkRecord
  | CharacterRecord
  | ScriptRecord
  | EpisodeRecord
  | AssetRecord
  | PromptRecord
  | PublishingRecord
  | AnalyticsRecord;

export type EntityStoreName =
  | 'ideas'
  | 'universes'
  | 'universeEntries'
  | 'universeLinks'
  | 'characters'
  | 'scripts'
  | 'episodes'
  | 'assets'
  | 'prompts'
  | 'publishingRecords'
  | 'analyticsRecords';

export type AllStoreName =
  | EntityStoreName
  | 'revisions'
  | 'activity'
  | 'studioMeta';

export const V1_ENTITY_STORE_NAMES: readonly EntityStoreName[] = [
  'ideas',
  'universeEntries',
  'characters',
  'scripts',
  'episodes',
  'assets',
  'prompts',
  'publishingRecords',
  'analyticsRecords',
] as const;

export const V1_ALL_STORE_NAMES: readonly AllStoreName[] = [
  ...V1_ENTITY_STORE_NAMES,
  'revisions',
  'activity',
  'studioMeta',
] as const;

export const ENTITY_STORE_NAMES: readonly EntityStoreName[] = [
  'ideas',
  'universes',
  'universeEntries',
  'universeLinks',
  'characters',
  'scripts',
  'episodes',
  'assets',
  'prompts',
  'publishingRecords',
  'analyticsRecords',
] as const;

export const ALL_STORE_NAMES: readonly AllStoreName[] = [
  ...ENTITY_STORE_NAMES,
  'revisions',
  'activity',
  'studioMeta',
] as const;

export interface EntityRegistryEntry {
  entityType: EntityType;
  storeName: EntityStoreName;
  label: string;
  pluralLabel: string;
  route: string;
  schema: {
    safeParse: (value: unknown) => { success: true; data: AnyEntityRecord } | { success: false; error: { issues: Array<{ message: string; path: PropertyKey[] }> } };
  };
  getTitle: (record: AnyEntityRecord) => string;
  getTable: (database: TiaStudioDatabase) => EntityTable<AnyEntityRecord, 'id'>;
}

export const ENTITY_REGISTRY: Record<EntityType, EntityRegistryEntry> = {
  idea: {
    entityType: 'idea',
    storeName: 'ideas',
    label: 'Idea',
    pluralLabel: 'Ideas',
    route: '/ideas',
    schema: ideaSchema as EntityRegistryEntry['schema'],
    getTitle: (r) => (r as IdeaRecord).title,
    getTable: (d) => d.ideas as unknown as EntityTable<AnyEntityRecord, 'id'>,
  },
  universe: {
    entityType: 'universe',
    storeName: 'universes',
    label: 'Universe',
    pluralLabel: 'Universes',
    route: '/bible',
    schema: universeSchema as EntityRegistryEntry['schema'],
    getTitle: (r) => (r as UniverseRecord).name,
    getTable: (d) => d.universes as unknown as EntityTable<AnyEntityRecord, 'id'>,
  },
  universe_entry: {
    entityType: 'universe_entry',
    storeName: 'universeEntries',
    label: 'Universe Entry',
    pluralLabel: 'Universe Bible',
    route: '/bible',
    schema: universeEntrySchema as EntityRegistryEntry['schema'],
    getTitle: (r) => (r as UniverseEntryRecord).title,
    getTable: (d) => d.universeEntries as unknown as EntityTable<AnyEntityRecord, 'id'>,
  },
  universe_link: {
    entityType: 'universe_link',
    storeName: 'universeLinks',
    label: 'Universe Relationship',
    pluralLabel: 'Relationships',
    route: '/bible',
    schema: universeLinkSchema as EntityRegistryEntry['schema'],
    getTitle: (r) => {
      const l = r as UniverseLinkRecord;
      return `${l.relationType.replace(/_/g, ' ')} (${l.sourceId} → ${l.targetId})`;
    },
    getTable: (d) => d.universeLinks as unknown as EntityTable<AnyEntityRecord, 'id'>,
  },
  character: {
    entityType: 'character',
    storeName: 'characters',
    label: 'Character',
    pluralLabel: 'Characters',
    route: '/characters',
    schema: characterSchema as EntityRegistryEntry['schema'],
    getTitle: (r) => (r as CharacterRecord).name,
    getTable: (d) => d.characters as unknown as EntityTable<AnyEntityRecord, 'id'>,
  },
  script: {
    entityType: 'script',
    storeName: 'scripts',
    label: 'Script',
    pluralLabel: 'Scripts',
    route: '/scripts',
    schema: scriptSchema as EntityRegistryEntry['schema'],
    getTitle: (r) => (r as ScriptRecord).title,
    getTable: (d) => d.scripts as unknown as EntityTable<AnyEntityRecord, 'id'>,
  },
  episode: {
    entityType: 'episode',
    storeName: 'episodes',
    label: 'Episode',
    pluralLabel: 'Episodes',
    route: '/episodes',
    schema: episodeSchema as EntityRegistryEntry['schema'],
    getTitle: (r) => (r as EpisodeRecord).title,
    getTable: (d) => d.episodes as unknown as EntityTable<AnyEntityRecord, 'id'>,
  },
  asset: {
    entityType: 'asset',
    storeName: 'assets',
    label: 'Asset',
    pluralLabel: 'Assets',
    route: '/assets',
    schema: assetSchema as EntityRegistryEntry['schema'],
    getTitle: (r) => (r as AssetRecord).title,
    getTable: (d) => d.assets as unknown as EntityTable<AnyEntityRecord, 'id'>,
  },
  prompt: {
    entityType: 'prompt',
    storeName: 'prompts',
    label: 'Prompt',
    pluralLabel: 'Prompts',
    route: '/prompts',
    schema: promptSchema as EntityRegistryEntry['schema'],
    getTitle: (r) => (r as PromptRecord).title,
    getTable: (d) => d.prompts as unknown as EntityTable<AnyEntityRecord, 'id'>,
  },
  publishing_record: {
    entityType: 'publishing_record',
    storeName: 'publishingRecords',
    label: 'Publishing Entry',
    pluralLabel: 'Publishing',
    route: '/publishing',
    schema: publishingRecordSchema as EntityRegistryEntry['schema'],
    getTitle: (r) => {
      const p = r as PublishingRecord;
      return p.title || `${p.platform.toUpperCase()} · ${p.episodeId}`;
    },
    getTable: (d) => d.publishingRecords as unknown as EntityTable<AnyEntityRecord, 'id'>,
  },
  analytics_record: {
    entityType: 'analytics_record',
    storeName: 'analyticsRecords',
    label: 'Analytics Entry',
    pluralLabel: 'Analytics',
    route: '/analytics',
    schema: analyticsRecordSchema as EntityRegistryEntry['schema'],
    getTitle: (r) => {
      const a = r as AnalyticsRecord;
      return `${a.platform.toUpperCase()} · ${a.recordedForDate}`;
    },
    getTable: (d) => d.analyticsRecords as unknown as EntityTable<AnyEntityRecord, 'id'>,
  },
};

export const ENTITY_TYPES: readonly EntityType[] = Object.keys(ENTITY_REGISTRY) as EntityType[];

type SafeParseSchema = {
  safeParse: (v: unknown) =>
    | { success: true; data: unknown }
    | { success: false; error: { issues: Array<{ message: string; path: PropertyKey[] }> } };
};

export const STORE_SCHEMAS: Record<AllStoreName, SafeParseSchema> = {
  ideas: ideaSchema,
  universes: universeSchema,
  universeEntries: universeEntrySchema,
  universeLinks: universeLinkSchema,
  characters: characterSchema,
  scripts: scriptSchema,
  episodes: episodeSchema,
  assets: assetSchema,
  prompts: promptSchema,
  publishingRecords: publishingRecordSchema,
  analyticsRecords: analyticsRecordSchema,
  revisions: revisionSnapshotSchema,
  activity: activityEventSchema,
  studioMeta: studioMetaSchema,
};

/**
 * Historical v1 schemas used strictly when validating `schemaVersion === 1` backups
 * before running `migrateBackupV1ToV2()`.
 */
export const V1_STORE_SCHEMAS: Partial<Record<AllStoreName, SafeParseSchema>> = {
  ideas: ideaSchema,
  universeEntries: legacyUniverseEntryV1Schema,
  characters: characterSchema,
  scripts: scriptSchema,
  episodes: episodeSchema,
  assets: assetSchema,
  prompts: promptSchema,
  publishingRecords: publishingRecordSchema,
  analyticsRecords: analyticsRecordSchema,
  revisions: revisionSnapshotSchema,
  activity: activityEventSchema,
  studioMeta: studioMetaSchema,
};

export const STORE_LABELS: Record<AllStoreName, string> = {
  ideas: 'Ideas',
  universes: 'Universes',
  universeEntries: 'Universe Bible',
  universeLinks: 'Universe Relationships',
  characters: 'Characters',
  scripts: 'Scripts',
  episodes: 'Episodes',
  assets: 'Assets',
  prompts: 'Prompts',
  publishingRecords: 'Publishing',
  analyticsRecords: 'Analytics',
  revisions: 'Revisions',
  activity: 'Activity',
  studioMeta: 'Studio Metadata',
};

export function getEntityTypeByStore(storeName: EntityStoreName): EntityType {
  const entry = ENTITY_TYPES.find((t) => ENTITY_REGISTRY[t].storeName === storeName);
  if (!entry) {
    throw new Error(`No EntityType mapped to store: ${storeName}`);
  }
  return entry;
}

export function getStorePrimaryKey(storeName: AllStoreName, record: Record<string, unknown>): string {
  return String(storeName === 'studioMeta' ? record.key : record.id);
}
