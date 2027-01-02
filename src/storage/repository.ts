import { useCallback, useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ARCHIVE_SCHEMA_VERSION, type StudioMetaRecord } from '@/domain/schemas';
import { WORKFLOW_STAGES } from '@/domain/workflow';
import { DRIVE_ROOT_FOLDER } from '@/integrations/drive';
import type {
  PendingApprovalItem,
  StorageAdapter,
  StorageHealth,
  StudioCounts,
  StudioOverviewSnapshot,
  WorkflowStageCounts,
} from './adapter';
import {
  DATABASE_NAME,
  clearDatabaseUpgradeState,
  db,
  getDatabaseUpgradeState,
  subscribeDatabaseUpgradeState,
} from './database';

function emptyWorkflowCounts(): WorkflowStageCounts {
  return Object.fromEntries(WORKFLOW_STAGES.map((stage) => [stage, 0])) as WorkflowStageCounts;
}

function isActiveRecord(record: { deletedAt?: string | null }): boolean {
  return record.deletedAt == null;
}

function formatError(err: unknown): string {
  const upgrade = getDatabaseUpgradeState();
  if (upgrade.message) return upgrade.message;
  if (err instanceof Error && err.message) return err.message;
  return 'Unable to access local browser storage (IndexedDB).';
}

export async function ensureStudioMeta(): Promise<StudioMetaRecord> {
  return db.transaction('rw', db.studioMeta, async () => {
    const existing = await db.studioMeta.get('primary');
    if (existing) {
      if (existing.schemaVersion !== ARCHIVE_SCHEMA_VERSION) {
        const updated: StudioMetaRecord = {
          ...existing,
          schemaVersion: ARCHIVE_SCHEMA_VERSION,
        };
        await db.studioMeta.put(updated);
        return updated;
      }
      return existing;
    }

    const initial: StudioMetaRecord = {
      key: 'primary',
      schemaVersion: ARCHIVE_SCHEMA_VERSION,
      lastBackupAt: null,
      lastBackupRecordCount: null,
      driveRootFolder: DRIVE_ROOT_FOLDER,
      updatedAt: new Date().toISOString(),
    };

    await db.studioMeta.put(initial);
    return initial;
  });
}

const persistenceListeners = new Set<(persisted: boolean | null) => void>();

function notifyPersistenceListeners(persisted: boolean | null): void {
  for (const listener of persistenceListeners) {
    listener(persisted);
  }
}

async function readStorageManagerStatus(): Promise<{
  persisted: boolean | null;
  usageBytes: number | null;
  quotaBytes: number | null;
}> {
  let persisted: boolean | null = null;
  let usageBytes: number | null = null;
  let quotaBytes: number | null = null;

  if (typeof navigator !== 'undefined' && navigator.storage) {
    try {
      if (typeof navigator.storage.persisted === 'function') {
        persisted = await navigator.storage.persisted();
      }
      if (typeof navigator.storage.estimate === 'function') {
        const estimate = await navigator.storage.estimate();
        usageBytes = typeof estimate.usage === 'number' ? estimate.usage : null;
        quotaBytes = typeof estimate.quota === 'number' ? estimate.quota : null;
      }
    } catch {
      // Storage Manager API may be restricted in private browsing contexts.
    }
  }

  return { persisted, usageBytes, quotaBytes };
}

export async function readStorageHealth(): Promise<StorageHealth> {
  if (typeof indexedDB === 'undefined') {
    return {
      available: false,
      databaseName: DATABASE_NAME,
      schemaVersion: ARCHIVE_SCHEMA_VERSION,
      persisted: null,
      usageBytes: null,
      quotaBytes: null,
      meta: null,
    };
  }

  const meta = (await db.studioMeta.get('primary')) ?? null;
  const available = db.isOpen();
  const { persisted, usageBytes, quotaBytes } = await readStorageManagerStatus();

  return {
    available,
    databaseName: DATABASE_NAME,
    schemaVersion: meta?.schemaVersion ?? ARCHIVE_SCHEMA_VERSION,
    persisted,
    usageBytes,
    quotaBytes,
    meta,
  };
}

