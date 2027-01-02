import { z } from 'zod';
import { WORKFLOW_STAGES } from './workflow';

/**
 * Schema version persisted inside IndexedDB metadata and JSON exports.
 * v1: Stage 1–3 (12 stores).
 * v2: Stage 4 M0 (14 stores: adds universes & universeLinks, extends universeEntries,
 *     adds nullable ideas.universeId).
 */
export const LEGACY_ARCHIVE_SCHEMA_VERSION_V1 = 1 as const;
export const ARCHIVE_SCHEMA_VERSION = 2 as const;

export const isoTimestampSchema = z.iso.datetime({ offset: true });

export const baseRecordSchema = z.object({
  id: z.string().min(1),
  archiveCode: z.string().min(1),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
  deletedAt: isoTimestampSchema.nullable().default(null),
  revision: z.int().min(1).default(1),
});

export const approvalStatusSchema = z.enum([
  'draft',
  'pending_review',
  'changes_requested',
  'approved',
]);

export const canonStatusSchema = z.enum([
  'confirmed_canon',
  'provisional',
  'deprecated',
  'unresolved',
]);

export const universeStatusSchema = z.enum(['active', 'archived']);

export const universeSchema = baseRecordSchema.extend({
  name: z.string().min(1).max(160),
  description: z.string().default(''),
  genre: z.string().max(80).default(''),
  subgenre: z.string().max(80).default(''),
  corePremise: z.string().default(''),
  themes: z.array(z.string().max(60)).default([]),
  atmosphere: z.string().max(400).default(''),
  identityNotes: z.string().default(''),
  status: universeStatusSchema.default('active'),
});

export const ideaSchema = baseRecordSchema.extend({
  universeId: z.string().min(1).nullable().default(null),
  title: z.string().min(1).max(160),
  genre: z.string().max(60).default(''),
  hook: z.string().max(400).default(''),
  premise: z.string().default(''),
  rating: z.int().min(1).max(5).nullable().default(null),
  status: z.enum(['spark', 'developing', 'shortlisted', 'promoted', 'archived']).default('spark'),
  notes: z.string().default(''),
});

export const legacyUniverseEntryV1CategorySchema = z.enum([
  'canon',
  'rule',
  'timeline',
  'symbol',
  'mythology',
  'location',
]);

/**
 * Historical v1 shape of `universeEntries` preserved verbatim for strict
 * pre-migration v1 backup validation and pre-v2 revision snapshot restoration.
 */
export const legacyUniverseEntryV1Schema = baseRecordSchema.extend({
  title: z.string().min(1).max(160),
  category: legacyUniverseEntryV1CategorySchema,
  summary: z.string().default(''),
  details: z.string().default(''),
  approvalStatus: approvalStatusSchema.default('draft'),
  eraOrDate: z.string().max(80).default(''),
  tags: z.array(z.string()).default([]),
});

export const universeEntryCategorySchema = z.enum([
  'canon',
  'rule',
  'location',
  'organization',
  'timeline',
  'lore',
  'symbol',
  'mythology',
  'continuity',
]);

export const continuityKindSchema = z.enum([
  'must_preserve',
  'open_question',
  'potential_contradiction',
  'intentional_mystery',
  'canonical_decision',
]);

export const continuityResolutionStatusSchema = z.enum([
  'open',
  'resolved',
  'accepted_mystery',
]);

export const universeEntrySchema = baseRecordSchema.extend({
  universeId: z.string().min(1),
  title: z.string().min(1).max(160),
  category: universeEntryCategorySchema,
  subtype: z.string().max(60).default(''),
  summary: z.string().default(''),
  details: z.string().default(''),
  canonStatus: canonStatusSchema.default('provisional'),
  approvalStatus: approvalStatusSchema.default('draft'),
  eraOrDate: z.string().max(80).default(''),
  chronologySortKey: z.number().finite().nullable().default(null),
  parentEntryId: z.string().min(1).nullable().default(null),
  limitations: z.string().default(''),
  objectives: z.string().default(''),
  continuityKind: continuityKindSchema.nullable().default(null),
  resolutionStatus: continuityResolutionStatusSchema.nullable().default(null),
  decisionReason: z.string().default(''),
  supersededByEntryId: z.string().min(1).nullable().default(null),
  tags: z.array(z.string().max(60)).default([]),
});

