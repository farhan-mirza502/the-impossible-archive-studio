import type { ActivityEventRecord, EntityType, RevisionSnapshotRecord } from '@/domain/schemas';
import {
  checkRelationshipIntegrity,
  validateRecordSafety,
  type BackupStoresData,
  type RelationshipIssue,
} from './backupFormat';
import { db, type TiaStudioDatabase } from './database';
import { hasMeaningfulRecordChange } from './diff';
import {
  ENTITY_REGISTRY,
  ENTITY_STORE_NAMES,
  ENTITY_TYPES,
  type AnyEntityRecord,
} from './entityRegistry';
import { withStorageLock } from './operationLock';

export interface SaveRecordResult<T extends AnyEntityRecord = AnyEntityRecord> {
  record: T;
  created: boolean;
  snapshotCreated: boolean;
  revisionId: string | null;
}

export interface RestoreRevisionResult<T extends AnyEntityRecord = AnyEntityRecord> {
  record: T;
  preRestoreRevisionId: string | null;
  restoredFromRevisionId: string;
}

export interface TrashItem {
  entityType: EntityType;
  entityLabel: string;
  route: string;
  id: string;
  archiveCode: string;
  title: string;
  deletedAt: string;
  revision: number;
  relationshipIssues: RelationshipIssue[];
}

export interface TrashRestoreResult {
  restored: number;
  conflicts: Array<{ entityType: EntityType; id: string; title: string; reason: string }>;
  warnings: RelationshipIssue[];
}

export interface PermanentDeleteResult {
  deleted: number;
  revisionsPreserved: boolean;
}

function makeId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function assertValidAndSafe(entityType: EntityType, value: unknown): AnyEntityRecord {
  const entry = ENTITY_REGISTRY[entityType];
  const parsed = entry.schema.safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const field = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
    throw new Error(`Invalid ${entry.label} record — ${field}${issue?.message ?? 'validation failed.'}`);
  }
  const safetyErr = validateRecordSafety(
    entry.storeName,
    parsed.data as unknown as Record<string, unknown>,
  );
  if (safetyErr) {
    throw new Error(safetyErr);
  }
  return parsed.data;
}

/**
 * Transactionally saves a record and creates an automatic revision snapshot of
 * the previous version whenever meaningful content changed.
 *
 * - No duplicate snapshot when content is identical (ignoring updatedAt/revision).
 * - Failed validation or DB errors abort atomically with zero misleading revisions.
 */
export async function saveRecord<T extends AnyEntityRecord>(
  entityType: EntityType,
  record: T,
  options?: {
    reason?: string;
    database?: TiaStudioDatabase;
  },
): Promise<SaveRecordResult<T>> {
  const database = options?.database ?? db;
  const entry = ENTITY_REGISTRY[entityType];
  const validatedInput = assertValidAndSafe(entityType, record) as T;

  return withStorageLock(`save ${entry.label.toLowerCase()}`, async () => {
    const table = entry.getTable(database);
    const now = new Date().toISOString();

    return database.transaction('rw', [table, database.revisions, database.activity], async () => {
      const existing = (await table.get(validatedInput.id)) as T | undefined;

      if (!existing) {
        const createdRecord = {
          ...validatedInput,
          createdAt: validatedInput.createdAt || now,
          updatedAt: now,
          revision: 1,
        } as T;
        await table.put(createdRecord);

        const act: ActivityEventRecord = {
          id: makeId('act'),
          entityType,
          entityId: createdRecord.id,
          archiveCode: createdRecord.archiveCode,
          action: 'created',
          summary: `Created ${entry.label}: ${entry.getTitle(createdRecord)}`,
          createdAt: now,
        };
        await database.activity.put(act);

        return {
          record: createdRecord,
          created: true,
          snapshotCreated: false,
          revisionId: null,
        };
      }

      const changed = hasMeaningfulRecordChange(
        existing as unknown as Record<string, unknown>,
        validatedInput as unknown as Record<string, unknown>,
      );

      if (!changed) {
        return {
          record: existing,
          created: false,
          snapshotCreated: false,
          revisionId: null,
        };
      }

      const revisionId = makeId('rev');
      const snapshot: RevisionSnapshotRecord = {
        id: revisionId,
        entityType,
        entityId: existing.id,
        revision: existing.revision,
        snapshotJson: JSON.stringify(existing),
        reason: options?.reason ?? 'Auto-snapshot before update',
        createdAt: now,
      };
      await database.revisions.put(snapshot);

      const nextRecord = {
        ...validatedInput,
        id: existing.id,
        createdAt: existing.createdAt,
        updatedAt: now,
        revision: existing.revision + 1,
      } as T;
      await table.put(nextRecord);

      await database.activity.put({
        id: makeId('act'),
        entityType,
        entityId: nextRecord.id,
        archiveCode: nextRecord.archiveCode,
        action: 'updated',
        summary: `Updated ${entry.label}: ${entry.getTitle(nextRecord)} (rev ${nextRecord.revision})`,
        createdAt: now,
      });

      return {
        record: nextRecord,
        created: false,
        snapshotCreated: true,
        revisionId,
      };
    });
  });
}

