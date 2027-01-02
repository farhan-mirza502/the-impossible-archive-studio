import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Edit3,
  History,
  Plus,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import type { RevisionSnapshotRecord, UniverseStatus } from '@/domain/schemas';
import { DependentRecordsError, listRevisions } from '@/storage/mutations';
import {
  deleteUniverseToTrash,
  restoreUniverseRecordFromTrash,
  updateUniverse,
  useUniverseDetail,
} from '@/storage/universeService';
import {
  formatUniverseDate,
  UNIVERSE_STATUS_META,
  UNIVERSE_STATUS_ORDER,
} from './universeMeta';

export function UniverseDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const detailState = useUniverseDetail(id);

  const initialFlash =
    typeof (location.state as { flash?: unknown } | null)?.flash === 'string'
      ? (location.state as { flash: string }).flash
      : null;

  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    initialFlash ? { kind: 'ok', text: initialFlash } : null,
  );
  const [revisions, setRevisions] = useState<RevisionSnapshotRecord[]>([]);
  const [revisionsError, setRevisionsError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);

  const universe = detailState.data?.universe ?? null;
  const linkedEntryCount = detailState.data?.linkedEntryCount ?? 0;
  const linkedLinkCount = detailState.data?.linkedLinkCount ?? 0;
  const linkedIdeaCount = detailState.data?.linkedIdeaCount ?? 0;

  useEffect(() => {
    if (!universe) {
      setRevisions([]);
      return;
    }
    let cancelled = false;
    setRevisionsError(null);
    void listRevisions({ entityType: 'universe', entityId: universe.id, limit: 10 })
      .then((rows) => {
        if (!cancelled) setRevisions(rows);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setRevisionsError(
            err instanceof Error ? err.message : 'Unable to read revision history.',
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [universe?.id, universe?.revision]);

  const handleQuickStatus = async (nextStatus: UniverseStatus) => {
    if (!universe || busy || universe.deletedAt !== null || universe.status === nextStatus) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await updateUniverse(
        universe,
        {
          archiveCode: universe.archiveCode,
          name: universe.name,
          description: universe.description,
          genre: universe.genre,
          subgenre: universe.subgenre,
          corePremise: universe.corePremise,
          themes: universe.themes,
          atmosphere: universe.atmosphere,
          identityNotes: universe.identityNotes,
          status: nextStatus,
        },
        { reason: `Status changed to ${UNIVERSE_STATUS_META[nextStatus].label}` },
      );
      setFeedback({
        kind: 'ok',
        text: `Status updated to ${UNIVERSE_STATUS_META[nextStatus].label} (rev ${res.record.revision}).`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to update universe status.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmMoveToTrash = async () => {
    if (!universe || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await deleteUniverseToTrash(universe.id);
      setTrashOpen(false);
      navigate('/bible', { replace: true });
    } catch (err) {
      setTrashOpen(false);
      if (err instanceof DependentRecordsError) {
        setFeedback({ kind: 'error', text: err.message });
      } else {
        setFeedback({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Unable to move universe to Trash.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async () => {
    if (!universe || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await restoreUniverseRecordFromTrash('universe', universe.id);
      if (res.conflicts.length > 0) {
        setFeedback({ kind: 'error', text: res.conflicts[0].reason });
      } else if (res.blockedByRelationships.length > 0) {
        setFeedback({ kind: 'error', text: res.blockedByRelationships[0].reason });
      } else {
        setFeedback({ kind: 'ok', text: `Restored "${universe.name}" from Trash.` });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to restore universe.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack-lg">
      <div className="page-header__top">
        <Link to="/bible" className="inline-link" style={{ minHeight: 'auto' }}>
          <ArrowLeft size={14} aria-hidden="true" />
          Universe Library
        </Link>
        {universe ? <span className="archive-id">{universe.archiveCode}</span> : null}
      </div>

      {detailState.status === 'loading' ? (
        <LoadingState label="Loading universe details…" rows={4} />
      ) : null}

      {detailState.status === 'error' ? (
        <ErrorState
          title="Could not load universe"
          message={detailState.error ?? 'Unknown storage error.'}
          onRetry={detailState.retry}
        />
      ) : null}

      {detailState.status === 'ready' && !universe ? (
        <EmptyState
          icon={<BookOpen size={20} strokeWidth={1.6} />}
          title="Universe not found"
          description="This universe does not exist in your local IndexedDB database or may have been permanently deleted."
          actions={
            <>
              <Link to="/bible" className="btn btn--primary">
                Back to Universe Library
              </Link>
              <Link to="/system/trash" className="btn btn--secondary">
                Check Trash
              </Link>
            </>
          }
        />
      ) : null}

      {detailState.status === 'ready' && universe ? (
        <>
          <header className="page-header" style={{ marginBottom: 0 }}>
            <div className="cluster" style={{ gap: '6px' }}>
              <span className={UNIVERSE_STATUS_META[universe.status].badgeClass}>
                {UNIVERSE_STATUS_META[universe.status].label}
              </span>
              {universe.genre ? <span className="badge">{universe.genre}</span> : null}
              {universe.subgenre ? <span className="badge">{universe.subgenre}</span> : null}
              {universe.deletedAt ? <span className="badge badge--error">In Trash</span> : null}
            </div>

            <h1 className="display-title break-anywhere">{universe.name}</h1>

            <div className="card-actions">
              {universe.deletedAt ? (
                <button
                  id="btn-restore-universe"
                  type="button"
                  className="btn btn--primary"
                  disabled={busy}
                  onClick={() => void handleRestore()}
                >
                  <RotateCcw size={15} aria-hidden="true" />
                  Restore from Trash
                </button>
              ) : (
                <>
                  <Link
                    id="btn-edit-universe"
                    to={`/bible/${universe.id}/edit`}
                    className="btn btn--primary"
                  >
                    <Edit3 size={15} aria-hidden="true" />
                    Edit
                  </Link>
                  <button
                    id="btn-trash-universe"
                    type="button"
                    className="btn btn--danger-outline"
                    disabled={busy}
                    onClick={() => setTrashOpen(true)}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                    Move to Trash
                  </button>
                </>
              )}
            </div>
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

          {universe.deletedAt ? (
            <div className="notice-banner" role="note">
              <Trash2 size={16} className="notice-banner__icon" aria-hidden="true" />
              <div className="stack-sm" style={{ gap: '2px' }}>
                <span className="entry-row__title">This universe is currently in Trash</span>
                <p className="body-muted">
                  Moved to Trash on {formatUniverseDate(universe.deletedAt)}. Restore it to resume
                  editing or manage permanent deletion inside Trash &amp; Recovery.
                </p>
              </div>
            </div>
          ) : null}

          {/* Core World Identity */}
          <section className="panel stack-md" aria-label="Universe overview metadata">
            <div className="stack-sm">
              <span className="meta-label">Core Premise</span>
              {universe.corePremise ? (
                <blockquote className="idea-hook-block">{universe.corePremise}</blockquote>
              ) : (
                <p className="body-muted">No core premise written yet.</p>
              )}
            </div>

            <hr className="rule" />

            <div className="stack-sm">
              <span className="meta-label">Description</span>
              {universe.description ? (
                <p className="editorial-prose">{universe.description}</p>
              ) : (
                <p className="body-muted">No description added yet.</p>
              )}
            </div>

            <hr className="rule" />

            <div className="stack-sm">
              <span className="meta-label">Atmosphere &amp; Tone</span>
              {universe.atmosphere ? (
                <p className="editorial-prose">{universe.atmosphere}</p>
              ) : (
                <p className="body-muted">No atmosphere notes captured yet.</p>
              )}
            </div>

            <hr className="rule" />

            <div className="stack-sm">
              <span className="meta-label">Themes</span>
              {universe.themes.length > 0 ? (
                <div className="cluster" style={{ gap: '6px' }}>
                  {universe.themes.map((theme) => (
                    <span key={theme} className="badge badge--brass">
                      {theme}
                    </span>
                  ))}
                </div>
              ) : (
                <p className="body-muted">No themes added yet.</p>
              )}
            </div>

            <hr className="rule" />

            <div className="stack-sm">
              <span className="meta-label">World Identity Notes</span>
              {universe.identityNotes ? (
                <p className="editorial-prose">{universe.identityNotes}</p>
              ) : (
                <p className="body-muted">No identity notes added yet.</p>
              )}
            </div>
          </section>

          {/* Editorial Status Switch */}
          {!universe.deletedAt ? (
            <section className="panel stack-sm" aria-labelledby="universe-status-section">
              <div className="section-header" style={{ marginBottom: 0 }}>
                <h2 id="universe-status-section" className="section-heading">
                  Editorial Status
                </h2>
                <span className="section-header__meta">SAVES REVISION</span>
              </div>
              <div className="filter-pills" role="group" aria-label="Update universe status">
                {UNIVERSE_STATUS_ORDER.map((status) => {
                  const active = universe.status === status;
                  return (
                    <button
                      key={status}
                      type="button"
                      className={`filter-pill${active ? ' filter-pill--active' : ''}`}
                      aria-pressed={active}
                      disabled={busy || active}
                      onClick={() => void handleQuickStatus(status)}
                    >
                      {UNIVERSE_STATUS_META[status].label}
                    </button>
                  );
                })}
              </div>
              <p className="body-muted">
                {UNIVERSE_STATUS_META[universe.status].description} Editorial Archive status keeps
                the universe visible here and never deletes records.
              </p>
            </section>
          ) : null}

          {/* Active M2 Universe Entries + upcoming M3+ sections */}
          <section className="panel stack-md" aria-labelledby="universe-future-sections-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="universe-future-sections-heading" className="section-heading">
                Universe Entries
              </h2>
              <span className="section-header__meta">
                {linkedEntryCount} ACTIVE
              </span>
            </div>
            <p className="body-muted">
              Browse, search, filter, and edit all nine worldbuilding categories — canon facts,
              rules, locations, organizations, timeline events, lore, symbols, mythology, and
              continuity notes.
            </p>
            <div className="card-actions" style={{ paddingTop: 0 }}>
              <Link
                id="btn-browse-entries"
                to={`/bible/${universe.id}/entries`}
                className="btn btn--primary"
              >
                <BookOpen size={15} aria-hidden="true" />
                Browse Entries ({linkedEntryCount})
              </Link>
              {!universe.deletedAt ? (
                <Link
                  id="btn-detail-new-entry"
                  to={`/bible/${universe.id}/entries/new`}
                  className="btn btn--secondary"
                >
                  <Plus size={15} aria-hidden="true" />
                  New Entry
                </Link>
              ) : null}
            </div>

            <hr className="rule" />

            <div className="stack-sm">
              <div className="section-header" style={{ marginBottom: 0 }}>
                <span className="meta-label">Upcoming Workbenches</span>
                <span className="section-header__meta">M3+</span>
              </div>
              <div>
                <div className="kv-row">
                  <span className="kv-row__key">Relationships Editor</span>
                  <span className="kv-row__val font-mono">
                    {linkedLinkCount} active (M3+)
                  </span>
                </div>
                <div className="kv-row">
                  <span className="kv-row__key">Linked Ideas</span>
                  <span className="kv-row__val font-mono">{linkedIdeaCount} active</span>
                </div>
                <div className="kv-row">
                  <span className="kv-row__key">Timeline Workbench</span>
                  <span className="kv-row__val">Upcoming</span>
                </div>
                <div className="kv-row">
                  <span className="kv-row__key">Continuity Resolution</span>
                  <span className="kv-row__val">Upcoming</span>
                </div>
              </div>
            </div>
          </section>

          {/* Metadata Ledger */}
          <section className="panel stack-sm" aria-labelledby="universe-meta-heading">
            <h2 id="universe-meta-heading" className="section-heading">
              Archive Metadata
            </h2>
            <div>
              <div className="kv-row">
                <span className="kv-row__key">Archive ID</span>
                <span className="kv-row__val">{universe.archiveCode}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Record ID</span>
                <span className="kv-row__val break-anywhere">{universe.id}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Revision</span>
                <span className="kv-row__val">rev {universe.revision}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Created</span>
                <span className="kv-row__val">{formatUniverseDate(universe.createdAt)}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Last Updated</span>
                <span className="kv-row__val">{formatUniverseDate(universe.updatedAt)}</span>
              </div>
            </div>
          </section>

          {/* Recent Revisions Panel */}
          <section className="panel stack-sm" aria-labelledby="universe-revisions-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="universe-revisions-heading" className="section-heading">
                Revision Snapshots
              </h2>
              <Link
                to="/system/revisions"
                className="inline-link"
                style={{ minHeight: 'auto', fontSize: '0.75rem' }}
              >
                Open History
                <ArrowRight size={13} aria-hidden="true" />
              </Link>
            </div>
            {revisionsError ? (
              <p className="body-muted">{revisionsError}</p>
            ) : revisions.length === 0 ? (
              <p className="body-muted">
                No previous snapshots yet. The first edit will automatically capture revision 1
                here.
              </p>
            ) : (
              <ul className="entry-list">
                {revisions.map((rev) => (
                  <li key={rev.id} className="entry-row">
                    <History size={15} color="#B08A55" aria-hidden="true" />
                    <div className="entry-row__body">
                      <span className="entry-row__title break-anywhere">{rev.reason}</span>
                      <span className="entry-row__sub font-mono">
                        rev {rev.revision} · {formatUniverseDate(rev.createdAt)}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      ) : null}

      <ConfirmDialog
        open={trashOpen && !!universe}
        title="Move this universe to Trash?"
        description={
          universe
            ? `"${universe.name}" (${universe.archiveCode}) will move to recoverable Trash — it will NOT be permanently deleted. If active entries, relationships, or ideas still reference this universe, archiving to Trash is blocked automatically.`
            : ''
        }
        confirmLabel="Move to Trash"
        variant="danger"
        busy={busy}
        onCancel={() => setTrashOpen(false)}
        onConfirm={() => void handleConfirmMoveToTrash()}
      />
    </div>
  );
}
