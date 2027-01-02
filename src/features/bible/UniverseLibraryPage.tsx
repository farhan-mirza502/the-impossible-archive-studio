import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  BookOpen,
  Plus,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import {
  DEFAULT_UNIVERSE_FILTERS,
  filterAndSortUniverses,
  listUniverseGenres,
  useUniverseLibrarySnapshot,
  type UniverseFilterCriteria,
  type UniverseListSortOption,
} from '@/storage/universeService';
import {
  formatUniverseDateShort,
  UNIVERSE_SORT_OPTIONS,
  UNIVERSE_STATUS_META,
  UNIVERSE_STATUS_ORDER,
} from './universeMeta';

export function UniverseLibraryPage() {
  const listState = useUniverseLibrarySnapshot();
  const [filters, setFilters] = useState<UniverseFilterCriteria>(DEFAULT_UNIVERSE_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const universes = listState.data?.universes ?? [];
  const trashedCount = listState.data?.trashedCount ?? 0;

  const genres = useMemo(() => listUniverseGenres(universes), [universes]);
  const visibleUniverses = useMemo(
    () => filterAndSortUniverses(universes, filters),
    [universes, filters],
  );

  const statusCounts = useMemo(() => {
    let active = 0;
    let archived = 0;
    for (const u of universes) {
      if (u.status === 'archived') archived += 1;
      else active += 1;
    }
    return { active, archived };
  }, [universes]);

  const activeFilterCount =
    (filters.status !== 'all' ? 1 : 0) +
    (filters.genre !== 'all' ? 1 : 0) +
    (filters.sort !== 'updated_desc' ? 1 : 0);

  const hasAnyFilter = filters.search.trim().length > 0 || activeFilterCount > 0;

  const resetFilters = () => setFilters(DEFAULT_UNIVERSE_FILTERS);

  return (
    <div className="stack-lg">
      <header className="page-header">
        <div className="page-header__top">
          <span className="eyebrow">MOD-03 · World Archive</span>
          <span className="badge badge--brass">Stage 4 · M1</span>
        </div>
        <h1 className="display-title">Universe Bible</h1>
        <p className="page-header__desc">
          Manage independent fictional universes for THE IMPOSSIBLE ARCHIVE. Every universe is
          stored locally in IndexedDB with revision snapshots, safe Trash recovery, and full backup
          support.
        </p>
        <div className="card-actions">
          <Link id="btn-new-universe" to="/bible/new" className="btn btn--primary">
            <Plus size={16} strokeWidth={1.9} aria-hidden="true" />
            New Universe
          </Link>
          {trashedCount > 0 ? (
            <Link to="/system/trash" className="btn btn--ghost">
              <Trash2 size={15} strokeWidth={1.65} aria-hidden="true" />
              Trash ({trashedCount})
            </Link>
          ) : null}
        </div>
      </header>

      {listState.status === 'loading' ? (
        <LoadingState label="Opening Universe Library…" rows={4} />
      ) : null}

      {listState.status === 'error' ? (
        <ErrorState
          title="Could not load Universe Library"
          message={listState.error ?? 'Unknown storage error.'}
          onRetry={listState.retry}
        />
      ) : null}

      {listState.status === 'ready' ? (
        <>
          {/* Compact Live Ledger */}
          <section aria-label="Universe Library summary">
            <div className="ledger-grid ledger-grid--4">
              <div className="ledger-cell">
                <span className="ledger-cell__label">Total</span>
                <span className="ledger-cell__value">{universes.length}</span>
                <span className="ledger-cell__hint">Non-trashed</span>
              </div>
              <div className="ledger-cell">
                <span className="ledger-cell__label">Active</span>
                <span className="ledger-cell__value">{statusCounts.active}</span>
                <span className="ledger-cell__hint">Open worlds</span>
              </div>
              <div className="ledger-cell">
                <span className="ledger-cell__label">Archived</span>
                <span className="ledger-cell__value">{statusCounts.archived}</span>
                <span className="ledger-cell__hint">Reference only</span>
              </div>
              <div className="ledger-cell">
                <span className="ledger-cell__label">In Trash</span>
                <span className="ledger-cell__value">{trashedCount}</span>
                <span className="ledger-cell__hint">Recoverable</span>
              </div>
            </div>
          </section>

          {universes.length === 0 ? (
            <EmptyState
              icon={<BookOpen size={20} strokeWidth={1.6} />}
              title="No universes yet"
              description="Create your first fictional universe with a premise, genre, themes, and identity notes. Detailed entries, rules, timelines, and links arrive in upcoming Stage 4 milestones."
              actions={
                <>
                  <Link to="/bible/new" className="btn btn--primary">
                    <Plus size={16} aria-hidden="true" />
                    Create First Universe
                  </Link>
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
              {/* Search & Collapsible Filter Bar */}
              <section className="stack-sm" aria-label="Search and filter universes">
                <div className="toolbar-row">
                  <div className="search-field">
                    <Search
                      size={16}
                      strokeWidth={1.65}
                      className="search-field__icon"
                      aria-hidden="true"
                    />
                    <label htmlFor="universes-search-input" className="sr-only">
                      Search universes
                    </label>
                    <input
                      id="universes-search-input"
                      type="search"
                      className="form-input"
                      placeholder="Search name, ID, genre, theme…"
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
                    id="btn-toggle-universe-filters"
                    type="button"
                    className={`btn btn--secondary${filtersOpen || activeFilterCount > 0 ? ' panel--brass' : ''}`}
                    aria-expanded={filtersOpen}
                    aria-controls="universes-filter-panel"
                    onClick={() => setFiltersOpen((prev) => !prev)}
                  >
                    <SlidersHorizontal size={16} aria-hidden="true" />
                    <span>Filter{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
                  </button>
                </div>

                {/* Quick Status Pills */}
                <div
                  className="filter-pills filter-pills--scroll"
                  role="group"
                  aria-label="Filter by status"
                >
                  <button
                    type="button"
                    className={`filter-pill${filters.status === 'all' ? ' filter-pill--active' : ''}`}
                    aria-pressed={filters.status === 'all'}
                    onClick={() => setFilters((prev) => ({ ...prev, status: 'all' }))}
                  >
                    All ({universes.length})
                  </button>
                  {UNIVERSE_STATUS_ORDER.map((status) => (
                    <button
                      key={status}
                      type="button"
                      className={`filter-pill${filters.status === status ? ' filter-pill--active' : ''}`}
                      aria-pressed={filters.status === status}
                      onClick={() => setFilters((prev) => ({ ...prev, status }))}
                    >
                      {UNIVERSE_STATUS_META[status].shortLabel} ({statusCounts[status]})
                    </button>
                  ))}
                </div>

                {filtersOpen ? (
                  <div
                    id="universes-filter-panel"
                    className="panel panel--elevated stack-md"
                    aria-label="Additional filters and sorting"
                  >
                    <div className="form-grid-2">
                      <label className="form-field">
                        <span className="meta-label">Genre</span>
                        <select
                          id="universes-filter-genre"
                          className="form-select"
                          value={filters.genre}
                          onChange={(e) =>
                            setFilters((prev) => ({ ...prev, genre: e.target.value }))
                          }
                        >
                          <option value="all">All genres</option>
                          {genres.map((genre) => (
                            <option key={genre} value={genre}>
                              {genre}
                            </option>
                          ))}
                        </select>
                      </label>

                      <label className="form-field">
                        <span className="meta-label">Sort Order</span>
                        <select
                          id="universes-sort-select"
                          className="form-select"
                          value={filters.sort}
                          onChange={(e) =>
                            setFilters((prev) => ({
                              ...prev,
                              sort: e.target.value as UniverseListSortOption,
                            }))
                          }
                        >
                          {UNIVERSE_SORT_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    {hasAnyFilter ? (
                      <div className="card-actions" style={{ paddingTop: 0 }}>
                        <button
                          id="btn-clear-universe-filters"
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
                <h2 className="section-heading">Universes</h2>
                <span className="section-header__meta">
                  {visibleUniverses.length} OF {universes.length} SHOWN
                </span>
              </div>

              {visibleUniverses.length === 0 ? (
                <EmptyState
                  icon={<Search size={20} strokeWidth={1.6} />}
                  title="No matching universes"
                  description="No saved universes match your current search or filters. Adjust criteria to view other universes."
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
                <ul className="stack-md" aria-label="Saved universes">
                  {visibleUniverses.map((universe) => {
                    const statusMeta = UNIVERSE_STATUS_META[universe.status];
                    const genreLabel = [universe.genre, universe.subgenre]
                      .map((v) => v.trim())
                      .filter(Boolean)
                      .join(' · ');
                    const previewText = universe.corePremise.trim() || universe.description.trim();
                    const visibleThemes = universe.themes.slice(0, 3);
                    const extraThemes = universe.themes.length - visibleThemes.length;

                    return (
                      <li key={universe.id}>
                        <Link to={`/bible/${universe.id}`} className="idea-card">
                          <div className="cluster" style={{ justifyContent: 'space-between' }}>
                            <div className="cluster" style={{ gap: '6px' }}>
                              <span className="archive-id">{universe.archiveCode}</span>
                              <span className={statusMeta.badgeClass}>{statusMeta.label}</span>
                            </div>
                            {universe.atmosphere ? (
                              <span className="meta-label break-anywhere">
                                {universe.atmosphere.length > 26
                                  ? `${universe.atmosphere.slice(0, 26)}…`
                                  : universe.atmosphere}
                              </span>
                            ) : null}
                          </div>

                          <div className="stack-sm" style={{ gap: '6px' }}>
                            <h3 className="idea-card__title break-anywhere">{universe.name}</h3>
                            {genreLabel ? <span className="meta-label">{genreLabel}</span> : null}
                            {previewText ? (
                              <p className="idea-card__hook">{previewText}</p>
                            ) : null}
                            {visibleThemes.length > 0 ? (
                              <div className="cluster" style={{ gap: '6px', paddingTop: '2px' }}>
                                {visibleThemes.map((theme) => (
                                  <span key={theme} className="badge">
                                    {theme}
                                  </span>
                                ))}
                                {extraThemes > 0 ? (
                                  <span className="meta-label">+{extraThemes} more</span>
                                ) : null}
                              </div>
                            ) : null}
                          </div>

                          <div className="idea-card__footer">
                            <span className="font-mono">
                              rev {universe.revision} · {formatUniverseDateShort(universe.updatedAt)}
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
              )}
            </>
          )}
        </>
      ) : null}
    </div>
  );
}
