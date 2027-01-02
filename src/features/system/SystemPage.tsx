import { useRef, useState, type ChangeEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  FolderArchive,
  History,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { ErrorState, LoadingState } from '@/components/StateViews';
import { DRIVE_STANDARD_FOLDERS } from '@/integrations/drive';
import {
  executeBackupImport,
  exportBackupEnvelope,
  recordBackupDownloadInitiated,
  STORE_DISPLAY_LABELS,
  triggerJsonDownload,
  validateAndPreviewBackup,
  type BackupImportPreview,
  type BackupImportResult,
  type ImportMode,
  type RollbackPreparation,
} from '@/storage/backupService';
import { ALL_STORE_NAMES } from '@/storage/entityRegistry';
import {
  dexieStorageAdapter,
  formatBytes,
  useStudioOverview,
} from '@/storage/repository';

const IMPORT_MODES: Array<{
  id: ImportMode;
  title: string;
  description: string;
  destructive?: boolean;
}> = [
  {
    id: 'merge_preserve',
    title: 'Merge — Preserve Existing (Default)',
    description:
      'Adds only new record IDs. Skips existing records and leaves your current data untouched.',
  },
  {
    id: 'merge_overwrite',
    title: 'Merge — Update Conflicts',
    description:
      'Adds new IDs and updates conflicting records after saving a revision snapshot of each local record first.',
  },
  {
    id: 'replace_all',
    title: 'Replace All Data (Destructive)',
    description:
      'Requires initiating a rollback backup download and separately acknowledging you verified it saved before replacing entity stores. Local revision history is preserved.',
    destructive: true,
  },
];

function formatDateTime(iso: string | null): string {
  if (!iso) return 'None — no download initiated';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function SystemPage() {
  const overview = useStudioOverview();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [persistBusy, setPersistBusy] = useState(false);
  const [persistFeedback, setPersistFeedback] = useState<string | null>(null);

  const [exportBusy, setExportBusy] = useState(false);
  const [exportProgress, setExportProgress] = useState<string | null>(null);
  const [exportSuccess, setExportSuccess] = useState<string | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);

  const [validating, setValidating] = useState(false);
  const [preview, setPreview] = useState<BackupImportPreview | null>(null);
  const [importMode, setImportMode] = useState<ImportMode>('merge_preserve');
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [importBusy, setImportBusy] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<BackupImportResult | null>(null);

  // Separate two-step safeguard state for destructive replace_all
  const [rollbackPrepared, setRollbackPrepared] = useState<RollbackPreparation | null>(null);
  const [rollbackDialogError, setRollbackDialogError] = useState<string | null>(null);
  const [replaceEntityAck, setReplaceEntityAck] = useState(false);

  const resetReplaceSafeguards = () => {
    setRollbackPrepared(null);
    setRollbackDialogError(null);
    setReplaceEntityAck(false);
  };

  const handlePersist = async () => {
    setPersistBusy(true);
    setPersistFeedback(null);
    const result = await dexieStorageAdapter.requestPersistence();
    setPersistBusy(false);

    if (result === true) {
      setPersistFeedback('Persistent storage granted by your browser.');
      overview.retry();
    } else if (result === false) {
      setPersistFeedback(
        'Your browser kept standard storage eviction rules. Exporting regular JSON backups to Google Drive is the safest protection.',
      );
    } else {
      setPersistFeedback(
        'This browser does not expose the Persistent Storage API. Use manual JSON backups regularly.',
      );
    }
  };

  const handleExport = async () => {
    if (exportBusy || importBusy) return;
    setExportBusy(true);
    setExportError(null);
    setExportSuccess(null);
    setExportProgress('Preparing backup…');

    try {
      const exported = await exportBackupEnvelope(undefined, {
        onProgress: setExportProgress,
      });

      setExportProgress('Handing backup file to your browser…');
      const handoff = triggerJsonDownload(exported.json, exported.fileName);

      // Record download initiation ONLY after browser download handoff succeeded
      await recordBackupDownloadInitiated({
        initiatedAt: handoff.initiatedAt,
        totalRecords: exported.envelope.totalRecords,
      });

      setExportSuccess(
        `Download handed off to your browser for ${handoff.fileName} (${exported.envelope.totalRecords} ${exported.envelope.totalRecords === 1 ? 'record' : 'records'}, ${formatBytes(handoff.byteLength)}, SHA-256 verified). This app cannot confirm the file finished saving — check your Downloads folder and copy it to Google Drive under /THE_IMPOSSIBLE_ARCHIVE/00_BACKUPS/.`,
      );
      setExportProgress(null);
      overview.retry();
    } catch (err) {
      setExportProgress(null);
      setExportError(err instanceof Error ? err.message : 'Backup export failed.');
    } finally {
      setExportBusy(false);
    }
  };

  const handleFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setValidating(true);
    setPreview(null);
    setImportResult(null);
    setImportError(null);
    setImportMode('merge_preserve');
    resetReplaceSafeguards();

    try {
      const text = await file.text();
      const result = await validateAndPreviewBackup(text, file.name, undefined, {
        byteLength: file.size,
      });
      setPreview(result);
    } catch (err) {
      setImportError(err instanceof Error ? err.message : 'Unable to read the selected file.');
    } finally {
      setValidating(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleClearPreview = () => {
    setPreview(null);
    setImportError(null);
    setImportMode('merge_preserve');
    resetReplaceSafeguards();
  };

  const handleInitiateRollbackDownload = async () => {
    if (!preview || importBusy) return;
    setImportBusy(true);
    setRollbackDialogError(null);
    setImportError(null);

    try {
      const rollback = await exportBackupEnvelope();
      const rollbackName = rollback.fileName.replace(
        'TIA-Studio-Backup-',
        'TIA-Studio-PreReplace-Rollback-',
      );
      const handoff = triggerJsonDownload(rollback.json, rollbackName);

      // Keep DB untouched during rollback preparation so preview.databaseSnapshotDigest stays valid
      setRollbackPrepared({
        fileName: handoff.fileName,
        byteLength: handoff.byteLength,
        exportedAt: rollback.envelope.exportedAt,
        digest: rollback.envelope.integrity.digest,
        databaseSnapshotDigest: rollback.databaseSnapshotDigest,
        totalRecords: rollback.envelope.totalRecords,
        downloadInitiatedAt: handoff.initiatedAt,
      });
      setReplaceEntityAck(false);
    } catch (err) {
      setRollbackPrepared(null);
      setRollbackDialogError(
        err instanceof Error
          ? `${err.message} Full replacement remains blocked.`
          : 'Rollback backup download handoff failed. Full replacement remains blocked.',
      );
    } finally {
      setImportBusy(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!preview || !preview.canImport || importBusy) return;
    if ((preview.blockedByMode[importMode] ?? []).length > 0) return;

    if (importMode === 'replace_all') {
      if (!rollbackPrepared) {
        await handleInitiateRollbackDownload();
        return;
      }
      if (!replaceEntityAck) {
        setRollbackDialogError('Confirm both acknowledgement boxes before executing replacement.');
        return;
      }
    }

    setImportBusy(true);
    setImportError(null);
    setRollbackDialogError(null);

    try {
      const result = await executeBackupImport(preview, importMode, {
        confirmed: true,
        destructiveConfirmed: importMode === 'replace_all',
        rollbackPrepared: importMode === 'replace_all' ? rollbackPrepared : null,
        rollbackSavedAcknowledged: importMode === 'replace_all',
      });
      setImportResult(result);
      setPreview(null);
      setConfirmOpen(false);
      resetReplaceSafeguards();
      overview.retry();
    } catch (err) {
      setImportError(
        err instanceof Error
          ? err.message
          : 'Import failed. No partial changes were committed.',
      );
      setConfirmOpen(false);
      resetReplaceSafeguards();
    } finally {
      setImportBusy(false);
    }
  };

  const selectedModeBlockers = preview ? (preview.blockedByMode[importMode] ?? []) : [];
  const selectedModeAllowed = !!preview && preview.canImport && selectedModeBlockers.length === 0;

  const totalEntityRecords = overview.data
    ? overview.data.counts.ideas +
      overview.data.counts.universes +
      overview.data.counts.universeEntries +
      overview.data.counts.universeLinks +
      overview.data.counts.characters +
      overview.data.counts.scripts +
      overview.data.counts.episodes +
      overview.data.counts.assets +
      overview.data.counts.prompts +
      overview.data.counts.publishingRecords +
      overview.data.counts.analyticsRecords
    : 0;

  const lastBackupAt = overview.data?.health.meta?.lastBackupAt ?? null;
  const daysSinceBackup = lastBackupAt
    ? Math.floor((Date.now() - Date.parse(lastBackupAt)) / (1000 * 60 * 60 * 24))
    : null;
  const needsBackupReminder =
    totalEntityRecords > 0 && (lastBackupAt === null || (daysSinceBackup !== null && daysSinceBackup >= 7));

  const perStoreCounts = overview.data
    ? {
        ideas: overview.data.counts.ideas,
        universes: overview.data.counts.universes,
        universeEntries: overview.data.counts.universeEntries,
        universeLinks: overview.data.counts.universeLinks,
        characters: overview.data.counts.characters,
        scripts: overview.data.counts.scripts,
        episodes: overview.data.counts.episodes,
        assets: overview.data.counts.assets,
        prompts: overview.data.counts.prompts,
        publishingRecords: overview.data.counts.publishingRecords,
        analyticsRecords: overview.data.counts.analyticsRecords,
        revisions: overview.data.counts.revisions,
        activity: overview.data.counts.activity,
        studioMeta: overview.data.health.meta ? 1 : 0,
      }
    : null;

  return (
    <div className="stack-lg">
      <header className="page-header">
        <div className="page-header__top">
          <span className="eyebrow">SYS-01 · Data Safety</span>
          <span className="badge badge--brass">Stage 2 · Active</span>
        </div>
        <h1 className="display-title">Data, Backups &amp; Recovery</h1>
        <p className="page-header__desc">
          Export SHA-256 verified JSON backups, validate and preview imports before changing any
          data, inspect revision history, and recover deleted records from Trash.
        </p>
      </header>

      {overview.status === 'loading' ? (
        <LoadingState label="Inspecting local database & safety status…" rows={3} />
      ) : null}

      {overview.status === 'error' ? (
        <ErrorState
          title="Storage diagnostics unavailable"
          message={overview.error ?? 'Unknown error.'}
          onRetry={overview.retry}
        />
      ) : null}

      {overview.status === 'ready' && overview.data ? (
        <>
          {/* Clear Local vs Downloaded vs Cloud Distinction */}
          <section className="notice-banner" role="note" aria-label="Local-only storage warning">
            <ShieldCheck size={18} className="notice-banner__icon" aria-hidden="true" />
            <div className="stack-sm" style={{ gap: '4px' }}>
              <span className="entry-row__title">Local browser data is not cloud-synchronised</span>
              <p className="body-muted">
                <strong>Local data:</strong> Stored only in this browser&apos;s IndexedDB.{' '}
                <strong>Downloaded backups:</strong> Manual JSON files you save to your device or
                Google Drive. <strong>Cloud sync:</strong> None active.
              </p>
            </div>
          </section>

          {needsBackupReminder ? (
            <section className="notice-banner" role="status" aria-label="Backup reminder">
              <AlertTriangle size={18} className="notice-banner__icon" aria-hidden="true" />
              <div className="stack-sm" style={{ gap: '2px' }}>
                <span className="entry-row__title">Backup recommended</span>
                <p className="body-muted">
                  {lastBackupAt === null
                    ? `You have ${totalEntityRecords} active ${totalEntityRecords === 1 ? 'record' : 'records'} with no exported backup yet.`
                    : `Your last exported backup was ${daysSinceBackup} days ago. Export a fresh copy to Google Drive.`}
                </p>
              </div>
            </section>
          ) : null}

          {/* Quick Links to Revisions & Trash */}
          <nav className="safety-nav-grid" aria-label="Recovery tools">
            <Link id="link-system-revisions" to="/system/revisions" className="safety-nav-card">
              <span className="drawer-link__icon">
                <History size={18} strokeWidth={1.65} aria-hidden="true" />
              </span>
              <span className="entry-row__body">
                <span className="entry-row__title">Revision History</span>
                <span className="entry-row__sub">
                  {overview.data.counts.revisions}{' '}
                  {overview.data.counts.revisions === 1 ? 'snapshot' : 'snapshots'} stored
                </span>
              </span>
              <ArrowRight size={16} color="#737B83" aria-hidden="true" />
            </Link>

            <Link id="link-system-trash" to="/system/trash" className="safety-nav-card">
              <span className="drawer-link__icon">
                <Trash2 size={18} strokeWidth={1.65} aria-hidden="true" />
              </span>
              <span className="entry-row__body">
                <span className="entry-row__title">Trash &amp; Recovery</span>
                <span className="entry-row__sub">
                  {overview.data.counts.trashedRecords}{' '}
                  {overview.data.counts.trashedRecords === 1 ? 'deleted item' : 'deleted items'}
                </span>
              </span>
              <ArrowRight size={16} color="#737B83" aria-hidden="true" />
            </Link>
          </nav>

          {/* Complete JSON Export Panel */}
          <section className="panel stack-md" aria-labelledby="backup-export-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="backup-export-heading" className="section-heading">
                Export Complete Backup
              </h2>
              <span className="badge badge--brass">SHA-256 · v1</span>
            </div>
            <p className="body-muted">
              Exports all {ALL_STORE_NAMES.length} local stores into a single deterministic,
              versioned JSON file with a cryptographic SHA-256 integrity hash. Nothing leaves your
              device.
            </p>

            {perStoreCounts ? (
              <div className="store-count-grid" aria-label="Active records per store">
                {ALL_STORE_NAMES.map((storeName) => (
                  <div key={storeName} className="store-count-cell">
                    <span className="store-count-cell__name">
                      {STORE_DISPLAY_LABELS[storeName]}
                    </span>
                    <span className="store-count-cell__val">
                      {perStoreCounts[storeName]}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="kv-row">
              <span className="kv-row__key">Last Backup Download Initiated</span>
              <span className="kv-row__val">{formatDateTime(lastBackupAt)}</span>
            </div>

            {exportProgress ? (
              <p className="body-muted" role="status" aria-live="polite">
                {exportProgress}
              </p>
            ) : null}

            {exportSuccess ? (
              <div className="notice-banner notice-banner--ok" role="status" aria-live="polite">
                <CheckCircle2 size={16} className="notice-banner__icon" aria-hidden="true" />
                <p className="body-muted" style={{ color: '#E7E0D3' }}>
                  {exportSuccess}
                </p>
              </div>
            ) : null}

            {exportError ? (
              <div className="notice-banner notice-banner--error" role="alert">
                <AlertTriangle size={16} className="notice-banner__icon" aria-hidden="true" />
                <p className="body-muted" style={{ color: '#E7E0D3' }}>
                  {exportError}
                </p>
              </div>
            ) : null}

            <button
              id="btn-export-backup"
              type="button"
              className="btn btn--primary btn--full"
              onClick={handleExport}
              disabled={exportBusy || importBusy}
            >
              <Download size={16} aria-hidden="true" />
              {exportBusy ? 'Exporting backup…' : 'Download JSON backup'}
            </button>
          </section>

          {/* Safe JSON Import Panel (Strict 7-Step Flow) */}
          <section className="panel stack-md" aria-labelledby="backup-import-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="backup-import-heading" className="section-heading">
                Import Backup Safely
              </h2>
              <span className="section-header__meta">VALIDATE FIRST</span>
            </div>
            <p className="body-muted">
              Selecting a file never modifies your database. Every backup is validated, hashed, and
              previewed for conflicts and broken references before you confirm.
            </p>

            <label className="file-picker">
              <Upload size={17} aria-hidden="true" />
              <span>{validating ? 'Validating backup file…' : 'Select backup JSON file'}</span>
              <input
                ref={fileInputRef}
                id="input-backup-file"
                type="file"
                accept=".json,application/json"
                onChange={handleFileChange}
                disabled={validating || importBusy || exportBusy}
              />
            </label>

            {importError ? (
              <div className="notice-banner notice-banner--error" role="alert">
                <AlertTriangle size={16} className="notice-banner__icon" aria-hidden="true" />
                <p className="body-muted" style={{ color: '#E7E0D3' }}>
                  {importError}
                </p>
              </div>
            ) : null}

            {importResult ? (
              <div className="panel panel--elevated stack-sm" role="status" aria-live="polite">
                <div className="cluster" style={{ justifyContent: 'space-between' }}>
                  <span className="eyebrow">Import Complete</span>
                  <span className="badge badge--ok">Success</span>
                </div>
                <div>
                  <div className="kv-row">
                    <span className="kv-row__key">Mode</span>
                    <span className="kv-row__val">{importResult.mode}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">Added</span>
                    <span className="kv-row__val">{importResult.added}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">Updated</span>
                    <span className="kv-row__val">{importResult.updated}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">Skipped</span>
                    <span className="kv-row__val">{importResult.skipped}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">Conflicts Seen</span>
                    <span className="kv-row__val">{importResult.conflicts}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">Existing Revisions Preserved</span>
                    <span className="kv-row__val">{importResult.revisionsPreserved}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">Pre-Update Snapshots Saved</span>
                    <span className="kv-row__val">{importResult.preUpdateSnapshotsCreated}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">Total DB Records</span>
                    <span className="kv-row__val">{importResult.finalDatabaseTotalRecords}</span>
                  </div>
                </div>
              </div>
            ) : null}

            {preview ? (
              <div
                id="backup-import-preview"
                className="panel panel--elevated stack-md"
                aria-label="Backup import preview"
              >
                <div className="cluster" style={{ justifyContent: 'space-between' }}>
                  <span className="eyebrow">Import Preview</span>
                  <span
                    className={`badge ${preview.canImport ? 'badge--ok' : 'badge--error'}`}
                  >
                    {preview.canImport ? 'Valid · Ready' : 'Blocked · Invalid'}
                  </span>
                </div>

                <div>
                  <div className="kv-row">
                    <span className="kv-row__key">File</span>
                    <span className="kv-row__val break-anywhere">{preview.fileName}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">Exported At</span>
                    <span className="kv-row__val">{formatDateTime(preview.exportedAt)}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">App / Schema</span>
                    <span className="kv-row__val">
                      {preview.appVersion ?? '—'} · v{preview.schemaVersion ?? '—'}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">Integrity (SHA-256)</span>
                    <span className="kv-row__val">
                      {preview.integrityValid ? 'Verified' : 'Failed'}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">Total Records</span>
                    <span className="kv-row__val">{preview.totalRecords}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">New / Identical / Conflicts</span>
                    <span className="kv-row__val">
                      {preview.newRecordsCount} / {preview.identicalRecordsCount} /{' '}
                      {preview.conflictRecordsCount}
                    </span>
                  </div>
                </div>

                {preview.storeCounts ? (
                  <div className="store-count-grid">
                    {ALL_STORE_NAMES.map((storeName) => (
                      <div key={storeName} className="store-count-cell">
                        <span className="store-count-cell__name">
                          {STORE_DISPLAY_LABELS[storeName]}
                        </span>
                        <span className="store-count-cell__val">
                          {preview.storeCounts?.[storeName] ?? 0}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null}

                {preview.fatalErrors.length > 0 ? (
                  <div className="stack-sm">
                    <span className="meta-label" style={{ color: '#b36b5e' }}>
                      Blocking Errors ({preview.fatalErrors.length})
                    </span>
                    <ul className="issue-list issue-list--error">
                      {preview.fatalErrors.map((err, idx) => (
                        <li key={idx}>{err}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {preview.invalidRecords.length > 0 ? (
                  <div className="stack-sm">
                    <span className="meta-label" style={{ color: '#b36b5e' }}>
                      Invalid Records (showing up to 8 of {preview.invalidRecords.length})
                    </span>
                    <ul className="issue-list issue-list--error">
                      {preview.invalidRecords.slice(0, 8).map((rec, idx) => (
                        <li key={idx}>
                          <strong>
                            {rec.store} [{rec.recordId}]:
                          </strong>{' '}
                          {rec.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {preview.duplicateArchiveCodes.length > 0 ? (
                  <div className="stack-sm">
                    <span className="meta-label" style={{ color: '#b36b5e' }}>
                      Duplicate Archive Codes ({preview.duplicateArchiveCodes.length})
                    </span>
                    <ul className="issue-list issue-list--error">
                      {preview.duplicateArchiveCodes.slice(0, 6).map((dup, idx) => (
                        <li key={idx}>{dup.message}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {preview.warnings.length > 0 ? (
                  <div className="stack-sm">
                    <span className="meta-label">Warnings ({preview.warnings.length})</span>
                    <ul className="issue-list issue-list--warn">
                      {preview.warnings.map((warn, idx) => (
                        <li key={idx}>{warn}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {preview.relationshipIssues.length > 0 ? (() => {
                  const blockingRel = preview.relationshipIssues.filter((i) => !i.sourceDeleted);
                  const trashedRel = preview.relationshipIssues.filter((i) => i.sourceDeleted);
                  return (
                    <>
                      {blockingRel.length > 0 ? (
                        <div className="stack-sm">
                          <span className="meta-label" style={{ color: '#b36b5e' }}>
                            Blocking Relationship Errors (showing up to 6 of {blockingRel.length})
                          </span>
                          <ul className="issue-list issue-list--error">
                            {blockingRel.slice(0, 6).map((issue, idx) => (
                              <li key={idx}>{issue.message}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {trashedRel.length > 0 ? (
                        <div className="stack-sm">
                          <span className="meta-label">
                            Trashed Record Reference Notes (showing up to 4 of {trashedRel.length})
                          </span>
                          <ul className="issue-list issue-list--warn">
                            {trashedRel.slice(0, 4).map((issue, idx) => (
                              <li key={idx}>{issue.message}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                    </>
                  );
                })() : null}

                {preview.canImport ? (
                  <div className="stack-sm">
                    <span className="meta-label">Import Mode</span>
                    <div className="mode-list" role="radiogroup" aria-label="Import mode">
                      {IMPORT_MODES.map((mode) => {
                        const modeBlockers = preview.blockedByMode[mode.id] ?? [];
                        const isBlocked = modeBlockers.length > 0;
                        return (
                          <label
                            key={mode.id}
                            className={`radio-card${importMode === mode.id ? ' radio-card--active' : ''}${mode.destructive ? ' radio-card--danger' : ''}`}
                            style={isBlocked ? { opacity: 0.72 } : undefined}
                          >
                            <input
                              type="radio"
                              name="import-mode"
                              value={mode.id}
                              checked={importMode === mode.id}
                              onChange={() => {
                                setImportMode(mode.id);
                                resetReplaceSafeguards();
                              }}
                            />
                            <span className="entry-row__body">
                              <span className="entry-row__title">
                                {mode.title}
                                {isBlocked ? ' — Blocked' : ''}
                              </span>
                              <span className="entry-row__sub">{mode.description}</span>
                              {isBlocked ? (
                                <span
                                  className="entry-row__sub"
                                  style={{ color: '#b36b5e', marginTop: '4px', display: 'block' }}
                                >
                                  {modeBlockers[0]}
                                </span>
                              ) : null}
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                {preview.canImport && selectedModeBlockers.length > 0 ? (
                  <div className="notice-banner notice-banner--error" role="alert">
                    <AlertTriangle size={16} className="notice-banner__icon" aria-hidden="true" />
                    <p className="body-muted" style={{ color: '#E7E0D3' }}>
                      {selectedModeBlockers[0]}
                    </p>
                  </div>
                ) : null}

                <div className="card-actions">
                  <button
                    type="button"
                    className="btn btn--ghost"
                    onClick={handleClearPreview}
                    disabled={importBusy}
                  >
                    Cancel
                  </button>
                  {preview.canImport ? (
                    <button
                      id="btn-open-import-confirm"
                      type="button"
                      className={`btn ${importMode === 'replace_all' ? 'btn--danger' : 'btn--primary'}`}
                      onClick={() => {
                        resetReplaceSafeguards();
                        setConfirmOpen(true);
                      }}
                      disabled={importBusy || !selectedModeAllowed}
                    >
                      Continue to confirmation
                    </button>
                  ) : null}
                </div>
              </div>
            ) : null}
          </section>

          {/* Storage Health & Persistence Panel */}
          <section className="panel stack-md" aria-labelledby="db-health-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="db-health-heading" className="section-heading">
                Storage Health
              </h2>
              <span className="badge badge--ok">
                {overview.data.health.available ? 'Local · Ready' : 'Unavailable'}
              </span>
            </div>

            <div>
              <div className="kv-row">
                <span className="kv-row__key">Database Name</span>
                <span className="kv-row__val">{overview.data.health.databaseName}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Schema Version</span>
                <span className="kv-row__val">v{overview.data.health.schemaVersion}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Usage (Estimate)</span>
                <span className="kv-row__val">
                  {formatBytes(overview.data.health.usageBytes)}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Quota (Estimate)</span>
                <span className="kv-row__val">
                  {formatBytes(overview.data.health.quotaBytes)}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Persistent Storage</span>
                <span className="kv-row__val">
                  {overview.data.health.persisted === true
                    ? 'Granted'
                    : overview.data.health.persisted === false
                      ? 'Standard eviction policy'
                      : 'Unsupported'}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Active Module Records</span>
                <span className="kv-row__val">{totalEntityRecords}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Revisions Stored</span>
                <span className="kv-row__val">{overview.data.counts.revisions}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Trash Records</span>
                <span className="kv-row__val">{overview.data.counts.trashedRecords}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Last Backup Validation</span>
                <span className="kv-row__val">
                  {preview
                    ? preview.integrityValid
                      ? 'Valid SHA-256'
                      : 'Failed'
                    : 'No file checked yet'}
                </span>
              </div>
            </div>

            {overview.data.health.persisted !== true ? (
              <p className="body-muted">
                When persistence is not granted, Android Chrome may clear local storage under
                device storage pressure. Exported JSON backups in Google Drive remain safe.
              </p>
            ) : null}

            {persistFeedback ? (
              <p className="body-muted" role="status" aria-live="polite">
                {persistFeedback}
              </p>
            ) : null}

            <button
              id="system-request-persist-btn"
              type="button"
              className="btn btn--secondary btn--full"
              onClick={handlePersist}
              disabled={persistBusy || overview.data.health.persisted === true}
            >
              <ShieldCheck size={16} aria-hidden="true" />
              {overview.data.health.persisted === true
                ? 'Persistent storage already granted'
                : persistBusy
                  ? 'Requesting…'
                  : 'Request persistent storage'}
            </button>
          </section>

          {/* Drive Phase A Reference */}
          <section className="panel stack-md" aria-labelledby="drive-convention-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="drive-convention-heading" className="section-heading">
                Google Drive Folder Convention
              </h2>
              <span className="section-header__meta">PHASE A · NO OAUTH</span>
            </div>
            <p className="body-muted">
              Manual folder structure for your 15 TB Google Drive (no automatic cloud sync is
              configured):
            </p>
            <ul className="entry-list">
              {DRIVE_STANDARD_FOLDERS.map((folder) => (
                <li key={folder.key} className="entry-row">
                  <FolderArchive size={16} color="#B08A55" aria-hidden="true" />
                  <div className="entry-row__body">
                    <span
                      className="font-mono break-anywhere"
                      style={{ fontSize: '0.75rem', color: '#E7E0D3' }}
                    >
                      {folder.path}
                    </span>
                    <span className="entry-row__sub">{folder.purpose}</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        </>
      ) : null}

      <ConfirmDialog
        open={confirmOpen && !!preview}
        title={
          importMode === 'replace_all'
            ? rollbackPrepared
              ? 'Step 2 of 2: Acknowledge rollback & replace'
              : 'Step 1 of 2: Download rollback backup first'
            : importMode === 'merge_overwrite'
              ? 'Merge and update conflicting records?'
              : 'Import backup (preserve existing)?'
        }
        description={
          importMode === 'replace_all'
            ? rollbackPrepared
              ? 'Your browser accepted the rollback download handoff, but this app cannot confirm the file finished saving. Verify the file in your Downloads folder before executing full replacement.'
              : 'Full replacement cannot proceed until you initiate a rollback backup download and separately acknowledge that you verified it saved.'
            : importMode === 'merge_overwrite'
              ? `Will add ${preview?.newRecordsCount ?? 0} new records and update ${preview?.conflictRecordsCount ?? 0} conflicting records (saving pre-import revision snapshots first).`
              : `Will add ${preview?.newRecordsCount ?? 0} new records and skip all ${preview?.identicalRecordsCount ?? 0} identical and ${preview?.conflictRecordsCount ?? 0} conflicting existing records.`
        }
        confirmLabel={
          importMode === 'replace_all'
            ? rollbackPrepared
              ? 'Execute full replacement'
              : 'Download rollback backup'
            : 'Run safe import'
        }
        variant={importMode === 'replace_all' ? 'danger' : 'default'}
        requireCheckboxLabel={
          importMode === 'replace_all' && rollbackPrepared
            ? 'I verified the rollback backup file saved on my device (and will keep a copy outside this browser).'
            : undefined
        }
        requireTypedPhrase={
          importMode === 'replace_all' && rollbackPrepared ? 'REPLACE' : undefined
        }
        confirmDisabled={
          importMode === 'replace_all' && !!rollbackPrepared && !replaceEntityAck
        }
        details={
          importMode === 'replace_all' ? (
            <div className="stack-sm">
              {rollbackPrepared ? (
                <div className="panel panel--compact stack-sm">
                  <div className="kv-row">
                    <span className="kv-row__key">Rollback File</span>
                    <span className="kv-row__val break-anywhere">
                      {rollbackPrepared.fileName}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">Size / Records</span>
                    <span className="kv-row__val">
                      {formatBytes(rollbackPrepared.byteLength)} · {rollbackPrepared.totalRecords}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-row__key">SHA-256 Prefix</span>
                    <span className="kv-row__val font-mono">
                      {rollbackPrepared.digest.slice(0, 16)}…
                    </span>
                  </div>
                </div>
              ) : null}

              {rollbackPrepared ? (
                <label className="checkbox-row">
                  <input
                    id="chk-replace-entity-ack"
                    type="checkbox"
                    checked={replaceEntityAck}
                    onChange={(e) => setReplaceEntityAck(e.target.checked)}
                    disabled={importBusy}
                  />
                  <span>
                    I understand this replaces my current active entity records while preserving
                    existing revision history.
                  </span>
                </label>
              ) : null}

              {rollbackDialogError ? (
                <div className="notice-banner notice-banner--error" role="alert">
                  <AlertTriangle size={16} className="notice-banner__icon" aria-hidden="true" />
                  <p className="body-muted" style={{ color: '#E7E0D3' }}>
                    {rollbackDialogError}
                  </p>
                </div>
              ) : null}
            </div>
          ) : undefined
        }
        busy={importBusy}
        onCancel={() => {
          setConfirmOpen(false);
          resetReplaceSafeguards();
        }}
        onConfirm={handleConfirmImport}
      />
    </div>
  );
}
