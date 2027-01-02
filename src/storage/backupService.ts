import {
  ARCHIVE_SCHEMA_VERSION,
  LEGACY_ARCHIVE_SCHEMA_VERSION_V1,
  type StudioMetaRecord,
} from '@/domain/schemas';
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
  checkDuplicateArchiveCodes,
  checkRelationshipIntegrity,
  checkUniverseStructuralIntegrity,
  computeDatabaseSnapshotDigest,
  createBackupEnvelope,
  hasDangerousKey,
  migrateBackupV1ToV2,
  validateRecordSafety,
  verifyBackupIntegrity,
  type BackupEnvelope,
  type BackupStoreCounts,
  type BackupStoresData,
  type DuplicateArchiveCodeIssue,
  type RelationshipIssue,
  type StructuralIntegrityIssue,
  type V1BackupMigrationResult,
} from './backupFormat';
import { db, type TiaStudioDatabase } from './database';
import {
  ALL_STORE_NAMES,
  ENTITY_STORE_NAMES,
  STORE_LABELS,
  STORE_SCHEMAS,
  V1_ALL_STORE_NAMES,
  V1_STORE_SCHEMAS,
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

export interface RollbackPreparation {
  fileName: string;
  byteLength: number;
  exportedAt: string;
  digest: string;
  databaseSnapshotDigest: string;
  totalRecords: number;
  downloadInitiatedAt: string;
}

export interface BackupImportPreview {
  canImport: boolean;
  blockedByMode: Record<ImportMode, string[]>;
  databaseSnapshotDigest: string | null;
  fileName: string;
  fileBytes: number;
  envelope: BackupEnvelope | null;
  exportedAt: string | null;
  appVersion: string | null;
  schemaVersion: number | null;
  migratedFromSchemaVersion: number | null;
  originalDigest: string | null;
  migratedUniverse: V1BackupMigrationResult['migratedUniverse'];
  formatVersion: number | null;
  integrityValid: boolean;
  storeCounts: BackupStoreCounts | null;
  totalRecords: number;
  invalidRecords: InvalidRecordDetail[];
  fatalErrors: string[];
  warnings: string[];
  relationshipIssues: RelationshipIssue[];
  structuralIssues: StructuralIntegrityIssue[];
  duplicateArchiveCodes: DuplicateArchiveCodeIssue[];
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
  databaseSnapshotDigest: string;
}

export interface DownloadHandoffResult {
  handedOff: true;
  fileName: string;
  byteLength: number;
  initiatedAt: string;
}

const SHA256_HEX_RE = /^[a-f0-9]{64}$/;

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

function emptyBlockedByMode(): Record<ImportMode, string[]> {
  return {
    merge_preserve: [],
    merge_overwrite: [],
    replace_all: [],
  };
}

/**
 * Pure simulation of the entity-store state that an import mode would produce.
 * Used both during zero-write preview and inside the transactional commit gate.
 */
function simulateCandidateEntityStores(
  existingStores: BackupStoresData,
  incomingStores: BackupStoresData,
  mode: ImportMode,
): Partial<BackupStoresData> {
  const result = {} as Partial<BackupStoresData>;

  for (const storeName of ENTITY_STORE_NAMES) {
    const incomingRows = incomingStores[storeName] ?? [];
    if (mode === 'replace_all') {
      result[storeName] = [...incomingRows];
      continue;
    }

    const existingRows = existingStores[storeName] ?? [];
    const byId = new Map<string, Record<string, unknown>>();
    for (const row of existingRows) {
      byId.set(String(row.id), row);
    }

    for (const incoming of incomingRows) {
      const id = String(incoming.id);
      if (!byId.has(id)) {
        byId.set(id, incoming);
      } else if (mode === 'merge_overwrite') {
        byId.set(id, incoming);
      }
    }

    result[storeName] = Array.from(byId.values());
  }

  return result;
}

/**
 * Reads all 14 stores in a single consistent read-only Dexie transaction and
 * builds a canonical, SHA-256 integrity-verified backup envelope.
 *
 * Strictly read-only: NEVER mutates `studioMeta`. Call
 * `recordBackupDownloadInitiated()` only after browser download handoff succeeds.
 */
export async function exportBackupEnvelope(
  database: TiaStudioDatabase = db,
  options?: {
    exportedAt?: string;
    onProgress?: (message: string) => void;
  },
): Promise<ExportBackupResult> {
  return withStorageLock('backup export', async () => {
    options?.onProgress?.(`Reading all ${ALL_STORE_NAMES.length} local stores consistently…`);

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
    const databaseSnapshotDigest = await computeDatabaseSnapshotDigest(stores);

    const json = JSON.stringify(envelope, null, 2);
    const byteLength = new TextEncoder().encode(json).byteLength;
    const fileName = buildBackupFilename(envelope.exportedAt);

    options?.onProgress?.('Backup ready for download handoff.');
    return { envelope, json, fileName, byteLength, databaseSnapshotDigest };
  });
}

/**
 * Records that a browser download handoff was initiated for a generated backup.
 * Does NOT assert that the file finished saving to disk or reached Google Drive.
 */
export async function recordBackupDownloadInitiated(
  info: {
    initiatedAt: string;
    totalRecords: number;
  },
  database: TiaStudioDatabase = db,
): Promise<void> {
  if (!Number.isFinite(Date.parse(info.initiatedAt))) {
    throw new Error('Invalid backup download initiation timestamp.');
  }
  if (!Number.isInteger(info.totalRecords) || info.totalRecords < 0) {
    throw new Error('Invalid backup record count.');
  }

  return withStorageLock('record backup download status', async () => {
    await database.transaction('rw', database.studioMeta, async () => {
      const existing = (await database.studioMeta.get('primary')) as StudioMetaRecord | undefined;
      const nextMeta: StudioMetaRecord = {
        key: 'primary',
        schemaVersion: existing?.schemaVersion ?? ARCHIVE_SCHEMA_VERSION,
        lastBackupAt: info.initiatedAt,
        lastBackupRecordCount: info.totalRecords,
        driveRootFolder: existing?.driveRootFolder ?? '/THE_IMPOSSIBLE_ARCHIVE',
        updatedAt: info.initiatedAt,
      };
      await database.studioMeta.put(nextMeta);
    });
  });
}

/**
 * Triggers a browser file download without sending any data over the network.
 * Throws if browser download APIs are unavailable or handoff fails.
 */
export function triggerJsonDownload(json: string, fileName: string): DownloadHandoffResult {
  if (
    typeof Blob !== 'function' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function' ||
    typeof URL.revokeObjectURL !== 'function' ||
    typeof document === 'undefined' ||
    typeof document.createElement !== 'function' ||
    !document.body
  ) {
    throw new Error('Browser download APIs are unavailable in this environment.');
  }

  const blob = new Blob([json], { type: 'application/json;charset=utf-8' });
  const byteLength = blob.size;
  const url = URL.createObjectURL(blob);
  let anchor: HTMLAnchorElement | null = null;
  let scheduledRevoke = false;

  try {
    anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    scheduledRevoke = true;
    const revokeTimer = globalThis.setTimeout ?? setTimeout;
    revokeTimer(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore cleanup errors after handoff
      }
    }, 1000);
    return {
      handedOff: true,
      fileName,
      byteLength,
      initiatedAt: new Date().toISOString(),
    };
  } catch (err) {
    throw new Error(
      err instanceof Error
        ? `Backup download handoff failed: ${err.message}`
        : 'Backup download handoff failed.',
    );
  } finally {
    anchor?.remove();
    if (!scheduledRevoke) {
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Ignore cleanup errors
      }
    }
  }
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
    blockedByMode: {
      merge_preserve: [error],
      merge_overwrite: [error],
      replace_all: [error],
    },
    databaseSnapshotDigest: null,
    fileName,
    fileBytes,
    envelope: null,
    exportedAt: null,
    appVersion: null,
    schemaVersion: null,
    migratedFromSchemaVersion: null,
    originalDigest: null,
    migratedUniverse: null,
    formatVersion: null,
    integrityValid: false,
    storeCounts: null,
    totalRecords: 0,
    invalidRecords: [],
    fatalErrors: [error],
    warnings: [],
    relationshipIssues: [],
    structuralIssues: [],
    duplicateArchiveCodes: [],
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

  const isV1Backup = root.schemaVersion === LEGACY_ARCHIVE_SCHEMA_VERSION_V1;
  const expectedStoreNames: readonly AllStoreName[] = isV1Backup
    ? V1_ALL_STORE_NAMES
    : ALL_STORE_NAMES;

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
    for (const storeName of expectedStoreNames) {
      if (!Object.prototype.hasOwnProperty.call(rawStores, storeName)) {
        fatalErrors.push(`Required store "${storeName}" is missing from backup.`);
      } else if (!Array.isArray(rawStores[storeName])) {
        fatalErrors.push(`Store "${storeName}" must be an array.`);
      }
    }
    for (const extraKey of Object.keys(rawStores)) {
      if (!(expectedStoreNames as readonly string[]).includes(extraKey)) {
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

  // Validate records strictly against their declared schema version (v1 or v2)
  const parsedStores = {} as Partial<BackupStoresData>;
  const rawCounts = emptyStoreCounts();
  let rawTotal = 0;

  for (const storeName of expectedStoreNames) {
    const arr = (rawStores as Record<string, unknown[]>)[storeName];
    if (arr.length > MAX_RECORDS_PER_STORE) {
      fatalErrors.push(
        `Store "${storeName}" contains ${arr.length} records (exceeds ${MAX_RECORDS_PER_STORE} limit).`,
      );
    }
    rawCounts[storeName] = arr.length;
    rawTotal += arr.length;
    parsedStores[storeName] = [];

    const seenKeys = new Set<string>();
    const schema = isV1Backup ? V1_STORE_SCHEMAS[storeName] : STORE_SCHEMAS[storeName];
    if (!schema) continue;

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
      parsedStores[storeName]!.push(validatedObj);
    }
  }

  if (rawTotal > MAX_TOTAL_RECORDS) {
    fatalErrors.push(
      `Backup contains ${rawTotal} total records (exceeds ${MAX_TOTAL_RECORDS} limit).`,
    );
  }

  // Verify declared counts match actual array lengths in the ORIGINAL payload
  const declaredCounts = root.storeCounts as Record<string, unknown> | undefined;
  if (!declaredCounts || typeof declaredCounts !== 'object' || Array.isArray(declaredCounts)) {
    fatalErrors.push('Backup storeCounts metadata is missing.');
  } else {
    for (const storeName of expectedStoreNames) {
      if (declaredCounts[storeName] !== rawCounts[storeName]) {
        fatalErrors.push(
          `Count mismatch for "${storeName}": declared ${String(declaredCounts[storeName])}, found ${rawCounts[storeName]}.`,
        );
      }
    }
  }
  if (root.totalRecords !== rawTotal) {
    fatalErrors.push(
      `Total record count mismatch: declared ${String(root.totalRecords)}, found ${rawTotal}.`,
    );
  }

  // Build raw envelope for cryptographic hash check using the ORIGINAL parsed store arrays
  // BEFORE any Zod defaults or v1 → v2 migration runs!
  const originalDigest = String(integrityRaw?.digest ?? '');
  const rawEnvelopeForHash: BackupEnvelope = {
    format: root.format as typeof BACKUP_FORMAT_ID,
    formatVersion: root.formatVersion as typeof BACKUP_FORMAT_VERSION,
    appVersion: String(root.appVersion),
    schemaVersion: Number(root.schemaVersion),
    exportedAt: String(root.exportedAt),
    storeCounts: (declaredCounts as BackupStoreCounts) ?? rawCounts,
    totalRecords: Number(root.totalRecords),
    stores: Object.fromEntries(
      expectedStoreNames.map((name) => [name, (rawStores as Record<string, Record<string, unknown>[]>)[name]]),
    ) as BackupStoresData,
    integrity: {
      algorithm: BACKUP_INTEGRITY_ALGORITHM,
      canonicalization: BACKUP_CANONICALIZATION,
      digest: originalDigest,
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

  // Read existing local database (read-only) before v1 migration so collision-safe
  // legacy container IDs/codes check BOTH active and soft-deleted local universes.
  let existingStores = {} as BackupStoresData;
  let existingDbTotalRecords = 0;
  let databaseSnapshotDigest: string | null = null;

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
    try {
      databaseSnapshotDigest = await computeDatabaseSnapshotDigest(existingStores);
    } catch (err) {
      fatalErrors.push(
        err instanceof Error ? err.message : 'Unable to compute local database snapshot digest.',
      );
    }
  } else {
    warnings.push('IndexedDB is unavailable; local conflict preview could not be computed.');
  }

  // Run pure v1 → v2 migration STRICTLY AFTER raw SHA-256 verification & v1 validation pass.
  let storesTyped: BackupStoresData;
  let migratedFromSchemaVersion: number | null = null;
  let migratedUniverse: V1BackupMigrationResult['migratedUniverse'] = null;

  if (isV1Backup && integrityValid && fatalErrors.length === 0) {
    const migration = migrateBackupV1ToV2(
      parsedStores,
      originalDigest,
      existingStores.universes ?? [],
    );
    storesTyped = migration.stores;
    migratedFromSchemaVersion = LEGACY_ARCHIVE_SCHEMA_VERSION_V1;
    migratedUniverse = migration.migratedUniverse;
    warnings.push(...migration.warnings);

    // Re-validate migrated v2 records against v2 schemas as a final guard
    for (const storeName of ['universes', 'universeEntries', 'universeLinks'] as const) {
      const v2Schema = STORE_SCHEMAS[storeName];
      const rows = storesTyped[storeName];
      for (let i = 0; i < rows.length; i += 1) {
        const checked = v2Schema.safeParse(rows[i]);
        if (!checked.success) {
          const issue = checked.error.issues[0];
          fatalErrors.push(
            `Migrated ${storeName} record #${i + 1} failed v2 validation: ${issue?.message ?? 'invalid record.'}`,
          );
        } else {
          rows[i] = checked.data as Record<string, unknown>;
        }
      }
    }
  } else {
    storesTyped = Object.fromEntries(
      ALL_STORE_NAMES.map((name) => [name, parsedStores[name] ?? []]),
    ) as BackupStoresData;
  }

  const computedCounts = emptyStoreCounts();
  let computedTotal = 0;
  for (const storeName of ALL_STORE_NAMES) {
    computedCounts[storeName] = storesTyped[storeName].length;
    computedTotal += storesTyped[storeName].length;
  }

  const duplicateArchiveCodes = checkDuplicateArchiveCodes(storesTyped);
  if (duplicateArchiveCodes.length > 0) {
    fatalErrors.push(
      `${duplicateArchiveCodes.length} duplicate active archive ${duplicateArchiveCodes.length === 1 ? 'code' : 'codes'} found inside the backup. Resolve duplicate archive codes before importing.`,
    );
  }

  const relationshipIssues = checkRelationshipIntegrity(storesTyped);
  const activeMissingIssues = relationshipIssues.filter((i) => i.kind === 'missing' && !i.sourceDeleted);
  const activeTrashedIssues = relationshipIssues.filter((i) => i.kind === 'trashed' && !i.sourceDeleted);
  const activeSelfIssues = relationshipIssues.filter((i) => i.kind === 'self_reference' && !i.sourceDeleted);
  const activeCrossIssues = relationshipIssues.filter((i) => i.kind === 'cross_universe' && !i.sourceDeleted);
  const trashedOrphanIssues = relationshipIssues.filter((i) => i.kind === 'missing' && i.sourceDeleted);

  if (activeMissingIssues.length > 0) {
    fatalErrors.push(
      `${activeMissingIssues.length} active ${activeMissingIssues.length === 1 ? 'record references a missing ID' : 'records reference missing IDs'} inside the backup. Importing broken references is blocked until fixed or re-exported.`,
    );
  }
  if (activeTrashedIssues.length > 0) {
    fatalErrors.push(
      `${activeTrashedIssues.length} active ${activeTrashedIssues.length === 1 ? 'record references an item' : 'records reference items'} currently in Trash inside the backup. Restore or remove the trashed reference before importing.`,
    );
  }
  if (activeSelfIssues.length > 0) {
    fatalErrors.push(
      `${activeSelfIssues.length} invalid self-referencing ${activeSelfIssues.length === 1 ? 'relationship' : 'relationships'} found inside the backup.`,
    );
  }
  if (activeCrossIssues.length > 0) {
    fatalErrors.push(
      `${activeCrossIssues.length} invalid cross-universe ${activeCrossIssues.length === 1 ? 'relationship' : 'relationships'} found inside the backup.`,
    );
  }
  if (trashedOrphanIssues.length > 0) {
    warnings.push(
      `${trashedOrphanIssues.length} trashed ${trashedOrphanIssues.length === 1 ? 'record references a' : 'records reference'} missing IDs. Importing keeps them in Trash; restoring them later will remain blocked until resolved.`,
    );
  }

  const structuralIssues = checkUniverseStructuralIntegrity(storesTyped);
  if (structuralIssues.length > 0) {
    fatalErrors.push(
      `${structuralIssues.length} structural integrity ${structuralIssues.length === 1 ? 'issue' : 'issues'} detected inside the backup: ${structuralIssues[0].message}`,
    );
  }

  // Warn on trashed-vs-active/trashed archiveCode overlaps (never drop records)
  if (typeof indexedDB !== 'undefined') {
    let trashedCodeOverlapCount = 0;
    for (const storeName of ENTITY_STORE_NAMES) {
      const localCodes = new Set(
        (existingStores[storeName] ?? [])
          .map((r) => (typeof r.archiveCode === 'string' ? r.archiveCode.trim() : ''))
          .filter(Boolean),
      );
      const localIds = new Set((existingStores[storeName] ?? []).map((r) => String(r.id)));
      for (const incoming of storesTyped[storeName]) {
        if (typeof incoming.deletedAt !== 'string') continue;
        const code = typeof incoming.archiveCode === 'string' ? incoming.archiveCode.trim() : '';
        if (code && !localIds.has(String(incoming.id)) && localCodes.has(code)) {
          trashedCodeOverlapCount += 1;
        }
      }
    }
    if (trashedCodeOverlapCount > 0) {
      warnings.push(
        `${trashedCodeOverlapCount} trashed ${trashedCodeOverlapCount === 1 ? 'record shares' : 'records share'} an archive code with an existing local record; restoring from Trash will remain blocked until resolved.`,
      );
    }

    if (isV1Backup) {
      const localEntriesById = new Map(
        (existingStores.universeEntries ?? []).map((r) => [String(r.id), r]),
      );
      let v1OverwriteCount = 0;
      for (const incoming of storesTyped.universeEntries) {
        if (localEntriesById.has(String(incoming.id))) {
          v1OverwriteCount += 1;
        }
      }
      if (v1OverwriteCount > 0) {
        warnings.push(
          `${v1OverwriteCount} legacy v1 Universe Bible ${v1OverwriteCount === 1 ? 'entry matches' : 'entries match'} an existing local record by ID. "Merge — Overwrite" would reset canonStatus to Provisional (preserving the local version in Revisions first).`,
        );
      }
    }
  }

  const blockedByMode = emptyBlockedByMode();
  const baseValid = fatalErrors.length === 0 && integrityValid;
  if (!baseValid) {
    const reasons = fatalErrors.length > 0 ? fatalErrors : ['Backup integrity verification failed.'];
    blockedByMode.merge_preserve.push(...reasons);
    blockedByMode.merge_overwrite.push(...reasons);
    blockedByMode.replace_all.push(...reasons);
  } else if (typeof indexedDB !== 'undefined') {
    const modes: ImportMode[] = ['merge_preserve', 'merge_overwrite', 'replace_all'];
    for (const candidateMode of modes) {
      const candidateStores = simulateCandidateEntityStores(existingStores, storesTyped, candidateMode);
      const dupIssues = checkDuplicateArchiveCodes(candidateStores);
      if (dupIssues.length > 0) {
        blockedByMode[candidateMode].push(
          `${dupIssues.length} duplicate active archive ${dupIssues.length === 1 ? 'code' : 'codes'} would result in ${candidateMode}: ${dupIssues[0].message}`,
        );
      }
      const postRelIssues = checkRelationshipIntegrity(candidateStores).filter((i) => !i.sourceDeleted);
      const postMissing = postRelIssues.filter((i) => i.kind === 'missing');
      const postTrashed = postRelIssues.filter((i) => i.kind === 'trashed');
      const postSelf = postRelIssues.filter((i) => i.kind === 'self_reference');
      const postCross = postRelIssues.filter((i) => i.kind === 'cross_universe');
      if (postMissing.length > 0) {
        blockedByMode[candidateMode].push(
          `${postMissing.length} active ${postMissing.length === 1 ? 'record would reference a missing ID' : 'records would reference missing IDs'} in ${candidateMode}: ${postMissing[0].message}`,
        );
      }
      if (postTrashed.length > 0) {
        blockedByMode[candidateMode].push(
          `${postTrashed.length} active ${postTrashed.length === 1 ? 'record would reference a trashed item' : 'records would reference trashed items'} in ${candidateMode}: ${postTrashed[0].message}`,
        );
      }
      if (postSelf.length > 0) {
        blockedByMode[candidateMode].push(
          `${postSelf.length} invalid self-reference(s) would result in ${candidateMode}: ${postSelf[0].message}`,
        );
      }
      if (postCross.length > 0) {
        blockedByMode[candidateMode].push(
          `${postCross.length} cross-universe integrity ${postCross.length === 1 ? 'violation' : 'violations'} would result in ${candidateMode}: ${postCross[0].message}`,
        );
      }
      const postStruct = checkUniverseStructuralIntegrity(candidateStores);
      if (postStruct.length > 0) {
        blockedByMode[candidateMode].push(
          `${postStruct.length} structural integrity ${postStruct.length === 1 ? 'violation' : 'violations'} would result in ${candidateMode}: ${postStruct[0].message}`,
        );
      }
    }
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

  const anyModeAllowed =
    blockedByMode.merge_preserve.length === 0 ||
    blockedByMode.merge_overwrite.length === 0 ||
    blockedByMode.replace_all.length === 0;

  let validatedEnvelope: BackupEnvelope;
  if (isV1Backup && integrityValid && fatalErrors.length === 0) {
    validatedEnvelope = await createBackupEnvelope(storesTyped, {
      exportedAt: String(root.exportedAt),
      appVersion: String(root.appVersion),
      schemaVersion: ARCHIVE_SCHEMA_VERSION,
    });
  } else {
    validatedEnvelope = {
      ...rawEnvelopeForHash,
      stores: storesTyped,
      storeCounts: computedCounts,
      totalRecords: computedTotal,
    };
  }

  return {
    canImport: baseValid && anyModeAllowed,
    blockedByMode,
    databaseSnapshotDigest,
    fileName,
    fileBytes,
    envelope: validatedEnvelope,
    exportedAt: validatedEnvelope.exportedAt,
    appVersion: validatedEnvelope.appVersion,
    schemaVersion: validatedEnvelope.schemaVersion,
    migratedFromSchemaVersion,
    originalDigest: originalDigest || null,
    migratedUniverse,
    formatVersion: validatedEnvelope.formatVersion,
    integrityValid,
    storeCounts: computedCounts,
    totalRecords: computedTotal,
    invalidRecords,
    fatalErrors,
    warnings,
    relationshipIssues,
    structuralIssues,
    duplicateArchiveCodes,
    conflicts,
    newRecordsCount,
    identicalRecordsCount,
    conflictRecordsCount,
    existingDbTotalRecords,
  };
}

/**
 * Executes a validated backup import inside a SINGLE atomic Dexie read-write
 * transaction spanning all 14 stores.
 *
 * Guarantees:
 * - Never runs if preview.canImport is false, mode is blocked, or confirmation is missing.
 * - Rejects stale previews if the local database changed after validation.
 * - For `replace_all`, independently enforces rollback preparation, valid SHA-256 digest,
 *   matching DB snapshot digest, download handoff timestamp, AND separate user acknowledgement.
 * - Validates duplicate active `archiveCode`s and active relationships inside the transaction
 *   for ALL modes before writing.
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
    rollbackPrepared?: RollbackPreparation | null;
    rollbackSavedAcknowledged?: boolean;
    database?: TiaStudioDatabase;
    /** Test-only hook to simulate a mid-transaction failure and verify rollback. */
    _injectErrorAfterWrites?: number;
  },
): Promise<BackupImportResult> {
  if (!preview.canImport || !preview.envelope) {
    throw new Error('Cannot import an invalid or unverified backup file.');
  }
  const modeBlockers = preview.blockedByMode?.[mode] ?? [];
  if (modeBlockers.length > 0) {
    throw new Error(`Import blocked for mode "${mode}": ${modeBlockers[0]}`);
  }
  if (!options.confirmed) {
    throw new Error('Explicit user confirmation is required before importing.');
  }
  if (mode === 'replace_all') {
    if (!options.destructiveConfirmed) {
      throw new Error('Destructive full replacement requires explicit confirmation.');
    }
    const rb = options.rollbackPrepared;
    if (
      !rb ||
      !rb.fileName.trim() ||
      !SHA256_HEX_RE.test(rb.digest) ||
      !SHA256_HEX_RE.test(rb.databaseSnapshotDigest) ||
      !Number.isFinite(Date.parse(rb.downloadInitiatedAt))
    ) {
      throw new Error(
        'Destructive full replacement is blocked until a valid rollback backup download has been initiated.',
      );
    }
    if (!options.rollbackSavedAcknowledged) {
      throw new Error(
        'Destructive full replacement is blocked until you acknowledge saving the rollback backup file.',
      );
    }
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
        // Read full live DB snapshot inside the transaction for stale-preview & invariant checks
        const liveEntries = await Promise.all(
          ALL_STORE_NAMES.map(async (storeName) => {
            const rows = (await database.table(storeName).toArray()) as Record<string, unknown>[];
            return [storeName, rows] as const;
          }),
        );
        const liveStores = {} as BackupStoresData;
        for (const [storeName, rows] of liveEntries) {
          liveStores[storeName] = rows;
        }

        const liveDbDigest = await computeDatabaseSnapshotDigest(liveStores);
        if (
          preview.databaseSnapshotDigest !== null &&
          preview.databaseSnapshotDigest !== liveDbDigest
        ) {
          throw new Error(
            'The local database changed after this backup was previewed. Re-run validation and preview before importing.',
          );
        }
        if (
          mode === 'replace_all' &&
          options.rollbackPrepared &&
          options.rollbackPrepared.databaseSnapshotDigest !== liveDbDigest
        ) {
          throw new Error(
            'The local database changed after the rollback backup was generated. Download a fresh rollback backup before replacing.',
          );
        }

        // Enforce duplicate active archiveCode & active relationship invariants on candidate result
        const candidateEntityStores = simulateCandidateEntityStores(
          liveStores,
          envelope.stores,
          mode,
        );
        const dupArchiveIssues = checkDuplicateArchiveCodes(candidateEntityStores);
        if (dupArchiveIssues.length > 0) {
          throw new Error(
            `Import aborted to prevent duplicate archive codes: ${dupArchiveIssues[0].message}`,
          );
        }
        const activeRelIssues = checkRelationshipIntegrity(candidateEntityStores).filter(
          (i) => !i.sourceDeleted,
        );
        if (activeRelIssues.length > 0) {
          throw new Error(
            `Import aborted to prevent broken references: ${activeRelIssues[0].message}`,
          );
        }
        const structuralIssues = checkUniverseStructuralIntegrity(candidateEntityStores);
        if (structuralIssues.length > 0) {
          throw new Error(
            `Import aborted to prevent structural integrity violations: ${structuralIssues[0].message}`,
          );
        }

        const existingRevisions = liveStores.revisions;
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

        // 1. Entity stores (reuse consistent liveStores snapshot read at start of tx)
        for (const storeName of ENTITY_STORE_NAMES) {
          const table = database.table(storeName);
          const incomingRows = envelope.stores[storeName];
          const existingRows = liveStores[storeName];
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

        // 3. Activity store (reuse liveStores.activity read at start of tx)
        const existingActivity = liveStores.activity;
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
