import { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Edit3,
  History,
  Lightbulb,
  RotateCcw,
  Star,
  Trash2,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import type { RevisionSnapshotRecord } from '@/domain/schemas';
import {
  deleteIdeaToTrash,
  restoreIdeaFromTrash,
  updateIdea,
  useIdeaDetail,
} from '@/storage/ideasService';
import { DependentRecordsError, listRevisions } from '@/storage/mutations';
import {
  formatIdeaDate,
  IDEA_STATUS_META,
  IDEA_STATUS_ORDER,
  type IdeaStatus,
} from './ideaMeta';

export function IdeaDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const detailState = useIdeaDetail(id);

  const initialFlash =
    typeof (location.state as { flash?: unknown } | null)?.flash === 'string'
      ? ((location.state as { flash: string }).flash)
      : null;

  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(
    initialFlash ? { kind: 'ok', text: initialFlash } : null,
  );
  const [revisions, setRevisions] = useState<RevisionSnapshotRecord[]>([]);
  const [revisionsError, setRevisionsError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [trashOpen, setTrashOpen] = useState(false);

  const idea = detailState.data?.idea ?? null;
  const linkedEpisodes = detailState.data?.linkedEpisodes ?? [];

  useEffect(() => {
    if (!idea) {
      setRevisions([]);
      return;
    }
    let cancelled = false;
    setRevisionsError(null);
    void listRevisions({ entityType: 'idea', entityId: idea.id, limit: 10 })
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
  }, [idea?.id, idea?.revision]);

  const handleQuickStatus = async (nextStatus: IdeaStatus) => {
    if (!idea || busy || idea.deletedAt !== null || idea.status === nextStatus) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await updateIdea(
        idea,
        {
          archiveCode: idea.archiveCode,
          title: idea.title,
          genre: idea.genre,
          hook: idea.hook,
          premise: idea.premise,
          rating: idea.rating,
          status: nextStatus,
          notes: idea.notes,
        },
        { reason: `Status changed to ${IDEA_STATUS_META[nextStatus].label}` },
      );
      setFeedback({
        kind: 'ok',
        text: `Status updated to ${IDEA_STATUS_META[nextStatus].label} (rev ${res.record.revision}).`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to update status.',
      });
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmMoveToTrash = async () => {
    if (!idea || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      await deleteIdeaToTrash(idea.id);
      setTrashOpen(false);
      navigate('/ideas', { replace: true });
    } catch (err) {
      setTrashOpen(false);
      if (err instanceof DependentRecordsError) {
        setFeedback({ kind: 'error', text: err.message });
      } else {
        setFeedback({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Unable to move idea to Trash.',
        });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async () => {
    if (!idea || busy) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await restoreIdeaFromTrash(idea.id);
      if (res.conflicts.length > 0) {
        setFeedback({ kind: 'error', text: res.conflicts[0].reason });
      } else if (res.blockedByRelationships.length > 0) {
        setFeedback({ kind: 'error', text: res.blockedByRelationships[0].reason });
      } else {
        setFeedback({ kind: 'ok', text: `Restored "${idea.title}" from Trash.` });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to restore idea.',
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack-lg">
      <div className="page-header__top">
        <Link to="/ideas" className="inline-link" style={{ minHeight: 'auto' }}>
          <ArrowLeft size={14} aria-hidden="true" />
          Idea Vault
        </Link>
        {idea ? <span className="archive-id">{idea.archiveCode}</span> : null}
      </div>

      {detailState.status === 'loading' ? (
        <LoadingState label="Loading concept details…" rows={4} />
      ) : null}

      {detailState.status === 'error' ? (
        <ErrorState
          title="Could not load concept"
          message={detailState.error ?? 'Unknown storage error.'}
          onRetry={detailState.retry}
        />
      ) : null}

      {detailState.status === 'ready' && !idea ? (
        <EmptyState
          icon={<Lightbulb size={20} strokeWidth={1.6} />}
          title="Idea not found"
          description="This concept does not exist in your local IndexedDB database or may have been permanently deleted."
          actions={
            <>
              <Link to="/ideas" className="btn btn--primary">
                Back to Idea Vault
              </Link>
              <Link to="/system/trash" className="btn btn--secondary">
                Check Trash
              </Link>
            </>
          }
        />
      ) : null}

      {detailState.status === 'ready' && idea ? (
        <>
          <header className="page-header" style={{ marginBottom: 0 }}>
            <div className="cluster" style={{ justifyContent: 'space-between' }}>
              <div className="cluster" style={{ gap: '6px' }}>
                <span className={IDEA_STATUS_META[idea.status].badgeClass}>
                  {IDEA_STATUS_META[idea.status].label}
                </span>
                {idea.genre ? <span className="badge">{idea.genre}</span> : null}
                {idea.deletedAt ? <span className="badge badge--error">In Trash</span> : null}
              </div>
              {idea.rating !== null ? (
                <span className="idea-rating-inline" aria-label={`Rated ${idea.rating} out of 5`}>
                  <Star size={14} fill="#B08A55" color="#B08A55" aria-hidden="true" />
                  {idea.rating} / 5
                </span>
              ) : (
                <span className="meta-label">Unrated</span>
              )}
            </div>

            <h1 className="display-title break-anywhere">{idea.title}</h1>

            <div className="card-actions">
              {idea.deletedAt ? (
                <button
                  id="btn-restore-idea"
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
                    id="btn-edit-idea"
                    to={`/ideas/${idea.id}/edit`}
                    className="btn btn--primary"
                  >
                    <Edit3 size={15} aria-hidden="true" />
                    Edit
                  </Link>
                  <button
                    id="btn-trash-idea"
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

          {idea.deletedAt ? (
            <div className="notice-banner" role="note">
              <Trash2 size={16} className="notice-banner__icon" aria-hidden="true" />
              <div className="stack-sm" style={{ gap: '2px' }}>
                <span className="entry-row__title">This concept is currently in Trash</span>
                <p className="body-muted">
                  Deleted {formatIdeaDate(idea.deletedAt)}. Restore it to resume editing or manage
                  permanent deletion inside Trash &amp; Recovery.
                </p>
              </div>
            </div>
          ) : null}

          {/* Concept Body */}
          <section className="panel stack-md" aria-label="Concept content">
            <div className="stack-sm">
              <span className="meta-label">Hook</span>
              {idea.hook ? (
                <blockquote className="idea-hook-block">{idea.hook}</blockquote>
              ) : (
                <p className="body-muted">No hook captured yet.</p>
              )}
            </div>

            <hr className="rule" />

            <div className="stack-sm">
              <span className="meta-label">Premise</span>
              {idea.premise ? (
                <p className="editorial-prose">{idea.premise}</p>
              ) : (
                <p className="body-muted">No premise written yet.</p>
              )}
            </div>

            <hr className="rule" />

            <div className="stack-sm">
              <span className="meta-label">Development Notes</span>
              {idea.notes ? (
                <p className="editorial-prose">{idea.notes}</p>
              ) : (
                <p className="body-muted">No notes added yet.</p>
              )}
            </div>
          </section>

          {/* Quick Status Transition */}
          {!idea.deletedAt ? (
            <section className="panel stack-sm" aria-labelledby="idea-status-section">
              <div className="section-header" style={{ marginBottom: 0 }}>
                <h2 id="idea-status-section" className="section-heading">
                  Development Status
                </h2>
                <span className="section-header__meta">SAVES REVISION</span>
              </div>
              <div className="filter-pills" role="group" aria-label="Update idea status">
                {IDEA_STATUS_ORDER.map((status) => {
                  const active = idea.status === status;
                  return (
                    <button
                      key={status}
                      type="button"
                      className={`filter-pill${active ? ' filter-pill--active' : ''}`}
                      aria-pressed={active}
                      disabled={busy || active}
                      onClick={() => void handleQuickStatus(status)}
                    >
                      {IDEA_STATUS_META[status].label}
                    </button>
                  );
                })}
              </div>
              <p className="body-muted">
                {IDEA_STATUS_META[idea.status].description}
              </p>
            </section>
          ) : null}

          {/* Linked Active Episodes (Read-only Stage 4 context) */}
          {linkedEpisodes.length > 0 ? (
            <section className="panel stack-sm" aria-labelledby="idea-linked-episodes-heading">
              <div className="section-header" style={{ marginBottom: 0 }}>
                <h2 id="idea-linked-episodes-heading" className="section-heading">
                  Linked Episodes
                </h2>
                <span className="section-header__meta">{linkedEpisodes.length} ACTIVE</span>
              </div>
              <p className="body-muted">
                Moving this idea to Trash is blocked while active episodes reference it.
              </p>
              <ul className="entry-list">
                {linkedEpisodes.map((ep) => (
                  <li key={ep.id} className="entry-row">
                    <div className="entry-row__body">
                      <span className="entry-row__title">{ep.title}</span>
                      <span className="entry-row__sub">
                        {ep.archiveCode} · {ep.stage}
                      </span>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          {/* Metadata Ledger */}
          <section className="panel stack-sm" aria-labelledby="idea-meta-heading">
            <h2 id="idea-meta-heading" className="section-heading">
              Archive Metadata
            </h2>
            <div>
              <div className="kv-row">
                <span className="kv-row__key">Archive ID</span>
                <span className="kv-row__val">{idea.archiveCode}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Record ID</span>
                <span className="kv-row__val break-anywhere">{idea.id}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Revision</span>
                <span className="kv-row__val">rev {idea.revision}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Captured</span>
                <span className="kv-row__val">{formatIdeaDate(idea.createdAt)}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Last Updated</span>
                <span className="kv-row__val">{formatIdeaDate(idea.updatedAt)}</span>
              </div>
            </div>
          </section>

          {/* Recent Revisions Panel (Links to Stage 2 Revision History) */}
          <section className="panel stack-sm" aria-labelledby="idea-revisions-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="idea-revisions-heading" className="section-heading">
                Revision Snapshots
              </h2>
              <Link to="/system/revisions" className="inline-link" style={{ minHeight: 'auto', fontSize: '0.75rem' }}>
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
                        rev {rev.revision} · {formatIdeaDate(rev.createdAt)}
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
        open={trashOpen && !!idea}
        title="Move this idea to Trash?"
        description={
          idea
            ? `"${idea.title}" (${idea.archiveCode}) will move to recoverable Trash. A snapshot is preserved and you can restore it anytime from Trash & Recovery.`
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
