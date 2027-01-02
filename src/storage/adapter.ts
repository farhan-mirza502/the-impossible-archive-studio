import type { ActivityEventRecord, StudioMetaRecord } from '@/domain/schemas';
import type { WorkflowStage } from '@/domain/workflow';

export interface StudioCounts {
  ideas: number;
  universes: number;
  universeEntries: number;
  universeLinks: number;
  characters: number;
  scripts: number;
  episodes: number;
  assets: number;
  prompts: number;
  publishingRecords: number;
  analyticsRecords: number;
  revisions: number;
  activity: number;
  trashedRecords: number;
  pendingApprovals: number;
}

export type WorkflowStageCounts = Record<WorkflowStage, number>;

export interface StorageHealth {
  available: boolean;
  databaseName: string;
  schemaVersion: number;
  persisted: boolean | null;
  usageBytes: number | null;
  quotaBytes: number | null;
  meta: StudioMetaRecord | null;
}

export interface PendingApprovalItem {
  id: string;
  archiveCode: string;
  title: string;
  moduleLabel: string;
  reason: string;
  route: string;
}

export interface StudioOverviewSnapshot {
  counts: StudioCounts;
  workflowCounts: WorkflowStageCounts;
  pendingApprovalItems: PendingApprovalItem[];
  recentActivity: ActivityEventRecord[];
  health: StorageHealth;
}

/**
 * Storage boundary interface.
 * Keeps UI modules decoupled from IndexedDB so Stage 2 backup/recovery and
 * any future optional cloud adapter can plug in without rewriting views.
 */
export interface StorageAdapter {
  ensureInitialized(): Promise<StudioMetaRecord>;
  getOverviewSnapshot(): Promise<StudioOverviewSnapshot>;
  requestPersistence(): Promise<boolean | null>;
}