/**
 * Efficient indexed query for revision history (never scans full entity stores).
 */
export async function listRevisions(options?: {
  entityType?: EntityType;
  entityId?: string;
  limit?: number;
  database?: TiaStudioDatabase;
}): Promise<RevisionSnapshotRecord[]> {
  const database = options?.database ?? db;
  const limit = options?.limit ?? 100;

  if (options?.entityType && options?.entityId) {
    const rows = await database.revisions
      .where('[entityType+entityId]')
      .equals([options.entityType, options.entityId])
      .toArray();
    rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.revision - a.revision));
    return rows.slice(0, limit);
  }

  if (options?.entityType) {
    const rows = await database.revisions
      .where('entityType')
      .equals(options.entityType)
      .toArray();
    rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : b.revision - a.revision));
    return rows.slice(0, limit);
  }

  return database.revisions.orderBy('createdAt').reverse().limit(limit).toArray();
}

export function parseRevisionSnapshot(
  snapshot: RevisionSnapshotRecord,
): { ok: true; record: AnyEntityRecord } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(snapshot.snapshotJson);
  } catch {
    return { ok: false, error: 'Stored revision snapshot is not valid JSON.' };
  }
  try {
    const record = assertValidAndSafe(snapshot.entityType, raw);
    return { ok: true, record };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Revision snapshot is incompatible with current schema.',
    };
  }
}

/**
 * Safely restores a selected revision snapshot.
 * - Refuses incompatible/corrupt snapshots before touching the database.
 * - Preserves the current version as a "Pre-restore snapshot" before overwriting.
 * - Preserves record identity (`id`, `createdAt`, `archiveCode`) and increments `revision`.
 */
export async function restoreRevision(
  revisionId: string,
  options?: {
    confirmed: boolean;
    database?: TiaStudioDatabase;
  },
): Promise<RestoreRevisionResult> {
  if (!options?.confirmed) {
    throw new Error('Explicit user confirmation is required to restore a revision.');
  }
  const database = options.database ?? db;

  return withStorageLock('revision restore', async () => {
    const targetRev = await database.revisions.get(revisionId);
    if (!targetRev) {
      throw new Error('The selected revision could not be found.');
    }

    const parsed = parseRevisionSnapshot(targetRev);
    if (!parsed.ok) {
      throw new Error(`Cannot restore incompatible revision: ${parsed.error}`);
    }

    const entry = ENTITY_REGISTRY[targetRev.entityType];
    const table = entry.getTable(database);
    const now = new Date().toISOString();

    return database.transaction('rw', [table, database.revisions, database.activity], async () => {
      const current = await table.get(targetRev.entityId);
      let preRestoreRevisionId: string | null = null;

      if (current) {
        preRestoreRevisionId = makeId('rev');
        await database.revisions.put({
          id: preRestoreRevisionId,
          entityType: targetRev.entityType,
          entityId: current.id,
          revision: current.revision,
          snapshotJson: JSON.stringify(current),
          reason: `Pre-restore snapshot (before restoring rev ${targetRev.revision})`,
          createdAt: now,
        });
      }

      const restoredRecord: AnyEntityRecord = {
        ...parsed.record,
        id: current ? current.id : targetRev.entityId,
        createdAt: current ? current.createdAt : parsed.record.createdAt,
        archiveCode: current ? current.archiveCode : parsed.record.archiveCode,
        updatedAt: now,
        revision: (current ? current.revision : targetRev.revision) + 1,
        deletedAt: current ? current.deletedAt : null,
      };

      await table.put(restoredRecord);

      await database.activity.put({
        id: makeId('act'),
        entityType: targetRev.entityType,
        entityId: restoredRecord.id,
        archiveCode: restoredRecord.archiveCode,
        action: 'restored',
        summary: `Restored ${entry.label} "${entry.getTitle(restoredRecord)}" from rev ${targetRev.revision} → rev ${restoredRecord.revision}`,
        createdAt: now,
      });

      return {
        record: restoredRecord,
        preRestoreRevisionId,
        restoredFromRevisionId: targetRev.id,
      };
    });
  });
}