export async function requestPersistentStorage(): Promise<boolean | null> {
  if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
    return null;
  }
  try {
    const granted = await navigator.storage.persist();
    notifyPersistenceListeners(granted);
    return granted;
  } catch {
    return false;
  }
}

function getAllOverviewTables() {
  return [
    db.ideas,
    db.universes,
    db.universeEntries,
    db.universeLinks,
    db.characters,
    db.scripts,
    db.episodes,
    db.assets,
    db.prompts,
    db.publishingRecords,
    db.analyticsRecords,
    db.revisions,
    db.activity,
    db.studioMeta,
  ];
}

export async function readOverviewSnapshot(): Promise<StudioOverviewSnapshot> {
  // Single atomic readonly transaction across all 14 stores prevents multi-tx storms
  // during post-import reloads and record saves.
  const {
    ideas,
    universes,
    universeEntries,
    universeLinks,
    characters,
    scripts,
    episodes,
    assets,
    prompts,
    publishingRecords,
    analyticsRecords,
    revisionsCount,
    activityCount,
    recentActivity,
    meta,
  } = await db.transaction('r', getAllOverviewTables(), async () => {
    const [
      ideasRows,
      universesRows,
      universeEntriesRows,
      universeLinksRows,
      charactersRows,
      scriptsRows,
      episodesRows,
      assetsRows,
      promptsRows,
      publishingRows,
      analyticsRows,
      revisionsTotal,
      activityTotal,
      recentAct,
      primaryMeta,
    ] = await Promise.all([
      db.ideas.toArray(),
      db.universes.toArray(),
      db.universeEntries.toArray(),
      db.universeLinks.toArray(),
      db.characters.toArray(),
      db.scripts.toArray(),
      db.episodes.toArray(),
      db.assets.toArray(),
      db.prompts.toArray(),
      db.publishingRecords.toArray(),
      db.analyticsRecords.toArray(),
      db.revisions.count(),
      db.activity.count(),
      db.activity.orderBy('createdAt').reverse().limit(8).toArray(),
      db.studioMeta.get('primary'),
    ]);
    return {
      ideas: ideasRows,
      universes: universesRows,
      universeEntries: universeEntriesRows,
      universeLinks: universeLinksRows,
      characters: charactersRows,
      scripts: scriptsRows,
      episodes: episodesRows,
      assets: assetsRows,
      prompts: promptsRows,
      publishingRecords: publishingRows,
      analyticsRecords: analyticsRows,
      revisionsCount: revisionsTotal,
      activityCount: activityTotal,
      recentActivity: recentAct,
      meta: primaryMeta ?? null,
    };
  });

  // Query Storage Manager IPC strictly outside the IndexedDB transaction.
  const { persisted, usageBytes, quotaBytes } =
    typeof indexedDB === 'undefined'
      ? { persisted: null, usageBytes: null, quotaBytes: null }
      : await readStorageManagerStatus();

  const health: StorageHealth = {
    available: typeof indexedDB !== 'undefined' && db.isOpen(),
    databaseName: DATABASE_NAME,
    schemaVersion: meta?.schemaVersion ?? ARCHIVE_SCHEMA_VERSION,
    persisted,
    usageBytes,
    quotaBytes,
    meta,
  };

  const activeIdeas = ideas.filter(isActiveRecord);
  const activeUniverses = universes.filter(isActiveRecord);
  const activeBible = universeEntries.filter(isActiveRecord);
  const activeLinks = universeLinks.filter(isActiveRecord);
  const activeCharacters = characters.filter(isActiveRecord);
  const activeScripts = scripts.filter(isActiveRecord);
  const activeEpisodes = episodes.filter(isActiveRecord);
  const activeAssets = assets.filter(isActiveRecord);
  const activePrompts = prompts.filter(isActiveRecord);
  const activePublishing = publishingRecords.filter(isActiveRecord);
  const activeAnalytics = analyticsRecords.filter(isActiveRecord);

  const trashedRecords =
    ideas.length - activeIdeas.length +
    (universes.length - activeUniverses.length) +
    (universeEntries.length - activeBible.length) +
    (universeLinks.length - activeLinks.length) +
    (characters.length - activeCharacters.length) +
    (scripts.length - activeScripts.length) +
    (episodes.length - activeEpisodes.length) +
    (assets.length - activeAssets.length) +
    (prompts.length - activePrompts.length) +
    (publishingRecords.length - activePublishing.length) +
    (analyticsRecords.length - activeAnalytics.length);

  const pendingApprovalItems: PendingApprovalItem[] = [
    ...activeEpisodes
      .filter(
        (r) =>
          r.approvalStatus === 'pending_review' ||
          r.stage === 'Review' ||
          r.stage === 'Quality Control',
      )
      .map((r) => ({
        id: r.id,
        archiveCode: r.archiveCode,
        title: r.title,
        moduleLabel: 'Episode',
        reason: r.stage === 'Review' || r.stage === 'Quality Control' ? r.stage : 'Pending review',
        route: '/episodes',
      })),
    ...activeScripts
      .filter((r) => r.approvalStatus === 'pending_review')
      .map((r) => ({
        id: r.id,
        archiveCode: r.archiveCode,
        title: r.title,
        moduleLabel: 'Script',
        reason: 'Pending review',
        route: '/scripts',
      })),
    ...activeBible
      .filter((r) => r.approvalStatus === 'pending_review')
      .map((r) => ({
        id: r.id,
        archiveCode: r.archiveCode,
        title: r.title,
        moduleLabel: 'Universe Bible',
        reason: 'Pending review',
        route: '/bible',
      })),
    ...activeCharacters
      .filter((r) => r.approvalStatus === 'pending_review')
      .map((r) => ({
        id: r.id,
        archiveCode: r.archiveCode,
        title: r.name,
        moduleLabel: 'Character',
        reason: 'Pending review',
        route: '/characters',
      })),
  ];

  const workflowCounts = emptyWorkflowCounts();
  for (const episode of activeEpisodes) {
    if (Object.prototype.hasOwnProperty.call(workflowCounts, episode.stage)) {
      workflowCounts[episode.stage] += 1;
    }
  }

  const counts: StudioCounts = {
    ideas: activeIdeas.length,
    universes: activeUniverses.length,
    universeEntries: activeBible.length,
    universeLinks: activeLinks.length,
    characters: activeCharacters.length,
    scripts: activeScripts.length,
    episodes: activeEpisodes.length,
    assets: activeAssets.length,
    prompts: activePrompts.length,
    publishingRecords: activePublishing.length,
    analyticsRecords: activeAnalytics.length,
    revisions: revisionsCount,
    activity: activityCount,
    trashedRecords,
    pendingApprovals: pendingApprovalItems.length,
  };

  return {
    counts,
    workflowCounts,
    pendingApprovalItems,
    recentActivity,
    health,
  };
}

