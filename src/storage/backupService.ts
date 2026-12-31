import { ARCHIVE_SCHEMA_VERSION, type StudioMetaRecord } from '@/domain/schemas';
import {
  BACKUP_CANONICALIZATION,
  BACKUP_FORMAT_ID,
  BACKUP_FORMAT_VERSION,
  BACKUP_INTEGRITY_ALGORITHM,
  MAX_BACKUP_FILE_BYTES,
  MAX_RECORDS_PER_STORE,
  MAX_RECORD_JSON_BYTES,
  MAX_TOTAL_RECORDS,
  buildBackupFilename,
  canonicalizeJson,
  checkRelationshipIntegrity,
  createBackupEnvelope,
  hasDangerousKey,
  validateRecordSafety,
  verifyBackupIntegrity,
  type BackupEnvelope,
  type BackupStoreCounts,
  type BackupStoresData,
  type RelationshipIssue,
} from './backupFormat';
import { db, type TiaStudioDatabase } from './database';
import {
  ALL_STORE_NAMES,
  ENTITY_STORE_NAMES,
  STORE_LABELS,
  STORE_SCHEMAS,
  getEntityTypeByStore,
  getStorePrimaryKey,
  type AllStoreName,
  type EntityStoreName,
} from './entityRegistry';
import { withStorageLock } from './operationLock';

export type ImportMode = 'merge_preserve' | 'merge_overwrite' | 'replace_all';

export interface InvalidRecordDetail {
  store: AllStoreName;
  index: number;
  recordId: string;
  message: string;
}

export interface ConflictDetail {
  store: AllStoreName;
  id: string;
  archiveCode: string;
  title: string;
  kind: 'conflict' | 'identical';
}

export interface BackupImportPreview {
  canImport: boolean;
  fileName: string;
  fileBytes: number;
  envelope: BackupEnvelope | null;
  exportedAt: string | null;
  appVersion: string | null;
  schemaVersion: number | null;
  formatVersion: number | null;
  integrityValid: boolean;
  storeCounts: BackupStoreCounts | null;
  totalRecords: number;
  invalidRecords: InvalidRecordDetail[];
  fatalErrors: string[];
  warnings: string[];
  relationshipIssues: RelationshipIssue[];
  conflicts: ConflictDetail[];
  newRecordsCount: number;
  identicalRecordsCount: number;
  conflictRecordsCount: number;
  existingDbTotalRecords: number;
}

export interface BackupImportResult {
  finalStatus: 'success';
  mode: ImportMode;
  added: number;
  updated: number;
  skipped: number;
  revisionsPreserved: number;
  preUpdateSnapshotsCreated: number;
  conflicts: number;
  errors: string[];
  finalDatabaseTotalRecords: number;
  completedAt: string;
}

export interface ExportBackupResult {
  envelope: BackupEnvelope;
  json: string;
  fileName: string;
  byteLength: number;
}