/**
 * Moves a supported entity record into recoverable Trash (`deletedAt = now`).
 * Never permanently erases the record or its revision history.
 */
export async function softDeleteRecord(
  entityType: EntityType,
  id: string,
  options?: { database?: TiaStudioDatabase },
): Promise<AnyEntityRecord> {
  const database = options?.database ?? db;
  const entry = ENTITY_REGISTRY[entityType];
  const table = entry.getTable(database);

  return withStorageLock('move to Trash', async () => {
    const now = new Date().toISOString();
    return database.transaction('rw', [table, database.revisions, database.activity], async () => {
      const existing = await table.get(id);
      if (!existing) {
        throw new Error(`${entry.label} "${id}" does not exist.`);
      }
      if (existing.deletedAt !== null) {
        return existing;
      }

      await database.revisions.put({
        id: makeId('rev'),
        entityType,
        entityId: existing.id,
        revision: existing.revision,
        snapshotJson: JSON.stringify(existing),
        reason: 'Snapshot before moving to Trash',
        createdAt: now,
      });

      const trashed: AnyEntityRecord = {
        ...existing,
        deletedAt: now,
        updatedAt: now,
        revision: existing.revision + 1,
      };
      await table.put(trashed);

      await database.activity.put({
        id: makeId('act'),
        entityType,
        entityId: trashed.id,
        archiveCode: trashed.archiveCode,
        action: 'soft_deleted',
        summary: `Moved ${entry.label} to Trash: ${entry.getTitle(trashed)}`,
        createdAt: now,
      });

      return trashed;
    });
  });
}

/**
 * Lists all soft-deleted (Trash) records across the 9 entity stores with
 * outgoing relationship warnings.
 */
export async function listTrashedRecords(
  database: TiaStudioDatabase = db,
): Promise<TrashItem[]> {
  const allStores = await database.transaction(
    'r',
    ENTITY_STORE_NAMES.map((n) => database.table(n)),
    async () => {
      const snap = {} as Partial<BackupStoresData>;
      for (const name of ENTITY_STORE_NAMES) {
        snap[name] = (await database.table(name).toArray()) as Record<string, unknown>[];
      }
      return snap;
    },
  );

  // Check relationship integrity treating trashed records as if active? Compute store map directly:
  const items: TrashItem[] = [];
  for (const entityType of ENTITY_TYPES) {
    const entry = ENTITY_REGISTRY[entityType];
    const rows = (allStores[entry.storeName] ?? []) as unknown as AnyEntityRecord[];
    for (const row of rows) {
      if (typeof row.deletedAt !== 'string') continue;

      const simulatedSingle = {
        ...allStores,
        [entry.storeName]: [
          ...rows.filter((r) => r.id !== row.id),
          { ...row, deletedAt: null },
        ],
      } as Partial<BackupStoresData>;

      const issues = checkRelationshipIntegrity(simulatedSingle).filter(
        (i) => i.sourceStore === entry.storeName && i.sourceId === row.id,
      );

      items.push({
        entityType,
        entityLabel: entry.label,
        route: entry.route,
        id: row.id,
        archiveCode: row.archiveCode,
        title: entry.getTitle(row),
        deletedAt: row.deletedAt,
        revision: row.revision,
        relationshipIssues: issues,
      });
    }
  }

  items.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : 0));
  return items;
}

