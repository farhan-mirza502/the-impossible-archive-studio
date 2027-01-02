import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, Plus, Save, X } from 'lucide-react';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { EmptyState, ErrorState, LoadingState } from '@/components/StateViews';
import type { UniverseRecord, UniverseStatus } from '@/domain/schemas';
import {
  createUniverse,
  generateNextUniverseArchiveCode,
  getUniverseById,
  listAllUniversesForCodeGen,
  listUniverseGenres,
  updateUniverse,
  validateUniverseDraft,
  type UniverseFormInput,
} from '@/storage/universeService';
import { UNIVERSE_STATUS_META, UNIVERSE_STATUS_ORDER } from './universeMeta';

const EMPTY_FORM: UniverseFormInput = {
  archiveCode: '',
  name: '',
  description: '',
  genre: '',
  subgenre: '',
  corePremise: '',
  themes: [],
  atmosphere: '',
  identityNotes: '',
  status: 'active',
};

function universeToForm(universe: UniverseRecord): UniverseFormInput {
  return {
    archiveCode: universe.archiveCode,
    name: universe.name,
    description: universe.description,
    genre: universe.genre,
    subgenre: universe.subgenre,
    corePremise: universe.corePremise,
    themes: [...universe.themes],
    atmosphere: universe.atmosphere,
    identityNotes: universe.identityNotes,
    status: universe.status,
  };
}

function formsEqual(a: UniverseFormInput, b: UniverseFormInput): boolean {
  return (
    a.archiveCode === b.archiveCode &&
    a.name === b.name &&
    a.description === b.description &&
    a.genre === b.genre &&
    a.subgenre === b.subgenre &&
    a.corePremise === b.corePremise &&
    a.atmosphere === b.atmosphere &&
    a.identityNotes === b.identityNotes &&
    a.status === b.status &&
    a.themes.length === b.themes.length &&
    a.themes.every((t, idx) => t === b.themes[idx])
  );
}

interface UniverseEditorPageProps {
  mode: 'create' | 'edit';
}