export const dexieStorageAdapter: StorageAdapter = {
  ensureInitialized: ensureStudioMeta,
  getOverviewSnapshot: readOverviewSnapshot,
  requestPersistence: requestPersistentStorage,
};

export interface AsyncState<T> {
  status: 'loading' | 'ready' | 'error';
  data: T | null;
  error: string | null;
  retry: () => void;
}

/**
 * Reactive IndexedDB overview hook with explicit loading and error states.
 * Never returns fabricated fallback records when the database is empty or fails.
 */
export function useStudioOverview(): AsyncState<StudioOverviewSnapshot> {
  const [attempt, setAttempt] = useState(0);
  const [queryError, setQueryError] = useState<string | null>(null);

  const retry = useCallback(() => {
    setQueryError(null);
    clearDatabaseUpgradeState();
    try {
      if (!db.isOpen()) {
        void db.open().catch((err: unknown) => {
          setQueryError(formatError(err));
        });
      }
    } catch (err) {
      setQueryError(formatError(err));
    }
    setAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    return subscribeDatabaseUpgradeState((state) => {
      if (state.message) {
        setQueryError(state.message);
      }
    });
  }, []);

  useEffect(() => {
    if (typeof indexedDB === 'undefined') {
      setQueryError('IndexedDB is unavailable in this browser environment.');
      return;
    }
    let cancelled = false;
    void dexieStorageAdapter.ensureInitialized().catch((err: unknown) => {
      if (!cancelled) {
        setQueryError(formatError(err));
      }
    });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  const result = useLiveQuery(
    async (): Promise<
      { ok: true; data: StudioOverviewSnapshot } | { ok: false; error: string }
    > => {
      try {
        if (typeof indexedDB === 'undefined') {
          return { ok: false, error: 'IndexedDB is unavailable in this browser environment.' };
        }
        const snapshot = await dexieStorageAdapter.getOverviewSnapshot();
        return { ok: true, data: snapshot };
      } catch (err) {
        return { ok: false, error: formatError(err) };
      }
    },
    [attempt],
  );

  if (queryError) {
    return { status: 'error', data: null, error: queryError, retry };
  }

  if (result === undefined) {
    return { status: 'loading', data: null, error: null, retry };
  }

  if (!result.ok) {
    return { status: 'error', data: null, error: result.error, retry };
  }

  return { status: 'ready', data: result.data, error: null, retry };
}

export interface StorageStatusState {
  status: 'loading' | 'ready' | 'error';
  persisted: boolean | null;
  error: string | null;
}

/**
 * Lightweight storage status hook for persistent shell chrome (top bar).
 * Checks persistence API and database upgrade/error events without subscribing
 * to or scanning all 14 entity stores on every mutation.
 */
export function useStorageStatus(): StorageStatusState {
  const [state, setState] = useState<StorageStatusState>(() => {
    if (typeof indexedDB === 'undefined') {
      return {
        status: 'error',
        persisted: null,
        error: 'IndexedDB is unavailable in this browser environment.',
      };
    }
    const upgrade = getDatabaseUpgradeState();
    if (upgrade.message) {
      return { status: 'error', persisted: null, error: upgrade.message };
    }
    return { status: 'loading', persisted: null, error: null };
  });

  useEffect(() => {
    if (typeof indexedDB === 'undefined') return;
    let cancelled = false;

    const unsubUpgrade = subscribeDatabaseUpgradeState((upgrade) => {
      if (cancelled) return;
      if (upgrade.message) {
        setState({ status: 'error', persisted: null, error: upgrade.message });
      }
    });

    const onPersistence = (persisted: boolean | null) => {
      if (cancelled) return;
      setState((prev) =>
        prev.status === 'error' ? prev : { status: 'ready', persisted, error: null },
      );
    };
    persistenceListeners.add(onPersistence);

    void (async () => {
      try {
        let persisted: boolean | null = null;
        if (typeof navigator !== 'undefined' && typeof navigator.storage?.persisted === 'function') {
          try {
            persisted = await navigator.storage.persisted();
          } catch {
            persisted = null;
          }
        }
        if (!cancelled) {
          setState((prev) =>
            prev.status === 'error' ? prev : { status: 'ready', persisted, error: null },
          );
        }
      } catch (err) {
        if (!cancelled) {
          setState({ status: 'error', persisted: null, error: formatError(err) });
        }
      }
    })();

    return () => {
      cancelled = true;
      unsubUpgrade();
      persistenceListeners.delete(onPersistence);
    };
  }, []);

  return state;
}

export function formatBytes(bytes: number | null): string {
  if (bytes === null) return 'Unavailable';
  if (bytes === 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}
