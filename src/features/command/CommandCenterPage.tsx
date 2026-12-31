import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Clock, HardDrive, ShieldCheck } from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import { WORKFLOW_STAGE_META } from '@/domain/workflow';
import { DRIVE_ROOT_FOLDER } from '@/integrations/drive';
import {
  dexieStorageAdapter,
  formatBytes,
  useStudioOverview,
} from '@/storage/repository';

export function CommandCenterPage() {
  const overview = useStudioOverview();
  const [persistFeedback, setPersistFeedback] = useState<string | null>(null);
  const [requestingPersist, setRequestingPersist] = useState(false);

  const handleRequestPersistence = async () => {
    setRequestingPersist(true);
    setPersistFeedback(null);
    const granted = await dexieStorageAdapter.requestPersistence();
    setRequestingPersist(false);

    if (granted === true) {
      setPersistFeedback('Browser granted persistent local storage.');
      overview.retry();
    } else if (granted === false) {
      setPersistFeedback(
        'Browser kept standard eviction policy. Install as a home-screen app and keep JSON backups in Drive.',
      );
    } else {
      setPersistFeedback('Persistent Storage API is not supported in this browser.');
    }
  };

  return (
    <div className="stack-xl">
      <header className="page-header">
        <div className="page-header__top">
          <span className="eyebrow">MOD-01 · Production Desk</span>
          <span className="badge badge--brass">Stage 2 · Data Safety</span>
        </div>
        <h1 className="display-title">Command Center</h1>
        <p className="page-header__desc">
          Live status for THE IMPOSSIBLE ARCHIVE. All counters read directly from your local
          IndexedDB database — zero sample or fabricated entries are loaded.
        </p>
      </header>

      {overview.status === 'loading' ? (
        <LoadingState label="Opening local IndexedDB ledger…" rows={4} />
      ) : null}

      {overview.status === 'error' ? (
        <ErrorState
          title="Could not read local archive"
          message={overview.error ?? 'Unknown storage error.'}
          onRetry={overview.retry}
        />
      ) : null}

      {overview.status === 'ready' && overview.data ? (
        <>
          {/* Live Zero-State Production Ledger */}
          <section aria-labelledby="overview-metrics-heading" className="stack-sm">
            <div className="section-header">
              <h2 id="overview-metrics-heading" className="section-heading">
                Archive Ledger
              </h2>
              <span className="section-header__meta">LIVE · LOCAL DB</span>
            </div>
            <div className="ledger-grid ledger-grid--4">
              <Link to="/ideas" className="ledger-cell">
                <span className="ledger-cell__label">Ideas</span>
                <span className="ledger-cell__value">{overview.data.counts.ideas}</span>
                <span className="ledger-cell__hint">Vault concepts</span>
              </Link>
              <Link to="/episodes" className="ledger-cell">
                <span className="ledger-cell__label">Episodes</span>
                <span className="ledger-cell__value">{overview.data.counts.episodes}</span>
                <span className="ledger-cell__hint">In pipeline</span>
              </Link>
              <Link to="/scripts" className="ledger-cell">
                <span className="ledger-cell__label">Scripts</span>
                <span className="ledger-cell__value">{overview.data.counts.scripts}</span>
                <span className="ledger-cell__hint">Active drafts</span>
              </Link>
              <Link to="/system" className="ledger-cell">
                <span className="ledger-cell__label">Approvals</span>
                <span className="ledger-cell__value">{overview.data.counts.pendingApprovals}</span>
                <span className="ledger-cell__hint">Pending review</span>
              </Link>
            </div>
          </section>

          <div className="command-columns">
            {/* Left Column: 11-Stage Workflow Spine */}
            <section aria-labelledby="workflow-spine-heading" className="stack-sm">
              <div className="section-header">
                <h2 id="workflow-spine-heading" className="section-heading">
                  Production Pipeline
                </h2>
                <span className="section-header__meta">11 STAGES</span>
              </div>
              <ol className="workflow-list">
                {WORKFLOW_STAGE_META.map((meta) => {
                  const count = overview.data?.workflowCounts[meta.stage] ?? 0;
                  return (
                    <li
                      key={meta.stage}
                      className={`workflow-row${count > 0 ? ' workflow-row--active' : ''}`}
                    >
                      <span className="workflow-row__num">{meta.code}</span>
                      <span className="workflow-row__name">{meta.stage}</span>
                      <span className="workflow-row__count">{count}</span>
                    </li>
                  );
                })}
              </ol>
            </section>

            {/* Right Column: Approvals, Activity, Next Actions & Local Storage Health */}
            <div className="stack-lg">
              <section aria-labelledby="approvals-heading" className="stack-sm">
                <div className="section-header">
                  <h2 id="approvals-heading" className="section-heading">
                    Pending Approvals
                  </h2>
                  <span className="section-header__meta">
                    {overview.data.counts.pendingApprovals} OPEN
                  </span>
                </div>
                {overview.data.pendingApprovalItems.length === 0 ? (
                  <EmptyState
                    icon={<CheckCircle2 size={19} strokeWidth={1.6} />}
                    title="No items awaiting approval"
                    description="When scripts, canon rules, characters, or episodes reach Review or Quality Control, sign-off gates will appear here."
                  />
                ) : (
                  <ul className="entry-list">
                    {overview.data.pendingApprovalItems.map((item) => (
                      <li key={`${item.moduleLabel}-${item.id}`}>
                        <Link to={item.route} className="entry-row entry-row--interactive">
                          <div className="entry-row__body">
                            <span className="entry-row__title">{item.title}</span>
                            <span className="entry-row__sub">
                              {item.archiveCode} · {item.moduleLabel} · {item.reason}
                            </span>
                          </div>
                          <ArrowRight size={15} color="#B08A55" aria-hidden="true" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section aria-labelledby="activity-heading" className="stack-sm">
                <div className="section-header">
                  <h2 id="activity-heading" className="section-heading">
                    Recent Activity
                  </h2>
                  <span className="section-header__meta">
                    {overview.data.recentActivity.length} EVENTS
                  </span>
                </div>
                {overview.data.recentActivity.length === 0 ? (
                  <EmptyState
                    icon={<Clock size={19} strokeWidth={1.6} />}
                    title="Archive ledger is clean"
                    description="No edits, revisions, or stage transitions have been recorded on this device yet."
                  />
                ) : (
                  <ul className="entry-list">
                    {overview.data.recentActivity.map((event) => (
                      <li key={event.id} className="entry-row">
                        <div className="entry-row__body">
                          <span className="entry-row__title">{event.summary}</span>
                          <span className="entry-row__sub">
                            {event.archiveCode || event.entityType}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section aria-labelledby="storage-heading" className="stack-sm">
                <div className="section-header">
                  <h2 id="storage-heading" className="section-heading">
                    Storage &amp; Backup Posture
                  </h2>
                  <Link to="/system" className="inline-link">
                    Diagnostics
                    <ArrowRight size={14} aria-hidden="true" />
                  </Link>
                </div>
                <div className="panel stack-md">
                  <div>
                    <div className="kv-row">
                      <span className="kv-row__key">Database</span>
                      <span className="kv-row__val">
                        {overview.data.health.databaseName} (v{overview.data.health.schemaVersion})
                      </span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-row__key">Estimated Usage</span>
                      <span className="kv-row__val">
                        {formatBytes(overview.data.health.usageBytes)}
                      </span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-row__key">Persistence</span>
                      <span className="kv-row__val">
                        {overview.data.health.persisted === true
                          ? 'Granted'
                          : overview.data.health.persisted === false
                            ? 'Standard'
                            : 'Unavailable'}
                      </span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-row__key">Last Backup Download Initiated</span>
                      <span className="kv-row__val">
                        {overview.data.health.meta?.lastBackupAt ?? 'None — no download initiated'}
                      </span>
                    </div>
                    <div className="kv-row">
                      <span className="kv-row__key">Drive Root (Phase A)</span>
                      <span className="kv-row__val">{DRIVE_ROOT_FOLDER}</span>
                    </div>
                  </div>

                  <div className="notice-banner" role="note" aria-label="Local-only storage warning">
                    <HardDrive size={16} className="notice-banner__icon" aria-hidden="true" />
                    <div className="stack-sm" style={{ gap: '2px' }}>
                      <span className="entry-row__title">Local-only · not cloud-synchronised</span>
                      <p className="body-muted">
                        {overview.data.health.meta?.lastBackupAt
                          ? 'Data stays on this browser only and is not synced to any cloud account. Confirm your downloaded JSON copy is saved in Google Drive.'
                          : 'No backup download has been initiated yet. Export a JSON backup from Data & Backups and copy it safely to Google Drive.'}
                      </p>
                    </div>
                  </div>

                  {persistFeedback ? (
                    <p className="body-muted" role="status" aria-live="polite">
                      {persistFeedback}
                    </p>
                  ) : null}

                  {overview.data.health.persisted !== true ? (
                    <button
                      id="btn-request-persistence"
                      type="button"
                      className="btn btn--secondary btn--full"
                      onClick={handleRequestPersistence}
                      disabled={requestingPersist}
                    >
                      <ShieldCheck size={16} aria-hidden="true" />
                      {requestingPersist ? 'Requesting…' : 'Request persistent local storage'}
                    </button>
                  ) : null}
                </div>
              </section>

              <section aria-labelledby="next-actions-heading" className="stack-sm">
                <div className="section-header">
                  <h2 id="next-actions-heading" className="section-heading">
                    Next Actions
                  </h2>
                  <span className="section-header__meta">ROADMAP</span>
                </div>
                <ul className="entry-list">
                  <li className="entry-row">
                    <HardDrive size={17} color="#B08A55" aria-hidden="true" />
                    <div className="entry-row__body">
                      <span className="entry-row__title">Export &amp; test backup recovery</span>
                      <span className="entry-row__sub">
                        Open Data &amp; Backups to download a SHA-256 verified JSON backup, preview
                        an import, inspect Revision History, and review Trash &amp; Recovery.
                      </span>
                    </div>
                  </li>
                  <li className="entry-row">
                    <ShieldCheck size={17} color="#737B83" aria-hidden="true" />
                    <div className="entry-row__body">
                      <span className="entry-row__title">Stage 3: Creative Core Modules</span>
                      <span className="entry-row__sub">
                        Next milestone adds full mobile editing for Idea Vault, Universe Bible, and
                        Character Database wired to Stage 2 revisions and Trash.
                      </span>
                    </div>
                  </li>
                </ul>
              </section>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
