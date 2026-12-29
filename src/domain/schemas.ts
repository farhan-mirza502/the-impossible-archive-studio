import { z } from 'zod';
import { WORKFLOW_STAGES } from './workflow';

/**
 * Schema version persisted inside IndexedDB metadata and future JSON exports.
 * Increment whenever breaking structural changes are introduced in Stage 2+.
 */
export const ARCHIVE_SCHEMA_VERSION = 1 as const;

export const isoTimestampSchema = z.string().datetime({ offset: true });

export const baseRecordSchema = z.object({
  id: z.string().min(1),
  archiveCode: z.string().min(1),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
  deletedAt: isoTimestampSchema.nullable().default(null),
  revision: z.number().int().min(1).default(1),
});

export const approvalStatusSchema = z.enum([
  'draft',
  'pending_review',
  'changes_requested',
  'approved',
]);

export const ideaSchema = baseRecordSchema.extend({
  title: z.string().min(1).max(160),
  genre: z.string().max(60).default(''),
  hook: z.string().max(400).default(''),
  premise: z.string().default(''),
  rating: z.number().int().min(1).max(5).nullable().default(null),
  status: z.enum(['spark', 'developing', 'shortlisted', 'promoted', 'archived']).default('spark'),
  notes: z.string().default(''),
});

export const universeEntrySchema = baseRecordSchema.extend({
  title: z.string().min(1).max(160),
  category: z.enum(['canon', 'rule', 'timeline', 'symbol', 'mythology', 'location']),
  summary: z.string().default(''),
  details: z.string().default(''),
  approvalStatus: approvalStatusSchema.default('draft'),
  eraOrDate: z.string().max(80).default(''),
  tags: z.array(z.string()).default([]),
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
  estimatedDurationSec: z.number().int().min(0).nullable().default(null),
});

export const sceneSchema = z.object({
  id: z.string().min(1),
  order: z.number().int().min(1),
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
  driveUrl: z.string().url(),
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
  views: z.number().int().min(0).default(0),
  averageViewDurationSec: z.number().min(0).nullable().default(null),
  viewedPercent: z.number().min(0).max(100).nullable().default(null),
  swipedPercent: z.number().min(0).max(100).nullable().default(null),
  retentionSummary: z.string().default(''),
  subscribersGained: z.number().int().min(0).default(0),
  commentsCount: z.number().int().min(0).default(0),
});

export const entityTypeSchema = z.enum([
  'idea',
  'universe_entry',
  'character',
  'script',
  'episode',
  'asset',
  'prompt',
  'publishing_record',
  'analytics_record',
]);

export const revisionSnapshotSchema = z.object({
  id: z.string().min(1),
  entityType: entityTypeSchema,
  entityId: z.string().min(1),
  revision: z.number().int().min(1),
  snapshotJson: z.string().min(2),
  reason: z.string().default('save'),
  createdAt: isoTimestampSchema,
});

export const activityEventSchema = z.object({
  id: z.string().min(1),
  entityType: entityTypeSchema,
  entityId: z.string().min(1),
  archiveCode: z.string().default(''),
  action: z.enum(['created', 'updated', 'stage_changed', 'approved', 'soft_deleted', 'restored']),
  summary: z.string().min(1),
  createdAt: isoTimestampSchema,
});

export const studioMetaSchema = z.object({
  key: z.literal('primary'),
  schemaVersion: z.number().int().min(1),
  lastBackupAt: isoTimestampSchema.nullable().default(null),
  lastBackupRecordCount: z.number().int().min(0).nullable().default(null),
  driveRootFolder: z.string().default('/THE_IMPOSSIBLE_ARCHIVE'),
  updatedAt: isoTimestampSchema,
});

export type ApprovalStatus = z.infer<typeof approvalStatusSchema>;
export type IdeaRecord = z.infer<typeof ideaSchema>;
export type UniverseEntryRecord = z.infer<typeof universeEntrySchema>;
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