export function UniverseEditorPage({ mode }: UniverseEditorPageProps) {
  const { id } = useParams();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [existing, setExisting] = useState<UniverseRecord | null>(null);
  const [genreSuggestions, setGenreSuggestions] = useState<string[]>([]);

  const [initialForm, setInitialForm] = useState<UniverseFormInput>(EMPTY_FORM);
  const [form, setForm] = useState<UniverseFormInput>(EMPTY_FORM);
  const [themeDraft, setThemeDraft] = useState('');
  const [themeInputError, setThemeInputError] = useState<string | null>(null);
  const [revisionReason, setRevisionReason] = useState('');

  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [discardOpen, setDiscardOpen] = useState(false);

  // Synchronous guard blocks rapid same-frame double-taps before React re-renders.
  const submittingRef = useRef(false);

  const loadData = async () => {
    setLoading(true);
    setLoadError(null);
    setSubmitError(null);
    setFieldErrors({});
    setThemeDraft('');
    setThemeInputError(null);

    try {
      if (typeof indexedDB === 'undefined') {
        throw new Error('IndexedDB is unavailable in this browser environment.');
      }

      const allUniverses = await listAllUniversesForCodeGen();
      setGenreSuggestions(listUniverseGenres(allUniverses.filter((u) => u.deletedAt === null)));

      if (mode === 'create') {
        const nextCode = generateNextUniverseArchiveCode(allUniverses);
        const startForm: UniverseFormInput = { ...EMPTY_FORM, archiveCode: nextCode };
        setExisting(null);
        setInitialForm(startForm);
        setForm(startForm);
      } else if (!id) {
        setExisting(null);
      } else {
        const found = await getUniverseById(id);
        if (!found || found.deletedAt !== null) {
          setExisting(null);
        } else {
          const loaded = universeToForm(found);
          setExisting(found);
          setInitialForm(loaded);
          setForm(loaded);
        }
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : 'Unable to prepare universe editor.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, id]);

  const isDirty = useMemo(
    () => !formsEqual(form, initialForm) || themeDraft.trim().length > 0,
    [form, initialForm, themeDraft],
  );

  const updateField = <K extends keyof UniverseFormInput>(key: K, value: UniverseFormInput[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    if (fieldErrors[key]) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }
    if (submitError) setSubmitError(null);
  };

  const addTheme = (rawInput?: string) => {
    const raw = (rawInput ?? themeDraft).trim();
    if (!raw) return;
    const candidates = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const tooLong = candidates.find((c) => c.length > 60);
    if (tooLong) {
      setThemeInputError('Each theme must be 60 characters or fewer.');
      return;
    }

    setThemeInputError(null);
    setForm((prev) => {
      const seen = new Set(prev.themes.map((t) => t.toLowerCase()));
      const next = [...prev.themes];
      for (const c of candidates) {
        if (!seen.has(c.toLowerCase())) {
          seen.add(c.toLowerCase());
          next.push(c);
        }
      }
      return { ...prev, themes: next };
    });
    setThemeDraft('');
    if (fieldErrors.themes) {
      setFieldErrors((prev) => {
        const next = { ...prev };
        delete next.themes;
        return next;
      });
    }
  };

  const removeTheme = (themeToRemove: string) => {
    setForm((prev) => ({
      ...prev,
      themes: prev.themes.filter((t) => t !== themeToRemove),
    }));
  };

  const backTarget = mode === 'edit' && existing ? `/bible/${existing.id}` : '/bible';

  const handleCancelClick = () => {
    if (saving || submittingRef.current) return;
    if (isDirty) {
      setDiscardOpen(true);
    } else {
      navigate(backTarget);
    }
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || submittingRef.current) return;

    // Fold any un-added theme chip text into the payload before validating.
    let effectiveForm = form;
    const pendingTheme = themeDraft.trim();
    if (pendingTheme) {
      const candidates = pendingTheme
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const tooLong = candidates.find((c) => c.length > 60);
      if (tooLong) {
        setThemeInputError('Each theme must be 60 characters or fewer.');
        setSubmitError('Each theme must be 60 characters or fewer.');
        return;
      }
      const seen = new Set(form.themes.map((t) => t.toLowerCase()));
      const merged = [...form.themes];
      for (const c of candidates) {
        if (!seen.has(c.toLowerCase())) {
          seen.add(c.toLowerCase());
          merged.push(c);
        }
      }
      effectiveForm = { ...form, themes: merged };
    }

    const now = new Date().toISOString();
    const previewMeta = existing
      ? {
          id: existing.id,
          createdAt: existing.createdAt,
          updatedAt: now,
          deletedAt: existing.deletedAt,
          revision: existing.revision,
        }
      : {
          id: 'preview-validation-id',
          createdAt: now,
          updatedAt: now,
          deletedAt: null,
          revision: 1,
        };

    const validated = validateUniverseDraft(effectiveForm, previewMeta);
    if (!validated.ok) {
      setFieldErrors(validated.fieldErrors);
      setSubmitError(validated.message);
      return;
    }

    submittingRef.current = true;
    setSaving(true);
    setFieldErrors({});
    setThemeInputError(null);
    setSubmitError(null);

    try {
      if (mode === 'create') {
        const res = await createUniverse(effectiveForm);
        navigate(`/bible/${res.record.id}`, {
          replace: true,
          state: { flash: `Created "${res.record.name}" (${res.record.archiveCode}).` },
        });
      } else if (existing) {
        const res = await updateUniverse(existing, effectiveForm, { reason: revisionReason });
        navigate(`/bible/${res.record.id}`, {
          replace: true,
          state: {
            flash: res.snapshotCreated
              ? `Saved revision ${res.record.revision}. Previous version preserved in Revision History.`
              : 'No content changes detected — existing revision kept unchanged.',
          },
        });
      }
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Unable to save this universe to IndexedDB.',
      );
      setSaving(false);
      submittingRef.current = false;
    }
  };

  return (
    <div className="stack-lg">
      <header className="page-header">
        <div className="page-header__top">
          <button
            type="button"
            className="inline-link"
            style={{ minHeight: 'auto' }}
            onClick={handleCancelClick}
          >
            <ArrowLeft size={14} aria-hidden="true" />
            {mode === 'edit' ? 'Universe Details' : 'Universe Library'}
          </button>
          <span className="badge badge--brass">
            {mode === 'edit' && existing ? existing.archiveCode : 'New Universe'}
          </span>
        </div>
        <h1 className="display-title">
          {mode === 'edit' ? 'Edit Universe' : 'Create New Universe'}
        </h1>
        <p className="page-header__desc">
          {mode === 'edit'
            ? 'Updates save atomically through the Stage 2 mutation layer and capture a revision snapshot of the previous version.'
            : 'Validated against the archive Zod universe schema and saved directly to your local IndexedDB database.'}
        </p>
      </header>

      {loading ? <LoadingState label="Preparing universe editor…" rows={4} /> : null}

      {!loading && loadError ? (
        <ErrorState
          title="Could not open editor"
          message={loadError}
          onRetry={() => void loadData()}
        />
      ) : null}

      {!loading && !loadError && mode === 'edit' && !existing ? (
        <EmptyState
          icon={<AlertTriangle size={20} strokeWidth={1.6} />}
          title="Universe not available for editing"
          description="This universe does not exist or is currently in Trash. Restore it from Trash before editing."
          actions={
            <>
              <Link to="/bible" className="btn btn--primary">
                Back to Universe Library
              </Link>
              <Link to="/system/trash" className="btn btn--secondary">
                Open Trash
              </Link>
            </>
          }
        />
      ) : null}

      {!loading && !loadError && (mode === 'create' || existing) ? (
        <form className="panel stack-md" onSubmit={handleSubmit} noValidate>
          {submitError ? (
            <div className="notice-banner notice-banner--error" role="alert">
              <AlertTriangle size={16} className="notice-banner__icon" aria-hidden="true" />
              <p className="body-muted" style={{ color: '#E7E0D3' }}>
                {submitError}
              </p>
            </div>
          ) : null}

          <div className="form-grid-2">
            <div className="form-field">
              <label htmlFor="universe-archive-code" className="meta-label">
                Archive ID *
              </label>
              <input
                id="universe-archive-code"
                type="text"
                className={`form-input font-mono${fieldErrors.archiveCode ? ' form-input--error' : ''}`}
                value={form.archiveCode}
                onChange={(e) => updateField('archiveCode', e.target.value)}
                placeholder="UNV-001"
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                required
                aria-invalid={!!fieldErrors.archiveCode}
                aria-describedby={fieldErrors.archiveCode ? 'err-universe-code' : undefined}
                disabled={saving}
              />
              {fieldErrors.archiveCode ? (
                <span id="err-universe-code" className="form-field__error">
                  {fieldErrors.archiveCode}
                </span>
              ) : (
                <span className="form-field__hint">Unique active code (e.g., UNV-001).</span>
              )}
            </div>

            <div className="form-field">
              <label htmlFor="universe-status" className="meta-label">
                Status
              </label>
              <select
                id="universe-status"
                className={`form-select${fieldErrors.status ? ' form-select--error' : ''}`}
                value={form.status}
                onChange={(e) => updateField('status', e.target.value as UniverseStatus)}
                aria-invalid={!!fieldErrors.status}
                disabled={saving}
              >
                {UNIVERSE_STATUS_ORDER.map((status) => (
                  <option key={status} value={status}>
                    {UNIVERSE_STATUS_META[status].label}
                  </option>
                ))}
              </select>
              <span className="form-field__hint">
                {UNIVERSE_STATUS_META[form.status].description}
              </span>
            </div>
          </div>

          <div className="form-field">
            <div className="form-field__head">
              <label htmlFor="universe-name" className="meta-label">
                Universe Name *
              </label>
              <span className="form-field__hint font-mono">{form.name.length}/160</span>
            </div>
            <input
              id="universe-name"
              type="text"
              className={`form-input${fieldErrors.name ? ' form-input--error' : ''}`}
              value={form.name}
              onChange={(e) => updateField('name', e.target.value)}
              placeholder="e.g., The Hollow Meridian"
              maxLength={160}
              required
              aria-invalid={!!fieldErrors.name}
              aria-describedby={fieldErrors.name ? 'err-universe-name' : undefined}
              disabled={saving}
            />
            {fieldErrors.name ? (
              <span id="err-universe-name" className="form-field__error">
                {fieldErrors.name}
              </span>
            ) : null}
          </div>

          <div className="form-grid-2">
            <div className="form-field">
              <div className="form-field__head">
                <label htmlFor="universe-genre" className="meta-label">
                  Genre
                </label>
                <span className="form-field__hint font-mono">{form.genre.length}/80</span>
              </div>
              <input
                id="universe-genre"
                type="text"
                list="universe-genre-suggestions"
                className={`form-input${fieldErrors.genre ? ' form-input--error' : ''}`}
                value={form.genre}
                onChange={(e) => updateField('genre', e.target.value)}
                placeholder="e.g., Psychological Mystery"
                maxLength={80}
                aria-invalid={!!fieldErrors.genre}
                aria-describedby={fieldErrors.genre ? 'err-universe-genre' : undefined}
                disabled={saving}
              />
              {genreSuggestions.length > 0 ? (
                <datalist id="universe-genre-suggestions">
                  {genreSuggestions.map((g) => (
                    <option key={g} value={g} />
                  ))}
                </datalist>
              ) : null}
              {fieldErrors.genre ? (
                <span id="err-universe-genre" className="form-field__error">
                  {fieldErrors.genre}
                </span>
              ) : null}
            </div>

            <div className="form-field">
              <div className="form-field__head">
                <label htmlFor="universe-subgenre" className="meta-label">
                  Subgenre
                </label>
                <span className="form-field__hint font-mono">{form.subgenre.length}/80</span>
              </div>
              <input
                id="universe-subgenre"
                type="text"
                className={`form-input${fieldErrors.subgenre ? ' form-input--error' : ''}`}
                value={form.subgenre}
                onChange={(e) => updateField('subgenre', e.target.value)}
                placeholder="e.g., Speculative Noir"
                maxLength={80}
                aria-invalid={!!fieldErrors.subgenre}
                aria-describedby={fieldErrors.subgenre ? 'err-universe-subgenre' : undefined}
                disabled={saving}
              />
              {fieldErrors.subgenre ? (
                <span id="err-universe-subgenre" className="form-field__error">
                  {fieldErrors.subgenre}
                </span>
              ) : null}
            </div>
          </div>

          <div className="form-field">
            <div className="form-field__head">
              <label htmlFor="universe-atmosphere" className="meta-label">
                Atmosphere &amp; Tone
              </label>
              <span className="form-field__hint font-mono">{form.atmosphere.length}/400</span>
            </div>
            <textarea
              id="universe-atmosphere"
              className={`form-textarea${fieldErrors.atmosphere ? ' form-textarea--error' : ''}`}
              style={{ minHeight: '84px' }}
              value={form.atmosphere}
              onChange={(e) => updateField('atmosphere', e.target.value)}
              placeholder="e.g., Damp fog, brass instruments, archival silence, slow dread…"
              maxLength={400}
              aria-invalid={!!fieldErrors.atmosphere}
              aria-describedby={fieldErrors.atmosphere ? 'err-universe-atmosphere' : undefined}
              disabled={saving}
            />
            {fieldErrors.atmosphere ? (
              <span id="err-universe-atmosphere" className="form-field__error">
                {fieldErrors.atmosphere}
              </span>
            ) : null}
          </div>

          <div className="form-field">
            <label htmlFor="universe-theme-input" className="meta-label">
              Themes
            </label>
            <div className="toolbar-row">
              <input
                id="universe-theme-input"
                type="text"
                className={`form-input${themeInputError || fieldErrors.themes ? ' form-input--error' : ''}`}
                value={themeDraft}
                onChange={(e) => {
                  setThemeDraft(e.target.value);
                  if (themeInputError) setThemeInputError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ',') {
                    e.preventDefault();
                    addTheme();
                  }
                }}
                placeholder="Add a theme (e.g., Memory, Consent)"
                disabled={saving}
              />
              <button
                id="btn-add-universe-theme"
                type="button"
                className="btn btn--secondary"
                onClick={() => addTheme()}
                disabled={saving || !themeDraft.trim()}
              >
                <Plus size={15} aria-hidden="true" />
                Add
              </button>
            </div>
            {themeInputError || fieldErrors.themes ? (
              <span className="form-field__error">{themeInputError ?? fieldErrors.themes}</span>
            ) : (
              <span className="form-field__hint">
                Press Enter or Add (max 60 characters per theme). Comma-separated values supported.
              </span>
            )}
            {form.themes.length > 0 ? (
              <div className="cluster" style={{ gap: '6px', paddingTop: '4px' }}>
                {form.themes.map((theme) => (
                  <span key={theme} className="badge badge--brass" style={{ gap: '4px' }}>
                    <span>{theme}</span>
                    <button
                      type="button"
                      aria-label={`Remove theme ${theme}`}
                      onClick={() => removeTheme(theme)}
                      disabled={saving}
                      style={{
                        background: 'transparent',
                        border: 0,
                        color: 'inherit',
                        cursor: 'pointer',
                        padding: 0,
                        display: 'inline-flex',
                        alignItems: 'center',
                      }}
                    >
                      <X size={12} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}
          </div>

          <div className="form-field">
            <label htmlFor="universe-core-premise" className="meta-label">
              Core Premise
            </label>
            <textarea
              id="universe-core-premise"
              className="form-textarea"
              style={{ minHeight: '116px' }}
              value={form.corePremise}
              onChange={(e) => updateField('corePremise', e.target.value)}
              placeholder="The defining truth or paradox that separates this world from ours…"
              disabled={saving}
            />
          </div>

          <div className="form-field">
            <label htmlFor="universe-description" className="meta-label">
              Description
            </label>
            <textarea
              id="universe-description"
              className="form-textarea"
              style={{ minHeight: '116px' }}
              value={form.description}
              onChange={(e) => updateField('description', e.target.value)}
              placeholder="High-level overview of the setting, scope, and eras…"
              disabled={saving}
            />
          </div>

          <div className="form-field">
            <label htmlFor="universe-identity-notes" className="meta-label">
              World Identity Notes
            </label>
            <textarea
              id="universe-identity-notes"
              className="form-textarea"
              style={{ minHeight: '96px' }}
              value={form.identityNotes}
              onChange={(e) => updateField('identityNotes', e.target.value)}
              placeholder="Visual language, recurring motifs, boundaries, or editorial guardrails…"
              disabled={saving}
            />
          </div>

          {mode === 'edit' ? (
            <div className="form-field">
              <label htmlFor="universe-revision-reason" className="meta-label">
                Revision Note (optional)
              </label>
              <input
                id="universe-revision-reason"
                type="text"
                className="form-input"
                value={revisionReason}
                onChange={(e) => setRevisionReason(e.target.value)}
                placeholder="e.g., Refined core premise and visual tone"
                maxLength={140}
                disabled={saving}
              />
            </div>
          ) : null}

          <div className="sticky-form-actions">
            <button
              type="button"
              className="btn btn--ghost"
              onClick={handleCancelClick}
              disabled={saving}
            >
              Cancel
            </button>
            <button
              id="btn-save-universe"
              type="submit"
              className="btn btn--primary"
              disabled={saving}
            >
              <Save size={16} aria-hidden="true" />
              {saving
                ? 'Saving…'
                : mode === 'edit'
                  ? 'Save Changes'
                  : 'Create Universe'}
            </button>
          </div>
        </form>
      ) : null}

      <ConfirmDialog
        open={discardOpen}
        title="Discard unsaved changes?"
        description="Your edits to this universe have not been saved to IndexedDB yet."
        confirmLabel="Discard changes"
        variant="danger"
        onCancel={() => setDiscardOpen(false)}
        onConfirm={() => {
          setDiscardOpen(false);
          navigate(backTarget);
        }}
      />
    </div>
  );
}