/**
 * Restores one or more records from Trash inside a single atomic transaction.
 * Checks schema validity, active archiveCode conflicts, and outgoing references.
 */
export async function restoreMultipleFromTrash(
  targets: Array<{ entityType: EntityType; id: string }>,
  options?: { database?: TiaStudioDatabase },
): Promise<TrashRestoreResult> {
  if (targets.length === 0) {
    return { restored: 0, conflicts: [], warnings: [] };
  }
  const database = options?.database ?? db;

  return withStorageLock('restore from Trash', async () => {
    const now = new Date().toISOString();
    const tables = [
      ...ENTITY_STORE_NAMES.map((n) => database.table(n)),
      database.revisions,
      database.activity,
    ];

    return database.transaction('rw', tables, async () => {
      const storeSnap = {} as Partial<BackupStoresData>;
      for (const name of ENTITY_STORE_NAMES) {
        storeSnap[name] = (await database.table(name).toArray()) as Record<string, unknown>[];
      }

      const conflicts: TrashRestoreResult['conflicts'] = [];
      const warnings: RelationshipIssue[] = [];
      let restored = 0;

      for (const target of targets) {
        const entry = ENTITY_REGISTRY[target.entityType];
        const table = entry.getTable(database);
        const existing = await table.get(target.id);

        if (!existing) {
          conflicts.push({
            entityType: target.entityType,
            id: target.id,
            title: target.id,
            reason: 'Record no longer exists in Trash.',
          });
          continue;
        }
        if (existing.deletedAt === null) {
          conflicts.push({
            entityType: target.entityType,
            id: target.id,
            title: entry.getTitle(existing),
            reason: 'An active record with this ID already exists.',
          });
          continue;
        }

        // Validate schema & URL safety before restoring
        try {
          assertValidAndSafe(target.entityType, { ...existing, deletedAt: null });
        } catch (err) {
          conflicts.push({
            entityType: target.entityType,
            id: target.id,
            title: entry.getTitle(existing),
            reason: err instanceof Error ? err.message : 'Schema validation failed.',
          });
          continue;
        }

        // Detect active archiveCode collision
        const activeRows = (storeSnap[entry.storeName] ?? []) as unknown as AnyEntityRecord[];
        const codeCollision = activeRows.find(
          (r) => r.id !== existing.id && r.deletedAt === null && r.archiveCode === existing.archiveCode,
        );
        if (codeCollision) {
          conflicts.push({
            entityType: target.entityType,
            id: target.id,
            title: entry.getTitle(existing),
            reason: `Active record "${codeCollision.archiveCode}" already uses this archive code.`,
          });
          continue;
        }

        // Check outgoing relationship warnings
        const candidateSnap = {
          ...storeSnap,
          [entry.storeName]: [
            ...activeRows.filter((r) => r.id !== existing.id),
            { ...existing, deletedAt: null },
          ],
        } as Partial<BackupStoresData>;
        const relIssues = checkRelationshipIntegrity(candidateSnap).filter(
          (i) => i.sourceStore === entry.storeName && i.sourceId === existing.id,
        );
        warnings.push(...relIssues);

        await database.revisions.put({
          id: makeId('rev'),
          entityType: target.entityType,
          entityId: existing.id,
          revision: existing.revision,
          snapshotJson: JSON.stringify(existing),
          reason: 'Snapshot before restoring from Trash',
          createdAt: now,
        });

        const nextRecord: AnyEntityRecord = {
          ...existing,
          deletedAt: null,
          updatedAt: now,
          revision: existing.revision + 1,
        };
        await table.put(nextRecord);
        storeSnap[entry.storeName] = candidateSnap[entry.storeName];

        await database.activity.put({
          id: makeId('act'),
          entityType: target.entityType,
          entityId: nextRecord.id,
          archiveCode: nextRecord.archiveCode,
          action: 'restored',
          summary: `Restored ${entry.label} from Trash: ${entry.getTitle(nextRecord)}`,
          createdAt: now,
        });

        restored += 1;
      }

      return { restored, conflicts, warnings };
    });
  });
}