export const characterRelationshipSchema = z.object({
  targetCharacterId: z.string().min(1),
  relation: z.string().min(1).max(80),
  notes: z.string().default(''),
});

export const characterSchema = baseRecordSchema.extend({
  name: z.string().min(1).max(120),
  role: z.string().max(80).default(''),
  description: z.string().default(''),
  visualRules: z.string().default(''),
  driveReferenceUrl: z.string().default(''),
  driveReferenceFileId: z.string().nullable().default(null),
  relationships: z.array(characterRelationshipSchema).default([]),
  approvalStatus: approvalStatusSchema.default('draft'),
});

export const scriptSchema = baseRecordSchema.extend({
  title: z.string().min(1).max(160),
  episodeId: z.string().nullable().default(null),
  body: z.string().default(''),
  narration: z.string().default(''),
  editorialFeedback: z.string().default(''),
  approvalStatus: approvalStatusSchema.default('draft'),
  estimatedDurationSec: z.int().min(0).nullable().default(null),
});

export const sceneSchema = z.object({
  id: z.string().min(1),
  order: z.int().min(1),
  title: z.string().min(1).max(140),
  summary: z.string().default(''),
  shots: z.array(z.string()).default([]),
  imagePrompt: z.string().default(''),
  assetIds: z.array(z.string()).default([]),
});

export const qcChecklistItemSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  checked: z.boolean().default(false),
});

export const episodeSchema = baseRecordSchema.extend({
  title: z.string().min(1).max(160),
  stage: z.enum(WORKFLOW_STAGES).default('Idea'),
  ideaId: z.string().nullable().default(null),
  scriptId: z.string().nullable().default(null),
  approvalStatus: approvalStatusSchema.default('draft'),
  targetPublishDate: z.string().nullable().default(null),
  narrationStatus: z.enum(['not_started', 'recording', 'ready']).default('not_started'),
  editingStatus: z.enum(['not_started', 'in_progress', 'locked']).default('not_started'),
  scenes: z.array(sceneSchema).default([]),
  qcChecklist: z.array(qcChecklistItemSchema).default([]),
  notes: z.string().default(''),
});

/**
 * Phase A Google Drive asset record: stores links & metadata ONLY.
 * No binary files, base64 blobs, or OAuth tokens are ever stored here.
 */
export const assetSchema = baseRecordSchema.extend({
  title: z.string().min(1).max(160),
  assetType: z.enum(['image', 'audio', 'video', 'reference_sheet', 'document', 'other']),
  driveUrl: z.url(),
  driveFileId: z.string().nullable().default(null),
  folderPath: z.string().default(''),
  mimeType: z.string().default(''),
  linkedEpisodeIds: z.array(z.string()).default([]),
  linkedCharacterIds: z.array(z.string()).default([]),
  notes: z.string().default(''),
});

export const promptSchema = baseRecordSchema.extend({
  title: z.string().min(1).max(160),
  category: z.enum(['image', 'character_consistency', 'environment', 'motion']),
  templateText: z.string().default(''),
  variables: z.array(z.string()).default([]),
  notes: z.string().default(''),
  tags: z.array(z.string()).default([]),
});

export const publishingRecordSchema = baseRecordSchema.extend({
  episodeId: z.string().min(1),
  platform: z.enum(['youtube', 'instagram', 'facebook']),
  title: z.string().max(160).default(''),
  description: z.string().default(''),
  uploadStatus: z.enum(['draft', 'ready', 'scheduled', 'uploaded', 'published']).default('draft'),
  publishDate: z.string().nullable().default(null),
  publishedUrl: z.string().default(''),
});

export const analyticsRecordSchema = baseRecordSchema.extend({
  episodeId: z.string().min(1),
  platform: z.enum(['youtube', 'instagram', 'facebook']),
  recordedForDate: z.string().min(1),
  views: z.int().min(0).default(0),
  averageViewDurationSec: z.number().min(0).nullable().default(null),
  viewedPercent: z.number().min(0).max(100).nullable().default(null),
  swipedPercent: z.number().min(0).max(100).nullable().default(null),
  retentionSummary: z.string().default(''),
  subscribersGained: z.int().min(0).default(0),
  commentsCount: z.int().min(0).default(0),
});

