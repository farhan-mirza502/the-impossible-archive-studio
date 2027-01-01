import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowRight,
  Lightbulb,
  Plus,
  Search,
  SlidersHorizontal,
  Star,
  Trash2,
  X,
} from 'lucide-react';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import {
  DEFAULT_IDEA_FILTERS,
  filterAndSortIdeas,
  listIdeaGenres,
  useIdeasList,
  type IdeaFilterCriteria,
} from '@/storage/ideasService';
import {
  formatIdeaDateShort,
  IDEA_RATING_FILTER_OPTIONS,
  IDEA_SORT_OPTIONS,
  IDEA_STATUS_META,
  IDEA_STATUS_ORDER,
  type IdeaRatingFilter,
  type IdeaSortOption,
  type IdeaStatus,
} from './ideaMeta';

export function IdeaVaultPage() {
  const listState = useIdeasList();
  const [filters, setFilters] = useState<IdeaFilterCriteria>(DEFAULT_IDEA_FILTERS);
  const [filtersOpen, setFiltersOpen] = useState(false);

  const ideas = listState.data?.ideas ?? [];
  const trashedCount = listState.data?.trashedCount ?? 0;

  const genres = useMemo(() => listIdeaGenres(ideas), [ideas]);
  const visibleIdeas = useMemo(() => filterAndSortIdeas(ideas, filters), [ideas, filters]);

  const statusCounts = useMemo(() => {
    const counts: Record<IdeaStatus, number> = {
      spark: 0,
      developing: 0,
      shortlisted: 0,
      promoted: 0,
      archived: 0,
    };
    for (const idea of ideas) {
      counts[idea.status] += 1;
    }
    return counts;
  }, [ideas]);

  const activeFilterCount =
    (filters.status !== 'all' ? 1 : 0) +
    (filters.genre !== 'all' ? 1 : 0) +
    (filters.rating !== 'all' ? 1 : 0) +
    (filters.sort !== 'updated_desc' ? 1 : 0);

  const hasAnyFilter =
    filters.search.trim().length > 0 || activeFilterCount > 0;

  const resetFilters = () => setFilters(DEFAULT_IDEA_FILTERS);

  return (
    <div className="stack-lg">
      <header className="page-header">
        <div className="page-header__top">
          <span className="eyebrow">MOD-02 · Concept Archive</span>
          <span className="badge badge--brass">Stage 3 · Active</span>
        </div>
        <h1 className="display-title">Idea Vault</h1>
        <p className="page-header__desc">
          Capture, evaluate, and curate original fictional story concepts before promoting them
          into production. All entries persist locally in IndexedDB with revision snapshots.
        </p>
        <div className="card-actions">
          <Link id="btn-new-idea" to="/ideas/new" className="btn btn--primary">
            <Plus size={16} strokeWidth={1.9} aria-hidden="true" />
            New Idea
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
        <LoadingState label="Opening Idea Vault ledger…" rows={4} />
      ) : null}

      {listState.status === 'error' ? (
        <ErrorState
          title="Could not load Idea Vault"
          message={listState.error ?? 'Unknown storage error.'}
          onRetry={listState.retry}
        />
      ) : null}

      {listState.status === 'ready' ? (
        <>
          {/* Compact Live Status Ledger */}
          <section aria-label="Idea Vault summary">
            <div className="ledger-grid ledger-grid--4">
              <div className="ledger-cell">
                <span className="ledger-cell__label">Total</span>
                <span className="ledger-cell__value">{ideas.length}</span>
                <span className="ledger-cell__hint">Active concepts</span>
              </div>
              <div className="ledger-cell">
                <span className="ledger-cell__label">Sparks</span>
                <span className="ledger-cell__value">{statusCounts.spark}</span>
                <span className="ledger-cell__hint">Initial capture</span>
              </div>
              <div className="ledger-cell">
                <span className="ledger-cell__label">Developing</span>
                <span className="ledger-cell__value">{statusCounts.developing}</span>
                <span className="ledger-cell__hint">In refinement</span>
              </div>
              <div className="ledger-cell">
                <span className="ledger-cell__label">Shortlisted</span>
                <span className="ledger-cell__value">{statusCounts.shortlisted}</span>
                <span className="ledger-cell__hint">Ready for slate</span>
              </div>
            </div>
          </section>

          {ideas.length === 0 ? (
            <EmptyState
              icon={<Lightbulb size={20} strokeWidth={1.6} />}
              title="Your Idea Vault is empty"
              description="Capture your first story concept with a title, hook, premise, genre, and rating. Every save is stored locally in IndexedDB and protected by backups and revisions."
              actions={
                <>
                  <Link to="/ideas/new" className="btn btn--primary">
                    <Plus size={16} aria-hidden="true" />
                    Capture First Idea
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
              <section className="stack-sm" aria-label="Search and filter ideas">
                <div className="toolbar-row">
                  <div className="search-field">
                    <Search
                      size={16}
                      strokeWidth={1.65}
                      className="search-field__icon"
                      aria-hidden="true"
                    />
                    <label htmlFor="ideas-search-input" className="sr-only">
                      Search ideas
                    </label>
                    <input
                      id="ideas-search-input"
                      type="search"
                      className="form-input"
                      placeholder="Search title, ID, hook, genre…"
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
                    id="btn-toggle-idea-filters"
                    type="button"
                    className={`btn btn--secondary${filtersOpen || activeFilterCount > 0 ? ' panel--brass' : ''}`}
                    aria-expanded={filtersOpen}
                    aria-controls="ideas-filter-panel"
                    onClick={() => setFiltersOpen((prev) => !prev)}
                  >
                    <SlidersHorizontal size={16} aria-hidden="true" />
                    <span>Filter{activeFilterCount > 0 ? ` (${activeFilterCount})` : ''}</span>
                  </button>
                </div>

                {/* Quick Status Pills (single-row horizontal scroll on mobile) */}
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
                    All ({ideas.length})
                  </button>
                  {IDEA_STATUS_ORDER.map((status) => (
                    <button
                      key={status}
                      type="button"
                      className={`filter-pill${filters.status === status ? ' filter-pill--active' : ''}`}
                      aria-pressed={filters.status === status}
                      onClick={() => setFilters((prev) => ({ ...prev, status }))}
                    >
                      {IDEA_STATUS_META[status].shortLabel} ({statusCounts[status]})
                    </button>
                  ))}
                </div>

                {filtersOpen ? (
                  <div
                    id="ideas-filter-panel"
                    className="panel panel--elevated stack-md"
                    aria-label="Additional filters and sorting"
                  >
                    <div className="form-grid-2">
                      <label className="form-field">
                        <span className="meta-label">Genre</span>
                        <select
                          id="ideas-filter-genre"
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
                        <span className="meta-label">Rating</span>
                        <select
                          id="ideas-filter-rating"
                          className="form-select"
                          value={filters.rating}
                          onChange={(e) =>
                            setFilters((prev) => ({
                              ...prev,
                              rating: e.target.value as IdeaRatingFilter,
                            }))
                          }
                        >
                          {IDEA_RATING_FILTER_OPTIONS.map((opt) => (
                            <option key={opt.value} value={opt.value}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    <label className="form-field">
                      <span className="meta-label">Sort Order</span>
                      <select
                        id="ideas-sort-select"
                        className="form-select"
                        value={filters.sort}
                        onChange={(e) =>
                          setFilters((prev) => ({
                            ...prev,
                            sort: e.target.value as IdeaSortOption,
                          }))
                        }
                      >
                        {IDEA_SORT_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>

                    {hasAnyFilter ? (
                      <div className="card-actions" style={{ paddingTop: 0 }}>
                        <button
                          id="btn-clear-idea-filters"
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
                <h2 className="section-heading">Concepts</h2>
                <span className="section-header__meta">
                  {visibleIdeas.length} OF {ideas.length} SHOWN
                </span>
              </div>

              {visibleIdeas.length === 0 ? (
                <EmptyState
                  icon={<Search size={20} strokeWidth={1.6} />}
                  title="No matching concepts"
                  description="No saved ideas match your current search or filters. Adjust criteria to view other concepts."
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
                <ul className="stack-md" aria-label="Saved ideas">
                  {visibleIdeas.map((idea) => {
                    const statusMeta = IDEA_STATUS_META[idea.status];
                    return (
                      <li key={idea.id}>
                        <Link to={`/ideas/${idea.id}`} className="idea-card">
                          <div className="cluster" style={{ justifyContent: 'space-between' }}>
                            <div className="cluster" style={{ gap: '6px' }}>
                              <span className="archive-id">{idea.archiveCode}</span>
                              <span className={statusMeta.badgeClass}>{statusMeta.label}</span>
                            </div>
                            {idea.rating !== null ? (
                              <span className="idea-rating-inline" aria-label={`Rated ${idea.rating} out of 5`}>
                                <Star size={12} fill="#B08A55" color="#B08A55" aria-hidden="true" />
                                {idea.rating}/5
                              </span>
                            ) : (
                              <span className="meta-label">Unrated</span>
                            )}
                          </div>

                          <div className="stack-sm" style={{ gap: '6px' }}>
                            <h3 className="idea-card__title">{idea.title}</h3>
                            {idea.genre ? (
                              <span className="meta-label">{idea.genre}</span>
                            ) : null}
                            {idea.hook ? (
                              <p className="idea-card__hook">{idea.hook}</p>
                            ) : idea.premise ? (
                              <p className="idea-card__hook">{idea.premise}</p>
                            ) : null}
                          </div>

                          <div className="idea-card__footer">
                            <span className="font-mono">
                              rev {idea.revision} · {formatIdeaDateShort(idea.updatedAt)}
                            </span>
                            <span className="inline-link" style={{ minHeight: 'auto', fontSize: '0.75rem' }}>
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
