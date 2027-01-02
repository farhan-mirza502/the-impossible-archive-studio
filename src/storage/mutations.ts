import {
  legacyUniverseEntryV1Schema,
  type ActivityEventRecord,
  type EntityType,
  type RevisionSnapshotRecord,
  type UniverseEntryRecord,
} from '@/domain/schemas';
import {
  checkDuplicateArchiveCodes,
  checkRelationshipIntegrity,
  checkUniverseStructuralIntegrity,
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
  getEntityTypeByStore,
  type AnyEntityRecord,
  type EntityStoreName,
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

export interface DependentReference {
  sourceStore: EntityStoreName;
  sourceEntityType: EntityType;
  sourceLabel: string;
  sourceId: string;
  sourceArchiveCode: string;
  sourceTitle: string;
  field: string;
  targetStore: EntityStoreName;
  targetId: string;
  message: string;
}

export class DependentRecordsError extends Error {
  readonly dependents: DependentReference[];

  constructor(message: string, dependents: DependentReference[]) {
    super(message);
    this.name = 'DependentRecordsError';
    this.dependents = dependents;
  }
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
  canRestoreIndividually: boolean;
  activeDependents: DependentReference[];
  canDeletePermanently: boolean;
}

export interface TrashRestoreResult {
  restored: number;
  conflicts: Array<{ entityType: EntityType; id: string; title: string; reason: string }>;
  blockedByRelationships: Array<{
    entityType: EntityType;
    id: string;
    title: string;
    issues: RelationshipIssue[];
    reason: string;
  }>;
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

function getMutationTables(database: TiaStudioDatabase) {
  return [
    ...ENTITY_STORE_NAMES.map((n) => database.table(n)),
    database.revisions,
    database.activity,
  ];
}

async function readAllEntityStores(
  database: TiaStudioDatabase,
): Promise<Partial<BackupStoresData>> {
  const entries = await Promise.all(
    ENTITY_STORE_NAMES.map(async (name) => {
      const rows = (await database.table(name).toArray()) as Record<string, unknown>[];
      return [name, rows] as const;
    }),
  );
  const snap = {} as Partial<BackupStoresData>;
  for (const [name, rows] of entries) {
    snap[name] = rows;
  }
  return snap;
}

function replaceRecordInSnap(
  storeSnap: Partial<BackupStoresData>,
  storeName: EntityStoreName,
  record: AnyEntityRecord,
): Partial<BackupStoresData> {
  const existingRows = (storeSnap[storeName] ?? []) as unknown as AnyEntityRecord[];
  const nextRows = existingRows.filter((r) => r.id !== record.id);
  nextRows.push(record);
  return {
    ...storeSnap,
    [storeName]: nextRows as unknown as Record<string, unknown>[],
  };
}

/**
 * Finds all active (non-trashed) records that would be left with broken
 * references if the given target records were removed or moved to Trash.
 * Reuses `checkRelationshipIntegrity()` so mutation checks match backup validation 1:1.
 */
function findActiveDependents(
  storeSnap: Partial<BackupStoresData>,
  targets: Array<{ storeName: EntityStoreName; id: string }>,
): DependentReference[] {
  if (targets.length === 0) return [];
  const targetKeys = new Set(targets.map((t) => `${t.storeName}::${t.id}`));

  const candidateSnap = {} as Partial<BackupStoresData>;
  for (const name of ENTITY_STORE_NAMES) {
    const rows = storeSnap[name] ?? [];
    candidateSnap[name] = rows.filter((row) => !targetKeys.has(`${name}::${String(row.id)}`));
  }

  const issues = checkRelationshipIntegrity(candidateSnap).filter(
    (i) => !i.sourceDeleted && targetKeys.has(`${i.targetStore}::${i.targetId}`),
  );

  return issues.map((issue) => {
    const sourceEntityType = getEntityTypeByStore(issue.sourceStore);
    const sourceEntry = ENTITY_REGISTRY[sourceEntityType];
    const sourceRow = (storeSnap[issue.sourceStore] ?? []).find(
      (r) => String(r.id) === issue.sourceId,
    ) as unknown as AnyEntityRecord | undefined;
    const sourceTitle = sourceRow ? sourceEntry.getTitle(sourceRow) : issue.sourceId;

    return {
      sourceStore: issue.sourceStore,
      sourceEntityType,
      sourceLabel: sourceEntry.label,
      sourceId: issue.sourceId,
      sourceArchiveCode: issue.sourceArchiveCode,
      sourceTitle,
      field: issue.field,
      targetStore: issue.targetStore,
      targetId: issue.targetId,
      message: `${sourceEntry.label} "${sourceTitle}" (${issue.sourceArchiveCode || issue.sourceId}) references this record via ${issue.field}.`,
    };
  });
}

function formatDependentList(dependents: DependentReference[]): string {
  const preview = dependents
    .slice(0, 4)
    .map((d) => `${d.sourceLabel} "${d.sourceTitle}" (${d.sourceArchiveCode || d.sourceId}, ${d.field})`)
    .join('; ');
  const extra = dependents.length > 4 ? ` (+${dependents.length - 4} more)` : '';
  return `${preview}${extra}`;
}

/**
 * Validates that inserting/updating/restoring `record` inside `candidateSnap`
 * does not introduce duplicate active `archiveCode`s or broken active references
 * involving `record` (as either source or target).
 */
function assertRecordIntegrity(
  candidateSnap: Partial<BackupStoresData>,
  storeName: EntityStoreName,
  recordId: string,
  actionLabel: string,
): void {
  const dupIssues = checkDuplicateArchiveCodes(candidateSnap).filter(
    (dup) => dup.store === storeName && dup.ids.includes(recordId),
  );
  if (dupIssues.length > 0) {
    throw new Error(`Cannot ${actionLabel}: ${dupIssues[0].message}`);
  }

  const relIssues = checkRelationshipIntegrity(candidateSnap).filter(
    (i) =>
      !i.sourceDeleted &&
      ((i.sourceStore === storeName && i.sourceId === recordId) ||
        (i.targetStore === storeName && i.targetId === recordId)),
  );
  if (relIssues.length > 0) {
    const first = relIssues[0];
    const kindDesc =
      first.kind === 'missing'
        ? 'missing reference'
        : first.kind === 'trashed'
          ? 'trashed reference'
          : first.kind === 'self_reference'
            ? 'invalid self-reference'
            : 'cross-universe reference violation';
    throw new Error(`Cannot ${actionLabel} — ${kindDesc}: ${first.message}`);
  }

  const structuralIssues = checkUniverseStructuralIntegrity(candidateSnap).filter(
    (i) => i.store === storeName && i.ids.includes(recordId),
  );
  if (structuralIssues.length > 0) {
    throw new Error(`Cannot ${actionLabel}: ${structuralIssues[0].message}`);
  }
}

/**
 * Transactionally saves a record and creates an automatic revision snapshot of
 * the previous version whenever meaningful content changed.
 *
 * - No duplicate snapshot when content is identical (ignoring updatedAt/revision).
 * - Prevents duplicate active `archiveCode` values and missing/trashed references.
 * - Failed validation or DB errors abort atomically with zero misleading revisions.
 */
export async function saveRecord<T extends AnyEntityRecord>(
  entityType: EntityType,
  record: T,
  options?: {
    reason?: string;
    database?: TiaStudioDatabase;
    /** Test-only hook to simulate a mid-transaction failure and verify rollback. */
    _injectErrorBeforeCommit?: boolean;
  },
): Promise<SaveRecordResult<T>> {
  const database = options?.database ?? db;
  const entry = ENTITY_REGISTRY[entityType];
  const validatedInput = assertValidAndSafe(entityType, record) as T;

  return withStorageLock(`save ${entry.label.toLowerCase()}`, async () => {
    const table = entry.getTable(database);
    const now = new Date().toISOString();

    return database.transaction('rw', getMutationTables(database), async () => {
      const storeSnap = await readAllEntityStores(database);
      const existing = (await table.get(validatedInput.id)) as T | undefined;

      if (!existing) {
        const createdRecord = {
          ...validatedInput,
          createdAt: validatedInput.createdAt || now,
          updatedAt: now,
          revision: 1,
        } as T;

        const candidateSnap = replaceRecordInSnap(storeSnap, entry.storeName, createdRecord);
        assertRecordIntegrity(candidateSnap, entry.storeName, createdRecord.id, 'save record');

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

        if (options?._injectErrorBeforeCommit) {
          throw new Error('Simulated multi-store transaction failure during save.');
        }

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

      const nextRecord = {
        ...validatedInput,
        id: existing.id,
        createdAt: existing.createdAt,
        updatedAt: now,
        revision: existing.revision + 1,
      } as T;

      const candidateSnap = replaceRecordInSnap(storeSnap, entry.storeName, nextRecord);
      assertRecordIntegrity(candidateSnap, entry.storeName, nextRecord.id, 'save record');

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

      if (options?._injectErrorBeforeCommit) {
        throw new Error('Simulated multi-store transaction failure during save.');
      }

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
):
  | { ok: true; record: AnyEntityRecord; isLegacyV1UniverseEntry?: false }
  | { ok: true; record: null; legacyV1Entry: Record<string, unknown>; isLegacyV1UniverseEntry: true }
  | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(snapshot.snapshotJson);
  } catch {
    return { ok: false, error: 'Stored revision snapshot is not valid JSON.' };
  }

  if (
    snapshot.entityType === 'universe_entry' &&
    raw &&
    typeof raw === 'object' &&
    !Array.isArray(raw) &&
    (typeof (raw as Record<string, unknown>).universeId !== 'string' ||
      !(raw as Record<string, unknown>).universeId)
  ) {
    const legacyParsed = legacyUniverseEntryV1Schema.safeParse(raw);
    if (!legacyParsed.success) {
      const issue = legacyParsed.error.issues[0];
      const field = issue?.path?.length ? `${issue.path.join('.')}: ` : '';
      return {
        ok: false,
        error: `Invalid legacy v1 Universe Entry snapshot — ${field}${issue?.message ?? 'validation failed.'}`,
      };
    }
    return {
      ok: true,
      record: null,
      legacyV1Entry: legacyParsed.data as unknown as Record<string, unknown>,
      isLegacyV1UniverseEntry: true,
    };
  }

  try {
    const record = assertValidAndSafe(snapshot.entityType, raw);
    return { ok: true, record, isLegacyV1UniverseEntry: false };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Revision snapshot is incompatible with current schema.',
    };
  }
}

/**
 * Safely restores a selected revision snapshot.
 * - Reads target revision and all entity stores inside a single atomic transaction.
 * - Refuses incompatible/corrupt snapshots before writing anything.
 * - For pre-v2 `universe_entry` snapshots lacking `universeId`:
 *   - If an existing v2 record is present, preserves `current.universeId` and defaults
 *     `canonStatus` to `'provisional'` (never infers `'confirmed_canon'`).
 *   - If no v2 record exists (permanently deleted), blocks safely rather than guessing.
 * - Prevents duplicate active `archiveCode` values, missing/trashed/cross-universe
 *   references, self-references, duplicate links, and hierarchy cycles.
 * - Preserves the current version as a "Pre-restore snapshot" before overwriting.
 */
export async function restoreRevision(
  revisionId: string,
  options?: {
    confirmed: boolean;
    database?: TiaStudioDatabase;
    /** Test-only hook to simulate a mid-transaction failure and verify rollback. */
    _injectErrorBeforeCommit?: boolean;
  },
): Promise<RestoreRevisionResult> {
  if (!options?.confirmed) {
    throw new Error('Explicit user confirmation is required to restore a revision.');
  }
  const database = options.database ?? db;

  return withStorageLock('revision restore', async () => {
    const now = new Date().toISOString();

    return database.transaction('rw', getMutationTables(database), async () => {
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
      const storeSnap = await readAllEntityStores(database);
      const current = await table.get(targetRev.entityId);

      let sourceRecord: AnyEntityRecord;
      if (parsed.isLegacyV1UniverseEntry) {
        if (!current) {
          throw new Error(
            'Cannot restore this pre-v2 Universe Entry revision because the record was permanently deleted and its universe identity cannot be recovered safely.',
          );
        }
        const currentUniverseEntry = current as UniverseEntryRecord;
        sourceRecord = assertValidAndSafe('universe_entry', {
          ...parsed.legacyV1Entry,
          universeId: currentUniverseEntry.universeId,
          subtype: '',
          canonStatus: 'provisional', // Never infer confirmed canon from legacy approvalStatus.
          chronologySortKey: null,
          parentEntryId: null,
          limitations: '',
          objectives: '',
          continuityKind: null,
          resolutionStatus: null,
          decisionReason: '',
          supersededByEntryId: null,
        });
      } else {
        sourceRecord = parsed.record;
      }

      const candidateRecord: AnyEntityRecord = {
        ...sourceRecord,
        id: current ? current.id : targetRev.entityId,
        createdAt: current ? current.createdAt : sourceRecord.createdAt,
        archiveCode: current ? current.archiveCode : sourceRecord.archiveCode,
        updatedAt: now,
        revision: (current ? current.revision : targetRev.revision) + 1,
        deletedAt: current ? current.deletedAt : null,
      };

      const restoredRecord = assertValidAndSafe(targetRev.entityType, candidateRecord);

      const candidateSnap = replaceRecordInSnap(storeSnap, entry.storeName, restoredRecord);
      assertRecordIntegrity(candidateSnap, entry.storeName, restoredRecord.id, 'restore revision');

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

      if (options?._injectErrorBeforeCommit) {
        throw new Error('Simulated multi-store transaction failure during revision restore.');
      }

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
 * Blocks deletion atomically if active dependent records still reference this record.
 * Never permanently erases the record, its dependents, or its revision history.
 */
export async function softDeleteRecord(
  entityType: EntityType,
  id: string,
  options?: {
    database?: TiaStudioDatabase;
    /** Test-only hook to simulate a mid-transaction failure and verify rollback. */
    _injectErrorBeforeCommit?: boolean;
  },
): Promise<AnyEntityRecord> {
  const database = options?.database ?? db;
  const entry = ENTITY_REGISTRY[entityType];
  const table = entry.getTable(database);

  return withStorageLock('move to Trash', async () => {
    const now = new Date().toISOString();
    return database.transaction('rw', getMutationTables(database), async () => {
      const existing = await table.get(id);
      if (!existing) {
        throw new Error(`${entry.label} "${id}" does not exist.`);
      }
      if (existing.deletedAt !== null) {
        return existing;
      }

      const storeSnap = await readAllEntityStores(database);
      const dependents = findActiveDependents(storeSnap, [
        { storeName: entry.storeName, id: existing.id },
      ]);
      if (dependents.length > 0) {
        throw new DependentRecordsError(
          `Cannot move ${entry.label} "${entry.getTitle(existing)}" (${existing.archiveCode}) to Trash because ${dependents.length} active ${dependents.length === 1 ? 'record depends' : 'records depend'} on it: ${formatDependentList(dependents)}. Remove or update those references first.`,
          dependents,
        );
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

      if (options?._injectErrorBeforeCommit) {
        throw new Error('Simulated multi-store transaction failure during soft delete.');
      }

      return trashed;
    });
  });
}

/**
 * Lists all soft-deleted (Trash) records across the 11 entity stores with
 * outgoing restore-blocking relationship issues AND incoming active dependents
 * that block permanent deletion.
 */
export async function listTrashedRecords(
  database: TiaStudioDatabase = db,
): Promise<TrashItem[]> {
  const allStores = await database.transaction(
    'r',
    ENTITY_STORE_NAMES.map((n) => database.table(n)),
    async () => readAllEntityStores(database),
  );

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
        (i) => i.sourceStore === entry.storeName && i.sourceId === row.id && !i.sourceDeleted,
      );

      const activeDependents = findActiveDependents(allStores, [
        { storeName: entry.storeName, id: row.id },
      ]);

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
        canRestoreIndividually: issues.length === 0,
        activeDependents,
        canDeletePermanently: activeDependents.length === 0,
      });
    }
  }

  items.sort((a, b) => (a.deletedAt < b.deletedAt ? 1 : a.deletedAt > b.deletedAt ? -1 : 0));
  return items;
}

/**
 * Restores one or more records from Trash inside a single atomic transaction.
 *
 * Safeguards:
 * - Deduplicates target `(entityType, id)` pairs.
 * - Checks schema validity, URL safety, and active `archiveCode` collisions
 *   (both against already-active records and within the batch itself).
 * - Blocks restoration when required outgoing references are missing or still in Trash.
 * - Evaluates the combined batch with fixed-point pruning so linked or mutually
 *   referencing trashed records (e.g. Character A ↔ Character B, or Idea → Episode → Script)
 *   can be restored safely together in a single transaction.
 */
export async function restoreMultipleFromTrash(
  targets: Array<{ entityType: EntityType; id: string }>,
  options?: { database?: TiaStudioDatabase },
): Promise<TrashRestoreResult> {
  if (targets.length === 0) {
    return { restored: 0, conflicts: [], blockedByRelationships: [], warnings: [] };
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
      const blockedByRelationships: TrashRestoreResult['blockedByRelationships'] = [];
      const warnings: RelationshipIssue[] = [];

      // Deduplicate targets
      const uniqueTargets: Array<{ key: string; entityType: EntityType; id: string }> = [];
      const seenKeys = new Set<string>();
      for (const t of targets) {
        const key = `${t.entityType}::${t.id}`;
        if (!seenKeys.has(key)) {
          seenKeys.add(key);
          uniqueTargets.push({ key, entityType: t.entityType, id: t.id });
        }
      }

      // Phase 1: Basic validity & active archiveCode collision checks
      type Candidate = {
        key: string;
        entityType: EntityType;
        id: string;
        existing: AnyEntityRecord;
        title: string;
      };
      const eligible = new Map<string, Candidate>();
      const batchCodesByStore = new Map<string, Candidate[]>();

      for (const target of uniqueTargets) {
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

        const activeRows = (storeSnap[entry.storeName] ?? []) as unknown as AnyEntityRecord[];
        const trimmedExistingCode = existing.archiveCode.trim();
        const codeCollision = activeRows.find(
          (r) =>
            r.id !== existing.id &&
            r.deletedAt === null &&
            r.archiveCode.trim() === trimmedExistingCode,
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

        const cand: Candidate = {
          key: target.key,
          entityType: target.entityType,
          id: target.id,
          existing,
          title: entry.getTitle(existing),
        };
        const codeKey = `${entry.storeName}::${existing.archiveCode.trim()}`;
        const list = batchCodesByStore.get(codeKey) ?? [];
        list.push(cand);
        batchCodesByStore.set(codeKey, list);
        eligible.set(target.key, cand);
      }

      // Reject duplicate archiveCodes among candidates inside the same batch
      for (const group of batchCodesByStore.values()) {
        if (group.length > 1) {
          for (const cand of group) {
            eligible.delete(cand.key);
            conflicts.push({
              entityType: cand.entityType,
              id: cand.id,
              title: cand.title,
              reason: `Multiple selected Trash records share archive code "${cand.existing.archiveCode}". Restore them separately after resolving the duplicate.`,
            });
          }
        }
      }

      // Phase 2: Fixed-point relationship validation across the combined candidate batch
      const buildCandidateSnap = (): Partial<BackupStoresData> => {
        const snap = {} as Partial<BackupStoresData>;
        for (const name of ENTITY_STORE_NAMES) {
          const rows = (storeSnap[name] ?? []) as unknown as AnyEntityRecord[];
          snap[name] = rows.map((row) => {
            const matching = Array.from(eligible.values()).some(
              (c) => ENTITY_REGISTRY[c.entityType].storeName === name && c.id === row.id,
            );
            return (matching ? { ...row, deletedAt: null } : row) as unknown as Record<string, unknown>;
          });
        }
        return snap;
      };

      let pruned = true;
      while (pruned && eligible.size > 0) {
        pruned = false;
        const candidateSnap = buildCandidateSnap();
        const allIssues = checkRelationshipIntegrity(candidateSnap).filter((i) => !i.sourceDeleted);
        const structuralIssues = checkUniverseStructuralIntegrity(candidateSnap);

        for (const cand of Array.from(eligible.values())) {
          const entry = ENTITY_REGISTRY[cand.entityType];
          const myIssues = allIssues.filter(
            (i) => i.sourceStore === entry.storeName && i.sourceId === cand.id,
          );
          if (myIssues.length > 0) {
            eligible.delete(cand.key);
            pruned = true;
            const first = myIssues[0];
            const reason =
              first.kind === 'missing'
                ? `Restore blocked — missing required reference: ${first.message}`
                : first.kind === 'trashed'
                  ? `Restore blocked — referenced record is still in Trash: ${first.message} Select and restore linked records together.`
                  : first.kind === 'self_reference'
                    ? `Restore blocked — invalid self-reference: ${first.message}`
                    : `Restore blocked — cross-universe reference violation: ${first.message}`;
            blockedByRelationships.push({
              entityType: cand.entityType,
              id: cand.id,
              title: cand.title,
              issues: myIssues,
              reason,
            });
            continue;
          }

          const myStruct = structuralIssues.filter(
            (s) => s.store === entry.storeName && s.ids.includes(cand.id),
          );
          if (myStruct.length > 0) {
            eligible.delete(cand.key);
            pruned = true;
            conflicts.push({
              entityType: cand.entityType,
              id: cand.id,
              title: cand.title,
              reason: `Restore blocked — ${myStruct[0].message}`,
            });
          }
        }
      }

      // Phase 3: Commit all validated eligible records atomically
      let restored = 0;
      for (const cand of eligible.values()) {
        const entry = ENTITY_REGISTRY[cand.entityType];
        const table = entry.getTable(database);
        const existing = cand.existing;

        await database.revisions.put({
          id: makeId('rev'),
          entityType: cand.entityType,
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

        await database.activity.put({
          id: makeId('act'),
          entityType: cand.entityType,
          entityId: nextRecord.id,
          archiveCode: nextRecord.archiveCode,
          action: 'restored',
          summary: `Restored ${entry.label} from Trash: ${entry.getTitle(nextRecord)}`,
          createdAt: now,
        });

        restored += 1;
      }

      return { restored, conflicts, blockedByRelationships, warnings };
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
 * Blocks deletion atomically if active dependent records still reference this record.
 * Existing revision history is preserved for audit/recovery.
 */
export async function permanentlyDeleteRecord(
  entityType: EntityType,
  id: string,
  options: {
    confirmed: boolean;
    database?: TiaStudioDatabase;
    /** Test-only hook to simulate a mid-transaction failure and verify rollback. */
    _injectErrorBeforeCommit?: boolean;
  },
): Promise<PermanentDeleteResult> {
  if (!options.confirmed) {
    throw new Error('Explicit confirmation is required for permanent deletion.');
  }
  const database = options.database ?? db;
  const entry = ENTITY_REGISTRY[entityType];
  const table = entry.getTable(database);

  return withStorageLock('permanent delete', async () => {
    const now = new Date().toISOString();
    return database.transaction('rw', getMutationTables(database), async () => {
      const existing = await table.get(id);
      if (!existing) {
        return { deleted: 0, revisionsPreserved: true };
      }
      if (existing.deletedAt === null) {
        throw new Error('Only records currently in Trash can be permanently deleted.');
      }

      const storeSnap = await readAllEntityStores(database);
      const dependents = findActiveDependents(storeSnap, [
        { storeName: entry.storeName, id: existing.id },
      ]);
      if (dependents.length > 0) {
        throw new DependentRecordsError(
          `Cannot permanently delete ${entry.label} "${entry.getTitle(existing)}" (${existing.archiveCode}) because ${dependents.length} active ${dependents.length === 1 ? 'record depends' : 'records depend'} on it: ${formatDependentList(dependents)}. Remove or update those references first.`,
          dependents,
        );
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
        action: 'permanently_deleted',
        summary: `Permanently deleted ${entry.label} from Trash: ${entry.getTitle(existing)}`,
        createdAt: now,
      });

      if (options._injectErrorBeforeCommit) {
        throw new Error('Simulated multi-store transaction failure during permanent delete.');
      }

      return { deleted: 1, revisionsPreserved: true };
    });
  });
}

/**
 * Permanently deletes all records currently in Trash inside a single atomic
 * transaction. Blocks the entire operation if removing any trashed record
 * would leave active dependent records with broken references.
 * Requires explicit confirmation and preserves revision history.
 */
export async function emptyTrash(options: {
  confirmed: boolean;
  database?: TiaStudioDatabase;
  /** Test-only hook to simulate a mid-transaction failure and verify rollback. */
  _injectErrorBeforeCommit?: boolean;
}): Promise<PermanentDeleteResult> {
  if (!options.confirmed) {
    throw new Error('Explicit confirmation is required to empty Trash.');
  }
  const database = options.database ?? db;

  return withStorageLock('empty Trash', async () => {
    const now = new Date().toISOString();

    return database.transaction('rw', getMutationTables(database), async () => {
      const storeSnap = await readAllEntityStores(database);
      const trashedTargets: Array<{
        entityType: EntityType;
        storeName: EntityStoreName;
        id: string;
        row: AnyEntityRecord;
      }> = [];

      for (const entityType of ENTITY_TYPES) {
        const entry = ENTITY_REGISTRY[entityType];
        const rows = (storeSnap[entry.storeName] ?? []) as unknown as AnyEntityRecord[];
        for (const row of rows) {
          if (typeof row.deletedAt === 'string') {
            trashedTargets.push({
              entityType,
              storeName: entry.storeName,
              id: row.id,
              row,
            });
          }
        }
      }

      if (trashedTargets.length === 0) {
        return { deleted: 0, revisionsPreserved: true };
      }

      const dependents = findActiveDependents(
        storeSnap,
        trashedTargets.map((t) => ({ storeName: t.storeName, id: t.id })),
      );
      if (dependents.length > 0) {
        throw new DependentRecordsError(
          `Cannot empty Trash because ${dependents.length} active ${dependents.length === 1 ? 'reference depends' : 'references depend'} on trashed records: ${formatDependentList(dependents)}. Restore the referenced items or update the dependent records first.`,
          dependents,
        );
      }

      let deleted = 0;
      for (const target of trashedTargets) {
        const entry = ENTITY_REGISTRY[target.entityType];
        const table = entry.getTable(database);
        await database.revisions.put({
          id: makeId('rev'),
          entityType: target.entityType,
          entityId: target.row.id,
          revision: target.row.revision,
          snapshotJson: JSON.stringify(target.row),
          reason: 'Final snapshot before Empty Trash',
          createdAt: now,
        });
        await table.delete(target.row.id);
        deleted += 1;
      }

      await database.activity.put({
        id: makeId('act'),
        entityType: 'idea',
        entityId: 'system-empty-trash',
        archiveCode: 'SYS-TRASH',
        action: 'permanently_deleted',
        summary: `Emptied Trash (${deleted} ${deleted === 1 ? 'record' : 'records'} permanently deleted; revisions preserved).`,
        createdAt: now,
      });

      if (options._injectErrorBeforeCommit) {
        throw new Error('Simulated multi-store transaction failure during Empty Trash.');
      }

      return { deleted, revisionsPreserved: true };
    });
  });
}