export const entityTypeSchema = z.enum([
  'idea',
  'universe',
  'universe_entry',
  'universe_link',
  'character',
  'script',
  'episode',
  'asset',
  'prompt',
  'publishing_record',
  'analytics_record',
]);

export const universeLinkRelationSchema = z.enum([
  'associated_with',
  'opposes',
  'contradicts',
  'located_in',
  'controls',
  'member_of',
  'occurred_at',
  'involves',
  'caused_by',
  'governed_by',
  'references',
  'supersedes',
  'featured_in',
]);

export const SYMMETRIC_UNIVERSE_LINK_RELATIONS: ReadonlySet<string> = new Set([
  'associated_with',
  'opposes',
  'contradicts',
]);

export const universeLinkSchema = baseRecordSchema.extend({
  universeId: z.string().min(1),
  targetUniverseId: z.string().min(1).nullable().default(null),
  isCrossUniverse: z.boolean().default(false),
  sourceEntityType: entityTypeSchema,
  sourceId: z.string().min(1),
  targetEntityType: entityTypeSchema,
  targetId: z.string().min(1),
  relationType: universeLinkRelationSchema,
  canonStatus: canonStatusSchema.default('provisional'),
  notes: z.string().default(''),
});

export const revisionSnapshotSchema = z.object({
  id: z.string().min(1),
  entityType: entityTypeSchema,
  entityId: z.string().min(1),
  revision: z.int().min(1),
  snapshotJson: z.string().min(2),
  reason: z.string().default('save'),
  createdAt: isoTimestampSchema,
});

export const activityEventSchema = z.object({
  id: z.string().min(1),
  entityType: entityTypeSchema,
  entityId: z.string().min(1),
  archiveCode: z.string().default(''),
  action: z.enum([
    'created',
    'updated',
    'stage_changed',
    'approved',
    'soft_deleted',
    'permanently_deleted',
    'restored',
  ]),
  summary: z.string().min(1),
  createdAt: isoTimestampSchema,
});

export const studioMetaSchema = z.object({
  key: z.literal('primary'),
  schemaVersion: z.int().min(1),
  lastBackupAt: isoTimestampSchema.nullable().default(null),
  lastBackupRecordCount: z.int().min(0).nullable().default(null),
  driveRootFolder: z.string().default('/THE_IMPOSSIBLE_ARCHIVE'),
  updatedAt: isoTimestampSchema,
});

export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;
export type CanonStatus = z.infer<typeof canonStatusSchema>;
export type UniverseStatus = z.infer<typeof universeStatusSchema>;
export type UniverseRecord = z.infer<typeof universeSchema>;
export type UniverseEntryCategory = z.infer<typeof universeEntryCategorySchema>;
export type ContinuityKind = z.infer<typeof continuityKindSchema>;
export type ContinuityResolutionStatus = z.infer<typeof continuityResolutionStatusSchema>;
export type LegacyUniverseEntryV1Record = z.infer<typeof legacyUniverseEntryV1Schema>;
export type IdeaRecord = z.infer<typeof ideaSchema>;
export type UniverseEntryRecord = z.infer<typeof universeEntrySchema>;
export type UniverseLinkRelation = z.infer<typeof universeLinkRelationSchema>;
export type UniverseLinkRecord = z.infer<typeof universeLinkSchema>;
export type CharacterRecord = z.infer<typeof characterSchema>;
export type ScriptRecord = z.infer<typeof scriptSchema>;
export type EpisodeRecord = z.infer<typeof episodeSchema>;
export type AssetRecord = z.infer<typeof assetSchema>;
export type PromptRecord = z.infer<typeof promptSchema>;
export type PublishingRecord = z.infer<typeof publishingRecordSchema>;
export type AnalyticsRecord = z.infer<typeof analyticsRecordSchema>;
export type EntityType = z.infer<typeof entityTypeSchema>;
export type RevisionSnapshotRecord = z.infer<typeof revisionSnapshotSchema>;
export type ActivityEventRecord = z.infer<typeof activityEventSchema>;
export type StudioMetaRecord = z.infer<typeof studioMetaSchema>;