function makeId(prefix: string): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}-${globalThis.crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function getDisplayLabel(storeName: AllStoreName, record: Record<string, unknown>): string {
  if (typeof record.title === 'string' && record.title.trim()) return record.title;
  if (typeof record.name === 'string' && record.name.trim()) return record.name;
  if (typeof record.summary === 'string' && record.summary.trim()) return record.summary;
  if (storeName === 'studioMeta') return 'Studio Metadata (primary)';
  return String(record.id ?? 'Unknown record');
}

function getAllDexieTables(database: TiaStudioDatabase) {
  return ALL_STORE_NAMES.map((name) => database.table(name));
}

function emptyStoreCounts(): BackupStoreCounts {
  return Object.fromEntries(ALL_STORE_NAMES.map((s) => [s, 0])) as BackupStoreCounts;
}

/**
 * Reads all 12 stores in a single consistent read-only Dexie transaction and
 * builds a canonical, SHA-256 integrity-verified backup envelope.
 */
export async function exportBackupEnvelope(
  database: TiaStudioDatabase = db,
  options?: {
    exportedAt?: string;
    updateMeta?: boolean;
    onProgress?: (message: string) => void;
  },
): Promise<ExportBackupResult> {
  return withStorageLock('backup export', async () => {
    options?.onProgress?.('Reading all 12 local stores consistently…');

    const stores = await database.transaction('r', getAllDexieTables(database), async () => {
      const result = {} as BackupStoresData;
      for (const storeName of ALL_STORE_NAMES) {
        result[storeName] = (await database.table(storeName).toArray()) as Record<string, unknown>[];
      }
      return result;
    });

    options?.onProgress?.('Computing canonical SHA-256 integrity digest…');
    const envelope = await createBackupEnvelope(stores, {
      exportedAt: options?.exportedAt,
    });

    const json = JSON.stringify(envelope, null, 2);
    const byteLength = new TextEncoder().encode(json).byteLength;
    const fileName = buildBackupFilename(envelope.exportedAt);

    if (options?.updateMeta !== false) {
      options?.onProgress?.('Recording backup metadata…');
      await database.transaction('rw', database.studioMeta, async () => {
        const existing = (await database.studioMeta.get('primary')) as StudioMetaRecord | undefined;
        const nextMeta: StudioMetaRecord = {
          key: 'primary',
          schemaVersion: existing?.schemaVersion ?? ARCHIVE_SCHEMA_VERSION,
          lastBackupAt: envelope.exportedAt,
          lastBackupRecordCount: envelope.totalRecords,
          driveRootFolder: existing?.driveRootFolder ?? '/THE_IMPOSSIBLE_ARCHIVE',
          updatedAt: envelope.exportedAt,
        };
        await database.studioMeta.put(nextMeta);
      });
    }

    options?.onProgress?.('Backup ready for download.');
    return { envelope, json, fileName, byteLength };
  });
}

/**
 * Triggers a browser file download without sending any data over the network.
 */
export function triggerJsonDownload(json: string, fileName: string): void {
  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.style.display = 'none';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Zero-write strict backup validation & dry-run import preview.
 * Never mutates IndexedDB under any circumstance.
 */
export async function validateAndPreviewBackup(
  rawText: string,
  fileName: string,
  database: TiaStudioDatabase = db,
  options?: { byteLength?: number; maxFileBytes?: number },
): Promise<BackupImportPreview> {
  const encoder = new TextEncoder();
  const fileBytes = options?.byteLength ?? encoder.encode(rawText).byteLength;
  const maxBytes = options?.maxFileBytes ?? MAX_BACKUP_FILE_BYTES;

  const baseFail = (error: string): BackupImportPreview => ({
    canImport: false,
    fileName,
    fileBytes,
    envelope: null,
    exportedAt: null,
    appVersion: null,
    schemaVersion: null,
    formatVersion: null,
    integrityValid: false,
    storeCounts: null,
    totalRecords: 0,
    invalidRecords: [],
    fatalErrors: [error],
    warnings: [],
    relationshipIssues: [],
    conflicts: [],
    newRecordsCount: 0,
    identicalRecordsCount: 0,
    conflictRecordsCount: 0,
    existingDbTotalRecords: 0,
  });

  if (fileBytes === 0 || !rawText.trim()) {
    return baseFail('The selected backup file is empty.');
  }
  if (fileBytes > maxBytes) {
    return baseFail(
      `Backup file exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`,
    );
  }

  let parsedRaw: unknown;
  try {
    parsedRaw = JSON.parse(rawText);
  } catch {
    return baseFail('The file is not valid JSON (corrupted or truncated).');
  }

  const dangerousKey = hasDangerousKey(parsedRaw);
  if (dangerousKey) {
    return baseFail(
      dangerousKey === 'MAX_DEPTH_EXCEEDED'
        ? 'Backup JSON exceeds the maximum safe nesting depth.'
        : `Backup JSON contains disallowed property key "${dangerousKey}".`,
    );
  }

  if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) {
    return baseFail('Backup root must be a JSON object.');
  }

  const root = parsedRaw as Record<string, unknown>;
  const fatalErrors: string[] = [];
  const warnings: string[] = [];
  const invalidRecords: InvalidRecordDetail[] = [];

  if (root.format !== BACKUP_FORMAT_ID) {
    fatalErrors.push(`Unrecognized backup format (expected "${BACKUP_FORMAT_ID}").`);
  }
  if (root.formatVersion !== BACKUP_FORMAT_VERSION) {
    fatalErrors.push(
      `Unsupported backup format version (${String(root.formatVersion)}; expected ${BACKUP_FORMAT_VERSION}).`,
    );
  }
  if (
    typeof root.schemaVersion !== 'number' ||
    !Number.isInteger(root.schemaVersion) ||
    root.schemaVersion < 1
  ) {
    fatalErrors.push('Backup schemaVersion must be a positive integer.');
  } else if (root.schemaVersion > ARCHIVE_SCHEMA_VERSION) {
    fatalErrors.push(
      `Unsupported future schema version v${root.schemaVersion} (this app supports up to v${ARCHIVE_SCHEMA_VERSION}).`,
    );
  }

  if (typeof root.exportedAt !== 'string' || Number.isNaN(Date.parse(root.exportedAt))) {
    fatalErrors.push('Backup exportedAt timestamp is missing or invalid.');
  }
  if (typeof root.appVersion !== 'string' || !root.appVersion.trim()) {
    fatalErrors.push('Backup appVersion metadata is missing.');
  }

  const integrityRaw = root.integrity as Record<string, unknown> | undefined;
  if (
    !integrityRaw ||
    typeof integrityRaw !== 'object' ||
    integrityRaw.algorithm !== BACKUP_INTEGRITY_ALGORITHM ||
    integrityRaw.canonicalization !== BACKUP_CANONICALIZATION ||
    typeof integrityRaw.digest !== 'string' ||
    !/^[a-f0-9]{64}$/.test(integrityRaw.digest)
  ) {
    fatalErrors.push('Backup integrity metadata (SHA-256 digest) is missing or malformed.');
  }

  const rawStores = root.stores as Record<string, unknown> | undefined;
  if (!rawStores || typeof rawStores !== 'object' || Array.isArray(rawStores)) {
    fatalErrors.push('Backup "stores" payload is missing or invalid.');
  } else {
    for (const storeName of ALL_STORE_NAMES) {
      if (!Object.prototype.hasOwnProperty.call(rawStores, storeName)) {
        fatalErrors.push(`Required store "${storeName}" is missing from backup.`);
      } else if (!Array.isArray(rawStores[storeName])) {
        fatalErrors.push(`Store "${storeName}" must be an array.`);
      }
    }
    for (const extraKey of Object.keys(rawStores)) {
      if (!(ALL_STORE_NAMES as readonly string[]).includes(extraKey)) {
        warnings.push(`Unknown store "${extraKey}" present in backup will be ignored.`);
      }
    }
  }

  if (fatalErrors.length > 0) {
    return {
      ...baseFail(fatalErrors[0]),
      fatalErrors,
      warnings,
      exportedAt: typeof root.exportedAt === 'string' ? root.exportedAt : null,
      appVersion: typeof root.appVersion === 'string' ? root.appVersion : null,
      schemaVersion: typeof root.schemaVersion === 'number' ? root.schemaVersion : null,
      formatVersion: typeof root.formatVersion === 'number' ? root.formatVersion : null,
    };
  }

  const storesTyped = {} as BackupStoresData;
  const computedCounts = emptyStoreCounts();
  let computedTotal = 0;

  for (const storeName of ALL_STORE_NAMES) {
    const arr = (rawStores as Record<string, unknown[]>)[storeName];
    if (arr.length > MAX_RECORDS_PER_STORE) {
      fatalErrors.push(
        `Store "${storeName}" contains ${arr.length} records (exceeds ${MAX_RECORDS_PER_STORE} limit).`,
      );
    }
    computedCounts[storeName] = arr.length;
    computedTotal += arr.length;
    storesTyped[storeName] = [];

    const seenKeys = new Set<string>();
    const schema = STORE_SCHEMAS[storeName];

    for (let i = 0; i < arr.length; i += 1) {
      const item = arr[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        invalidRecords.push({
          store: storeName,
          index: i,
          recordId: `#${i + 1}`,
          message: 'Record must be a JSON object.',
        });
        continue;
      }

      const recordObj = item as Record<string, unknown>;
      const recordBytes = encoder.encode(JSON.stringify(recordObj)).byteLength;
      if (recordBytes > MAX_RECORD_JSON_BYTES) {
        invalidRecords.push({
          store: storeName,
          index: i,
          recordId: String(recordObj.id ?? recordObj.key ?? `#${i + 1}`),
          message: 'Record exceeds the 2 MB single-record safety limit.',
        });
        continue;
      }

      const parsed = schema.safeParse(recordObj);
      if (!parsed.success) {
        const firstIssue = parsed.error.issues[0];
        const pathLabel = firstIssue?.path?.length ? `${firstIssue.path.join('.')}: ` : '';
        invalidRecords.push({
          store: storeName,
          index: i,
          recordId: String(recordObj.id ?? recordObj.key ?? `#${i + 1}`),
          message: `${pathLabel}${firstIssue?.message ?? 'Schema validation failed.'}`,
        });
        continue;
      }

      const validatedObj = parsed.data as Record<string, unknown>;
      const safetyErr = validateRecordSafety(storeName, validatedObj);
      if (safetyErr) {
        invalidRecords.push({
          store: storeName,
          index: i,
          recordId: String(validatedObj.id ?? validatedObj.key ?? `#${i + 1}`),
          message: safetyErr,
        });
        continue;
      }

      const pk = getStorePrimaryKey(storeName, validatedObj);
      if (seenKeys.has(pk)) {
        invalidRecords.push({
          store: storeName,
          index: i,
          recordId: pk,
          message: `Duplicate ID "${pk}" found within backup store "${storeName}".`,
        });
        continue;
      }
      seenKeys.add(pk);
      storesTyped[storeName].push(validatedObj);
    }
  }

  if (computedTotal > MAX_TOTAL_RECORDS) {
    fatalErrors.push(
      `Backup contains ${computedTotal} total records (exceeds ${MAX_TOTAL_RECORDS} limit).`,
    );
  }

  // Verify declared counts match actual array lengths
  const declaredCounts = root.storeCounts as Record<string, unknown> | undefined;
  if (!declaredCounts || typeof declaredCounts !== 'object' || Array.isArray(declaredCounts)) {
    fatalErrors.push('Backup storeCounts metadata is missing.');
  } else {
    for (const storeName of ALL_STORE_NAMES) {
      if (declaredCounts[storeName] !== computedCounts[storeName]) {
        fatalErrors.push(
          `Count mismatch for "${storeName}": declared ${String(declaredCounts[storeName])}, found ${computedCounts[storeName]}.`,
        );
      }
    }
  }
  if (root.totalRecords !== computedTotal) {
    fatalErrors.push(
      `Total record count mismatch: declared ${String(root.totalRecords)}, found ${computedTotal}.`,
    );
  }

  // Build raw envelope for cryptographic hash check using the ORIGINAL parsed store arrays
  // so hash verification detects even invalid or subtly tampered records!
  const rawEnvelopeForHash: BackupEnvelope = {
    format: root.format as typeof BACKUP_FORMAT_ID,
    formatVersion: root.formatVersion as typeof BACKUP_FORMAT_VERSION,
    appVersion: String(root.appVersion),
    schemaVersion: Number(root.schemaVersion),
    exportedAt: String(root.exportedAt),
    storeCounts: (declaredCounts as BackupStoreCounts) ?? computedCounts,
    totalRecords: Number(root.totalRecords),
    stores: Object.fromEntries(
      ALL_STORE_NAMES.map((name) => [name, (rawStores as Record<string, Record<string, unknown>[]>)[name]]),
    ) as BackupStoresData,
    integrity: {
      algorithm: BACKUP_INTEGRITY_ALGORITHM,
      canonicalization: BACKUP_CANONICALIZATION,
      digest: String(integrityRaw?.digest ?? ''),
    },
  };

  let integrityValid = false;
  try {
    const hashCheck = await verifyBackupIntegrity(rawEnvelopeForHash);
    integrityValid = hashCheck.valid;
    if (!integrityValid) {
      fatalErrors.push(
        'SHA-256 integrity verification failed. This backup file was modified or corrupted after export.',
      );
    }
  } catch (err) {
    fatalErrors.push(err instanceof Error ? err.message : 'Unable to verify SHA-256 integrity digest.');
  }

  if (invalidRecords.length > 0) {
    fatalErrors.push(
      `${invalidRecords.length} invalid ${invalidRecords.length === 1 ? 'record' : 'records'} detected. Fix or re-export the backup before importing.`,
    );
  }

  // Check relationship integrity & conflicts against existing local database (read-only)
  let existingStores = {} as BackupStoresData;
  let existingDbTotalRecords = 0;

  if (typeof indexedDB !== 'undefined') {
    existingStores = await database.transaction('r', getAllDexieTables(database), async () => {
      const snap = {} as BackupStoresData;
      for (const storeName of ALL_STORE_NAMES) {
        const rows = (await database.table(storeName).toArray()) as Record<string, unknown>[];
        snap[storeName] = rows;
        existingDbTotalRecords += rows.length;
      }
      return snap;
    });
  } else {
    warnings.push('IndexedDB is unavailable; local conflict preview could not be computed.');
  }

  const relationshipIssues = checkRelationshipIntegrity(storesTyped);
  const missingRelCount = relationshipIssues.filter((i) => i.kind === 'missing').length;
  const trashedRelCount = relationshipIssues.filter((i) => i.kind === 'trashed').length;
  if (missingRelCount > 0) {
    warnings.push(
      `${missingRelCount} unresolved cross-store ${missingRelCount === 1 ? 'reference' : 'references'} point to missing IDs inside the backup.`,
    );
  }
  if (trashedRelCount > 0) {
    warnings.push(
      `${trashedRelCount} active ${trashedRelCount === 1 ? 'record references' : 'records reference'} items currently in Trash.`,
    );
  }

  const conflicts: ConflictDetail[] = [];
  let newRecordsCount = 0;
  let identicalRecordsCount = 0;
  let conflictRecordsCount = 0;

  for (const storeName of ALL_STORE_NAMES) {
    if (storeName === 'studioMeta') continue;
    const existingMap = new Map<string, Record<string, unknown>>();
    for (const row of existingStores[storeName] ?? []) {
      existingMap.set(getStorePrimaryKey(storeName, row), row);
    }

    for (const incoming of storesTyped[storeName]) {
      const pk = getStorePrimaryKey(storeName, incoming);
      const existing = existingMap.get(pk);
      if (!existing) {
        newRecordsCount += 1;
        continue;
      }
      const same = canonicalizeJson(existing) === canonicalizeJson(incoming);
      if (same) {
        identicalRecordsCount += 1;
        conflicts.push({
          store: storeName,
          id: pk,
          archiveCode: typeof incoming.archiveCode === 'string' ? incoming.archiveCode : '',
          title: getDisplayLabel(storeName, incoming),
          kind: 'identical',
        });
      } else {
        conflictRecordsCount += 1;
        conflicts.push({
          store: storeName,
          id: pk,
          archiveCode: typeof incoming.archiveCode === 'string' ? incoming.archiveCode : '',
          title: getDisplayLabel(storeName, incoming),
          kind: 'conflict',
        });
      }
    }
  }

  if (conflictRecordsCount > 0) {
    warnings.push(
      `${conflictRecordsCount} existing ${conflictRecordsCount === 1 ? 'record has' : 'records have'} different content under the same ID. Default "Merge — Preserve Existing" will skip them safely.`,
    );
  }

  const validatedEnvelope: BackupEnvelope = {
    ...rawEnvelopeForHash,
    stores: storesTyped,
    storeCounts: computedCounts,
    totalRecords: computedTotal,
  };

  return {
    canImport: fatalErrors.length === 0 && integrityValid,
    fileName,
    fileBytes,
    envelope: validatedEnvelope,
    exportedAt: validatedEnvelope.exportedAt,
    appVersion: validatedEnvelope.appVersion,
    schemaVersion: validatedEnvelope.schemaVersion,
    formatVersion: validatedEnvelope.formatVersion,
    integrityValid,
    storeCounts: computedCounts,
    totalRecords: computedTotal,
    invalidRecords,
    fatalErrors,
    warnings,
    relationshipIssues,
    conflicts,
    newRecordsCount,
    identicalRecordsCount,
    conflictRecordsCount,
    existingDbTotalRecords,
  };
}

/**
 * Executes a validated backup import inside a SINGLE atomic Dexie read-write
 * transaction spanning all 12 stores.
 *
 * Guarantees:
 * - Never runs if preview.canImport is false or confirmation is missing.
 * - Never silently overwrites existing records in default `merge_preserve` mode.
 * - Preserves existing local `revisions` history in ALL modes (including `replace_all`).
 * - Any thrown error aborts the entire transaction with zero partial changes.
 */
export async function executeBackupImport(
  preview: BackupImportPreview,
  mode: ImportMode,
  options: {
    confirmed: boolean;
    destructiveConfirmed?: boolean;
    database?: TiaStudioDatabase;
    /** Test-only hook to simulate a mid-transaction failure and verify rollback. */
    _injectErrorAfterWrites?: number;
  },
): Promise<BackupImportResult> {
  if (!preview.canImport || !preview.envelope) {
    throw new Error('Cannot import an invalid or unverified backup file.');
  }
  if (!options.confirmed) {
    throw new Error('Explicit user confirmation is required before importing.');
  }
  if (mode === 'replace_all' && !options.destructiveConfirmed) {
    throw new Error('Destructive full replacement requires explicit confirmation.');
  }

  const database = options.database ?? db;
  const envelope = preview.envelope;

  return withStorageLock('backup import', async () => {
    const now = new Date().toISOString();
    let added = 0;
    let updated = 0;
    let skipped = 0;
    let preUpdateSnapshotsCreated = 0;
    let revisionsPreserved = 0;
    let writeCount = 0;
    const errors: string[] = [];

    const checkInjectedError = () => {
      writeCount += 1;
      if (
        typeof options._injectErrorAfterWrites === 'number' &&
        writeCount >= options._injectErrorAfterWrites
      ) {
        throw new Error('Simulated multi-store transaction failure during import.');
      }
    };

    const finalDatabaseTotalRecords = await database.transaction(
      'rw',
      getAllDexieTables(database),
      async () => {
        const existingRevisions = (await database.revisions.toArray()) as Record<string, unknown>[];
        revisionsPreserved = existingRevisions.length;

        const addPreChangeSnapshot = async (
          storeName: EntityStoreName,
          existingRecord: Record<string, unknown>,
          reason: string,
        ) => {
          const entityType = getEntityTypeByStore(storeName);
          const revNumber =
            typeof existingRecord.revision === 'number' && existingRecord.revision >= 1
              ? Math.floor(existingRecord.revision)
              : 1;
          await database.revisions.put({
            id: makeId('rev'),
            entityType,
            entityId: String(existingRecord.id),
            revision: revNumber,
            snapshotJson: JSON.stringify(existingRecord),
            reason,
            createdAt: now,
          });
          preUpdateSnapshotsCreated += 1;
          checkInjectedError();
        };

        // 1. Entity stores
        for (const storeName of ENTITY_STORE_NAMES) {
          const table = database.table(storeName);
          const incomingRows = envelope.stores[storeName];
          const existingRows = (await table.toArray()) as Record<string, unknown>[];
          const existingMap = new Map<string, Record<string, unknown>>();
          for (const row of existingRows) {
            existingMap.set(String(row.id), row);
          }

          if (mode === 'replace_all') {
            // Preserve every existing local entity record as a revision snapshot before clearing
            for (const existing of existingRows) {
              await addPreChangeSnapshot(storeName, existing, 'Pre-replace snapshot');
            }
            await table.clear();
            for (const incoming of incomingRows) {
              await table.put(incoming);
              checkInjectedError();
              const prev = existingMap.get(String(incoming.id));
              if (!prev) added += 1;
              else if (canonicalizeJson(prev) === canonicalizeJson(incoming)) skipped += 1;
              else updated += 1;
            }
          } else {
            for (const incoming of incomingRows) {
              const id = String(incoming.id);
              const existing = existingMap.get(id);
              if (!existing) {
                await table.put(incoming);
                added += 1;
                checkInjectedError();
              } else if (canonicalizeJson(existing) === canonicalizeJson(incoming)) {
                skipped += 1;
              } else if (mode === 'merge_overwrite') {
                await addPreChangeSnapshot(storeName, existing, 'Pre-import snapshot');
                await table.put(incoming);
                updated += 1;
                checkInjectedError();
              } else {
                // Default merge_preserve: keep local record untouched
                skipped += 1;
              }
            }
          }
        }

        // 2. Revisions store — ALWAYS additive (never erase existing local revision history!)
        const existingRevIds = new Set(existingRevisions.map((r) => String(r.id)));
        for (const rev of envelope.stores.revisions) {
          const id = String(rev.id);
          if (!existingRevIds.has(id)) {
            await database.revisions.put(rev as never);
            added += 1;
            checkInjectedError();
          } else {
            skipped += 1;
          }
        }

        // 3. Activity store
        const existingActivity = (await database.activity.toArray()) as Record<string, unknown>[];
        if (mode === 'replace_all') {
          await database.activity.clear();
          for (const act of envelope.stores.activity) {
            await database.activity.put(act as never);
            added += 1;
            checkInjectedError();
          }
        } else {
          const existingActIds = new Set(existingActivity.map((a) => String(a.id)));
          for (const act of envelope.stores.activity) {
            const id = String(act.id);
            if (!existingActIds.has(id)) {
              await database.activity.put(act as never);
              added += 1;
              checkInjectedError();
            } else {
              skipped += 1;
            }
          }
        }

        // 4. Studio metadata — preserve local backup metadata if more recent
        const currentMeta = (await database.studioMeta.get('primary')) as StudioMetaRecord | undefined;
        const incomingMeta = envelope.stores.studioMeta.find((m) => m.key === 'primary') as
          | StudioMetaRecord
          | undefined;

        const nextMeta: StudioMetaRecord = {
          key: 'primary',
          schemaVersion: ARCHIVE_SCHEMA_VERSION,
          lastBackupAt: currentMeta?.lastBackupAt ?? incomingMeta?.lastBackupAt ?? null,
          lastBackupRecordCount:
            currentMeta?.lastBackupRecordCount ?? incomingMeta?.lastBackupRecordCount ?? null,
          driveRootFolder:
            currentMeta?.driveRootFolder ?? incomingMeta?.driveRootFolder ?? '/THE_IMPOSSIBLE_ARCHIVE',
          updatedAt: now,
        };
        await database.studioMeta.put(nextMeta);
        checkInjectedError();

        // Log import summary activity event
        await database.activity.put({
          id: makeId('act'),
          entityType: 'idea',
          entityId: 'system-backup-import',
          archiveCode: 'SYS-IMPORT',
          action: 'restored',
          summary: `Imported backup (${mode}): ${added} added, ${updated} updated, ${skipped} skipped.`,
          createdAt: now,
        });

        let total = 0;
        for (const name of ALL_STORE_NAMES) {
          total += await database.table(name).count();
        }
        return total;
      },
    );

    return {
      finalStatus: 'success',
      mode,
      added,
      updated,
      skipped,
      revisionsPreserved,
      preUpdateSnapshotsCreated,
      conflicts: preview.conflictRecordsCount,
      errors,
      finalDatabaseTotalRecords,
      completedAt: now,
    };
  });
}

export const STORE_DISPLAY_LABELS = STORE_LABELS;
