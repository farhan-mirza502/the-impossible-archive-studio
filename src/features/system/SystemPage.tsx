import { useState } from 'react';
import { FolderArchive, ShieldCheck } from 'lucide-react';
import { ErrorState, LoadingState } from '@/components/StateViews';
import { DRIVE_STANDARD_FOLDERS } from '@/integrations/drive';
import {
  dexieStorageAdapter,
  formatBytes,
  useStudioOverview,
} from '@/storage/repository';

export function SystemPage() {
  const overview = useStudioOverview();
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const handlePersist = async () => {
    setBusy(true);
    setStatusMessage(null);
    const result = await dexieStorageAdapter.requestPersistence();
    setBusy(false);

    if (result === true) {
      setStatusMessage('Persistent storage granted by your browser.');
      overview.retry();
    } else if (result === false) {
      setStatusMessage(
        'Browser declined persistent storage for now. Installing as a PWA on Android improves retention.',
      );
    } else {
      setStatusMessage('Persistent storage API is not supported on this browser.');
    }
  };

  return (
    <div className="stack-lg">
      <header className="page-header">
        <div className="page-header__top">
          <span className="eyebrow">SYS-01 · Local-First Storage</span>
          <span className="badge badge--brass">Phase A Drive</span>
        </div>
        <h1 className="display-title">Data, Backups &amp; System</h1>
        <p className="page-header__desc">
          Diagnostics for your local IndexedDB database and Google Drive Phase A conventions. No
          cloud account, Firebase project, or OAuth API keys are active.
        </p>
      </header>

      {overview.status === 'loading' ? (
        <LoadingState label="Inspecting browser storage…" rows={3} />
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
          <section className="notice-banner" role="note" aria-label="Local-only storage warning">
            <ShieldCheck size={18} className="notice-banner__icon" aria-hidden="true" />
            <div className="stack-sm" style={{ gap: '4px' }}>
              <span className="entry-row__title">Local browser data is not cloud-synchronised</span>
              <p className="body-muted">
                {overview.data.health.meta?.lastBackupAt
                  ? `Last recorded JSON backup: ${overview.data.health.meta.lastBackupAt}. Records stay inside this browser until you export backups to Google Drive.`
                  : 'No backup exists yet. Clearing Chrome site data, switching browsers, or losing this device will erase local records. JSON export/import and rollback snapshots arrive in Stage 2.'}
              </p>
            </div>
          </section>

          <section className="panel stack-md" aria-labelledby="db-health-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="db-health-heading" className="section-heading">
                IndexedDB Health
              </h2>
              <span className="badge badge--ok">Local · Ready</span>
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
                <span className="kv-row__key">Usage</span>
                <span className="kv-row__val">
                  {formatBytes(overview.data.health.usageBytes)}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Estimated Quota</span>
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
                      ? 'Not yet granted'
                      : 'Unsupported'}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Last JSON Backup</span>
                <span className="kv-row__val">
                  {overview.data.health.meta?.lastBackupAt ?? 'None — no backup exists'}
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Revisions Stored</span>
                <span className="kv-row__val">
                  {overview.data.counts.revisions} (active in Stage 2)
                </span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Soft-Deleted (Trash)</span>
                <span className="kv-row__val">{overview.data.counts.trashedRecords}</span>
              </div>
            </div>

            {statusMessage ? (
              <p className="body-muted" role="status" aria-live="polite">
                {statusMessage}
              </p>
            ) : null}

            <button
              id="system-request-persist-btn"
              type="button"
              className="btn btn--secondary btn--full"
              onClick={handlePersist}
              disabled={busy || overview.data.health.persisted === true}
            >
              <ShieldCheck size={16} aria-hidden="true" />
              {overview.data.health.persisted === true
                ? 'Persistent storage already granted'
                : busy
                  ? 'Requesting…'
                  : 'Request persistent storage'}
            </button>
          </section>

          <section className="panel stack-md" aria-labelledby="stage-2-backup-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="stage-2-backup-heading" className="section-heading">
                Backups &amp; Recovery
              </h2>
              <span className="badge">Stage 2</span>
            </div>
            <p className="body-muted">
              Stage 1 lays down the versioned IndexedDB schema, revision snapshot table, and
              soft-delete columns. Stage 2 adds the user-facing controls:
            </p>
            <ul className="spec-list">
              <li>Version history browser and one-tap restore</li>
              <li>Soft-delete Trash recovery and permanent purge</li>
              <li>Zod-validated JSON export to Android Downloads</li>
              <li>Dry-run JSON import preview with merge/replace and automatic rollback snapshot</li>
            </ul>
          </section>

          <section className="panel stack-md" aria-labelledby="drive-convention-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="drive-convention-heading" className="section-heading">
                Google Drive Folder Convention
              </h2>
              <span className="section-header__meta">PHASE A · NO OAUTH</span>
            </div>
            <p className="body-muted">
              Suggested structure for your 15 TB Google Drive so creative media and JSON backups
              stay cleanly separated from GitHub source code:
            </p>
            <ul className="entry-list">
              {DRIVE_STANDARD_FOLDERS.map((folder) => (
                <li key={folder.key} className="entry-row">
                  <FolderArchive size={16} color="#B08A55" aria-hidden="true" />
                  <div className="entry-row__body">
                    <span
                      className="font-mono"
                      style={{
                        fontSize: '0.75rem',
                        color: '#E7E0D3',
                        wordBreak: 'break-all',
                      }}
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
    </div>
  );
}
