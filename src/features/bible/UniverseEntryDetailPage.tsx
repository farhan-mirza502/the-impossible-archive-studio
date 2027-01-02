import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CheckCircle2,
  Edit3,
  History,
  Info,
  Link2,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import type {
  ApprovalStatus,
  CanonStatus,
  RevisionSnapshotRecord,
  UniverseEntryRecord,
} from '@/domain/schemas';
import { DependentRecordsError, listRevisions } from '@/storage/mutations';
import {
  deleteUniverseEntryToTrash,
  restoreUniverseRecordFromTrash,
  updateUniverseEntry,
  useUniverseEntryDetail,
} from '@/storage/universeService';
import { formatUniverseDate } from './universeMeta';
import {
  APPROVAL_STATUS_META,
  APPROVAL_STATUS_ORDER,
  CANON_STATUS_META,
  CANON_STATUS_ORDER,
  CONTINUITY_KIND_META,
  ENTRY_CATEGORY_META,
  RESOLUTION_STATUS_META,
} from './universeEntryMeta';

function formatRelationLabel(raw: string): string {
  return raw.replace(/_/g, ' ').replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function entryToUpdateInput(
  entry: UniverseEntryRecord,
  patch: Partial<Pick<UniverseEntryRecord, 'canonStatus' | 'approvalStatus'>>,
) {
  return {
    universeId: entry.universeId,
    archiveCode: entry.archiveCode,
    title: entry.title,
    category: entry.category,
    subtype: entry.subtype,
    summary: entry.summary,
    details: entry.details,
    canonStatus: patch.canonStatus ?? entry.canonStatus,
    approvalStatus: patch.approvalStatus ?? entry.approvalStatus,
    eraOrDate: entry.eraOrDate,
    chronologySortKey: entry.chronologySortKey,
    parentEntryId: entry.parentEntryId,
    limitations: entry.limitations,
    objectives: entry.objectives,
    continuityKind: entry.continuityKind,
    resolutionStatus: entry.resolutionStatus,
    decisionReason: entry.decisionReason,
    supersededByEntryId: entry.supersededByEntryId,
    tags: entry.tags,
  };
}

export function UniverseEntryDetailPage() {
  const { universeId, entryId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const detailState = useUniverseEntryDetail(universeId, entryId);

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
  const busyRef = useRef(false);
  const [trashOpen, setTrashOpen] = useState(false);

  // Reset transient banner/dialog state when navigating directly between sibling entries.
  useEffect(() => {
    const flash =
      typeof (location.state as { flash?: unknown } | null)?.flash === 'string'
        ? (location.state as { flash: string }).flash
        : null;
    setFeedback(flash ? { kind: 'ok', text: flash } : null);
    setTrashOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [universeId, entryId]);

  const universe = detailState.data?.universe ?? null;
  const entry = detailState.data?.entry ?? null;
  const parentEntry = detailState.data?.parentEntry ?? null;
  const supersededByEntry = detailState.data?.supersededByEntry ?? null;
  const outgoingLinks = detailState.data?.outgoingLinks ?? [];
  const incomingLinks = detailState.data?.incomingLinks ?? [];
  const continuityWarnings = detailState.data?.continuityWarnings ?? [];

  useEffect(() => {
    if (!entry) {
      setRevisions([]);
      return;
    }
    let cancelled = false;
    setRevisionsError(null);
    void listRevisions({ entityType: 'universe_entry', entityId: entry.id, limit: 10 })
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
  }, [entry?.id, entry?.revision]);

  const handleQuickCanonStatus = async (nextCanon: CanonStatus) => {
    if (!entry || busyRef.current || entry.deletedAt !== null || entry.canonStatus === nextCanon) return;
    busyRef.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await updateUniverseEntry(
        entry,
        entryToUpdateInput(entry, { canonStatus: nextCanon }),
        { reason: `Canon status changed to ${CANON_STATUS_META[nextCanon].label}` },
      );
      setFeedback({
        kind: 'ok',
        text: `Canon status updated to ${CANON_STATUS_META[nextCanon].label} (rev ${res.record.revision}).`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to update canon status.',
      });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleQuickApprovalStatus = async (nextApproval: ApprovalStatus) => {
    if (!entry || busyRef.current || entry.deletedAt !== null || entry.approvalStatus === nextApproval) return;
    busyRef.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await updateUniverseEntry(
        entry,
        entryToUpdateInput(entry, { approvalStatus: nextApproval }),
        { reason: `Editorial approval changed to ${APPROVAL_STATUS_META[nextApproval].label}` },
      );
      setFeedback({
        kind: 'ok',
        text: `Editorial approval updated to ${APPROVAL_STATUS_META[nextApproval].label} (rev ${res.record.revision}).`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to update editorial approval.',
      });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleConfirmMoveToTrash = async () => {
    if (!entry || !universe || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      await deleteUniverseEntryToTrash(entry.id);
      setTrashOpen(false);
      navigate(`/bible/${universe.id}/entries`, { replace: true });
    } catch (err) {
      setTrashOpen(false);
      if (err instanceof DependentRecordsError) {
        setFeedback({ kind: 'error', text: err.message });
      } else {
        setFeedback({
          kind: 'error',
          text: err instanceof Error ? err.message : 'Unable to move entry to Trash.',
        });
      }
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const handleRestore = async () => {
    if (!entry || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await restoreUniverseRecordFromTrash('universe_entry', entry.id);
      if (res.conflicts.length > 0) {
        setFeedback({ kind: 'error', text: res.conflicts[0].reason });
      } else if (res.blockedByRelationships.length > 0) {
        setFeedback({ kind: 'error', text: res.blockedByRelationships[0].reason });
      } else {
        setFeedback({ kind: 'ok', text: `Restored "${entry.title}" from Trash.` });
      }
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Unable to restore entry.',
      });
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  const hasValidMatch = Boolean(universe && entry && entry.universeId === universe.id);
  const isLegacyProvisional =
    entry?.canonStatus === 'provisional' && entry?.approvalStatus === 'approved';
  const hasRelationshipContext = Boolean(
    parentEntry || supersededByEntry || outgoingLinks.length > 0 || incomingLinks.length > 0,
  );

  return (
    <div className="stack-lg">
      <div className="page-header__top">
        <Link
          to={universeId ? `/bible/${universeId}/entries` : '/bible'}
          className="inline-link"
          style={{ minHeight: 'auto' }}
        >
          <ArrowLeft size={14} aria-hidden="true" />
          Entries Directory
        </Link>
        {hasValidMatch && entry ? <span className="archive-id">{entry.archiveCode}</span> : null}
      </div>

      {detailState.status === 'loading' ? (
        <LoadingState label="Loading entry details…" rows={4} />
      ) : null}

      {detailState.status === 'error' ? (
        <ErrorState
          title="Could not load entry"
          message={detailState.error ?? 'Unknown storage error.'}
          onRetry={detailState.retry}
        />
      ) : null}

      {detailState.status === 'ready' && !hasValidMatch ? (
        <EmptyState
          icon={<BookOpen size={20} strokeWidth={1.6} />}
          title="Entry not found"
          description="This entry does not exist in this universe or may have been permanently deleted."
          actions={
            <>
              <Link
                to={universeId ? `/bible/${universeId}/entries` : '/bible'}
                className="btn btn--primary"
              >
                Back to Entries Directory
              </Link>
              <Link to="/system/trash" className="btn btn--secondary">
                Check Trash
              </Link>
            </>
          }
        />
      ) : null}

      {detailState.status === 'ready' && hasValidMatch && universe && entry ? (
        <>
          <header className="page-header" style={{ marginBottom: 0 }}>
            <div className="cluster" style={{ gap: '6px', flexWrap: 'wrap' }}>
              <span className="badge">{ENTRY_CATEGORY_META[entry.category].label}</span>
              <span className={CANON_STATUS_META[entry.canonStatus].badgeClass}>
                Canon: {CANON_STATUS_META[entry.canonStatus].label}
              </span>
              <span className={APPROVAL_STATUS_META[entry.approvalStatus].badgeClass}>
                Editorial: {APPROVAL_STATUS_META[entry.approvalStatus].label}
              </span>
              {entry.deletedAt ? <span className="badge badge--error">In Trash</span> : null}
            </div>

            <h1 className="display-title break-anywhere">{entry.title}</h1>

            {entry.subtype || entry.eraOrDate ? (
              <p className="meta-label">
                {[entry.subtype, entry.eraOrDate].filter(Boolean).join(' · ')}
              </p>
            ) : null}

            <div className="card-actions">
              {entry.deletedAt ? (
                <button
                  id="btn-restore-entry"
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
                    id="btn-edit-entry"
                    to={`/bible/${universe.id}/entries/${entry.id}/edit`}
                    className="btn btn--primary"
                  >
                    <Edit3 size={15} aria-hidden="true" />
                    Edit
                  </Link>
                  <button
                    id="btn-trash-entry"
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

          {entry.deletedAt ? (
            <div className="notice-banner" role="note">
              <Trash2 size={16} className="notice-banner__icon" aria-hidden="true" />
              <div className="stack-sm" style={{ gap: '2px' }}>
                <span className="entry-row__title">This entry is currently in Trash</span>
                <p className="body-muted">
                  Moved to Trash on {formatUniverseDate(entry.deletedAt)}. Restore it to resume
                  editing or manage permanent deletion inside Trash &amp; Recovery.
                </p>
              </div>
            </div>
          ) : null}

          {isLegacyProvisional ? (
            <div
              id="legacy-provisional-notice"
              className="notice-banner"
              role="note"
              style={{ borderColor: 'rgba(176, 138, 85, 0.45)' }}
            >
              <Info size={16} className="notice-banner__icon" aria-hidden="true" />
              <div className="stack-sm" style={{ gap: '2px' }}>
                <span className="entry-row__title">
                  Editorial Approved · Canon Still Provisional
                </span>
                <p className="body-muted">
                  Editorial approval does not automatically promote an entry to Confirmed Canon.
                  Entries migrated from v1 were preserved as <strong>Provisional</strong> so you can
                  explicitly confirm canon below when ready.
                </p>
              </div>
            </div>
          ) : null}

          {/* Core Content Panel */}
          <section className="panel stack-md" aria-label="Entry content">
            <div className="stack-sm">
              <span className="meta-label">Summary</span>
              {entry.summary ? (
                <blockquote className="idea-hook-block">{entry.summary}</blockquote>
              ) : (
                <p className="body-muted">No summary written yet.</p>
              )}
            </div>

            <hr className="rule" />

            <div className="stack-sm">
              <span className="meta-label">Details</span>
              {entry.details ? (
                <p className="editorial-prose">{entry.details}</p>
              ) : (
                <p className="body-muted">No detailed notes added yet.</p>
              )}
            </div>

            {entry.limitations ? (
              <>
                <hr className="rule" />
                <div className="stack-sm">
                  <span className="meta-label">Limitations &amp; Consequences</span>
                  <p className="editorial-prose">{entry.limitations}</p>
                </div>
              </>
            ) : null}

            {entry.objectives ? (
              <>
                <hr className="rule" />
                <div className="stack-sm">
                  <span className="meta-label">Objectives &amp; Influence</span>
                  <p className="editorial-prose">{entry.objectives}</p>
                </div>
              </>
            ) : null}

            {entry.eraOrDate || entry.chronologySortKey !== null ? (
              <>
                <hr className="rule" />
                <div>
                  {entry.eraOrDate ? (
                    <div className="kv-row">
                      <span className="kv-row__key">Era / Date</span>
                      <span className="kv-row__val">{entry.eraOrDate}</span>
                    </div>
                  ) : null}
                  {entry.chronologySortKey !== null ? (
                    <div className="kv-row">
                      <span className="kv-row__key">Chronology Sort Key</span>
                      <span className="kv-row__val font-mono">{entry.chronologySortKey}</span>
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}

            {entry.continuityKind || entry.resolutionStatus ? (
              <>
                <hr className="rule" />
                <div>
                  {entry.continuityKind ? (
                    <div className="kv-row">
                      <span className="kv-row__key">Continuity Type</span>
                      <span className="kv-row__val">
                        {CONTINUITY_KIND_META[entry.continuityKind].label}
                      </span>
                    </div>
                  ) : null}
                  {entry.resolutionStatus ? (
                    <div className="kv-row">
                      <span className="kv-row__key">Resolution Status</span>
                      <span className="kv-row__val">
                        <span className={RESOLUTION_STATUS_META[entry.resolutionStatus].badgeClass}>
                          {RESOLUTION_STATUS_META[entry.resolutionStatus].label}
                        </span>
                      </span>
                    </div>
                  ) : null}
                </div>
              </>
            ) : null}

            {entry.decisionReason ? (
              <>
                <hr className="rule" />
                <div className="stack-sm">
                  <span className="meta-label">Canonical Decision Reason</span>
                  <p className="editorial-prose">{entry.decisionReason}</p>
                </div>
              </>
            ) : null}

            {entry.tags.length > 0 ? (
              <>
                <hr className="rule" />
                <div className="stack-sm">
                  <span className="meta-label">Tags</span>
                  <div className="cluster" style={{ gap: '6px', flexWrap: 'wrap' }}>
                    {entry.tags.map((tag) => (
                      <span key={tag} className="badge badge--brass">
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
              </>
            ) : null}
          </section>

          {/* Independent Quick Status Controls */}
          {!entry.deletedAt ? (
            <section className="panel stack-md" aria-labelledby="entry-status-section">
              <div className="section-header" style={{ marginBottom: 0 }}>
                <h2 id="entry-status-section" className="section-heading">
                  Status Controls
                </h2>
                <span className="section-header__meta">SAVES REVISION</span>
              </div>

              <div className="stack-sm">
                <span className="meta-label">Canon Status</span>
                <div className="filter-pills" role="group" aria-label="Update canon status">
                  {CANON_STATUS_ORDER.map((status) => {
                    const active = entry.canonStatus === status;
                    return (
                      <button
                        key={status}
                        id={`btn-canon-${status}`}
                        type="button"
                        className={`filter-pill${active ? ' filter-pill--active' : ''}`}
                        aria-pressed={active}
                        disabled={busy || active}
                        onClick={() => void handleQuickCanonStatus(status)}
                      >
                        {CANON_STATUS_META[status].label}
                      </button>
                    );
                  })}
                </div>
                <p className="body-muted">{CANON_STATUS_META[entry.canonStatus].description}</p>
              </div>

              <hr className="rule" />

              <div className="stack-sm">
                <span className="meta-label">Editorial Approval</span>
                <div className="filter-pills" role="group" aria-label="Update editorial approval">
                  {APPROVAL_STATUS_ORDER.map((status) => {
                    const active = entry.approvalStatus === status;
                    return (
                      <button
                        key={status}
                        id={`btn-approval-${status}`}
                        type="button"
                        className={`filter-pill${active ? ' filter-pill--active' : ''}`}
                        aria-pressed={active}
                        disabled={busy || active}
                        onClick={() => void handleQuickApprovalStatus(status)}
                      >
                        {APPROVAL_STATUS_META[status].label}
                      </button>
                    );
                  })}
                </div>
                <p className="body-muted">
                  {APPROVAL_STATUS_META[entry.approvalStatus].description}
                </p>
              </div>
            </section>
          ) : null}

          {/* Read-only Continuity Warnings */}
          <section className="panel stack-sm" aria-labelledby="entry-continuity-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="entry-continuity-heading" className="section-heading">
                Continuity Warnings
              </h2>
              <span className="section-header__meta">READ-ONLY</span>
            </div>
            {continuityWarnings.length === 0 ? (
              <p className="body-muted">
                No active structural warnings for this entry. Intentional mysteries are excluded
                from contradiction warnings automatically.
              </p>
            ) : (
              <ul className="stack-sm" aria-label="Continuity warnings">
                {continuityWarnings.map((w, idx) => (
                  <li
                    key={`${w.kind}-${idx}`}
                    className={`notice-banner${w.severity === 'warn' ? ' notice-banner--error' : ''}`}
                    role="note"
                  >
                    {w.severity === 'warn' ? (
                      <AlertTriangle size={15} className="notice-banner__icon" aria-hidden="true" />
                    ) : (
                      <Info size={15} className="notice-banner__icon" aria-hidden="true" />
                    )}
                    <p className="body-muted" style={{ color: '#E7E0D3' }}>
                      {w.message}
                    </p>
                  </li>
                ))}
              </ul>
            )}
            <span className="form-field__hint">
              A dedicated continuity resolution workbench arrives in a later Stage 4 milestone.
            </span>
          </section>

          {/* Read-only Parent, Superseding & Relationship Context */}
          <section className="panel stack-sm" aria-labelledby="entry-relationships-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="entry-relationships-heading" className="section-heading">
                Relationships &amp; Hierarchy
              </h2>
              <span className="section-header__meta">UPCOMING IN M3+</span>
            </div>

            {!hasRelationshipContext ? (
              <p className="body-muted">
                No parent, superseding entry, or universe links attached yet.
              </p>
            ) : (
              <div className="stack-sm">
                {parentEntry ? (
                  <div className="kv-row">
                    <span className="kv-row__key">Parent Entry</span>
                    <Link
                      to={`/bible/${universe.id}/entries/${parentEntry.id}`}
                      className="inline-link"
                      style={{ minHeight: 'auto' }}
                    >
                      <span className="archive-id">{parentEntry.archiveCode}</span>
                      <span>
                        {parentEntry.title}
                        {parentEntry.deletedAt ? ' (In Trash)' : ''}
                      </span>
                    </Link>
                  </div>
                ) : null}

                {supersededByEntry ? (
                  <div className="kv-row">
                    <span className="kv-row__key">Superseded By</span>
                    <Link
                      to={`/bible/${universe.id}/entries/${supersededByEntry.id}`}
                      className="inline-link"
                      style={{ minHeight: 'auto' }}
                    >
                      <span className="archive-id">{supersededByEntry.archiveCode}</span>
                      <span>
                        {supersededByEntry.title}
                        {supersededByEntry.deletedAt ? ' (In Trash)' : ''}
                      </span>
                    </Link>
                  </div>
                ) : null}

                {outgoingLinks.length > 0 || incomingLinks.length > 0 ? (
                  <ul className="entry-list" aria-label="Linked records">
                    {outgoingLinks.map((link) => (
                      <li key={link.id} className="entry-row">
                        <Link2 size={14} color="#B08A55" aria-hidden="true" />
                        <div className="entry-row__body">
                          <span className="entry-row__title">
                            {formatRelationLabel(link.relationType)} → {link.targetEntityType}
                          </span>
                          <span className="entry-row__sub font-mono">
                            {link.archiveCode} · {link.targetId}
                            {link.isCrossUniverse ? ' · cross-universe' : ''}
                          </span>
                        </div>
                      </li>
                    ))}
                    {incomingLinks.map((link) => (
                      <li key={link.id} className="entry-row">
                        <Link2 size={14} color="#737B83" aria-hidden="true" />
                        <div className="entry-row__body">
                          <span className="entry-row__title">
                            {link.sourceEntityType} → {formatRelationLabel(link.relationType)}
                          </span>
                          <span className="entry-row__sub font-mono">
                            {link.archiveCode} · {link.sourceId}
                            {link.isCrossUniverse ? ' · cross-universe' : ''}
                          </span>
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            )}
            <span className="form-field__hint">
              Relationships are shown read-only here. Creating, editing, and removing links will be
              enabled in a later Stage 4 milestone.
            </span>
          </section>

          {/* Metadata Ledger */}
          <section className="panel stack-sm" aria-labelledby="entry-meta-heading">
            <h2 id="entry-meta-heading" className="section-heading">
              Archive Metadata
            </h2>
            <div>
              <div className="kv-row">
                <span className="kv-row__key">Universe</span>
                <Link
                  to={`/bible/${universe.id}`}
                  className="inline-link"
                  style={{ minHeight: 'auto' }}
                >
                  {universe.name} ({universe.archiveCode})
                </Link>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Archive ID</span>
                <span className="kv-row__val">{entry.archiveCode}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Record ID</span>
                <span className="kv-row__val break-anywhere">{entry.id}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Revision</span>
                <span className="kv-row__val">rev {entry.revision}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Created</span>
                <span className="kv-row__val">{formatUniverseDate(entry.createdAt)}</span>
              </div>
              <div className="kv-row">
                <span className="kv-row__key">Last Updated</span>
                <span className="kv-row__val">{formatUniverseDate(entry.updatedAt)}</span>
              </div>
            </div>
          </section>

          {/* Revision Snapshots */}
          <section className="panel stack-sm" aria-labelledby="entry-revisions-heading">
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2 id="entry-revisions-heading" className="section-heading">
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
                No previous snapshots yet. The first edit or status change will automatically
                capture revision 1 here.
              </p>
            ) : (
              <>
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
                {revisions.length === 10 ? (
                  <span className="form-field__hint">
                    Showing the latest 10 snapshots. Open Revision History to inspect older versions.
                  </span>
                ) : null}
              </>
            )}
          </section>
        </>
      ) : null}

      <ConfirmDialog
        open={trashOpen && !!entry}
        title="Move this entry to Trash?"
        description={
          entry
            ? `"${entry.title}" (${entry.archiveCode}) will move to recoverable Trash — it will NOT be permanently deleted. If active child entries, superseding references, or relationships depend on it, moving to Trash is blocked automatically.`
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
