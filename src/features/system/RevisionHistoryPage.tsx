import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CheckCircle2, History, RotateCcw } from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import type { EntityType, RevisionSnapshotRecord } from '@/domain/schemas';
import { db } from '@/storage/database';
import { computeRecordDiff, type FieldDiffEntry } from '@/storage/diff';
import { ENTITY_REGISTRY, ENTITY_TYPES, type AnyEntityRecord } from '@/storage/entityRegistry';
import { listRevisions, parseRevisionSnapshot, restoreRevision } from '@/storage/mutations';

function formatTimestamp(iso: string): string {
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

interface ExpandedState {
  revisionId: string;
  compatible: boolean;
  error?: string;
  snapshotRecord?: AnyEntityRecord;
  currentRecord?: AnyEntityRecord | null;
  diffs: FieldDiffEntry[];
}

export function RevisionHistoryPage() {
  const [filterType, setFilterType] = useState<'all' | EntityType>('all');
  const [revisions, setRevisions] = useState<RevisionSnapshotRecord[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [expanded, setExpanded] = useState<ExpandedState | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<RevisionSnapshotRecord | null>(null);
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await listRevisions({
        entityType: filterType === 'all' ? undefined : filterType,
        limit: 150,
      });
      setRevisions(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load revision history.');
    } finally {
      setLoading(false);
    }
  }, [filterType]);

  useEffect(() => {
    void load();
  }, [load]);

  const handleToggleInspect = async (rev: RevisionSnapshotRecord) => {
    if (expanded?.revisionId === rev.id) {
      setExpanded(null);
      return;
    }

    const parsed = parseRevisionSnapshot(rev);
    if (!parsed.ok) {
      setExpanded({
        revisionId: rev.id,
        compatible: false,
        error: parsed.error,
        diffs: [],
      });
      return;
    }

    try {
      const table = ENTITY_REGISTRY[rev.entityType].getTable(db);
      const current = (await table.get(rev.entityId)) ?? null;
      if (parsed.isLegacyV1UniverseEntry && !current) {
        setExpanded({
          revisionId: rev.id,
          compatible: false,
          error:
            'Pre-v2 Universe Entry snapshot cannot be restored because the record was permanently deleted and its universe identity cannot be recovered safely.',
          diffs: [],
        });
        return;
      }
      const snapshotForDiff = parsed.isLegacyV1UniverseEntry
        ? ({
            ...parsed.legacyV1Entry,
            universeId: (current as { universeId?: string })?.universeId ?? '',
            canonStatus: 'provisional',
          } as unknown as Record<string, unknown>)
        : (parsed.record as unknown as Record<string, unknown>);
      const diffs = current
        ? computeRecordDiff(
            snapshotForDiff,
            current as unknown as Record<string, unknown>,
          )
        : [];
      setExpanded({
        revisionId: rev.id,
        compatible: true,
        snapshotRecord: parsed.isLegacyV1UniverseEntry
          ? (snapshotForDiff as unknown as typeof parsed.record extends null ? never : NonNullable<typeof parsed.record>)
          : parsed.record,
        currentRecord: current,
        diffs,
      });
    } catch (err) {
      setExpanded({
        revisionId: rev.id,
        compatible: false,
        error: err instanceof Error ? err.message : 'Could not load current record for comparison.',
        diffs: [],
      });
    }
  };

  const handleConfirmRestore = async () => {
    if (!restoreTarget || restoreBusy) return;
    setRestoreBusy(true);
    setFeedback(null);
    try {
      const result = await restoreRevision(restoreTarget.id, { confirmed: true });
      const label = ENTITY_REGISTRY[restoreTarget.entityType].label;
      setFeedback({
        kind: 'ok',
        text: `Restored ${label} "${ENTITY_REGISTRY[restoreTarget.entityType].getTitle(result.record)}" to rev ${result.record.revision}. Current version was saved first.`,
      });
      setRestoreTarget(null);
      setExpanded(null);
      await load();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to restore revision.',
      });
      setRestoreTarget(null);
    } finally {
      setRestoreBusy(false);
    }
  };

  return (
    <div className="stack-lg">
      <header className="page-header">
        <div className="page-header__top">
          <Link to="/system" className="inline-link" style={{ minHeight: 'auto' }}>
            <ArrowLeft size={14} aria-hidden="true" />
            Data &amp; Backups
          </Link>
          <span className="badge badge--brass">Stage 2 · Revisions</span>
        </div>
        <h1 className="display-title">Revision History</h1>
        <p className="page-header__desc">
          Inspect stored snapshots, compare fields vertically against the current version, and
          restore safely. Restoring always preserves the current version first.
        </p>
      </header>

      <div className="panel panel--compact">
        <label className="form-field">
          <span className="meta-label">Filter by module</span>
          <select
            id="revision-filter-select"
            className="form-select"
            value={filterType}
            onChange={(e) => {
              setFilterType(e.target.value as 'all' | EntityType);
              setExpanded(null);
            }}
          >
            <option value="all">All entity types</option>
            {ENTITY_TYPES.map((t) => (
              <option key={t} value={t}>
                {ENTITY_REGISTRY[t].pluralLabel}
              </option>
            ))}
          </select>
        </label>
      </div>

      {feedback ? (
        <div
          className={`notice-banner ${feedback.kind === 'ok' ? 'notice-banner--ok' : 'notice-banner--error'}`}
          role={feedback.kind === 'ok' ? 'status' : 'alert'}
        >
          {feedback.kind === 'ok' ? (
            <CheckCircle2 size={16} className="notice-banner__icon" aria-hidden="true" />
          ) : (
            <AlertTriangle size={16} className="notice-banner__icon" aria-hidden="true" />
          )}
          <p className="body-muted" style={{ color: '#E7E0D3' }}>
            {feedback.text}
          </p>
        </div>
      ) : null}

      {loading ? <LoadingState label="Loading indexed revisions…" rows={3} /> : null}

      {!loading && error ? (
        <ErrorState title="Unable to load revisions" message={error} onRetry={load} />
      ) : null}

      {!loading && !error && revisions && revisions.length === 0 ? (
        <EmptyState
          icon={<History size={20} strokeWidth={1.6} />}
          title="No revision snapshots yet"
          description="Automatic revision snapshots are stored here whenever records are updated, moved to Trash, replaced by import, or restored."
          actions={
            <Link to="/system" className="btn btn--secondary">
              <ArrowLeft size={15} aria-hidden="true" />
              Back to Data &amp; Backups
            </Link>
          }
        />
      ) : null}

      {!loading && !error && revisions && revisions.length > 0 ? (
        <ol className="stack-md" aria-label="Revision timeline">
          {revisions.map((rev) => {
            const entry = ENTITY_REGISTRY[rev.entityType];
            const isOpen = expanded?.revisionId === rev.id;
            return (
              <li key={rev.id} className="panel stack-sm">
                <div className="cluster" style={{ justifyContent: 'space-between' }}>
                  <div className="cluster">
                    <span className="badge badge--brass">{entry.label}</span>
                    <span className="archive-id">rev {rev.revision}</span>
                  </div>
                  <span className="meta-label">{formatTimestamp(rev.createdAt)}</span>
                </div>

                <div className="stack-sm" style={{ gap: '2px' }}>
                  <span className="entry-row__title break-anywhere">{rev.reason}</span>
                  <span className="entry-row__sub font-mono break-anywhere">
                    ID: {rev.entityId}
                  </span>
                </div>

                <div className="card-actions">
                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => void handleToggleInspect(rev)}
                  >
                    {isOpen ? 'Hide comparison' : 'Inspect & compare'}
                  </button>
                  <button
                    type="button"
                    className="btn btn--secondary btn--sm"
                    disabled={restoreBusy || (isOpen && expanded && !expanded.compatible)}
                    onClick={() => setRestoreTarget(rev)}
                  >
                    <RotateCcw size={14} aria-hidden="true" />
                    Restore
                  </button>
                </div>

                {isOpen && expanded ? (
                  <div className="stack-sm" style={{ paddingTop: '8px' }}>
                    {!expanded.compatible ? (
                      <div className="notice-banner notice-banner--error" role="alert">
                        <AlertTriangle size={16} className="notice-banner__icon" aria-hidden="true" />
                        <p className="body-muted" style={{ color: '#E7E0D3' }}>
                          Incompatible snapshot — restoration blocked: {expanded.error}
                        </p>
                      </div>
                    ) : !expanded.currentRecord ? (
                      <div className="notice-banner" role="note">
                        <AlertTriangle size={16} className="notice-banner__icon" aria-hidden="true" />
                        <p className="body-muted">
                          The original record is no longer in the active table. Restoring will
                          re-create it as a new revision.
                        </p>
                      </div>
                    ) : expanded.diffs.length === 0 ? (
                      <p className="body-muted">
                        This snapshot matches the current stored record content.
                      </p>
                    ) : (
                      <div className="diff-list">
                        {expanded.diffs.map((d) => (
                          <div key={d.field} className="diff-item">
                            <div className="diff-item__head">
                              <span className="diff-item__field">{d.label}</span>
                              <span className="meta-label">{d.kind}</span>
                            </div>
                            <div className="diff-block diff-block--before">
                              <span className="meta-label" style={{ display: 'block', marginBottom: '2px' }}>
                                Snapshot (rev {rev.revision})
                              </span>
                              {d.before}
                            </div>
                            <div className="diff-block diff-block--after">
                              <span className="meta-label" style={{ display: 'block', marginBottom: '2px' }}>
                                Current (rev {expanded.currentRecord?.revision})
                              </span>
                              {d.after}
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ol>
      ) : null}

      <ConfirmDialog
        open={!!restoreTarget}
        title="Restore this revision?"
        description={
          restoreTarget
            ? `Your current version will be saved as a "Pre-restore snapshot" before restoring ${ENTITY_REGISTRY[restoreTarget.entityType].label} (${restoreTarget.entityId}) from revision ${restoreTarget.revision}.`
            : ''
        }
        confirmLabel="Preserve current & restore"
        busy={restoreBusy}
        onCancel={() => setRestoreTarget(null)}
        onConfirm={() => void handleConfirmRestore()}
      />
    </div>
  );
}
