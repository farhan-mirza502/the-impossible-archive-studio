import { useDeferredValue, useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import type { ApprovalStatus, CanonStatus, UniverseEntryRecord } from '@/domain/schemas';
import {
  DEFAULT_UNIVERSE_ENTRY_FILTERS,
  filterAndSortUniverseEntries,
  listUniverseEntrySubtypes,
  listUniverseEntryTags,
  UNIVERSE_ENTRIES_PAGE_SIZE,
  useUniverseEntriesSnapshot,
  type UniverseEntryFilterCriteria,
  type UniverseSortOption,
} from '@/storage/universeService';
import { formatUniverseDateShort } from './universeMeta';
import {
  APPROVAL_STATUS_META,
  APPROVAL_STATUS_ORDER,
  CANON_STATUS_META,
  CANON_STATUS_ORDER,
  ENTRY_CATEGORY_META,
  ENTRY_CATEGORY_ORDER,
  ENTRY_SORT_OPTIONS,
} from './universeEntryMeta';

const EMPTY_ENTRIES: UniverseEntryRecord[] = [];

export function UniverseEntriesPage() {
  const { universeId } = useParams();
  const snapState = useUniverseEntriesSnapshot(universeId);

  const [filters, setFilters] = useState<UniverseEntryFilterCriteria>(
    DEFAULT_UNIVERSE_ENTRY_FILTERS,
  );
  const deferredSearch = useDeferredValue(filters.search);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(UNIVERSE_ENTRIES_PAGE_SIZE);

  // Reset pagination whenever universe or filter criteria change.
  useEffect(() => {
    setVisibleLimit(UNIVERSE_ENTRIES_PAGE_SIZE);
  }, [universeId, filters]);

  const universe = snapState.data?.universe ?? null;
  const allEntries = snapState.data?.entries ?? EMPTY_ENTRIES;
  const trashedCount = snapState.data?.trashedCount ?? 0;

  const tags = useMemo(() => listUniverseEntryTags(allEntries), [allEntries]);
  const subtypes = useMemo(() => listUniverseEntrySubtypes(allEntries), [allEntries]);

  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const cat of ENTRY_CATEGORY_ORDER) counts[cat] = 0;
    for (const e of allEntries) counts[e.category] = (counts[e.category] ?? 0) + 1;
    return counts;
  }, [allEntries]);

  const filteredEntries = useMemo(
    () =>
      universeId
        ? filterAndSortUniverseEntries(allEntries, universeId, {
            ...filters,
            search: deferredSearch,
          })
        : EMPTY_ENTRIES,
    [allEntries, universeId, filters, deferredSearch],
  );

  const shownEntries = useMemo(
    () => filteredEntries.slice(0, visibleLimit),
    [filteredEntries, visibleLimit],
  );
  const remainingCount = Math.max(0, filteredEntries.length - shownEntries.length);

  const activeFilterCount =
    (filters.category !== 'all' ? 1 : 0) +
    (filters.canonStatus !== 'all' ? 1 : 0) +
    (filters.approvalStatus !== 'all' ? 1 : 0) +
    (filters.tag !== 'all' ? 1 : 0) +
    (filters.subtype !== 'all' ? 1 : 0) +
    (filters.sort !== 'updated_desc' ? 1 : 0);

  const hasAnyFilter = filters.search.trim().length > 0 || activeFilterCount > 0;
  const resetFilters = () => setFilters(DEFAULT_UNIVERSE_ENTRY_FILTERS);

  return (
    <div className="stack-lg">
      <div className="page-header__top">
        <Link
          to={universeId ? `/bible/${universeId}` : '/bible'}
          className="inline-link"
          style={{ minHeight: 'auto' }}
        >
          <ArrowLeft size={14} aria-hidden="true" />
          {universe ? universe.name : 'Universe'}
        </Link>
        {universe ? <span className="archive-id">{universe.archiveCode}</span> : null}
      </div>

      {snapState.status === 'loading' ? (
        <LoadingState label="Loading universe entries…" rows={4} />
      ) : null}

      {snapState.status === 'error' ? (
        <ErrorState
          title="Could not load entries"
          message={snapState.error ?? 'Unknown storage error.'}
          onRetry={snapState.retry}
        />
      ) : null}

      {snapState.status === 'ready' && !universe ? (
        <EmptyState
          icon={<BookOpen size={20} strokeWidth={1.6} />}
          title="Universe not found"
          description="The requested universe does not exist in your local IndexedDB database or may have been permanently deleted."
          actions={
            <Link to="/bible" className="btn btn--primary">
              Back to Universe Library
            </Link>
          }
        />
      ) : null}

      {snapState.status === 'ready' && universe ? (
        <>
          <header className="page-header" style={{ marginBottom: 0 }}>
            <div className="page-header__top">
              <span className="eyebrow">MOD-03 · Entries Directory</span>
              <span className="badge badge--brass">Stage 4 · M2</span>
            </div>
            <h1 className="display-title break-anywhere">{universe.name}</h1>
            <p className="page-header__desc">
              All canon facts, rules, locations, organizations, timeline events, lore, symbols,
              mythology, and continuity notes belonging to this universe.
            </p>
            <div className="card-actions">
              {!universe.deletedAt ? (
                <Link
                  id="btn-new-entry"
                  to={`/bible/${universe.id}/entries/new`}
                  className="btn btn--primary"
                >
                  <Plus size={16} strokeWidth={1.9} aria-hidden="true" />
                  New Entry
                </Link>
              ) : null}
              {trashedCount > 0 ? (
                <Link to="/system/trash" className="btn btn--ghost">
                  <Trash2 size={15} strokeWidth={1.65} aria-hidden="true" />
                  Trash ({trashedCount})
                </Link>
              ) : null}
            </div>
          </header>

          {universe.deletedAt ? (
            <div className="notice-banner" role="note">
              <Trash2 size={16} className="notice-banner__icon" aria-hidden="true" />
              <p className="body-muted">
                This universe is currently in Trash. Restore it from the universe detail page before
                adding new entries.
              </p>
            </div>
          ) : null}

          {/* Compact Live Ledger */}
          <section aria-label="Entry summary">
            <div className="ledger-grid ledger-grid--4">
              <div className="ledger-cell">
                <span className="ledger-cell__label">Total</span>
                <span className="ledger-cell__value">{snapState.data?.totalActiveCount ?? 0}</span>
                <span className="ledger-cell__hint">Active entries</span>
              </div>
              <div className="ledger-cell">
                <span className="ledger-cell__label">Canon</span>
                <span className="ledger-cell__value">{snapState.data?.canonCount ?? 0}</span>
                <span className="ledger-cell__hint">Confirmed</span>
              </div>
              <div className="ledger-cell">
                <span className="ledger-cell__label">Provisional</span>
                <span className="ledger-cell__value">{snapState.data?.provisionalCount ?? 0}</span>
                <span className="ledger-cell__hint">Working draft</span>
              </div>
              <div className="ledger-cell">
                <span className="ledger-cell__label">Open</span>
                <span className="ledger-cell__value">
                  {(snapState.data?.unresolvedCount ?? 0) +
                    (snapState.data?.openContinuityCount ?? 0)}
                </span>
                <span className="ledger-cell__hint">Unresolved/flags</span>
              </div>
            </div>
          </section>

          {allEntries.length === 0 ? (
            <EmptyState
              icon={<BookOpen size={20} strokeWidth={1.6} />}
              title="No entries in this universe yet"
              description="Start recording canon facts, world rules, locations, organizations, timeline events, lore, symbols, mythology, or continuity notes."
              actions={
                <>
                  {!universe.deletedAt ? (
                    <Link
                      to={`/bible/${universe.id}/entries/new`}
                      className="btn btn--primary"
                    >
                      <Plus size={16} aria-hidden="true" />
                      Create First Entry
                    </Link>
                  ) : null}
                  {trashedCount > 0 ? (
                    <Link to="/system/trash" className="btn btn--secondary">
                      <Trash2 size={15} aria-hidden="true" />
                      Recover from Trash ({trashedCount})
                    </Link>
                  ) : null}
                </>
              }
            />
          ) : (
            <>
              {/* Search & Filter Controls */}
              <section className="stack-sm" aria-label="Search and filter entries">
                <div className="toolbar-row">
                  <div className="search-field">
                    <Search
                      size={16}
                      strokeWidth={1.65}
                      className="search-field__icon"
                      aria-hidden="true"
                    />
                    <label htmlFor="entries-search-input" className="sr-only">
                      Search entries
                    </label>
                    <input
                      id="entries-search-input"
                      type="search"
                      className="form-input"
                      placeholder="Search title, ID, tag, detail…"
                      value={filters.search}
                      onChange={(e) =>
                        setFilters((prev) => ({ ...prev, search: e.target.value }))
                      }
                    />
                    {filters.search ? (
                      <button
                        type="button"
                        className="icon-btn search-field__clear"
                        aria-label="Clear search"
                        onClick={() => setFilters((prev) => ({ ...prev, search: '' }))}
                      >
                        <X size={15} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                  <button
                    id="btn-toggle-entry-filters"
                    type="button"
                    className={`btn btn--secondary${filtersOpen || activeFilterCount > 0 ? ' panel--brass' : ''}`}
                    aria-expanded={filtersOpen}
                    aria-controls="entries-filter-panel"
                    onClick={() => setFiltersOpen((prev) => !prev)}
                  >
                    <SlidersHorizontal size={16} aria-hidden="true" />
                    <span>Filter{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
                  </button>
                </div>

                {/* All 9 Category Filter Pills (horizontal scroll on mobile) */}
                <div
                  className="filter-pills filter-pills--scroll"
                  role="group"
                  aria-label="Filter by category"
                >
                  <button
                    type="button"
                    className={`filter-pill${filters.category === 'all' ? ' filter-pill--active' : ''}`}
                    aria-pressed={filters.category === 'all'}
                    onClick={() => setFilters((prev) => ({ ...prev, category: 'all' }))}
                  >
                    All ({allEntries.length})
                  </button>
                  {ENTRY_CATEGORY_ORDER.map((category) => (
                    <button
                      key={category}
                      type="button"
                      className={`filter-pill${filters.category === category ? ' filter-pill--active' : ''}`}
                      aria-pressed={filters.category === category}
                      onClick={() => setFilters((prev) => ({ ...prev, category }))}
                    >
                      {ENTRY_CATEGORY_META[category].shortLabel} ({categoryCounts[category] ?? 0})
                    </button>
                  ))}
                </div>

                {filtersOpen ? (
                  <div
                    id="entries-filter-panel"
                    className="panel panel--elevated stack-md"
                    aria-label="Additional filters and sorting"
                  >
                    <div className="form-grid-2">
                      <label className="form-field">
                        <span className="meta-label">Canon Status</span>
                        <select
                          id="entries-filter-canon"
                          className="form-select"
                          value={filters.canonStatus}
                          onChange={(e) =>
                            setFilters((prev) => ({
                              ...prev,
                              canonStatus: e.target.value as 'all' | CanonStatus,
                            }))
                          }
                        >
                          <option value="all">All canon statuses</option>
                          {CANON_STATUS_ORDER.map((status) => (
                            <option key={status} value={status}>
                              {CANON_STATUS_META[status].label}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="form-field">
                        <span className="meta-label">Editorial Approval</span>
                        <select
                          id="entries-filter-approval"
                          className="form-select"
                          value={filters.approvalStatus}
                          onChange={(e) =>
                            setFilters((prev) => ({
                              ...prev,
                              approvalStatus: e.target.value as 'all' | ApprovalStatus,
                            }))
                          }
                        >
                          <option value="all">All approval statuses</option>
                          {APPROVAL_STATUS_ORDER.map((status) => (
                            <option key={status} value={status}>
                              {APPROVAL_STATUS_META[status].label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <div className="form-grid-2">
                      <label className="form-field">
                        <span className="meta-label">Tag</span>
                        <select
                          id="entries-filter-tag"
                          className="form-select"
                          value={filters.tag}
                          onChange={(e) =>
                            setFilters((prev) => ({ ...prev, tag: e.target.value }))
                          }
                        >
                          <option value="all">All tags</option>
                          {tags.map((tag) => (
                            <option key={tag} value={tag}>
                              {tag}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="form-field">
                        <span className="meta-label">Subtype</span>
                        <select
                          id="entries-filter-subtype"
                          className="form-select"
                          value={filters.subtype}
                          onChange={(e) =>
                            setFilters((prev) => ({ ...prev, subtype: e.target.value }))
                          }
                        >
                          <option value="all">All subtypes</option>
                          {subtypes.map((sub) => (
                            <option key={sub} value={sub}>
                              {sub}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <label className="form-field">
                      <span className="meta-label">Sort Order</span>
                      <select
                        id="entries-sort-select"
                        className="form-select"
                        value={filters.sort}
                        onChange={(e) =>
                          setFilters((prev) => ({
                            ...prev,
                            sort: e.target.value as UniverseSortOption,
                          }))
                        }
                      >
                        {ENTRY_SORT_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    {hasAnyFilter ? (
                      <div className="card-actions" style={{ paddingTop: 0 }}>
                        <button
                          id="btn-clear-entry-filters"
                          type="button"
                          className="btn btn--ghost btn--sm"
                          onClick={resetFilters}
                        >
                          Clear all filters &amp; sorting
                        </button>
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </section>

              {/* Results Header */}
              <div className="section-header" style={{ marginBottom: 0 }}>
                <h2 className="section-heading">Entries</h2>
                <span id="entries-result-count" className="section-header__meta">
                  {shownEntries.length} OF {filteredEntries.length} SHOWN
                  {filteredEntries.length !== allEntries.length
                    ? ` (${allEntries.length} TOTAL)`
                    : ''}
                </span>
              </div>

              {filteredEntries.length === 0 ? (
                <EmptyState
                  icon={<Search size={20} strokeWidth={1.6} />}
                  title="No matching entries"
                  description="No entries in this universe match your current search or filter criteria."
                  actions={
                    <button
                      type="button"
                      className="btn btn--secondary"
                      onClick={resetFilters}
                    >
                      Clear filters
                    </button>
                  }
                />
              ) : (
                <>
                  <ul className="stack-md" aria-label="Saved universe entries">
                    {shownEntries.map((entry) => {
                      const catMeta = ENTRY_CATEGORY_META[entry.category];
                      const canonMeta = CANON_STATUS_META[entry.canonStatus];
                      const approvalMeta = APPROVAL_STATUS_META[entry.approvalStatus];
                      const previewText = entry.summary.trim() || entry.details.trim();
                      const visibleTags = entry.tags.slice(0, 3);
                      const extraTags = entry.tags.length - visibleTags.length;

                      return (
                        <li key={entry.id}>
                          <Link
                            to={`/bible/${universe.id}/entries/${entry.id}`}
                            className="idea-card"
                          >
                            <div className="cluster" style={{ gap: '6px', flexWrap: 'wrap' }}>
                              <span className="archive-id">{entry.archiveCode}</span>
                              <span className="badge">{catMeta.shortLabel}</span>
                              <span className={canonMeta.badgeClass}>{canonMeta.shortLabel}</span>
                              <span className={approvalMeta.badgeClass}>
                                {approvalMeta.shortLabel}
                              </span>
                            </div>

                            <div className="stack-sm" style={{ gap: '6px' }}>
                              <h3 className="idea-card__title break-anywhere">{entry.title}</h3>
                              {entry.subtype || entry.eraOrDate ? (
                                <span className="meta-label">
                                  {[entry.subtype, entry.eraOrDate].filter(Boolean).join(' · ')}
                                </span>
                              ) : null}
                              {previewText ? (
                                <p className="idea-card__hook">{previewText}</p>
                              ) : null}
                              {entry.canonStatus === 'provisional' &&
                              entry.approvalStatus === 'approved' ? (
                                <span className="meta-label" style={{ color: '#B08A55' }}>
                                  Editorial approved · Canon still Provisional
                                </span>
                              ) : null}
                              {visibleTags.length > 0 ? (
                                <div className="cluster" style={{ gap: '6px', paddingTop: '2px' }}>
                                  {visibleTags.map((tag) => (
                                    <span key={tag} className="badge">
                                      {tag}
                                    </span>
                                  ))}
                                  {extraTags > 0 ? (
                                    <span className="meta-label">+{extraTags} more</span>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>

                            <div className="idea-card__footer">
                              <span className="font-mono">
                                rev {entry.revision} · {formatUniverseDateShort(entry.updatedAt)}
                              </span>
                              <span
                                className="inline-link"
                                style={{ minHeight: 'auto', fontSize: '0.75rem' }}
                              >
                                Open
                                <ArrowRight size={13} aria-hidden="true" />
                              </span>
                            </div>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>

                  {remainingCount > 0 ? (
                    <div className="panel panel--compact stack-sm" style={{ alignItems: 'center' }}>
                      <span className="meta-label">
                        Showing {shownEntries.length} of {filteredEntries.length} matching entries
                      </span>
                      <button
                        id="btn-load-more-entries"
                        type="button"
                        className="btn btn--secondary"
                        onClick={() =>
                          setVisibleLimit((prev) => prev + UNIVERSE_ENTRIES_PAGE_SIZE)
                        }
                      >
                        Load more ({Math.min(remainingCount, UNIVERSE_ENTRIES_PAGE_SIZE)} of{' '}
                        {remainingCount} remaining)
                      </button>
                    </div>
                  ) : null}
                </>
              )}
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