export async function restoreFromTrash(
  entityType: EntityType,
  id: string,
  options?: { database?: TiaStudioDatabase },
): Promise<TrashRestoreResult> {
  return restoreMultipleFromTrash([{ entityType, id }], options);
}

/**
 * Permanently removes a single trashed record after deliberate confirmation.
 * Existing revision history is preserved for audit/recovery.
 */
export async function permanentlyDeleteRecord(
  entityType: EntityType,
  id: string,
  options: { confirmed: boolean; database?: TiaStudioDatabase },
): Promise<PermanentDeleteResult> {
  if (!options.confirmed) {
    throw new Error('Explicit confirmation is required for permanent deletion.');
  }
  const database = options.database ?? db;
  const entry = ENTITY_REGISTRY[entityType];
  const table = entry.getTable(database);

  return withStorageLock('permanent delete', async () => {
    const now = new Date().toISOString();
    return database.transaction('rw', [table, database.revisions, database.activity], async () => {
      const existing = await table.get(id);
      if (!existing) {
        return { deleted: 0, revisionsPreserved: true };
      }
      if (existing.deletedAt === null) {
        throw new Error('Only records currently in Trash can be permanently deleted.');
      }

      await database.revisions.put({
        id: makeId('rev'),
        entityType,
        entityId: existing.id,
        revision: existing.revision,
        snapshotJson: JSON.stringify(existing),
        reason: 'Final snapshot before permanent deletion',
        createdAt: now,
      });

      await table.delete(id);

      await database.activity.put({
        id: makeId('act'),
        entityType,
        entityId: existing.id,
        archiveCode: existing.archiveCode,
        action: 'soft_deleted',
        summary: `Permanently deleted ${entry.label} from Trash: ${entry.getTitle(existing)}`,
        createdAt: now,
      });

      return { deleted: 1, revisionsPreserved: true };
    });
  });
}

/**
 * Permanently deletes all records currently in Trash inside a single atomic
 * transaction. Requires explicit confirmation and preserves revision history.
 */
export async function emptyTrash(options: {
  confirmed: boolean;
  database?: TiaStudioDatabase;
}): Promise<PermanentDeleteResult> {
  if (!options.confirmed) {
    throw new Error('Explicit confirmation is required to empty Trash.');
  }
  const database = options.database ?? db;

  return withStorageLock('empty Trash', async () => {
    const now = new Date().toISOString();
    const tables = [
      ...ENTITY_STORE_NAMES.map((n) => database.table(n)),
      database.revisions,
      database.activity,
    ];

    return database.transaction('rw', tables, async () => {
      let deleted = 0;

      for (const entityType of ENTITY_TYPES) {
        const entry = ENTITY_REGISTRY[entityType];
        const table = entry.getTable(database);
        const rows = await table.toArray();
        const trashed = rows.filter((r) => typeof r.deletedAt === 'string');

        for (const row of trashed) {
          await database.revisions.put({
            id: makeId('rev'),
            entityType,
            entityId: row.id,
            revision: row.revision,
            snapshotJson: JSON.stringify(row),
            reason: 'Final snapshot before Empty Trash',
            createdAt: now,
          });
          await table.delete(row.id);
          deleted += 1;
        }
      }

      if (deleted > 0) {
        await database.activity.put({
          id: makeId('act'),
          entityType: 'idea',
          entityId: 'system-empty-trash',
          archiveCode: 'SYS-TRASH',
          action: 'soft_deleted',
          summary: `Emptied Trash (${deleted} ${deleted === 1 ? 'record' : 'records'} permanently deleted; revisions preserved).`,
          createdAt: now,
        });
      }

      return { deleted, revisionsPreserved: true };
    });
  });
}
