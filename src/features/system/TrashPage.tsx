import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CheckCircle2, RotateCcw, Trash2 } from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import {
  emptyTrash,
  listTrashedRecords,
  permanentlyDeleteRecord,
  restoreFromTrash,
  restoreMultipleFromTrash,
  type TrashItem,
} from '@/storage/mutations';

function formatDate(iso: string): string {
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

function itemKey(item: Pick<TrashItem, 'entityType' | 'id'>): string {
  return `${item.entityType}::${item.id}`;
}

export function TrashPage() {
  const [items, setItems] = useState<TrashItem[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());

  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const [deleteTarget, setDeleteTarget] = useState<TrashItem | null>(null);
  const [emptyConfirmOpen, setEmptyConfirmOpen] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await listTrashedRecords();
      setItems(rows);
      setSelected(new Set());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Trash records.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const toggleSelect = (item: TrashItem) => {
    const key = itemKey(item);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const handleRestoreOne = async (item: TrashItem) => {
    if (busy || !item.canRestoreIndividually) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await restoreFromTrash(item.entityType, item.id);
      if (res.conflicts.length > 0) {
        setFeedback({ kind: 'error', text: res.conflicts[0].reason });
      } else if (res.blockedByRelationships.length > 0) {
        setFeedback({ kind: 'error', text: res.blockedByRelationships[0].reason });
      } else {
        setFeedback({ kind: 'ok', text: `Restored "${item.title}".` });
      }
      await load();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to restore record.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreSelected = async () => {
    if (!items || selected.size === 0 || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const targets = items
        .filter((item) => selected.has(itemKey(item)))
        .map((item) => ({ entityType: item.entityType, id: item.id }));
      const res = await restoreMultipleFromTrash(targets);
      const parts = [`Restored ${res.restored} ${res.restored === 1 ? 'record' : 'records'}.`];
      if (res.conflicts.length > 0) {
        parts.push(
          `${res.conflicts.length} skipped due to conflicts (${res.conflicts[0].reason})`,
        );
      }
      if (res.blockedByRelationships.length > 0) {
        parts.push(
          `${res.blockedByRelationships.length} blocked by unresolved references (${res.blockedByRelationships[0].reason})`,
        );
      }
      const hasErrors = res.conflicts.length > 0 || res.blockedByRelationships.length > 0;
      setFeedback({
        kind: hasErrors && res.restored === 0 ? 'error' : 'ok',
        text: parts.join(' '),
      });
      await load();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to restore selected records.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmPermanentDelete = async () => {
    if (!deleteTarget || busy || !deleteTarget.canDeletePermanently) return;
    setBusy(true);
    setFeedback(null);
    try {
      await permanentlyDeleteRecord(deleteTarget.entityType, deleteTarget.id, {
        confirmed: true,
      });
      setFeedback({
        kind: 'ok',
        text: `Permanently deleted "${deleteTarget.title}" from Trash. Existing revision history was preserved.`,
      });
      setDeleteTarget(null);
      await load();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Permanent deletion failed.',
      });
      setDeleteTarget(null);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmEmptyTrash = async () => {
    if (busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await emptyTrash({ confirmed: true });
      setFeedback({
        kind: 'ok',
        text: `Emptied Trash (${res.deleted} ${res.deleted === 1 ? 'record' : 'records'} permanently deleted; revision history preserved).`,
      });
      setEmptyConfirmOpen(false);
      await load();
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to empty Trash.',
      });
      setEmptyConfirmOpen(false);
    } finally {
      setBusy(false);
    }
  };

  const itemsBlockingEmptyTrash = (items ?? []).filter((item) => !item.canDeletePermanently);
  const canEmptyTrash = itemsBlockingEmptyTrash.length === 0;

  return (
    <div className="stack-lg">
      <header className="page-header">
        <div className="page-header__top">
          <Link to="/system" className="inline-link" style={{ minHeight: 'auto' }}>
            <ArrowLeft size={14} aria-hidden="true" />
            Data &amp; Backups
          </Link>
          <span className="badge badge--brass">Stage 2 · Recovery</span>
        </div>
        <h1 className="display-title">Trash &amp; Recovery</h1>
        <p className="page-header__desc">
          Deleted records remain recoverable here until you explicitly restore or permanently delete
          them. Trash is never purged automatically.
        </p>
      </header>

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

      {loading ? <LoadingState label="Scanning Trash across local stores…" rows={3} /> : null}

      {!loading && error ? (
        <ErrorState title="Unable to load Trash" message={error} onRetry={load} />
      ) : null}

      {!loading && !error && items && items.length === 0 ? (
        <EmptyState
          icon={<Trash2 size={20} strokeWidth={1.6} />}
          title="Trash is empty"
          description="When records are deleted, they move here for safe recovery instead of being erased immediately."
          actions={
            <Link to="/system" className="btn btn--secondary">
              <ArrowLeft size={15} aria-hidden="true" />
              Back to Data &amp; Backups
            </Link>
          }
        />
      ) : null}

      {!loading && !error && items && items.length > 0 ? (
        <>
          <div className="panel panel--compact card-actions" style={{ justifyContent: 'space-between' }}>
            <button
              id="btn-restore-selected"
              type="button"
              className="btn btn--secondary btn--sm"
              disabled={busy || selected.size === 0}
              onClick={() => void handleRestoreSelected()}
            >
              <RotateCcw size={14} aria-hidden="true" />
              Restore selected ({selected.size})
            </button>
            <button
              id="btn-empty-trash"
              type="button"
              className="btn btn--danger-outline btn--sm"
              disabled={busy}
              onClick={() => setEmptyConfirmOpen(true)}
            >
              <Trash2 size={14} aria-hidden="true" />
              Empty Trash ({items.length})
            </button>
          </div>

          <ul className="stack-md" aria-label="Deleted records">
            {items.map((item) => {
              const checked = selected.has(itemKey(item));
              return (
                <li key={itemKey(item)} className="panel stack-sm">
                  <label className="checkbox-row" style={{ padding: 0, border: 0, background: 'transparent' }}>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleSelect(item)}
                      disabled={busy}
                      aria-label={`Select ${item.title}`}
                    />
                    <span className="entry-row__body">
                      <span className="cluster" style={{ gap: '6px' }}>
                        <span className="badge">{item.entityLabel}</span>
                        <span className="archive-id">{item.archiveCode}</span>
                      </span>
                      <span className="entry-row__title break-anywhere" style={{ marginTop: '4px' }}>
                        {item.title}
                      </span>
                      <span className="entry-row__sub">
                        Deleted {formatDate(item.deletedAt)} · rev {item.revision}
                      </span>
                    </span>
                  </label>

                  {item.relationshipIssues.length > 0 ? (
                    <div className="stack-sm">
                      <span className="meta-label" style={{ color: '#b36b5e' }}>
                        {item.relationshipIssues.some((i) => i.kind === 'missing')
                          ? 'Restore blocked — missing reference'
                          : 'Select linked records to restore together'}
                      </span>
                      <ul className="issue-list issue-list--error">
                        {item.relationshipIssues.slice(0, 3).map((issue, idx) => (
                          <li key={idx}>{issue.message}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  {item.activeDependents.length > 0 ? (
                    <div className="stack-sm">
                      <span className="meta-label" style={{ color: '#b36b5e' }}>
                        Permanent delete blocked — active dependents
                      </span>
                      <ul className="issue-list issue-list--error">
                        {item.activeDependents.slice(0, 3).map((dep, idx) => (
                          <li key={idx}>{dep.message}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}

                  <div className="card-actions">
                    <button
                      type="button"
                      className="btn btn--secondary btn--sm"
                      disabled={busy || !item.canRestoreIndividually}
                      onClick={() => void handleRestoreOne(item)}
                      title={
                        !item.canRestoreIndividually
                          ? 'Blocked due to missing or trashed referenced records. Select linked items to restore together.'
                          : undefined
                      }
                    >
                      <RotateCcw size={14} aria-hidden="true" />
                      {item.canRestoreIndividually ? 'Restore' : 'Restore blocked'}
                    </button>
                    <button
                      type="button"
                      className="btn btn--danger-outline btn--sm"
                      disabled={busy || !item.canDeletePermanently}
                      onClick={() => setDeleteTarget(item)}
                      title={
                        !item.canDeletePermanently
                          ? 'Blocked because active records still reference this item.'
                          : undefined
                      }
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      {item.canDeletePermanently ? 'Delete permanently' : 'Delete blocked'}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}

      <ConfirmDialog
        open={!!deleteTarget}
        title="Permanently delete this record?"
        description={
          deleteTarget
            ? `"${deleteTarget.title}" (${deleteTarget.archiveCode}) will be permanently removed from ${deleteTarget.entityLabel}. Existing revision history will be preserved.`
            : ''
        }
        confirmLabel="Delete permanently"
        variant="danger"
        requireCheckboxLabel="I understand this removes the record from Trash permanently."
        busy={busy}
        onCancel={() => setDeleteTarget(null)}
        onConfirm={() => void handleConfirmPermanentDelete()}
      />

      <ConfirmDialog
        open={emptyConfirmOpen && !!items}
        title={
          canEmptyTrash
            ? `Empty Trash (${items?.length ?? 0} records)?`
            : 'Empty Trash blocked'
        }
        description={
          canEmptyTrash
            ? `This will permanently remove all ${items?.length ?? 0} ${items?.length === 1 ? 'record' : 'records'} from Trash across all modules. Final snapshots and revision history will be preserved.`
            : `${itemsBlockingEmptyTrash.length} trashed ${itemsBlockingEmptyTrash.length === 1 ? 'record is' : 'records are'} still referenced by active records. Empty Trash is blocked to avoid leaving broken references.`
        }
        confirmLabel="Empty Trash permanently"
        variant="danger"
        requireCheckboxLabel={
          canEmptyTrash
            ? `I confirm permanent deletion of ${items?.length ?? 0} trashed ${items?.length === 1 ? 'record' : 'records'}.`
            : undefined
        }
        requireTypedPhrase={canEmptyTrash ? 'DELETE' : undefined}
        confirmDisabled={!canEmptyTrash}
        details={
          !canEmptyTrash ? (
            <ul className="issue-list issue-list--error">
              {itemsBlockingEmptyTrash.slice(0, 4).map((item) => (
                <li key={itemKey(item)}>
                  <strong>{item.archiveCode}:</strong>{' '}
                  {item.activeDependents[0]?.message ?? 'Referenced by an active record.'}
                </li>
              ))}
            </ul>
          ) : undefined
        }
        busy={busy}
        onCancel={() => setEmptyConfirmOpen(false)}
        onConfirm={() => void handleConfirmEmptyTrash()}
      />
    </div>
  );
}
